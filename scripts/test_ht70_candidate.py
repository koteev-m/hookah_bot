"""Offline HT70 rehearsal. No daemon, service credentials, GitHub, real archives or sockets."""
import contextlib
import copy
import hashlib
import io
import json
import os
from pathlib import Path
import tarfile
import tempfile
import unittest
from unittest.mock import patch
import zipfile

import ht70_candidate as h
import simple_staging as s
import test_simple_staging as fixture
import test_pdf_worker_contract as pdf

ROOT = Path(__file__).resolve().parents[1]
OLD, NEW = dict(fixture.image('a'), id='sha256:' + 'd'*64), dict(fixture.image('b'), id='sha256:' + 'e'*64)
REGISTRY_DIGEST = NEW['image'].split('@')[1]
RUN, ATTEMPT, DISPATCH = 41, 2, 83
SHA = NEW['revision']


def encoded(data):
    return json.dumps(data).encode()


def jar(modified=False, *, schema=163):
    out = io.BytesIO()
    source = ROOT / 'backend/app/src/main/resources'
    with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as z:
        for sql in (source / 'db/migration/postgresql').glob('*.sql'):
            if int(sql.name[1:].split('__')[0]) > schema:
                continue  # The ordinary mechanism is explicitly pinned to the V163 baseline.
            z.writestr(str(sql.relative_to(source)), sql.read_bytes() + (b'\n' if modified else b''))
        z.writestr('application.conf', (source / 'application.conf').read_bytes())
        for name in ('web/BrowserConfig', 'web/IdentityProviders', 'miniapp/guest/BrowserTableVisits',
                     'miniapp/venue/DutyAccess', 'miniapp/venue/PersonalDuties', 'telegram/db/DutyDelivery'):
            z.writestr('com/hookah/platform/backend/' + name + '.class', b'fixture')
        z.writestr('pdf-worker-protocol.txt', b'HTPDF1\n')
    return out.getvalue()


class Runtime(fixture.RuntimeStaging):
    candidate = s.Staging.candidate
    ready = s.Staging.ready
    inspect_image = s.Staging.inspect_image


class Host(h.Ordinary, Runtime):
    """Keep real CI, image inspection, HTTP assertions, observe, deploy and durable result logic."""

    def seed(self, blob):
        self.jar = blob
        self.sql_ok = True
        self.config['runtime'].update(TELEGRAM_BOT_ENABLED='true', TELEGRAM_BOT_USERNAME='fixture',
                                      TELEGRAM_BOT_TOKEN='1:fixture', PLATFORM_OWNER_TELEGRAM_ID='1')
        s.validate_config(self.config)
        s.atomic(self.root / 'config.json', self.config)
        old = dict(OLD, manifest=s.manifest(blob))
        self.rows = s.history_for(old['manifest'])
        self.pg = dict(container='original', volume='original', system_id='original', network='original')
        self.app = old['id']
        doc = self.document(old)
        self.app_env = doc['services']['backend']['environment']
        s.atomic(self.compose_file, doc)
        self.save(dict(status='SUCCESS', phase='COMPLETE', action='participation-cutover',
                       target=old, operation='a' * 32, binding=self.binding(), config_binding=self.config_binding(),
                       runtime_hash=s.digest(self.config['runtime']), compose_hash=s.digest(doc)))
        for name in h.CHECKS:
            path = self.root / name
            path.write_bytes((ROOT / 'deploy/production' / name).read_bytes())
            path.chmod(0o600)

    def ready(self, image):
        with patch.object(s.urllib.request, 'build_opener') as opener:
            opener.return_value.open.side_effect = self.http
            super().ready(image)

    def http(self, url, timeout):
        path = url.removeprefix('http://127.0.0.1:8080')
        data = {'/health': b'{"status":"ok"}', '/db/health': b'{"status":"ok"}',
                '/version': encoded(dict(env='staging', version=self.app_env['APP_VERSION'], service='backend')),
                '/miniapp/': b'<html><script src="/miniapp/assets/demo.js"></script>',
                '/miniapp/assets/demo.js': b'x' * 64, '/api/guest/catalog': b''}
        response = io.BytesIO(data[path])
        response.status = 401 if path == '/api/guest/catalog' else 200
        return response

    def command(self, argv, **kwargs):
        self.calls.append(argv)
        if argv[1] in ('pull', 'rm'):
            return b''
        if argv[1:3] == ['image', 'inspect']:
            labels = {'org.opencontainers.image.revision': SHA, 'org.opencontainers.image.source': s.SOURCE}
            return encoded([dict(Os='linux', Architecture='amd64', RepoDigests=[NEW['image']],
                                 Id=NEW['id'], Config=dict(Labels=labels, Env=['PATH=/safe']))])
        if argv[1] == 'create':
            return b'never-started'
        if argv[1] == 'cp':
            out = io.BytesIO()
            with tarfile.open(fileobj=out, mode='w') as t:
                item = tarfile.TarInfo('app.jar')
                item.size = len(self.jar)
                t.addfile(item, io.BytesIO(self.jar))
            return out.getvalue()
        raise AssertionError(argv)

    def compose(self, *args, **kwargs):
        if args[0] == 'exec':
            assert 'cutover_from=163' in args and 'psql' in args
            assert hashlib.sha256(kwargs['payload']).hexdigest() in s.DUTY_SQL.values()
            return b't' if self.sql_ok else b'f'
        return super().compose(*args, **kwargs)


