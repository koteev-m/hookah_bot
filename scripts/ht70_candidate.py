"""HT70 only. CLI selects a CI artifact. There is deliberately no deploy CLI/transport."""
from functools import partial
import hashlib
import io
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import zipfile

import simple_staging as s
from simple_staging import require, digest

SITE = 'HT70'
WORKFLOW = '.github/workflows/ht70-ordinary.yml'
MEDIA = ('application/vnd.oci.image.manifest.v1+json', 'application/vnd.docker.distribution.manifest.v2+json')
# Populated V163. Never use the initial cutover's empty-data assertions.
CHECKS = tuple(name for name in s.DUTY_TARGET_CHECKS if name.endswith('-schema.sql'))
SQL = s.DUTY_MANIFESTS[1]


def number(value):
    return type(value) is int and 0 < value < 10**20


def unique(pairs):
    require(len(dict(pairs)) == len(pairs), 'DUPLICATE_JSON_KEY')
    return dict(pairs)


def decode(raw):
    return json.loads(raw.decode('utf-8'), object_pairs_hook=unique)


def unpack(raw, artifact, sha, run, attempt):
    require(0 < len(raw) <= 65536 and type(artifact['size_in_bytes']) is int
            and len(raw) == artifact['size_in_bytes']
            and 'sha256:' + hashlib.sha256(raw).hexdigest() == artifact['digest'], 'ARTIFACT_BYTES_CHANGED')
    with zipfile.ZipFile(io.BytesIO(raw)) as archive:
        require(sorted(archive.namelist()) == ['build-metadata.json', 'candidate.json']
                and all(0 < f.file_size <= 8192 and not f.flag_bits & 1 for f in archive.infolist()),
                'ARTIFACT_CONTENT_INVALID')
        candidate = decode(archive.read('candidate.json'))
        meta = decode(archive.read('build-metadata.json'))
    image = candidate['image']
    require(re.fullmatch(s.IMAGE_RE, image) and digest(candidate) == digest(
        dict(image=image, revision=sha, ci_run=run)), 'CANDIDATE_MISMATCH')
    require(meta['media_type'] in MEDIA and digest(meta) == digest(dict(
        candidate, platform='linux/amd64', source=s.SOURCE, registry_manifest_digest=image.split('@')[1],
        media_type=meta['media_type'], run_attempt=attempt)), 'BUILD_METADATA_MISMATCH')
    return candidate


def select(sha, run, dispatch, api):
    """Only read pinned GitHub endpoints. api(path) returns bytes, never follows artifact-provided URLs."""
    require(number(run) and number(dispatch) and re.fullmatch('[0-9a-f]{40}', sha), 'INVALID_SELECTOR')
    base = f'actions/runs/{run}'
    attempt = decode(api(base))['run_attempt']
    require(number(attempt), 'BAD_CI_ATTEMPT')
    name = f'ghcr-candidate-{sha}-{attempt}'
    listing = decode(api(f'{base}/artifacts?name={name}&per_page=100'))
    require(listing['total_count'] == 1 and len(listing['artifacts']) == 1, 'EXPECTED_ONE_CI_ARTIFACT')
    artifact = listing['artifacts'][0]
    origin = artifact['workflow_run']
    require(number(artifact['id']) and artifact['expired'] is False and artifact['name'] == name
            and number(origin['id']) and origin['id'] == run and origin['head_sha'] == sha
            and origin['head_branch'] == 'main', 'ARTIFACT_ORIGIN_OR_EXPIRY')
    require(number(artifact['size_in_bytes']) and artifact['size_in_bytes'] <= 65536,
            'ARTIFACT_SIZE_INVALID')
    raw = api(f"actions/artifacts/{artifact['id']}/zip")
    candidate = unpack(raw, artifact, sha, run, attempt)
    # Latest jobs may include older attempts on partial reruns. Require the publisher in this one.
    jobs = decode(api(f'{base}/attempts/{attempt}/jobs?per_page=100'))
    rows = jobs['jobs']
    require(len(rows) == jobs['total_count'] <= 100
            and s.REQUIRED_JOBS <= {j['name'].split(' (')[0] for j in rows}
            and all(number(j['run_id']) and j['run_id'] == run and j['head_sha'] == sha
                    and number(j['run_attempt']) and j['run_attempt'] == attempt
                    and j['status'] == 'completed' and j['conclusion'] == 'success' for j in rows),
            'INCOMPLETE_GREEN_ATTEMPT')
    publishers = [job for job in rows if job['name'] == 'publish-ghcr']
    expected = 'Record verified image ' + candidate['image'].split('@')[1]
    require(len(publishers) == 1 and sum(step['name'] == expected and step['conclusion'] == 'success'
            for step in publishers[0]['steps']) == 1, 'PUBLISH_DIGEST_UNPROVEN')
    s.verify_ci(sha, run, expected_attempt=attempt)
    return dict(environment=SITE, repo=s.REPO, workflow=WORKFLOW, dispatch=dispatch, dispatch_attempt=1,
                candidate=candidate, attempt=attempt, artifact_id=artifact['id'], archive=artifact['digest'])


