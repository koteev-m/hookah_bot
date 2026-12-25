"""GitHub-only rehearsal. No server state, credentials, SSH adapter or deployment call."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys

import ht70_candidate as h
from ht70_review import Policy, Review, TRIAL, TRIAL_WORKFLOW, HEX
from simple_staging import REPO, Refused, digest, require


def api(path):
    return subprocess.check_output(['gh', 'api', '--hostname', 'github.com',
                                    '-H', 'X-GitHub-Api-Version: 2026-03-10',
                                    f'repos/{REPO}/{path}'], stderr=subprocess.DEVNULL, timeout=30)


def integer(name):
    value = os.environ[name]
    require(re.fullmatch('[1-9][0-9]{0,19}', value), 'EXPECTED_POSITIVE_ID')
    return int(value)


def trial(action, read):
    env = os.environ
    require(action in ('prepare', 'verify') and env['GITHUB_EVENT_NAME'] == 'workflow_dispatch'
            and env['GITHUB_REPOSITORY'] == REPO and env['GITHUB_REF'] == 'refs/heads/main'
            and env['GITHUB_RUN_ATTEMPT'] == '1' and env['GITHUB_SHA'] == env['GITHUB_WORKFLOW_SHA']
            and env['GITHUB_WORKFLOW_REF'] == f'{REPO}/{TRIAL_WORKFLOW}@refs/heads/main', 'TRIAL_MAIN_ONLY')
    run = integer('GITHUB_RUN_ID')
    policy = Policy(integer('GITHUB_REPOSITORY_ID'), integer('TRIAL_ENVIRONMENT_ID'), integer('TRIAL_OWNER_ID'),
                    hashlib.sha256((Path(__file__).resolve().parents[1] / TRIAL_WORKFLOW).read_bytes()).hexdigest())
    gate = Review(read, policy, trial=True)
    context = gate.dispatch(run)
    require(context == dict(main=env['GITHUB_SHA'], ci_run=integer('CI_RUN')), 'DISPATCH_CHANGED')
    if action == 'prepare':
        gate.environment()  # Stop before referencing a missing environment.
    selection = h.select(context['main'], context['ci_run'], run, read)
    # A different namespace and different structure from any executable HT70 plan.
    release = dict(selection, environment=TRIAL, workflow=TRIAL_WORKFLOW)
    plan = dict(purpose='approval-rehearsal-only', release=release, policy=vars(policy))
    fingerprint = digest(plan)
    if action == 'verify':
        require(re.fullmatch(HEX, env['PREVIEW_PLAN']) and env['PREVIEW_PLAN'] == fingerprint,
                'TRIAL_PLAN_CHANGED')
        gate.decision(run, fingerprint, context)
    return plan, fingerprint


def main():
    try:
        action, = sys.argv[1:]
        plan, fingerprint = trial(action, api)
        release = plan['release']
        target = release['candidate']
        if action == 'prepare':
            with open(os.environ['GITHUB_OUTPUT'], 'a') as output:
                print('plan=' + fingerprint, file=output)
            path = Path(os.environ['RUNNER_TEMP']) / 'ht70-trial.json'
            with path.open('x') as archive:
                json.dump(plan, archive, sort_keys=True)
        with open(os.environ['GITHUB_STEP_SUMMARY'], 'a') as summary:
            print('## HT70-trial · проверка согласования без обновления сервера', file=summary)
            print('До HT70 команды не отправляются. Это решение нельзя использовать для выпуска.\n', file=summary)
            print(f"Main CI {target['ci_run']}, попытка {release['attempt']}  ", file=summary)
            print(f"Ревизия `{target['revision']}`  \nОбраз `{target['image']}`  ", file=summary)
            print(f"Артефакт {release['artifact_id']} · `{release['archive']}`  ", file=summary)
            print(f"План `{fingerprint}`", file=summary)
            if action == 'verify':
                print('\nРешение владельца и привязка к тестовой задаче подтверждены.', file=summary)
    except Refused as exc:
        sys.exit('STOP ' + str(exc))
    except Exception:
        sys.exit('STOP TRIAL_EVIDENCE_INCOMPLETE')


if __name__ == '__main__':
    main()