class Rehearsal(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.jar = jar()
        cls.modified = jar(True)

    def setUp(self):
        # Same portable root-owner shim as the controller tests. Real nonblocking flock on a private file.
        locks = fixture.SharedLockTests()
        locks.setUp()
        self.addCleanup(locks.doCleanups)
        self.lock = locks.path
        self.acquire = s.shared_lock
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.host = Host(Path(directory.name).resolve())
        self.host.seed(self.jar)
        self.info = dict(id=RUN, head_sha=SHA, head_branch='main', event='push', run_attempt=ATTEMPT,
                         path='.github/workflows/ci.yml', repository={'full_name': s.REPO},
                         head_repository={'full_name': s.REPO}, html_url=f'{s.SOURCE}/actions/runs/{RUN}',
                         status='completed', conclusion='success')
        self.jobs = [dict(name=name, run_id=RUN, head_sha=SHA, run_attempt=ATTEMPT,
                          id=i, status='completed', conclusion='success')
                     for i, name in enumerate(sorted(s.REQUIRED_JOBS) + ['publish-ghcr'], 1)]
        self.jobs[-1]['steps'] = [dict(name='Record verified image ' + REGISTRY_DIGEST, conclusion='success')]
        self.qualified = h.tooling()
        self.approval_scope = s.digest('offline-controller-fixture')
        self.repo = 'fixture'
        self.candidate = dict(image=NEW['image'], ci_run=RUN, revision=SHA)
        self.meta = dict(self.candidate, platform='linux/amd64', source=s.SOURCE, media_type=h.MEDIA[0],
                         run_attempt=ATTEMPT, registry_manifest_digest=REGISTRY_DIGEST)
        self.pack()
        self.diff = [(':100644 100644 ' + 'a' * 40 + ' ' + 'b' * 40 + ' M', 'miniapp/src/web.ts')]
        self.review = dict(application_data='compatible', config='unchanged', operator='unchanged',
                           transition='ordinary', external_backup='not-required', risks='resolved')
        self.actual = {}
        self.owner = 94
        for ctx in (patch.object(s.socket, 'getaddrinfo', side_effect=AssertionError('offline only')),
                    patch.object(s, 'public_ci_json', side_effect=self.ci),
                    patch.object(s, 'shared_lock', side_effect=lambda wait: self.acquire(self.lock, wait)),
                    patch.object(h, 'changes', side_effect=self.changes),
                    patch.object(h, 'Ordinary', side_effect=self.receiver)):
            ctx.start()
            self.addCleanup(ctx.stop)
        self.selection = h.select(SHA, RUN, DISPATCH, self.api)
        self.request = dict(dispatch=DISPATCH, plan=h.digest(h.proposal(self.selection, self)))
        self.approval = dict(plan=self.request['plan'], deployment=121, reviewer=self.owner, active=True,
                             repository=s.REPO, workflow=h.WORKFLOW, ref='refs/heads/main', sha=SHA, run=DISPATCH,
                             attempt=1, environment='HT70', required_reviewers=[self.owner],
                             bypass_allowed=False, state='approved')

    def receiver(self, path, runner):
        self.assertEqual(path, '/opt/hookah-bot')
        self.assertIs(runner.func, s.run)
        runner.keywords['lease'][1]()
        return self.host

    def pack(self):
        out = io.BytesIO()
        with zipfile.ZipFile(out, 'w') as z:
            z.writestr('candidate.json', encoded(self.candidate))
            z.writestr('build-metadata.json', encoded(self.meta))
        self.raw = out.getvalue()
        self.artifact = dict(id=55, name=f'ghcr-candidate-{SHA}-{ATTEMPT}', size_in_bytes=len(self.raw),
                             digest='sha256:' + hashlib.sha256(self.raw).hexdigest(), expired=False,
                             workflow_run=dict(id=RUN, head_branch='main', head_sha=SHA))

    def api(self, path):
        base = f'actions/runs/{RUN}'
        return {base: encoded(self.info), 'actions/artifacts/55/zip': self.raw,
                base + f'/artifacts?name=ghcr-candidate-{SHA}-{ATTEMPT}&per_page=100':
                encoded(dict(total_count=1, artifacts=[self.artifact])),
                base + f'/attempts/{ATTEMPT}/jobs?per_page=100':
                encoded(dict(total_count=len(self.jobs), jobs=self.jobs))}[path]

    def ci(self, opener, path, deadline):
        return dict(total_count=len(self.jobs), jobs=self.jobs) if '/jobs?' in path else self.info

    def dispatch(self, run):
        return dict(main=SHA, ci_run=RUN)

    def snapshot(self):
        return self.host.state()

    def changes(self, repo, old, new):
        self.assertEqual((repo, old, new), ('fixture', OLD['revision'], SHA))
        return self.diff

    def manifest(self, ref):
        self.assertEqual(ref, self.candidate['image'])
        return s.digest(s.manifest(self.jar))

    def compatibility(self, scope):
        return dict(self.review, scope=scope)

    def decision(self, dispatch):
        return self.approval

    def readiness_present(self, sha):
        return False

    def probe(self, revision):
        result = dict(origin=s.STAGING_WEB_ORIGIN, revision=revision, mode='PRODUCT', https='ok', db='ok',
                      miniapp='ok', web='ok', neighbors='unchanged', telegram='polling', readiness='absent')
        if revision == SHA:
            result.update(self.actual)
        return result

    def execute(self):
        return h.execute(self.request, self)

    def snapshot_files(self):
        return {p.name: p.read_bytes() for p in self.host.root.iterdir()}

    def refused(self, reason, *, inspected=False):
        files, calls = self.snapshot_files(), len(self.host.calls)
        with self.assertRaisesRegex(s.Refused, reason):
            self.execute()
        self.assertEqual(files, self.snapshot_files())
        new = self.host.calls[calls:]
        if inspected:
            self.assertEqual([a[:2] for a in new], [['docker', x] for x in ('pull', 'image', 'create', 'cp', 'rm')])
        else:
            self.assertEqual(new, [])

    def test_complete_cutover_to_ordinary_single_writer_and_lost_success(self):
        host = self.host
        pg, rows, other = copy.deepcopy((host.pg, host.rows, host.neighbor))
        result = self.execute()
        self.assertEqual((result['status'], result['schema'], result['image']), ('SUCCESS', 163, NEW['image']))
        self.assertNotEqual(REGISTRY_DIGEST, NEW['id'])
        self.assertEqual(host.app, NEW['id'])
        self.assertEqual((pg, rows, other), (host.pg, host.rows, host.neighbor))
        self.assertEqual(host.backups, [])
        self.assertEqual(host.payload, ['guest-existing-order'])
        self.assertEqual([a for a in host.calls if a[0] != 'docker'],
                         [['up', '-d', '--no-build', '--pull', 'never', '--no-deps', '--force-recreate', 'backend']])
        self.assertEqual(host.state()['operation'], result['operation'])
        self.refused('NO_FORWARD_RELEASE')

    def test_denied_pending_forged_and_stale_decision(self):
        original = self.approval
        self.approval = None
        self.refused('OWNER_APPROVAL')
        for key, val in dict(reviewer=95, required_reviewers=[], bypass_allowed=True, state='pending',
                             ref='refs/heads/test', attempt=2, plan='0'*64, active=False, sha='e'*40,
                             environment='production', workflow='other', run=82, deployment=None).items():
            with self.subTest(key=key):
                self.approval = dict(original, **{key: val})
                self.refused('OWNER_APPROVAL')
        self.request['approved'] = True
        self.refused('INVALID_REQUEST')

    def test_busy_host_never_touches_docker(self):
        with self.acquire(self.lock, wait=0):
            self.refused('SHARED_DOCKER_LOCK_BUSY')

    def test_wrong_run_jobs_or_publisher_attempt(self):
        for key, val in dict(event='pull_request', head_branch='side', head_sha='e'*40, conclusion='failure').items():
            with patch.dict(self.info, {key: val}):
                self.refused('CI')
        with patch.dict(self.jobs[0], conclusion='skipped'):
            self.refused('INCOMPLETE_GREEN_ATTEMPT')
        with patch.dict(self.jobs[-1], run_attempt=1):
            self.refused('INCOMPLETE_GREEN_ATTEMPT')

    def test_expired_corrupt_misbound_or_replaced_artifact(self):
        with patch.dict(self.artifact, expired=True):
            self.refused('ARTIFACT_ORIGIN')
        with patch.dict(self.artifact, digest='sha256:' + 'c'*64):
            self.refused('BYTES_CHANGED')
        for key, val in dict(run_attempt=1, source='other', registry_manifest_digest='sha256:'+'e'*64,
                             platform='linux/arm64', ci_run=True, revision='e'*40).items():
            with patch.dict(self.meta, {key: val}):
                self.pack()
                self.refused('METADATA')
        self.candidate['image'] = self.meta['image'] = fixture.image('c')['image']
        self.meta['registry_manifest_digest'] = fixture.image('c')['image'].split('@')[1]
        self.pack()
        self.refused('PUBLISH_DIGEST_UNPROVEN')
        self.jobs[-1]['steps'][0]['name'] = 'Record verified image ' + fixture.image('c')['image'].split('@')[1]
        self.refused('APPROVED_PLAN_CHANGED')

    def test_strict_or_unproved_risk(self):
        for key in self.review:
            with patch.dict(self.review, {key: 'unknown'}):
                self.refused('COMPATIBILITY_OR_BACKUP')
        with patch.dict(self.review, external_backup='required'):
            self.refused('COMPATIBILITY_OR_BACKUP')
        for path in ('scripts/simple_staging.py', 'deploy/staging/ht70-ordinary.yml.example',
                     'backend/app/src/main/resources/db/migration/postgresql/V164__new.sql',
                     'backend/app/src/main/resources/application.conf', '.github/workflows/ci.yml', 'other'):
            self.diff[0] = (self.diff[0][0], path)
            self.refused('OUTSIDE_APPLICATION')

    def test_config_db_schema_compose_and_runtime_drift(self):
        with patch.dict(self.host.config['runtime'], TELEGRAM_BOT_USERNAME='different'):
            self.refused('CONFIG_OR_TOPOLOGY')
        with patch.dict(self.host.pg, volume='other'):
            self.refused('BINDING_CHANGED')
        with patch.dict(self.host.rows[0], checksum=0):
            self.refused('HISTORY_MISMATCH')
        with patch.object(self.host, 'sql_ok', False):
            self.refused('SCHEMA_OR_OPERATIONS_CHANGED')
        with patch.dict(self.host.app_env, STAGING_MAINTENANCE_MODE='ON'):
            self.refused('RUNTIME_CONFIG')
        with patch.object(self.host, 'app', 'other'):
            self.refused('BACKEND_IMAGE_NOT_RUNNING')
        s.atomic(self.host.compose_file, {})
        self.refused('COMPOSE_CHANGED')

    def test_new_visibility_schema_is_not_an_ordinary_update(self):
        with patch.object(self, 'jar', jar(schema=164)):
            self.refused('STRICT_SQL')

    def test_declared_sql_and_inspected_jar_both_required(self):
        with patch.object(self, 'jar', self.modified):
            self.refused('STRICT_SQL')
        self.host.jar = self.modified
        self.refused('IMAGE_SQL_CHANGED', inspected=True)

    def test_failure_after_apply_stays_unknown_no_automatic_reconcile(self):
        self.actual['web'] = 'down'
        with self.assertRaisesRegex(s.Refused, 'LIVE_SMOKE'):
            self.execute()
        self.assertEqual(self.host.state()['status'], 'UNKNOWN')
        self.refused('CHECK_STATUS')
        pending = self.host.apply('status')
        self.assertEqual(pending['status'], 'UNKNOWN')
        with self.assertRaisesRegex(s.Refused, 'EXACT_PENDING'):
            h.reconcile('incorrect', self)
        with self.assertRaisesRegex(s.Refused, 'LIVE_SMOKE'):
            h.reconcile(pending['operation'], self)
        self.assertEqual(self.host.state()['status'], 'UNKNOWN')
        self.actual.clear()
        self.assertEqual(h.reconcile(pending['operation'], self)['status'], 'SUCCESS')
        self.assertEqual(len([a for a in self.host.calls if a[0] == 'up']), 1)

    def test_interrupted_after_intent(self):
        save = self.host.save
        def interrupt(state):
            save(state)
            raise ConnectionError()
        with patch.object(self.host, 'save', side_effect=interrupt), self.assertRaises(ConnectionError):
            self.execute()
        self.assertEqual(self.host.state()['status'], 'APPLYING')
        self.refused('CHECK_STATUS')

    def test_never_reopens_closed_cutover_or_switches_prior_operation(self):
        state = self.host.state()
        self.host.save(dict(state, phase='ACCEPTANCE'))
        self.refused('CLOSED_OR_UNKNOWN')
        self.host.save(dict(state, operation='c'*32))
        self.refused('APPROVED_PLAN_CHANGED')

    def test_expiry_during_inspection(self):
        with patch.object(self, 'decision', side_effect=[self.approval, None]):
            self.refused('OWNER_APPROVAL')
        with patch.object(self, 'decision', side_effect=[self.approval, self.approval, None]):
            self.refused('OWNER_APPROVAL', inspected=True)

    def test_ci_changed_during_pull(self):
        api = self.api

        def after_inspect(path):
            if self.host.calls and '/attempts/' in path:
                self.info['run_attempt'] += 1
            return api(path)

        with patch.object(self, 'api', side_effect=after_inspect):
            self.refused('CI_ATTEMPT_CHANGED', inspected=True)

    def test_lost_compatibility_during_pull(self):
        def evidence(scope):
            return dict(self.review, scope=scope, risks='unknown' if self.host.calls else 'resolved')
        with patch.object(self, 'compatibility', side_effect=evidence):
            self.refused('COMPATIBILITY_OR_BACKUP', inspected=True)

    def test_tooling_and_unknown_readiness(self):
        with patch.dict(self.qualified, {'ht70_candidate.py': 'f' * 64}):
            self.refused('OPERATOR_NOT_QUALIFIED')
        with patch.object(self, 'readiness_present', return_value=None):
            self.refused('READINESS_CONTRACT_UNKNOWN')
        with patch.object(self, 'readiness_present', return_value=True):
            self.refused('LIVE_SMOKE_UNPROVEN')

    def test_real_selector_cli_with_offline_gh(self):
        env = dict(GITHUB_EVENT_NAME='workflow_dispatch', GITHUB_REPOSITORY=s.REPO, GITHUB_REF='refs/heads/main',
                   GITHUB_WORKFLOW_REF=f'{s.REPO}/{h.WORKFLOW}@refs/heads/main', GITHUB_RUN_ATTEMPT='1',
                   CI_RUN=str(RUN), GITHUB_RUN_ID=str(DISPATCH), GITHUB_SHA=SHA)

        def gh(args):
            self.assertEqual(args[:4], ['gh', 'api', '--hostname', 'github.com'])
            return self.api(args[4].removeprefix(f'repos/{s.REPO}/'))

        out = io.StringIO()
        with patch.dict(os.environ, env), patch.object(h.subprocess, 'check_output', side_effect=gh):
            with contextlib.redirect_stdout(out):
                h.cli()
            self.assertEqual(json.loads(out.getvalue()), self.selection)
            with patch.dict(os.environ, GITHUB_RUN_ATTEMPT='2'), self.assertRaisesRegex(s.Refused, 'MAIN_DISPATCH'):
                h.cli()
            with patch.dict(os.environ, CI_RUN='1 --other'), self.assertRaisesRegex(s.Refused, 'INVALID_RUN'):
                h.cli()

    def test_pdf_worker_recreated_before_backend_with_exact_isolation(self):
        # Reuse the controller suite's inspected worker and cgroup responses.
        proof = pdf.PdfTopologyTests()
        proof.setUp()
        self.addCleanup(proof.doCleanups)
        _, worker, _ = proof.inspect_fixture()
        host = self.host
        worker['Config']['Labels']['com.docker.compose.project.working_dir'] = str(host.root)
        host.config['runtime'][s.PDF_FLAG] = 'true'
        s.atomic(host.root / 'config.json', host.config)
        state = host.state()
        state['target'].update(pdf_worker=1, pdf_worker_env_hash=s.digest(['PATH=/safe']))
        doc = host.document(state['target'])
        host.app_env = doc['services']['backend']['environment']
        s.atomic(host.compose_file, doc)
        host.save(dict(state, compose_hash=s.digest(doc), runtime_hash=s.digest(host.config['runtime'])))
        self.request['plan'] = self.approval['plan'] = h.digest(h.proposal(self.selection, self))
        ipc = host.project + '_pdf_ipc'

        def run(args, **kwargs):
            if args[1] in ('pull', 'image', 'create', 'cp', 'rm'):
                return host.command(args, **kwargs)
            return proof.runtime.run(args, **kwargs)

        def observe(image, binding):
            app = dict(Image=host.app, State=dict(Running=True),
                       Config=dict(Labels={'com.docker.compose.service': 'backend'},
                                   Env=[k+'='+v for k, v in host.app_env.items()]),
                       Mounts=[dict(Type='volume', Name=ipc, Destination=s.PDF_IPC, RW=False)],
                       HostConfig=dict(PortBindings={'8080/tcp': [dict(HostIp='127.0.0.1', HostPort='8080')]},
                                       Binds=[ipc+':'+s.PDF_IPC+':ro']),
                       NetworkSettings=dict(Networks={host.project+'_default': {}}))
            worker['Image'] = host.app
            with patch.object(host, 'containers', return_value=[app, worker]):
                s.Staging.observe(host, image, binding)

        with patch.object(host, 'run', side_effect=run), patch.object(host, 'observe', side_effect=observe):
            with patch.dict(worker['State']['Health'], Status='unhealthy'):
                self.refused('PDF_WORKER_NOT_HEALTHY')
            self.assertEqual(self.execute()['status'], 'SUCCESS')
        self.assertEqual([a[-1] for a in host.calls if a[0] == 'up'], ['pdf-worker', 'backend'])

    def test_fresh_qualified_tooling_and_binding_required_after_preview(self):
        other = dict(h.tooling(), **{'ht70_candidate.py': 'e' * 64})
        with patch.object(h, 'tooling', return_value=other), patch.object(self, 'qualified', other):
            self.refused('APPROVED_PLAN_CHANGED')
        with patch.object(self, 'compatibility', return_value=dict(self.review, scope='f'*64)):
            self.refused('COMPATIBILITY_OR_BACKUP')