def changes(repo, old, new):
    """On trusted local objects for both trees and their ancestry. No checkout or execution of release code."""
    require(all(re.fullmatch('[0-9a-f]{40}', x) for x in (old, new)) and old != new, 'NO_FORWARD_RELEASE')

    def git(*args):
        return subprocess.check_output(['git', '--no-optional-locks', '--no-replace-objects',
                                        '--no-lazy-fetch', '-C', str(repo), *args])

    # Shallow history elsewhere is immaterial. Both endpoint trees and the forward path must be local.
    try:
        git('merge-base', '--is-ancestor', old, new)
        fields = git('diff-tree', '-r', '--no-commit-id', '--no-renames', '--no-abbrev', '--no-ext-diff',
                     '--no-textconv', '--raw', '-z', old, new).split(b'\0')
    except subprocess.CalledProcessError as exc:
        raise s.Refused('ANCESTRY_OR_TREES_UNPROVEN') from exc
    require(fields.pop() == b'' and fields and len(fields) % 2 == 0, 'DIFF_REQUIRED')
    return [(h.decode(), p.decode()) for h, p in zip(fields[::2], fields[1::2])]


def baseline(state):
    require(state and state.get('status') == 'SUCCESS', 'STOP_CHECK_STATUS_AND_RECONCILE')
    require((state['action'] in ('deploy', 'install', 'rollback') and 'phase' not in state)
            or (state['action'] == 'participation-cutover' and state.get('phase') == 'COMPLETE'),
            'CLOSED_OR_UNKNOWN_STAGE')
    old = state['target']
    require(state['binding'] and s.DUTY_TARGET == 163 and len(old['manifest']) == 163 and digest(old['manifest']) == SQL,
            'CURRENT_SQL_NOT_REVIEWED_V163')
    return dict(operation=state['operation'], revision=old['revision'], image=old['image'], sql=SQL,
                binding=digest([state[k] for k in ('binding', 'runtime_hash', 'compose_hash', 'config_binding')]))


def tooling():
    return {f.name: hashlib.sha256(f.read_bytes()).hexdigest() for f in (Path(s.__file__), Path(__file__))}


def proposal(selection, authority):
    """Trusted read-only preflight. None of these facts are dispatch inputs or runner assertions."""
    return plan_for(selection, baseline(authority.snapshot()), authority)


