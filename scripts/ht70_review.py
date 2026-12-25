"""Read-only normalization of GitHub evidence, shared by the trial and the installed gate."""
import base64
from dataclasses import dataclass
import hashlib
import re

import ht70_candidate as h
from simple_staging import REPO, SOURCE, require

TRIAL = 'HT70-trial'
TRIAL_WORKFLOW = '.github/workflows/ht70-trial.yml'
HEX = r'[a-f0-9]{64}'
API = f'https://api.github.com/repos/{REPO}'


def actions_app(app):
    return isinstance(app, dict) and app.get('slug') == 'github-actions' and identifier(app.get('id')) == 15368


def status_creator(creator, deployment, actor):
    if creator['type'] == 'Bot':
        return creator['login'] == 'github-actions[bot]'
    # GitHub can attribute an Actions status to the dispatching user. Approval is checked separately.
    return (creator['type'] == deployment['creator']['type'] == actor['type'] == 'User'
            and identifier(creator['id']) == identifier(deployment['creator']['id']) == identifier(actor['id']))


def identifier(value):
    require(h.number(value), 'GITHUB_ID_REQUIRED')
    return value


@dataclass(frozen=True)
class Policy:
    repository: int
    environment: int
    owner: int
    workflow_hash: str

    def __post_init__(self):
        for value in (self.repository, self.environment, self.owner):
            identifier(value)
        require(re.fullmatch(HEX, self.workflow_hash), 'WORKFLOW_PIN_REQUIRED')


