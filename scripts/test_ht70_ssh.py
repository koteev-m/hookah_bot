"""Offline two-role transport and approval rehearsal. No SSH, GitHub, Telegram or Docker connections."""
import base64
import contextlib
import hashlib
import io
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import Mock, patch

import ht70_candidate as h
import ht70_review as review
import ht70_ssh as ssh
import ht70_trial as trial
import simple_staging as s
import test_ht70_candidate as prior

RUN, SHA, CI = prior.DISPATCH, prior.SHA, prior.RUN
ROOT = Path(__file__).resolve().parents[1]
WORKFLOW = ROOT / review.TRIAL_WORKFLOW


class GitHub:
    """All evidence comes from synthetic, separately mutable GitHub reads."""
    def __init__(self, fixture, *, rehearsal=False):
        self.fixture = fixture
        self.site = review.TRIAL if rehearsal else h.SITE
        self.file = review.TRIAL_WORKFLOW if rehearsal else h.WORKFLOW
        path = WORKFLOW if rehearsal else ROOT / 'deploy/staging/ht70-ordinary.yml.example'
        code = path.read_bytes()
        self.policy = review.Policy(17, 103 if rehearsal else 102, fixture.owner, hashlib.sha256(code).hexdigest())
        self.repository = dict(id=17, full_name=s.REPO)
        self.actor = dict(type='User', id=fixture.owner, login='fixture-owner')
        self.run = dict(id=RUN, actor=self.actor.copy(), run_attempt=1, event='workflow_dispatch', status='in_progress',
                        conclusion=None, path=self.file, head_branch='main', head_sha=SHA,
                        repository=self.repository, head_repository=self.repository.copy(),
                        display_title=f'{self.site} · main CI {CI} · {SHA}')
        self.workflow = dict(type='file', path=self.file, encoding='base64', content=base64.b64encode(code).decode())
        self.ref = dict(object=dict(sha=SHA))
        self.rule = dict(type='required_reviewers', reviewers=[dict(type='User', reviewer=dict(id=fixture.owner))])
        self.environment = dict(name=self.site, id=self.policy.environment, can_admins_bypass=False,
                                protection_rules=[self.rule], deployment_branch_policy=dict(
                                    custom_branch_policies=True, protected_branches=False))
        self.branches = dict(total_count=1, branch_policies=[dict(name='main', type='branch')])
        self.reviews = [dict(user=dict(id=fixture.owner), state='approved',
                             environments=[dict(id=self.policy.environment, name=self.site)])]
        self.url = f'{s.SOURCE}/actions/runs/{RUN}/job/405'
        api = f'https://api.github.com/repos/{s.REPO}'
        self.job = dict(id=405, html_url=self.url, run_id=RUN, run_attempt=1, head_sha=SHA,
                        check_run_url=f'{api}/check-runs/405', status='in_progress', conclusion=None)
        self.jobs = dict(total_count=2, jobs=[dict(status='completed'), self.job])
        app = dict(id=15368, slug='github-actions')
        deployment = dict(id=121, environment=self.site, url=f'{api}/deployments/121')
        self.check = dict(id=405, app=app.copy(), deployment=deployment.copy(), html_url=self.url,
                          head_sha=SHA, status='in_progress', conclusion=None)
        self.bind(fixture.request['plan'])
        self.deployments = [dict(deployment, sha=SHA, creator=self.actor.copy(), performed_via_github_app=app)]
        self.status = dict(state='in_progress', environment=self.site, log_url=self.url,
                           deployment_url=deployment['url'], creator=dict(login='github-actions[bot]', type='Bot'))
        self.paths = []

    def bind(self, fingerprint):
        self.check['name'] = self.job['name'] = f'{self.site} · plan {fingerprint}'

    def api(self, path):
        self.paths.append(path)
        prefix = f'actions/runs/{RUN}'
        routes = {
            prefix: self.run, 'git/ref/heads/main': self.ref, f'contents/{self.file}?ref={SHA}': self.workflow,
            f'environments/{self.site}': self.environment,
            f'environments/{self.site}/deployment-branch-policies?per_page=100': self.branches,
            prefix + '/approvals': self.reviews, prefix + '/attempts/1/jobs?per_page=100': self.jobs,
            f'deployments?sha={SHA}&environment={self.site}&per_page=100': self.deployments,
            'check-runs/405': self.check, 'deployments/121/statuses?per_page=1': [self.status]}
        if path in routes:
            return prior.encoded(routes[path])
        return prior.Rehearsal.api(self.fixture, path)


