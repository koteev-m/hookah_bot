"""Two forced-command interfaces. Never parse a requested shell command or accept a remote role."""
from dataclasses import dataclass
import hashlib
import io
import ipaddress
import json
from pathlib import Path
import os
import re
import selectors
import stat
import subprocess
import time

import ht70_candidate as h
import ht70_review as review
import simple_staging as s
from simple_staging import require

STATE = Path('/opt/hookah-bot/result.json')
LIMIT = 1024


def sha(value):
    return type(value) is str and re.fullmatch(review.HEX, value)


def operation(value):
    return type(value) is str and re.fullmatch('[0-9a-f]{32}', value)


def request(data):
    require(type(data) is dict and set(data) == {'dispatch', 'plan'}
            and h.number(data['dispatch']) and sha(data['plan']), 'INVALID_REQUEST')
    return data


def frame(data):
    body = json.dumps(data, sort_keys=True, separators=(',', ':')).encode() + b'\n'
    require(len(body) <= LIMIT, 'FRAME_TOO_LARGE')
    return body


def parse(raw):
    require(0 < len(raw) <= LIMIT and raw.endswith(b'\n') and raw.count(b'\n') == 1, 'INVALID_FRAME')
    return h.decode(raw)


def view(state, query):
    """Only a public projection. An unfinished operation cannot become a new baseline."""
    if query == {}:
        return dict(status='SUCCESS', baseline=h.baseline(state))
    request(query)
    require(state and state.get('ht70') == query and state['action'] == 'deploy', 'RESULT_NOT_CURRENT')
    return dict(status=state['status'], operation=state['operation'])


def checked(result, query, *, submit=False):
    require(type(result) is dict, 'BAD_RESPONSE')
    if query == {}:
        require(set(result) == {'status', 'baseline'} and result['status'] == 'SUCCESS', 'NO_OPEN_BASELINE')
        row = result['baseline']
        require(set(row) == {'operation', 'revision', 'image', 'sql', 'binding'}
                and operation(row['operation']) and re.fullmatch('[0-9a-f]{40}', row['revision'])
                and re.fullmatch(s.IMAGE_RE, row['image']) and row['sql'] == h.SQL and sha(row['binding']),
                'INVALID_BASELINE')
    else:
        require(set(result) == {'status', 'operation'} and operation(result['operation'])
                and result['status'] in (('SUCCESS',) if submit else ('APPLYING', 'UNKNOWN', 'SUCCESS')),
                'CHECK_STATUS')
    return result


def adapter_hashes():
    return {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in (Path(__file__), Path(review.__file__))}


class _Inputs:
    def __init__(self, local, policy):
        self.local, self.policy = local, policy
        self.repo = local.repo
        self.manifest, self.compatibility = local.manifest, local.compatibility
        self.qualified = local.qualified
        self.approval_scope = self.scope()

    def scope(self):
        adapters = adapter_hashes()
        require(adapters == self.local.qualified_adapters, 'ADAPTER_NOT_QUALIFIED')
        return s.digest(dict(adapters=adapters, policy=vars(self.policy)))


def preview(selection, projection, local, policy):
    require(selection['environment'] == h.SITE and selection['workflow'] == h.WORKFLOW,
            'ORDINARY_WORKFLOW_REQUIRED')
    return h.plan_for(selection, checked(projection, {})['baseline'], _Inputs(local, policy))


class _Admission(_Inputs):
    """Only the installed, trusted host supplies local facts. No evidence from SSH stdin."""
    def __init__(self, local, policy, query):
        super().__init__(local, policy)
        self.gate = review.Review(local.api, policy)
        self.owner, self.query = policy.owner, query
        self.context = self.deployment = None
        self.api, self.snapshot = local.api, local.snapshot
        self.readiness_present = local.readiness_present

    def dispatch(self, run):
        require(run == self.query['dispatch'] and self.scope() == self.approval_scope, 'ADAPTER_CHANGED')
        current = self.gate.dispatch(run)
        require(self.context is None or self.context == current, 'DISPATCH_CHANGED')
        self.context = current
        return current

    def decision(self, run):
        require(run == self.query['dispatch'] and self.scope() == self.approval_scope, 'ADAPTER_CHANGED')
        decision = self.gate.decision(run, self.query['plan'], self.context)
        require(self.deployment in (None, decision['deployment']), 'DEPLOYMENT_CHANGED')
        self.deployment = decision['deployment']
        return decision

    def probe(self, revision):
        facts = self.local.probe(revision)
        # HT1 integration contract: use the existing worker, never start a second getUpdates.
        version = self.local.version()
        require(version.get('env') == 'staging' and version.get('service') == 'backend'
                and version.get('version') == revision and version.get('polling') in ('running', 'disabled'),
                'POLLING_NOT_CONFIRMED')
        telegram = 'polling' if version['polling'] == 'running' else 'off'
        require('telegram' not in facts or facts['telegram'] == telegram, 'CONFLICTING_POLLING_FACTS')
        return dict(facts, telegram=telegram)