def plan_for(selection, current, authority):
    # Preview only consumes the safe projection. Server confirm always obtains its own baseline.
    require(re.fullmatch('[0-9a-f]{64}', authority.approval_scope), 'APPROVAL_SCOPE_REQUIRED')
    candidate = selection['candidate']
    require(current['revision'] != candidate['revision'], 'NO_FORWARD_RELEASE')
    diff = changes(authority.repo, current['revision'], candidate['revision'])
    require(authority.manifest(candidate['image']) == current['sql'] == SQL, 'STRICT_SQL_REVIEW_REQUIRED')
    require(diff, 'NO_APPLICATION_DIFF')
    for header, path in diff:
        require(re.fullmatch(r':(?:100644 100644 [0-9a-f]+ [0-9a-f]+ M|000000 100644 0+ [0-9a-f]+ A)', header)
                and re.fullmatch(r'(?:miniapp/src/[\w./-]+\.(?:css|ts)|backend/app/src/(?:main|test)/kotlin/[\w./-]+\.kt'
                                 r'|miniapp/(?:e2e|tests)/[\w./-]+\.ts|docs/[\w./-]+\.md)', path),
                'OUTSIDE_APPLICATION_SCOPE_REVIEW_REQUIRED')
    tools = tooling()
    require(tools == authority.qualified, 'OPERATOR_NOT_QUALIFIED')
    plan = dict(release=selection, current=current, diff=digest(diff), tools=tools,
                approval_scope=authority.approval_scope)
    # Paths and Flyway alone cannot establish semantic compatibility with running data.
    review = authority.compatibility(digest(plan))
    require(review == dict(scope=digest(plan), application_data='compatible', config='unchanged',
                           operator='unchanged', transition='ordinary', external_backup='not-required',
                           risks='resolved'), 'COMPATIBILITY_OR_BACKUP_UNPROVEN')
    return plan


def authorize(plan, decision, owner):
    """decision comes only from the independent Environment verifier, never from request JSON."""
    require(number(owner) and type(decision) is dict and number(decision.get('deployment'))
            and digest(decision) == digest(dict(deployment=decision['deployment'], plan=digest(plan),
                repository=s.REPO, workflow=WORKFLOW, ref='refs/heads/main',
                sha=plan['release']['candidate']['revision'],
                run=plan['release']['dispatch'], attempt=1, environment=SITE, required_reviewers=[owner],
                reviewer=owner, bypass_allowed=False, state='approved', active=True)), 'OWNER_APPROVAL_REQUIRED')


class Ordinary(s.Staging):
    """Only add guards to the standard deploy. No second state machine or new journal."""
    def unchanged(self):
        require(tooling() == self.plan['tools'] == self.authority.qualified, 'OPERATOR_NOT_QUALIFIED')
        state = self.state()
        require(baseline(state) == self.plan['current'], 'STALE_BASELINE_CHECK_STATUS')
        require(s.private_json(self.root / 'config.json') == self.config
                and self.config['architecture'] == 'amd64'
                and digest(self.document(state['target'])) == state['compose_hash'], 'CONFIG_OR_TOPOLOGY_DRIFT')
        require(digest(s.private_json(self.compose_file)) == state['compose_hash'], 'COMPOSE_CHANGED')
        return state

    def inspect_image(self, ref, *, pull=True):
        # Even ephemeral Docker inspection requires the live protected job.
        self.unchanged()
        authorize(self.plan, self.authority.decision(self.plan['release']['dispatch']), self.authority.owner)
        return super().inspect_image(ref, pull=pull)

    def candidate(self, record):
        target = super().candidate(record, expected_attempt=self.plan['release']['attempt'])
        require(target['manifest'] == self.state()['target']['manifest'] and digest(target['manifest']) == SQL,
                'IMAGE_SQL_CHANGED_STRICT_PATH')
        require({k: target[k] for k in record} == record, 'INSPECTED_IMAGE_CHANGED')
        self.unchanged()
        return target

    def save(self, state):
        if state['status'] == 'APPLYING':
            # Final guard after pull/inspection, immediately before the existing durable intent.
            dispatch = self.plan['release']['dispatch']
            confirm(dict(dispatch=dispatch, plan=digest(self.plan)), self.authority)
            self.unchanged()
            state['ht70'] = dict(dispatch=dispatch, plan=digest(self.plan))
        super().save(state)

    def live(self, image):
        files = self.cutover_files({name: s.DUTY_SQL[name] for name in CHECKS}, 'DUTY')
        self.verify_cutover_sql(files, CHECKS, 163, 'DUTY')
        # Probe actual HTTPS content/asset responses and polling, not the intended Compose document.
        readiness = self.authority.readiness_present(image['revision'])
        require(type(readiness) is bool, 'READINESS_CONTRACT_UNKNOWN')
        actual = self.authority.probe(image['revision'])
        require(actual == dict(origin=s.STAGING_WEB_ORIGIN, revision=image['revision'], mode='PRODUCT',
                               https='ok', db='ok', miniapp='ok', web='ok', neighbors='unchanged',
                               telegram='polling' if self.config['runtime']['TELEGRAM_BOT_ENABLED'] == 'true' else 'off',
                               readiness='ok' if readiness else 'absent'), 'LIVE_SMOKE_UNPROVEN')

    def ready(self, image):
        super().ready(image)
        self.live(image)  # Failure here is recorded as UNKNOWN by Staging.apply before SUCCESS.

    def ordinary(self, plan, authority):
        self.plan = plan
        self.host_check()
        self.authority = authority
        state = self.unchanged()
        self.observe(state['target'], state['binding'])
        self.ready(state['target'])
        return self.apply('deploy', plan['release']['candidate'])