class Transport(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        prior.Rehearsal.setUpClass()

    def setUp(self):
        self.fx = prior.Rehearsal()
        self.fx.setUp()
        self.addCleanup(self.fx.doCleanups)
        self.host = self.fx.host
        self.gh = GitHub(self.fx)
        self.fx.api = self.gh.api
        self.fx.qualified_adapters = ssh.adapter_hashes()
        self.fx.version = lambda: dict(env='staging', service='backend',
                                       version=self.host.app_env['APP_VERSION'], polling='running')
        plan = ssh.preview(self.fx.selection, ssh.view(self.fx.snapshot(), {}), self.fx, self.gh.policy)
        self.request = dict(dispatch=RUN, plan=h.digest(plan))
        self.gh.bind(self.request['plan'])
        self.files = self.fx.snapshot_files()
        for ctx in (patch.dict(os.environ, {}, clear=True),
                    patch.object(subprocess, 'Popen', side_effect=AssertionError('process forbidden')),
                    patch.object(subprocess, 'run', side_effect=AssertionError('process forbidden')),
                    patch.object(s.socket, 'socket', side_effect=AssertionError('network forbidden'))):
            ctx.start()
            self.addCleanup(ctx.stop)

    def wire(self, raw, role='update'):
        stdin, out = io.BytesIO(raw), io.BytesIO()
        if role == 'read':
            code = ssh.read_entry(stdin, out, snapshot=self.fx.snapshot)
        else:
            code = ssh.update_entry(stdin, out, local=self.fx, policy=self.gh.policy)
        return code, ssh.parse(out.getvalue())

    def update(self):
        return self.wire(ssh.frame(dict(intent='submit', query=self.request)))

    def refused(self):
        self.assertEqual(self.update(), (1, dict(status='CHECK_STATUS')))
        self.assertEqual(self.files, self.fx.snapshot_files())
        self.assertEqual(self.host.calls, [])

    def test_read_projection_and_distinct_wire_roles(self):
        raw = ssh.frame(dict(intent='read', query={}))
        code, result = self.wire(raw, 'read')
        self.assertEqual((code, result), (0, dict(status='SUCCESS', baseline=h.baseline(self.fx.snapshot()))))
        self.assertEqual(set(result['baseline']), {'operation', 'revision', 'sql', 'image', 'binding'})
        self.assertEqual(self.wire(raw)[0], 1)
        self.assertEqual(self.wire(ssh.frame(dict(intent='read', query=self.request)))[0], 1)
        self.assertEqual(self.wire(ssh.frame(dict(intent='submit', query=self.request)), 'read')[0], 1)
        self.assertEqual(self.gh.paths, [])
        self.assertEqual(self.files, self.fx.snapshot_files())
        self.assertEqual(self.host.calls, [])

    def test_framing_and_forced_command(self):
        msg = ssh.frame(dict(intent='submit', query=self.request))
        for raw in (b'', b'{}', msg + msg, b'x' * 1025, b'null\n', b'\xff\n',
                    msg.replace(b'"intent":', b'"intent":"read","intent":'),
                    ssh.frame(dict(intent='submit', query=dict(self.request, approved=True))),
                    ssh.frame(dict(intent='submit', query=dict(self.request, dispatch=True))),
                    ssh.frame(dict(intent='submit', query=dict(self.request, action='reconcile')))):
            self.assertEqual(self.wire(raw), (1, dict(status='CHECK_STATUS')))
        for key in ('SSH_ORIGINAL_COMMAND', 'SSH_TTY'):
            with patch.dict(os.environ, {key: 'unsupported'}):
                self.refused()
                self.assertEqual(self.wire(ssh.frame(dict(intent='read', query={})), 'read')[0], 1)
        self.assertEqual(self.gh.paths, [])

    def test_approval_binds_repository_workflow_ref_run_and_plan(self):
        g = self.gh
        for row, changes in ((g.run, dict(event='pull_request', head_branch='topic', run_attempt=2, status='completed',
                                         path=review.TRIAL_WORKFLOW, display_title='another', id=8)),
                             (g.run['head_repository'], dict(full_name='other/repo', id=4)),
                             (g.ref['object'], dict(sha='c'*40)), (g.workflow, dict(content='YQ==')),
                             (g.job, dict(run_id=100, run_attempt=2, name='HT70 · plan ' + '1'*64,
                                          status='completed', html_url='different', head_sha='d'*40)),
                             (g.status, dict(state='queued', log_url=g.url + '0', environment=review.TRIAL)),
                             (g.status['creator'], dict(type='User', login='other'))):
            for key, value in changes.items():
                with self.subTest(key=key), patch.dict(row, {key: value}):
                    self.refused()

    def test_trial_status_attributed_to_dispatch_user(self):
        # GitHub records the user on the status and the Actions app on the deployment and check.
        g = self.trial_context()
        g.status['creator'] = g.actor.copy()
        plan, fingerprint = trial.trial('prepare', g.api)
        g.bind(fingerprint)
        os.environ['PREVIEW_PLAN'] = fingerprint
        self.assertEqual(trial.trial('verify', g.api), (plan, fingerprint))
        self.assertIn('check-runs/405', g.paths)
        self.assertEqual(self.host.calls, [])

    def test_deployment_status_requires_matching_actor_and_independent_owner_review(self):
        g = self.gh
        actor = dict(g.actor, id=376, login='dispatcher')
        self.assertNotEqual(actor['id'], g.policy.owner)
        g.run['actor'] = actor.copy()
        g.deployments[0]['creator'] = actor.copy()
        g.status['creator'] = actor.copy()
        for row in (g.run['actor'], g.deployments[0]['creator'], g.status['creator']):
            for changes in (dict(id=g.policy.owner), dict(type='Bot'), dict(id=True)):
                with self.subTest(changes=changes), patch.dict(row, changes):
                    self.refused()
        with patch.dict(g.reviews[0]['user'], id=actor['id']):
            self.refused()
        self.assertEqual(self.update()[0], 0)

    def test_check_run_binds_only_the_approved_job_and_active_actions_deployment(self):
        g = self.gh
        row = g.deployments[0]
        for creator in (g.status['creator'], g.actor):
            with patch.dict(g.status, creator=creator):
                for target, changes in (
                        (g.job, dict(check_run_url=g.job['check_run_url'] + '0')),
                        (g.check, dict(id=406, html_url=g.url + '0', name='another plan', head_sha='a' * 40,
                                       status='completed', conclusion='failure', deployment=None, app=None)),
                        (g.check['app'], dict(id=123, slug='different')),
                        (g.check['deployment'], dict(id=122, environment=review.TRIAL, url=row['url'] + '0')),
                        (row['performed_via_github_app'], dict(id=123, slug='different')),
                        (row, dict(performed_via_github_app=None)),
                        (g.status, dict(deployment_url=row['url'] + '0', log_url=g.url.split('/job/')[0]))):
                    for key, value in changes.items():
                        with self.subTest(key=key, value=value), patch.dict(target, {key: value}):
                            self.refused()

    def test_missing_ambiguous_or_bypassed_evidence(self):
        g = self.gh
        for row, changes in ((g.environment, dict(name='else', id=1000, can_admins_bypass=True, protection_rules=[])),
                             (g.rule, dict(reviewers=g.rule['reviewers'] * 2)),
                             (g.branches['branch_policies'][0], dict(name='*', type='tag')),
                             (g.reviews[0], dict(state='rejected', user=dict(id=95), environments=[])),
                             (g.jobs, dict(total_count=12))):
            for key, value in changes.items():
                with self.subTest(key=key), patch.dict(row, {key: value}):
                    self.refused()
        for key in ('reviews', 'deployments'):
            for value in ([], getattr(g, key)*2):
                with patch.object(g, key, value):
                    self.refused()
        del g.environment['can_admins_bypass']
        self.refused()

    def test_same_revision_different_ci_between_read_and_approval(self):
        def changed(path):
            if path == f'actions/runs/{RUN}' and path in self.gh.paths:
                self.gh.run['display_title'] = f'HT70 · main CI {CI+1} · {SHA}'
            return self.gh.api(path)
        self.fx.api = changed
        self.refused()
        self.assertEqual(self.gh.paths.count(f'actions/runs/{RUN}'), 2)

    def test_unknown_or_stale_polling_refuses_before_switch(self):
        for poll in (None, 'degraded', 'disabled', 'unknown'):
            with patch.object(self.fx, 'version', return_value=dict(
                    polling=poll, service='backend', env='staging', version=prior.OLD['revision'])):
                self.refused()
        with patch.object(self.fx, 'version', return_value=dict(
                polling='running', service='backend', env='staging', version=SHA)):
            self.refused()

    def test_adapter_drift_or_strict_transition_preserves_state(self):
        with patch.dict(self.fx.qualified_adapters, {'ht70_ssh.py': '0'*64}):
            self.refused()
        for key, value in dict(external_backup='required', transition='strict', application_data='unknown').items():
            with patch.dict(self.fx.review, {key: value}):
                self.refused()

    def test_deployment_identity_must_not_change_after_approval(self):
        def change(path):
            if path == 'check-runs/405' and path in self.gh.paths:
                url = f'https://api.github.com/repos/{s.REPO}/deployments/122'
                self.gh.deployments[0].update(id=122, url=url)
                self.gh.check['deployment'].update(id=122, url=url)
                self.gh.status['deployment_url'] = url
            if path == 'deployments/122/statuses?per_page=1':
                self.gh.paths.append(path)
                return prior.encoded([self.gh.status])
            return self.gh.api(path)
        self.fx.api = change
        self.refused()
        self.assertEqual(self.gh.deployments[0]['id'], 122)
        self.assertIn('deployments/122/statuses?per_page=1', self.gh.paths)

    def test_withdrawal_after_inspection_no_intent(self):
        def revoke(path):
            if self.host.calls:
                self.gh.reviews[0]['state'] = 'rejected'
            return self.gh.api(path)
        self.fx.api = revoke
        self.assertEqual(self.update()[0], 1)
        self.assertEqual(self.files, self.fx.snapshot_files())
        self.assertEqual([a[1] for a in self.host.calls], ['pull', 'image', 'create', 'cp', 'rm'])

    def test_postcheck_failure_holds_unknown_no_second_up(self):
        before = self.fx.version
        self.fx.version = lambda: dict(before(), polling='degraded' if self.host.app == prior.NEW['id'] else 'running')
        self.assertEqual(self.update()[0], 1)
        self.assertEqual(self.update()[0], 1)
        receipt = self.wire(ssh.frame(dict(intent='read', query=self.request)), 'read')[1]
        self.assertEqual(receipt, dict(status='UNKNOWN', operation=self.host.state()['operation']))
        self.assertEqual([a[-1] for a in self.host.calls if a[0] == 'up'], ['backend'])

    def profile(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        root = Path(folder.name).resolve()
        pin, read, submit = (root / n for n in ('pin', 'read', 'submit'))
        pin.write_bytes(b'fixture ssh-ed25519 RklYVFVSRQ==\n')
        read.write_bytes(b'fixture-read-only')
        submit.write_bytes(b'fixture-submit-only')
        for f in (read, submit, pin):
            f.chmod(0o600)
        return ssh.Profile('192.0.2.1', 'fixture', pin, hashlib.sha256(pin.read_bytes()).hexdigest(), read, submit)

    def test_real_controller_over_memory_transport_lost_reply(self):
        profile = self.profile()
        roles = []

        def transport(args, **kw):
            role = args[-1].split('@')[0]
            roles.append(role)
            self.assertIn('ProxyCommand=none', args)
            self.assertIn('StrictHostKeyChecking=yes', args)
            self.assertIn('ConnectionAttempts=1', args)
            self.assertIn('IdentityAgent=none', args)
            self.assertIn('ClearAllForwardings=yes', args)
            self.assertNotIn('shell', kw)
            identity = profile.read_identity if role == 'ht70-read' else profile.update_identity
            self.assertEqual(args[args.index('-i') + 1], str(identity))
            process = Mock()
            buffer = io.BytesIO()
            process.stdin.write.side_effect = buffer.write
            process.stdout = io.BytesIO()
            process.poll.return_value = 0

            def respond():
                code, body = self.wire(buffer.getvalue(), 'read' if role == 'ht70-read' else 'update')
                process.wait.return_value = code
                if role == 'ht70-update':
                    self.assertEqual(code, 0)
                    raise subprocess.TimeoutExpired('fixture', 1)
                process.stdout.write(ssh.frame(body))
                process.stdout.seek(0)
            process.stdin.close.side_effect = respond
            return contextlib.nullcontext(process)

        with patch.object(subprocess, 'Popen', side_effect=transport):
            self.assertEqual(ssh.read(profile)['baseline']['revision'], prior.OLD['revision'])
            with self.assertRaisesRegex(s.Refused, 'CHECK_STATUS_DO_NOT_RETRY'):
                ssh.submit_once(profile, self.request)
            receipt = ssh.read(profile, self.request)
        self.assertEqual(roles, ['ht70-read', 'ht70-update', 'ht70-read'])
        self.assertEqual(receipt, dict(status='SUCCESS', operation=self.host.state()['operation']))
        self.assertEqual(self.host.app, prior.NEW['id'])
        self.assertEqual(self.update()[0], 1)
        self.assertEqual([a[-1] for a in self.host.calls if a[0] == 'up'], ['backend'])

    def test_network_failure_single_attempt_no_fallback_or_pin_replacement(self):
        profile = self.profile()
        with patch.object(subprocess, 'Popen', side_effect=OSError('fixture')) as process:
            with self.assertRaisesRegex(s.Refused, 'CHECK_STATUS_DO_NOT_RETRY'):
                ssh.submit_once(profile, self.request)
            process.assert_called_once()
            profile.known_hosts.write_bytes(b'changed')
            with self.assertRaisesRegex(s.Refused, 'PIN_NOT_VERIFIED'):
                ssh.read(profile)
            process.assert_called_once()
        self.assertEqual(profile.known_hosts.read_bytes(), b'changed')

    def trial_context(self):
        g = GitHub(self.fx, rehearsal=True)
        os.environ.update(GITHUB_EVENT_NAME='workflow_dispatch', GITHUB_REPOSITORY=s.REPO,
                          GITHUB_REF='refs/heads/main', GITHUB_RUN_ATTEMPT='1', GITHUB_SHA=SHA,
                          GITHUB_WORKFLOW_SHA=SHA, GITHUB_WORKFLOW_REF=f'{s.REPO}/{review.TRIAL_WORKFLOW}@refs/heads/main',
                          GITHUB_REPOSITORY_ID='17', TRIAL_OWNER_ID=str(g.policy.owner),
                          TRIAL_ENVIRONMENT_ID=str(g.policy.environment), GITHUB_RUN_ID=str(RUN), CI_RUN=str(CI))
        return g

    def test_trial_and_approval_cannot_submit(self):
        g = self.trial_context()
        with patch.object(h, 'execute', side_effect=AssertionError('mutation')):
            plan, fingerprint = trial.trial('prepare', g.api)
            self.assertNotEqual(fingerprint, self.request['plan'])
            self.assertEqual(plan['release']['environment'], 'HT70-trial')
            g.bind(fingerprint)
            os.environ['PREVIEW_PLAN'] = fingerprint
            self.assertEqual(trial.trial('verify', g.api), (plan, fingerprint))
        self.fx.api = g.api
        self.request['plan'] = fingerprint
        self.refused()

    def test_trial_rejects_changed_inputs_and_untrusted_launch(self):
        g = self.trial_context()
        for key, value in dict(GITHUB_REF='refs/tags/main', GITHUB_EVENT_NAME='pull_request', GITHUB_RUN_ATTEMPT='2',
                               GITHUB_WORKFLOW_SHA='d'*40, GITHUB_REPOSITORY='other/repo', CI_RUN='01').items():
            with patch.dict(os.environ, {key: value}), self.assertRaises(s.Refused):
                trial.trial('prepare', g.api)
        os.environ['PREVIEW_PLAN'] = 'a'*64
        with self.assertRaisesRegex(s.Refused, 'TRIAL_PLAN_CHANGED'):
            trial.trial('verify', g.api)
        self.assertEqual(self.host.calls, [])

    def test_trial_cli_produces_only_summary_and_fixed_plan(self):
        g = self.trial_context()
        with tempfile.TemporaryDirectory() as folder:
            out, summary = Path(folder) / 'output', Path(folder) / 'summary'
            os.environ.update(GITHUB_OUTPUT=str(out), GITHUB_STEP_SUMMARY=str(summary), RUNNER_TEMP=folder)
            with patch.object(trial, 'api', side_effect=g.api), patch.object(sys, 'argv', ['trial', 'prepare']):
                trial.main()
            fingerprint = out.read_text().strip().split('=')[1]
            self.assertEqual(h.digest(json.loads((Path(folder)/'ht70-trial.json').read_bytes())), fingerprint)
            os.environ['PREVIEW_PLAN'] = fingerprint
            g.bind(fingerprint)
            with patch.object(trial, 'api', side_effect=g.api), patch.object(sys, 'argv', ['trial', 'verify']):
                trial.main()
            self.assertIn('привязка', summary.read_text())
            self.assertIn(fingerprint, summary.read_text())
            self.assertEqual(self.fx.snapshot_files(), self.files)


    def test_qualified_policy_and_adapter_replacements_invalidate_prior_plan(self):
        old = self.gh.policy
        replacement = review.Policy(old.repository, old.environment + 1, old.owner, old.workflow_hash)
        self.gh.environment['id'] = replacement.environment
        self.gh.reviews[0]['environments'][0]['id'] = replacement.environment
        with patch.object(self.gh, 'policy', replacement):
            self.refused()
        self.gh.environment['id'] = self.gh.reviews[0]['environments'][0]['id'] = old.environment
        for key in ssh.adapter_hashes():
            other = dict(ssh.adapter_hashes(), **{key: 'd'*64})
            with patch.object(ssh, 'adapter_hashes', return_value=other), patch.object(self.fx, 'qualified_adapters', other):
                self.refused()

    def test_polling_disagreement_is_not_success(self):
        with patch.object(self.fx, 'probe', return_value=dict(self.fx.probe(prior.OLD['revision']), telegram='degraded')):
            self.refused()

    def test_pipe_deadline_and_size_limit(self):
        reader, writer = os.pipe()
        with os.fdopen(reader, 'rb') as src, os.fdopen(writer, 'wb', buffering=0) as sink:
            sink.write(b'{')
            with self.assertRaisesRegex(s.Refused, 'FRAME_TIMEOUT'):
                ssh._bounded(src, time.monotonic() + .03)
            sink.write(b'x' * (ssh.LIMIT + 1))
            with self.assertRaisesRegex(s.Refused, 'FRAME_TOO_LARGE'):
                ssh._bounded(src, time.monotonic() + 1)

    def test_broken_reader_kills_and_reaps_client_without_resend(self):
        profile = self.profile()
        child = Mock()
        child.poll.return_value = None
        child.stdout = io.BytesIO()
        with patch.object(subprocess, 'Popen', return_value=contextlib.nullcontext(child)) as start, \
                patch.object(ssh, '_bounded', side_effect=s.Refused('FRAME_TIMEOUT')):
            with self.assertRaisesRegex(s.Refused, 'CHECK_STATUS_DO_NOT_RETRY'):
                ssh.submit_once(profile, self.request)
        start.assert_called_once()
        child.kill.assert_called_once()
        child.wait.assert_called_once()


    def test_trial_workflow_has_no_ssh_or_write_permissions(self):
        source = WORKFLOW.read_text()
        self.assertIn("  workflow_dispatch:", source)
        self.assertEqual(source.count("github.ref == 'refs/heads/main'"), 2)
        self.assertEqual(source.count("github.run_attempt == '1'"), 2)
        self.assertEqual(source.count('persist-credentials: false'), 2)
        prepare, verify = source.split('\n  verify:\n')
        self.assertNotIn('checks:', prepare)
        self.assertEqual(verify.count('      checks: read\n'), 1)
        self.assertEqual([l.strip() for l in source.splitlines() if l.strip().startswith('environment:')],
                         ['environment: HT70-trial'])
        run_steps = re.compile(r'^[ \t]*(?:-[ \t]+)?run[ \t]*:[ \t]*(.*)$', re.MULTILINE)
        self.assertEqual(run_steps.findall(source),
                         ['python3 -B scripts/ht70_trial.py ' + action for action in ('prepare', 'verify')])
        self.assertEqual(run_steps.findall('      - run: extra-step'), ['extra-step'])
        self.assertNotRegex(source, r'(?i)self-hosted|secrets(?:[.]|\[)|ssh|: write|id-token|pull_request|push:|workflow_call')

    def test_offline_approved_receipt_and_replay(self):
        code, receipt = self.update()
        self.assertEqual((code, receipt), (0, dict(status='SUCCESS', operation=self.host.state()['operation'])))
        self.assertEqual(self.host.state()['ht70'], self.request)
        self.assertEqual(self.update()[0], 1)
        self.assertEqual([a[-1] for a in self.host.calls if a[0] == 'up'], ['backend'])