def _bounded(stream, deadline):
    if isinstance(stream, io.BytesIO):
        return stream.read(LIMIT + 1)
    result = bytearray()
    with selectors.DefaultSelector() as selector:
        selector.register(stream, selectors.EVENT_READ)
        while len(result) <= LIMIT:
            left = deadline - time.monotonic()
            require(left > 0 and selector.select(left), 'FRAME_TIMEOUT')
            chunk = os.read(stream.fileno(), LIMIT + 1 - len(result))
            if not chunk:
                return bytes(result)
            result.extend(chunk)
    raise s.Refused('FRAME_TOO_LARGE')


def _receive(stream, role):
    require('SSH_ORIGINAL_COMMAND' not in os.environ and 'SSH_TTY' not in os.environ, 'COMMAND_REFUSED')
    message = parse(_bounded(stream, time.monotonic() + 15))
    require(type(message) is dict and set(message) == {'intent', 'query'} and message['intent'] == role,
            'WRONG_ROLE')
    return message['query']


def _snapshot():
    return s.private_json(STATE)


def read_entry(stream, output, *, snapshot=_snapshot):
    """Forced read identity. Only pass the installed private result reader to this entry."""
    try:
        query = _receive(stream, 'read')
        if query != {}:
            request(query)
        result = checked(view(snapshot(), query), query)
    except Exception:
        output.write(frame(dict(status='READ_REFUSED')))
        return 1
    output.write(frame(result))
    return 0


def update_entry(stream, output, *, local, policy):
    """Separate forced update identity. Local wiring is outside the trial and the workflow."""
    try:
        query = request(_receive(stream, 'submit'))
        result = h.execute(query, _Admission(local, policy, query))
        receipt = checked(view(local.snapshot(), query), query, submit=True)
        require(receipt == dict(status=result['status'], operation=result['operation']), 'CHECK_STATUS')
    except Exception:
        # An exception might follow a durable intent. Never invite a resend or leak diagnostics.
        output.write(frame(dict(status='CHECK_STATUS')))
        return 1
    output.write(frame(receipt))
    return 0


@dataclass(frozen=True)
class Profile:
    """Installed client configuration, never workflow_dispatch inputs."""
    address: str
    alias: str
    known_hosts: Path
    pin_file_sha256: str
    read_identity: Path
    update_identity: Path

    def arguments(self, *, submit):
        user = 'ht70-update' if submit else 'ht70-read'
        identity = self.update_identity if submit else self.read_identity
        require(str(ipaddress.IPv4Address(self.address)) == self.address and
                re.fullmatch('[a-z0-9][a-z0-9.-]+', self.alias), 'UNTRUSTED_ENDPOINT')
        require(self.read_identity != self.update_identity, 'SEPARATE_IDENTITIES_REQUIRED')
        for path in (identity, self.known_hosts):
            info = path.lstat()
            require(path.is_absolute() and path.resolve() == path and re.fullmatch(r'/[a-zA-Z0-9_./-]+', str(path))
                    and stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_uid == os.geteuid()
                    and not info.st_mode & 0o077, 'UNSAFE_SSH_FILE')
        pins = self.known_hosts.read_bytes()
        require(hashlib.sha256(pins).hexdigest() == self.pin_file_sha256
                and re.fullmatch(re.escape(self.alias.encode()) + rb' ssh-ed25519 [A-Za-z0-9+/]+=*\n?', pins),
                'PIN_NOT_VERIFIED')
        options = [f'HostKeyAlias={self.alias}', 'HostKeyAlgorithms=ssh-ed25519', 'StrictHostKeyChecking=yes',
                   'UpdateHostKeys=no', 'VerifyHostKeyDNS=no', 'CheckHostIP=no', 'GlobalKnownHostsFile=/dev/null',
                   f'UserKnownHostsFile={self.known_hosts}', 'ProxyCommand=none', 'ProxyJump=none',
                   'ControlMaster=no', 'ControlPath=none', 'ControlPersist=no', 'ClearAllForwardings=yes',
                   'ForwardAgent=no', 'ForwardX11=no', 'IdentityAgent=none', 'IdentitiesOnly=yes', 'BatchMode=yes',
                   'PreferredAuthentications=publickey', 'ConnectionAttempts=1', 'ConnectTimeout=10']
        return ['/usr/bin/ssh', '-F', '/dev/null', '-T', '-p', '22', '-i', str(identity),
                *(v for opt in options for v in ('-o', opt)), user + '@' + self.address]


def _exchange(profile, data, *, submit):
    args = profile.arguments(submit=submit)
    reason = 'CHECK_STATUS_DO_NOT_RETRY' if submit else 'READ_UNAVAILABLE'
    try:
        message = dict(intent='submit' if submit else 'read', query=data)
        deadline = time.monotonic() + (960 if submit else 30)
        with subprocess.Popen(args, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                              env={'PATH': '/usr/bin:/bin'}) as proc:
            try:
                # Exactly one small frame. EOF is part of the protocol.
                proc.stdin.write(frame(message))
                proc.stdin.close()
                body = _bounded(proc.stdout, deadline)
                require(proc.wait(timeout=max(0, deadline - time.monotonic())) == 0, reason)
                return checked(parse(body), data, submit=submit)
            finally:
                if proc.poll() is None:
                    proc.kill()
                    proc.wait()
    except Exception:
        raise s.Refused(reason) from None


def read(profile, query=None):
    return _exchange(profile, {} if query is None else request(query), submit=False)


def submit_once(profile, query):
    return _exchange(profile, request(query), submit=True)