def confirm(request, authority):
    """The only simulated receiver boundary. Reconstruct from trusted sources, not request values."""
    require(type(request) is dict and set(request) == {'dispatch', 'plan'} and number(request['dispatch'])
            and re.fullmatch('[0-9a-f]{64}', request['plan']), 'INVALID_REQUEST')
    dispatch = request['dispatch']
    context = authority.dispatch(dispatch)
    selection = select(context['main'], context['ci_run'], dispatch, authority.api)
    plan = proposal(selection, authority)
    require(digest(plan) == request['plan'], 'APPROVED_PLAN_CHANGED')
    authorize(plan, authority.decision(dispatch), authority.owner)
    return plan


def execute(request, authority):
    plan = confirm(request, authority)
    with s.shared_lock(wait=0) as lease:
        runtime = Ordinary('/opt/hookah-bot', runner=partial(s.run, lease=lease))
        return runtime.ordinary(plan, authority)


def reconcile(operation, authority):
    # Separate manual operator action. Never exposed in the dispatch contract.
    with s.shared_lock(wait=0) as lease:
        runtime = Ordinary('/opt/hookah-bot', runner=partial(s.run, lease=lease))
        state = runtime.state()
        require(state and state.get('ht70') and state['action'] == 'deploy'
                and state['operation'] == operation and state['status'] in ('APPLYING', 'UNKNOWN')
                and digest(state['target']['manifest']) == SQL, 'EXACT_PENDING_HT70_OPERATION_REQUIRED')
        runtime.authority = authority
        return runtime.apply('reconcile')


def cli():
    # Selection only, in a future read-only prepare job. No shell interpolation of inputs.
    require(os.environ['GITHUB_REPOSITORY'] == s.REPO and os.environ['GITHUB_REF'] == 'refs/heads/main'
            and os.environ['GITHUB_EVENT_NAME'] == 'workflow_dispatch' and os.environ['GITHUB_RUN_ATTEMPT'] == '1'
            and os.environ['GITHUB_WORKFLOW_REF'] == f'{s.REPO}/{WORKFLOW}@refs/heads/main', 'MAIN_DISPATCH_REQUIRED')
    run = os.environ['CI_RUN']
    require(re.fullmatch('[1-9][0-9]{0,19}', run), 'INVALID_RUN')

    def api(path):
        return subprocess.check_output(['gh', 'api', '--hostname', 'github.com', f'repos/{s.REPO}/{path}'])

    selection = select(os.environ['GITHUB_SHA'], int(run), int(os.environ['GITHUB_RUN_ID']), api)
    print(json.dumps(selection, sort_keys=True))


if __name__ == '__main__':
    try:
        cli()
    except (s.Refused, KeyError, ValueError, TypeError, OSError, zipfile.BadZipFile, subprocess.CalledProcessError) as exc:
        sys.exit(str(exc) if isinstance(exc, s.Refused) else 'HT70_SELECTION_INCOMPLETE')