class Review:
    """Policy and read transport are local dependencies. Never construct them from the request."""
    def __init__(self, api, policy, *, trial=False):
        self.api, self.policy = api, policy
        self.site = TRIAL if trial else h.SITE
        self.workflow = TRIAL_WORKFLOW if trial else h.WORKFLOW

    def get(self, path):
        raw = self.api(path)
        require(0 < len(raw) <= 4 * 1024**2, 'GITHUB_RESPONSE_SIZE')
        return h.decode(raw)

    def dispatch(self, run):
        return self._dispatch(run)[0]

    def _dispatch(self, run):
        data = self.get(f'actions/runs/{identifier(run)}')
        sha = self.get('git/ref/heads/main')['object']['sha']
        require(re.fullmatch('[0-9a-f]{40}', sha)
                and identifier(data['id']) == run and identifier(data['run_attempt']) == 1
                and data['event'] == 'workflow_dispatch' and data['status'] == 'in_progress'
                and data['conclusion'] is None and data['path'] == self.workflow
                and data['head_branch'] == 'main' and data['head_sha'] == sha
                and all(identifier(data[k]['id']) == self.policy.repository and data[k]['full_name'] == REPO
                        for k in ('repository', 'head_repository')), 'UNTRUSTED_DISPATCH')
        match = re.fullmatch(self.site + r' · main CI ([1-9][0-9]{0,19}) · ' + sha, data['display_title'])
        require(match, 'UNBOUND_MAIN_CI')
        source = self.get(f'contents/{self.workflow}?ref={sha}')
        require(source['type'] == 'file' and source['path'] == self.workflow and source['encoding'] == 'base64'
                and hashlib.sha256(base64.b64decode(source['content'].replace('\n', ''), validate=True)
                                   ).hexdigest() == self.policy.workflow_hash, 'WORKFLOW_PIN_CHANGED')
        return dict(main=sha, ci_run=int(match[1])), data['actor']

    def environment(self):
        path = 'environments/' + self.site
        env = self.get(path)
        require(identifier(env['id']) == self.policy.environment and env['name'] == self.site
                and env.get('can_admins_bypass') is False, 'ENVIRONMENT_OR_BYPASS_UNPROVEN')
        rules = [r for r in env['protection_rules'] if r['type'] == 'required_reviewers']
        require(len(rules) == 1 and len(rules[0]['reviewers']) == 1, 'SOLE_OWNER_REQUIRED')
        reviewer = rules[0]['reviewers'][0]
        require(reviewer['type'] == 'User' and identifier(reviewer['reviewer']['id']) == self.policy.owner,
                'SOLE_OWNER_REQUIRED')
        branches = self.get(path + '/deployment-branch-policies?per_page=100')
        require(env['deployment_branch_policy']['custom_branch_policies'] is True
                and env['deployment_branch_policy']['protected_branches'] is False
                and branches['total_count'] == len(branches['branch_policies']) == 1
                and branches['branch_policies'][0]['name'] == 'main'
                and branches['branch_policies'][0].get('type') == 'branch', 'MAIN_ONLY_POLICY_UNPROVEN')

    def decision(self, run, fingerprint, expected):
        require(re.fullmatch(HEX, fingerprint), 'INVALID_PLAN')
        context, actor = self._dispatch(run)
        require(context == expected, 'DISPATCH_CHANGED')
        sha = context['main']
        self.environment()
        root = f'actions/runs/{run}'
        review = self.get(root + '/approvals')
        require(isinstance(review, list) and len(review) == 1 and review[0]['state'] == 'approved'
                and identifier(review[0]['user']['id']) == self.policy.owner
                and len(review[0]['environments']) == 1
                and identifier(review[0]['environments'][0]['id']) == self.policy.environment
                and review[0]['environments'][0]['name'] == self.site, 'OWNER_REVIEW_UNPROVEN')

        jobs = self.get(root + '/attempts/1/jobs?per_page=100')
        active = [j for j in jobs['jobs'] if j['status'] == 'in_progress']
        require(len(jobs['jobs']) == jobs['total_count'] <= 100 and len(active) == 1,
                'AMBIGUOUS_RELEASE_JOB')
        job = active[0]
        job_url = f"{SOURCE}/actions/runs/{run}/job/{identifier(job['id'])}"
        require(job['name'] == f'{self.site} · plan {fingerprint}' and job['html_url'] == job_url
                and identifier(job['run_id']) == run and identifier(job['run_attempt']) == 1
                and job['head_sha'] == sha and job['conclusion'] is None, 'PLAN_JOB_MISMATCH')
        # The job's Actions check links to the deployment directly. Never follow response URLs.
        check_path = f"check-runs/{job['id']}"
        require(job['check_run_url'] == f'{API}/{check_path}', 'CHECK_RUN_URL_MISMATCH')
        check = self.get(check_path)
        linked = check.get('deployment')
        require(identifier(check['id']) == job['id'] and check['head_sha'] == sha
                and check['name'] == job['name'] and check['html_url'] == job_url
                and check['status'] == 'in_progress' and check['conclusion'] is None
                and actions_app(check['app']) and isinstance(linked, dict)
                and linked['environment'] == self.site, 'JOB_CHECK_UNPROVEN')
        linked_id = identifier(linked['id'])
        deployment_url = f'{API}/deployments/{linked_id}'
        deployments = self.get(f'deployments?sha={sha}&environment={self.site}&per_page=100')
        require(isinstance(deployments, list) and 0 < len(deployments) < 100, 'DEPLOYMENTS_UNPROVEN')
        active_ids = []
        for row in deployments:
            require(row['sha'] == sha and row['environment'] == self.site, 'WRONG_DEPLOYMENT')
            dep = identifier(row['id'])
            states = self.get(f'deployments/{dep}/statuses?per_page=1')
            require(isinstance(states, list) and len(states) == 1, 'DEPLOYMENT_STATUS_UNPROVEN')
            status = states[0]
            if status['state'] in ('success', 'failure', 'error', 'inactive'):
                continue
            require(dep == linked_id and actions_app(row.get('performed_via_github_app'))
                    and linked['url'] == row['url'] == status['deployment_url'] == deployment_url
                    and status['state'] == 'in_progress' and status['environment'] == self.site
                    and status['log_url'] == job_url and status_creator(status['creator'], row, actor),
                    'DEPLOYMENT_JOB_UNPROVEN')
            active_ids.append(dep)
        require(len(active_ids) == 1, 'AMBIGUOUS_ACTIVE_DEPLOYMENT')
        return dict(deployment=active_ids[0], plan=fingerprint, repository=REPO, workflow=self.workflow,
                    ref='refs/heads/main', sha=sha, run=run, attempt=1, environment=self.site,
                    required_reviewers=[self.policy.owner], reviewer=self.policy.owner,
                    bypass_allowed=False, state='approved', active=True)
