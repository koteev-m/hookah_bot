#!/usr/bin/env python3
"""Operator-only staging install/update. No HDC, SSH, teardown, restore or daemon admin.

The public CLI uses hookah-bot and the system Docker socket. Test subclasses can
exercise the same operations in uniquely named disposable Compose projects.
"""
import argparse
import base64
import contextlib
import fcntl
from functools import partial
import hashlib
import http.client
import io
import json
import os
from pathlib import Path
import re
import secrets
import socket
import stat
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.error
import urllib.request
import uuid
import zipfile
import zlib

SOURCE = 'https://github.com/koteev-m/hookah_bot'
REPO = 'koteev-m/hookah_bot'
IMAGE_RE = r'ghcr\.io/koteev-m/hookah_bot/backend@sha256:[0-9a-f]{64}'
LOCK = Path('/run/lock/shared-staging-docker.lock')
RUNTIME_SECRETS = {'API_SESSION_JWT_SECRET', 'TELEGRAM_STAFF_CHAT_LINK_SECRET_PEPPER', 'VENUE_STAFF_INVITE_SECRET_PEPPER'}
BASE_RUNTIME_KEYS = RUNTIME_SECRETS | {'TELEGRAM_BOT_ENABLED', 'TELEGRAM_BOT_TOKEN', 'TELEGRAM_BOT_USERNAME',
                                       'PLATFORM_OWNER_TELEGRAM_ID'}
R2_CONNECTION_KEYS = {'STAFF_PHOTOS_R2_' + suffix for suffix in
                      ('ENDPOINT', 'BUCKET', 'ACCESS_KEY', 'SECRET_KEY', 'REGION', 'JURISDICTION')}
PHOTO_RUNTIME_KEYS = R2_CONNECTION_KEYS | {'STAFF_PHOTOS_R2_ENABLED', 'STAFF_PHOTOS_MAX_INPUT_BYTES', 'VENUE_INFO_MEDIA_R2_ENABLED'}
PDF_FLAG = "VENUE_INFO_PDF_WORKER_ENABLED"
PDF_IPC = "/run/hookah-pdf"
PDF_MEMORY = 384 * 1024 * 1024
PDF_VOLUME_OPTIONS = {"type": "tmpfs", "device": "tmpfs", "o": "size=12m,uid=10001,gid=10001,mode=0700"}
PDF_SYSTEMD_ANNOTATIONS = {'org.systemd.property.MemorySwapMax': 'uint64 0'}
PUBLIC_LINK_ORIGIN_KEY = 'VENUE_PUBLIC_LINK_ORIGIN'
PUBLIC_LINK_FORMAT_KEY = 'VENUE_PUBLIC_LINK_FORMAT'
MAIN_MINI_APP_KEY = 'TELEGRAM_MAIN_MINI_APP_CONFIGURED'
STAGING_BRANDED_ORIGIN = 'https://hookahtootah.club'
BRANDING_FLAG = 'VENUE_BRANDING_ENABLED'
VENUE_BRANDING_SCHEMA = 150
WEB_KEYS = {'WEB_AUTH_ORIGIN', 'WEB_AUTH_SECRET'}
PROVIDER_GROUPS = (
    ('WEB_SMS_RU_API_ID',),
    ('WEB_YANDEX_CLIENT_ID', 'WEB_YANDEX_CLIENT_SECRET'),
    ('WEB_TELEGRAM_CLIENT_ID', 'WEB_TELEGRAM_CLIENT_SECRET'),
    ('WEB_POSTMARK_TOKEN', 'WEB_POSTMARK_FROM'),
)
PROVIDER_KEYS = {key for group in PROVIDER_GROUPS for key in group}
STAGING_WEB_ORIGIN = 'https://staging.hookahtootah.club'
OPTIONAL_RUNTIME_KEYS = PHOTO_RUNTIME_KEYS | WEB_KEYS | PROVIDER_KEYS | {
    PDF_FLAG, PUBLIC_LINK_ORIGIN_KEY, PUBLIC_LINK_FORMAT_KEY, MAIN_MINI_APP_KEY, BRANDING_FLAG,
}
RUNTIME_KEYS = BASE_RUNTIME_KEYS | OPTIONAL_RUNTIME_KEYS
REQUIRED_JOBS = {'backend-ktlint', 'backend-compile', 'backend-archive-reproducibility',
                 'backend-release-critical-routes', 'backend-venue-booking-rbac',
                 'backend-telegram-lightweight', 'backend-migration-sanity', 'backend',
                 'compose', 'compose-cutover', 'compose-runtime', 'compose-prerequisite',
                 'miniapp', 'miniapp-e2e-smoke', 'docker'}


class Refused(Exception):
    pass


def require(ok, reason):
    if not ok:
        raise Refused(reason)


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def atomic(path, value):
    path = Path(path)
    temporary = path.with_name(path.name + '.' + uuid.uuid4().hex + '.tmp')
    fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, 'w') as out:
        json.dump(value, out, indent=2, sort_keys=True)
        out.write('\n')
        out.flush()
        os.fsync(out.fileno())
    os.replace(temporary, path)
    fd = os.open(path.parent, os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def private_json(path):
    path = Path(path)
    require(not path.is_symlink() and path.is_file(), 'PRIVATE_FILE_REQUIRED')
    st = path.stat()
    require(st.st_uid == os.geteuid() and not st.st_mode & 0o077, 'PRIVATE_FILE_MODE_OR_OWNER')
    return json.loads(path.read_text())


def run(argv, *, timeout=60, payload=None, lease=None):
    env = {k: v for k, v in os.environ.items() if not k.startswith(('COMPOSE_', 'DOCKER_'))}
    # Do not let .env or ambient Compose settings select another project/daemon.
    env['DOCKER_HOST'] = 'unix:///var/run/docker.sock'
    inherited = ()
    if lease is not None and argv[0] == "docker":
        fd, validate = lease
        validate()
        inherited = (fd,)
    try:
        p = subprocess.run(argv, input=payload, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                           timeout=timeout, env=env, pass_fds=inherited)
    except subprocess.TimeoutExpired as exc:
        raise Refused('COMMAND_TIMEOUT_OUTCOME_UNKNOWN') from exc
    require(p.returncode == 0, 'COMMAND_FAILED_' + Path(argv[0]).name)
    return p.stdout


class NoCiRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        fp.close()
        raise Refused('CI_API_REDIRECT_REFUSED')


def public_ci_json(opener, url, deadline):
    request = urllib.request.Request(url, headers={
        'Accept': 'application/vnd.github+json', 'X-GitHub-Api-Version': '2026-03-10',
        'User-Agent': 'Hookah-Tootah-staging-ci'})
    remaining = deadline - time.monotonic()
    require(remaining > 0, 'CI_API_TIMEOUT')
    limit = 4 * 1024 * 1024
    try:
        with opener.open(request, timeout=min(10, remaining)) as response:
            require(response.status == 200, 'CI_API_RESPONSE_INVALID')
            length = response.headers.get('Content-Length')
            if length is not None:
                require(length.isascii() and length.isdigit() and int(length) <= limit,
                        'CI_API_RESPONSE_INVALID')
            body = bytearray()
            while True:
                require(time.monotonic() < deadline, 'CI_API_TIMEOUT')
                chunk = response.read1(min(65536, limit + 1 - len(body)))
                if not chunk:
                    break
                body.extend(chunk)
                require(len(body) <= limit, 'CI_API_RESPONSE_TOO_LARGE')
            require(time.monotonic() < deadline, 'CI_API_TIMEOUT')
            require(length is None or len(body) == int(length), 'CI_API_RESPONSE_INCOMPLETE')
        value = json.loads(body)
    except urllib.error.HTTPError as exc:
        exc.close()
        raise Refused(f'CI_API_HTTP_{exc.code}') from exc
    except (OSError, urllib.error.URLError, http.client.HTTPException) as exc:
        raise Refused('CI_API_UNAVAILABLE') from exc
    except (ValueError, RecursionError) as exc:
        raise Refused('CI_API_RESPONSE_INVALID') from exc
    require(isinstance(value, dict), 'CI_API_RESPONSE_INVALID')
    return value


def verify_ci(revision, run_id, *, expected_attempt=None):
    require(isinstance(revision, str) and re.fullmatch(r'[0-9a-f]{40}', revision)
            and re.fullmatch(r'[1-9][0-9]{0,19}', str(run_id)), 'CI_INPUT_INVALID')
    run_id = int(run_id)
    base = f'https://api.github.com/repos/{REPO}/actions/runs/{run_id}'
    html_url = f'{SOURCE}/actions/runs/{run_id}'
    # Fresh anonymous transport: no ambient proxy credentials, gh auth or redirects.
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoCiRedirect())
    deadline = time.monotonic() + 60

    def read_run():
        record = public_ci_json(opener, base, deadline)
        require(type(record.get('id')) is int and record['id'] == run_id
                and record.get('head_sha') == revision and record.get('event') == 'push'
                and record.get('path') == '.github/workflows/ci.yml'
                and all(isinstance(record.get(k), dict) and record[k].get('full_name') == REPO
                        for k in ('repository', 'head_repository'))
                and record.get('status') == 'completed' and record.get('conclusion') == 'success'
                and record.get('html_url') == html_url
                and type(record.get('run_attempt')) is int and record['run_attempt'] > 0,
                'EXACT_CI_NOT_GREEN')
        return record

    record = read_run()
    if expected_attempt is not None:
        require(record['run_attempt'] == expected_attempt and record.get('head_branch') == 'main', 'CUTOVER_CI_ATTEMPT_CHANGED')
    total = None
    ids, names = set(), set()
    # Request numbered pages from the fixed endpoint, never URLs supplied in Link.
    for page in range(1, 11):
        data = public_ci_json(opener, base + f'/jobs?filter=latest&per_page=100&page={page}', deadline)
        count, jobs = data.get('total_count'), data.get('jobs')
        require(type(count) is int and 0 < count <= 1000 and isinstance(jobs, list), 'CI_JOBS_RESPONSE_INVALID')
        if total is None:
            total = count
        require(count == total and len(jobs) == min(100, total - len(ids)), 'CI_JOBS_RESPONSE_INCOMPLETE')
        for job in jobs:
            require(isinstance(job, dict) and type(job.get('id')) is int and job['id'] > 0
                    and job['id'] not in ids and type(job.get('run_id')) is int and job['run_id'] == run_id
                    and job.get('head_sha') == revision and isinstance(job.get('name'), str) and job['name'],
                    'CI_JOB_IDENTITY_INVALID')
            require(job.get('status') == 'completed' and job.get('conclusion') == 'success', 'REQUIRED_CI_JOB_NOT_GREEN')
            ids.add(job['id'])
            names.add(job['name'].split(' (')[0])
        if len(ids) == total:
            break
    require(len(ids) == total and REQUIRED_JOBS <= names, 'REQUIRED_CI_JOB_NOT_GREEN')
    if expected_attempt is not None:
        require('publish-ghcr' in names, 'CUTOVER_PUBLISH_JOB_REQUIRED')
    # A rerun during pagination must not combine evidence from different executions.
    require(read_run()['run_attempt'] == record['run_attempt'], 'CI_RUN_CHANGED')
    return {'id': run_id, 'sha': revision, 'url': html_url}


def manifest(jar_bytes):
    rows = []
    with zipfile.ZipFile(io.BytesIO(jar_bytes)) as jar:
        names = [n for n in jar.namelist() if n.startswith('db/migration/postgresql/') and n.endswith('.sql')]
        require(len(names) == len(set(names)), 'DUPLICATE_SQL')
        for name in names:
            script = name.split('/')[-1]
            require(re.fullmatch(r'V[1-9][0-9]*__[^/]+\.sql', script), 'SQL_NAME_INVALID')
            raw = jar.read(name)
            crc = zlib.crc32(''.join(raw.decode('utf-8-sig').splitlines()).encode())
            rows.append({'version': int(script[1:].split('__')[0]), 'script': script,
                         'sha256': hashlib.sha256(raw).hexdigest(), 'checksum': crc if crc < 2**31 else crc - 2**32})
    rows.sort(key=lambda x: x['version'])
    require([r['version'] for r in rows] == list(range(1, len(rows) + 1)) and len(rows) >= 126,
            'CONTIGUOUS_V1_TO_V126_REQUIRED')
    return rows


def history_for(rows):
    return [{k: r[k] for k in ('version', 'script', 'checksum')} for r in rows]


# These PostgreSQL versions require fencing all older writers before migration.
BILLING_CUTOVER = '150:151'
BILLING_CUTOVER_MANIFESTS = (
    '8ff21a3406525783f8b71064b9f6208fce6c4eb960bed0a1d2595b3fd2694164',
    'a1840ac18269916ffe7c06d81552bed4f3a3a65524777db7f485bc8ed20cb45e',
)
BILLING_CUTOVER_SQL = {
    'participation-inventory.sql':
        'e53e36032dea12b55a91d5e5200173713068bd9caed72d28b8b9bdae899c592b',
    'billing-corrections-schema.sql':
        '0480c5ae0b03dfc9fab49e8a6e18d9f2ebd6fb8fe879a2e9360a7adc2627c09b',
    'billing-corrections-pristine.sql':
        'f0e039c56b568b39c5b278223e4fd898c348a77c14dd9351ac0cb7977443f51c',
}
OFFLINE_CUTOVER_VERSIONS = frozenset({144, 145, 146, 147})
RESERVATION_CUTOVER = '152:153'
RESERVATION_CUTOVER_MANIFESTS = (
    '21ef99cab7eca5329223a3984ddda7b027d290458e626df8e2646e43dd0e33e1',
    '400d280a3ec8b45a7e049c03acdbe5a42b978fd6ec3591e28af31f8fc3ebb91a',
)
OPERATIONAL_VISIT_CUTOVER = '153:155'
OPERATIONAL_VISIT_MANIFESTS = (
    RESERVATION_CUTOVER_MANIFESTS[1],
    '5f45795f0b5923e2e6e641d31d697494c34d9fc69cea01aaab6195698e6bc9d1',
)
SPLIT_BILLS_CUTOVER = '155:156'
SPLIT_BILLS_MANIFESTS = (
    OPERATIONAL_VISIT_MANIFESTS[1],
    'd6dfa29ff74976893f0e96fdefb9a05bbaee53a00175fccd6d07658d94019f88',
)
SPLIT_BILLS_SOURCE_CHECKS = ('billing-corrections-schema.sql', 'operational-orders-schema.sql')
SPLIT_BILLS_SQL = {
    'billing-corrections-schema.sql': BILLING_CUTOVER_SQL['billing-corrections-schema.sql'],
    'operational-orders-schema.sql': '40e9ca30f19cb5dc8144b06d36928f96804b288679cdb8e9222d1a8bf79f7b26',
    'split-bills-inventory.sql': '9959aa629eb2805154ed8d89f138026d465d04c41226f1a6eb26c522c829f85c',
    'split-bills-schema.sql': '646b659694bc417cea1742aa1bffbc036382802254c6b0e3b8548025e0dd34a4',
    'split-bills-pristine.sql': '42a4339d65cdbfab86178ecc98b91089ac34260b09f02ebb6d092a5e99165810',
}
BROWSER_CUTOVER = '158:160'
BROWSER_MANIFESTS = (
    '78b9188b054152bcbd1ac77767b86184a8262f74e8319b76ecd941d8e6b8ffee',
    '722d1be30b6fed33cb181c09eb910f866f4bd04601baa764f501ada175ca9b00',
)
BROWSER_BASE_CHECKS = (*SPLIT_BILLS_SOURCE_CHECKS, 'split-bills-schema.sql', 'tab-transfer-schema.sql')
BROWSER_SOURCE_CHECKS = (*BROWSER_BASE_CHECKS, 'staff-sessions-schema.sql')
BROWSER_TARGET_CHECKS = (*BROWSER_BASE_CHECKS, 'user-identity-schema.sql', 'browser-access-schema.sql',
                         'browser-access-pristine.sql')
BROWSER_SQL = {
    **{name: SPLIT_BILLS_SQL[name] for name in BROWSER_BASE_CHECKS[:-1]},
    'tab-transfer-schema.sql': 'ac6a0ef924a152304aeca11b31ce7a4c5eb487fc084fbdc4e08ffd358b088dfd',
    'staff-sessions-schema.sql': '2c0cdabbb4bddea85fc7f45b5c6336241878c546b8eed05bcc510fc5f84bbf38',
    'user-identity-schema.sql': '7c15e993d7208a3c8e9961ff6e1fb3caeae6533cf13a2f5c980fa14d4a71c243',
    'browser-access-schema.sql': '96ca168bbf3b8bc3bd9e035fdc5ecef9c6753ee7af92bcf5438bb247b2bf840b',
    'browser-access-inventory.sql': 'f1723b5aa39854aa44ae064198bd5de731ef37d4358ec77726be8399ea7dd3d4',
    'browser-access-pristine.sql': 'e73d5164b6ea2b421ae497cae1fad2e31b465f2a957ac43731a6c3d4f12eb78f',
}
# Release-specific admission. A later combined schema needs an explicit reviewed
# prefix, projection, physical checks and image pin, never a wildcard range.
UNIFIED_SOURCE = 160
UNIFIED_PARTIAL = 161
UNIFIED_TARGET = 162
UNIFIED_CUTOVER = f'{UNIFIED_SOURCE}:{UNIFIED_TARGET}'
UNIFIED_PARTIAL_MANIFEST = '49391b44d58064ce1e1821849cd1c19e15a244a957471b25de6b8ea0fa1a562c'
UNIFIED_MANIFESTS = (BROWSER_MANIFESTS[1], 'f7bab30023fe203dbf2f12dc5da9381c408311b18503c02b9d17ddda64d9ab73')
UNIFIED_SOURCE_CHECKS = (*BROWSER_TARGET_CHECKS[:-1], 'unified-account-source.sql')
UNIFIED_PARTIAL_CHECKS = (*BROWSER_BASE_CHECKS, 'unified-account-schema.sql', 'unified-account-pristine.sql')
UNIFIED_TARGET_CHECKS = (*UNIFIED_PARTIAL_CHECKS[:-1], 'table-browser-visits-schema.sql', 'unified-account-pristine.sql')
UNIFIED_SQL = {
    **{name: BROWSER_SQL[name] for name in UNIFIED_SOURCE_CHECKS[:-1]},
    'unified-account-inventory.sql': '14d72fb3b66b9d94ec8113bde1c4509176a7713ae455019034e722edc323c4fd',
    'unified-account-pristine.sql': 'f013071f85bd903dd70275f3cbffb9b51d53da290b8050362a72104ff8f0449d',
    'unified-account-schema.sql': 'd3f09eebb868b0cfcd940be9f31b94c1c3cfd99a563b12cc604d0bc1a387b1bb',
    'unified-account-source.sql': '4feec8f70a400d625fb974c5da0e2528b710d05f1a4e045ee57d4d70187ec156',
    'table-browser-visits-schema.sql': '0413c9e30c9d6914f3435420d541af00dae551a84e7b0ec4d0dabfaf06a78741',
}
# V162 does not enforce schedule-based access, including actions from the bot.
DUTY_SOURCE = UNIFIED_TARGET
DUTY_TARGET = 163
DUTY_CUTOVER = f'{DUTY_SOURCE}:{DUTY_TARGET}'
DUTY_MANIFESTS = (UNIFIED_MANIFESTS[1], '88edf98127c3385d21071046321708cb9c55c26be8a600ec08e3dbfb9edf704d')
DUTY_BASE_CHECKS = UNIFIED_TARGET_CHECKS[:-1]
DUTY_SOURCE_CHECKS = (*DUTY_BASE_CHECKS, 'personal-duty-source.sql')
DUTY_TARGET_CHECKS = (*DUTY_BASE_CHECKS, 'personal-duty-schema.sql', 'personal-duty-pristine.sql')
DUTY_SQL = {
    **{name: UNIFIED_SQL[name] for name in DUTY_BASE_CHECKS},
    'personal-duty-inventory.sql': '5cbda36c356ec8210630190a180cfe9f77f8743a84c018b66a2fbc960b3be68b',
    'personal-duty-source.sql': '5ac72e0ae2b6b66cc4d3104f17c3de7989a6983ab86d8ecc89722d48556e65aa',
    'personal-duty-pristine.sql': 'dbc2f41f8ca080a9d1fab3b2e4c71c144641508058009c82afab385dcaedf15f',
    'personal-duty-schema.sql': 'd607dd1c80acfc3503110c6c9e3163ce54d7b21615a280f253847800ab52dd24',
}
# V163 writers still infer guest visibility from a shift row.
VISIBILITY_SOURCE = DUTY_TARGET
VISIBILITY_TARGET = 164
VISIBILITY_CUTOVER = f'{VISIBILITY_SOURCE}:{VISIBILITY_TARGET}'
VISIBILITY_MANIFESTS = (DUTY_MANIFESTS[1], 'bc0b77ec5066d5b77f898122b64d44c3341bc712e05027cf5b4613fa7b1882db')
VISIBILITY_BASE_CHECKS = DUTY_TARGET_CHECKS[:-1]
VISIBILITY_SOURCE_CHECKS = (*VISIBILITY_BASE_CHECKS, 'staff-today-source.sql')
VISIBILITY_TARGET_CHECKS = (*VISIBILITY_BASE_CHECKS, 'staff-today-schema.sql', 'staff-today-pristine.sql')
VISIBILITY_SQL = {
    **{name: DUTY_SQL[name] for name in VISIBILITY_BASE_CHECKS},
    'staff-today-inventory.sql': '883e57cd1b6c31762c3691268a07a71e64abef3d60d2eb449801e3ac37184698',
    'staff-today-source.sql': 'd44b551e10689071489844a964a8e6575adb487f8207051ce75f11bec6d8b96d',
    'staff-today-pristine.sql': '8cb97eca43d18768b795c74878a490fadea3bfc6d6277c004a7f2b8f2df0ccf5',
    'staff-today-schema.sql': 'c5705e83783af5a6daf13dfb57626dc5edc50033dd236b4d96ddbc99fd2fa245',
}
RESUMABLE_BROWSER_CUTOVERS = (BROWSER_CUTOVER, UNIFIED_CUTOVER, DUTY_CUTOVER, VISIBILITY_CUTOVER)
EXTERNAL_RESTORE_CUTOVERS = (RESERVATION_CUTOVER, OPERATIONAL_VISIT_CUTOVER, SPLIT_BILLS_CUTOVER,
                             *RESUMABLE_BROWSER_CUTOVERS)
STRICT_CUTOVERS = (BILLING_CUTOVER, *EXTERNAL_RESTORE_CUTOVERS)


def compatibility(old, new, review=None):
    require(len(new) >= len(old) and new[:len(old)] == old, 'MIGRATIONS_NOT_APPEND_ONLY')
    if new != old:
        require(not any(row['version'] in OFFLINE_CUTOVER_VERSIONS for row in new[len(old):]),
                'PARTICIPATION_OFFLINE_CUTOVER_REQUIRED')
        require(all(row['version'] != 151 for row in new[len(old):]), 'BILLING_OFFLINE_CUTOVER_REQUIRED')
        require(all(row['version'] != 153 for row in new[len(old):]), 'RESERVATION_OFFLINE_CUTOVER_REQUIRED')
        require(all(row['version'] not in (154, 155) for row in new[len(old):]),
                'OPERATIONAL_VISIT_OFFLINE_CUTOVER_REQUIRED')
        # A pre-V156 writer cannot preserve individual settlement locks while serving orders.
        require(all(row['version'] != 156 for row in new[len(old):]), 'SPLIT_BILLS_OFFLINE_CUTOVER_REQUIRED')
        # V160 writers assume equal Telegram and internal IDs and cannot enforce guest-only sessions.
        require(not any(row['version'] in (159, 160, UNIFIED_PARTIAL, UNIFIED_TARGET) for row in new[len(old):]),
                'BROWSER_OFFLINE_CUTOVER_REQUIRED')
        require(not any(row['version'] == DUTY_TARGET for row in new[len(old):]),
                'DUTY_OFFLINE_CUTOVER_REQUIRED')
        require(not any(row['version'] == VISIBILITY_TARGET for row in new[len(old):]),
                'VISIBILITY_OFFLINE_CUTOVER_REQUIRED')
        require(review is not None and review.get('from_manifest') == digest(old)
                and review.get('to_manifest') == digest(new)
                and review.get('backward_compatible') is True
                and isinstance(review.get('reason'), str) and len(review['reason'].strip()) >= 20,
                'EXACT_COMPATIBILITY_REVIEW_REQUIRED')



@contextlib.contextmanager
def shared_lock(path=LOCK, wait=30):
    require(0 <= wait <= 60, 'LOCK_WAIT_INVALID')
    initial = os.lstat(path)
    fd = os.open(path, os.O_RDWR | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        def check():
            st, named = os.fstat(fd), os.lstat(path)
            require(stat.S_ISREG(st.st_mode) and st.st_uid == 0 and stat.S_IMODE(st.st_mode) == 0o660,
                    'LOCK_OWNER_OR_MODE_INVALID')
            require(stat.S_ISREG(named.st_mode)
                    and (initial.st_dev, initial.st_ino) == (st.st_dev, st.st_ino) == (named.st_dev, named.st_ino),
                    'LOCK_INODE_CHANGED')
            require(st.st_nlink == 1, 'LOCK_LINK_COUNT_INVALID')
            listxattr = getattr(os, 'listxattr', None)
            require(listxattr is not None, 'LOCK_XATTR_CHECK_UNAVAILABLE')
            require(not listxattr(fd), 'LOCK_XATTR_PRESENT')

        deadline = time.monotonic() + wait
        while True:
            check()
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                require(time.monotonic() < deadline, 'SHARED_DOCKER_LOCK_BUSY')
                time.sleep(0.1)
        check()
        yield fd, check
        check()
    finally:
        os.close(fd)


def check_web_auth(env, origin, *, extra_secrets=()):
    if WEB_KEYS.isdisjoint(env):
        return
    key = env.get('WEB_AUTH_SECRET', '')
    require(env.get('WEB_AUTH_ORIGIN') == origin and isinstance(key, str)
            and re.fullmatch(r'[A-Za-z0-9_-]{43}', key), 'WEB_AUTH_SETTINGS_INVALID')
    raw = base64.urlsafe_b64decode(key + '=')
    require(base64.urlsafe_b64encode(raw).decode().rstrip('=') == key and len(set(raw)) >= 8,
            'WEB_AUTH_KEY_INVALID')
    others = [v for k, v in env.items() if k != 'WEB_AUTH_SECRET']
    require(all(v not in (key, raw.hex(), base64.b64encode(raw).decode()) for v in (*others, *extra_secrets)),
            'WEB_AUTH_KEY_REUSED')


def check_providers(env):
    if PROVIDER_KEYS.isdisjoint(env):
        return
    require(WEB_KEYS <= env.keys(), 'PROVIDER_WEB_AUTH_REQUIRED')
    for group in PROVIDER_GROUPS:
        if set(group).isdisjoint(env):
            continue
        require(all(isinstance(env.get(k), str) and re.fullmatch(r'[!-~]{1,1024}', env[k])
                    and '$' not in env[k] for k in group), 'PROVIDER_SETTINGS_INVALID')
    if 'WEB_POSTMARK_FROM' in env:
        require(re.fullmatch(r'[^@<>]+@[^@<>]+\.[^@<>]+', env['WEB_POSTMARK_FROM']), 'PROVIDER_SENDER_INVALID')


def verify_web_environment(entries, expected):
    keys = WEB_KEYS | PROVIDER_KEYS
    require(sorted(line for line in entries if line.partition('=')[0] in keys) ==
            sorted(k + '=' + expected[k] for k in keys if k in expected), 'WEB_AUTH_ENV_CHANGED')


def validate_config(c):
    require(set(c) == {'host', 'architecture', 'postgres_image', 'postgres_password', 'runtime'}, 'CONFIG_FIELDS_INVALID')
    require(isinstance(c['host'], str) and c['host'] and c['architecture'] in ('amd64', 'arm64'), 'HOST_CONFIG_INVALID')
    require(re.fullmatch(r'(docker\.io/library/)?postgres@sha256:[0-9a-f]{64}', c['postgres_image']), 'POSTGRES_DIGEST_REQUIRED')
    require(re.fullmatch(r'[A-Za-z0-9_-]{32,128}', c['postgres_password']), 'DB_PASSWORD_INVALID')
    e = c['runtime']
    require(isinstance(e, dict) and BASE_RUNTIME_KEYS <= set(e) <= RUNTIME_KEYS, 'RUNTIME_FIELDS_INVALID')
    require(all(isinstance(v, str) and '\n' not in v and '\r' not in v and '$' not in v for v in e.values()), 'RUNTIME_VALUES_INVALID')
    require(all(re.fullmatch(r'[A-Za-z0-9_-]{32,128}', e[k]) for k in RUNTIME_SECRETS), 'RUNTIME_SECRET_INVALID')
    check_web_auth(e, STAGING_WEB_ORIGIN, extra_secrets=(c['postgres_password'],))
    check_providers(e)
    require(e['TELEGRAM_BOT_ENABLED'] in ('true', 'false'), 'TELEGRAM_FLAG_INVALID')
    if e['TELEGRAM_BOT_ENABLED'] == 'true':
        require(re.fullmatch(r'[0-9]+:[A-Za-z0-9_-]+', e['TELEGRAM_BOT_TOKEN'])
                and re.fullmatch(r'[1-9][0-9]*', e['PLATFORM_OWNER_TELEGRAM_ID'])
                and re.fullmatch(r'[A-Za-z0-9_]+', e['TELEGRAM_BOT_USERNAME']), 'TELEGRAM_CONFIG_INVALID')
    else:
        require(e['TELEGRAM_BOT_TOKEN'] == '', 'DISABLED_TELEGRAM_TOKEN_MUST_BE_EMPTY')
    require(e.get(PDF_FLAG, 'false') in ('true', 'false'), 'PDF_WORKER_FLAG_INVALID')
    # Do not insert defaults: old runtime/Compose hashes must remain unchanged.
    require(PUBLIC_LINK_ORIGIN_KEY not in e or e[PUBLIC_LINK_ORIGIN_KEY] == STAGING_BRANDED_ORIGIN,
            'VENUE_PUBLIC_LINK_ORIGIN_INVALID')
    require(e.get(PUBLIC_LINK_FORMAT_KEY, 'path') in ('path', 'subdomain'), 'VENUE_PUBLIC_LINK_FORMAT_INVALID')
    require(e.get(MAIN_MINI_APP_KEY, 'false') in ('true', 'false'), 'TELEGRAM_MAIN_MINI_APP_CONFIGURED_INVALID')
    require(e.get('STAFF_PHOTOS_R2_ENABLED', 'false') in ('true', 'false'), 'R2_FLAG_INVALID')
    require(e.get('VENUE_INFO_MEDIA_R2_ENABLED', 'false') in ('true', 'false'), 'INFO_MEDIA_FLAG_INVALID')
    require(e.get(BRANDING_FLAG, 'false') in ('true', 'false'), 'BRANDING_FLAG_INVALID')
    require(e.get(BRANDING_FLAG) != 'true' or e.get('VENUE_INFO_MEDIA_R2_ENABLED') == 'true',
            'BRANDING_REQUIRES_PRIVATE_MEDIA')
    if e.get('STAFF_PHOTOS_R2_ENABLED') == 'true' or e.get('VENUE_INFO_MEDIA_R2_ENABLED') == 'true' or R2_CONNECTION_KEYS & set(e):
        require(R2_CONNECTION_KEYS | {'STAFF_PHOTOS_R2_ENABLED'} <= set(e), 'R2_CONFIG_INCOMPLETE')
        require(e['STAFF_PHOTOS_R2_BUCKET'] == 'hookah-tootah-media-staging-eu', 'R2_BUCKET_INVALID')
        require(e['STAFF_PHOTOS_R2_REGION'] == 'auto', 'R2_REGION_INVALID')
        jurisdiction = e['STAFF_PHOTOS_R2_JURISDICTION']
        require(jurisdiction in ('default', 'eu'), 'R2_JURISDICTION_INVALID')
        suffix = r'eu\.' if jurisdiction == 'eu' else ''
        require(re.fullmatch(r'https://[a-f0-9]{32}\.' + suffix + r'r2\.cloudflarestorage\.com',
                             e['STAFF_PHOTOS_R2_ENDPOINT']), 'R2_ENDPOINT_INVALID')
        require(re.fullmatch(r'[A-Za-z0-9_-]{16,128}', e['STAFF_PHOTOS_R2_ACCESS_KEY'])
                and re.fullmatch(r'[A-Za-z0-9/+=_-]{32,256}', e['STAFF_PHOTOS_R2_SECRET_KEY']),
                'R2_CREDENTIALS_INVALID')
    if 'STAFF_PHOTOS_MAX_INPUT_BYTES' in e:
        limit = e['STAFF_PHOTOS_MAX_INPUT_BYTES']
        require(re.fullmatch(r'[1-9][0-9]{0,6}', limit) and 1024 <= int(limit) <= 5 * 1024 * 1024,
                'R2_INPUT_LIMIT_INVALID')


def add_pdf_worker(doc, image, platform):
    doc['volumes']['pdf_ipc'] = {'driver': 'local', 'driver_opts': PDF_VOLUME_OPTIONS}
    doc['services']['backend'].setdefault('volumes', []).append(
        {'type': 'volume', 'source': 'pdf_ipc', 'target': PDF_IPC, 'read_only': True})
    doc['services']['pdf-worker'] = {
        'image': image, 'platform': platform, 'restart': 'unless-stopped',
        'user': '10001:10001', 'entrypoint': ['/app/app/bin/pdf-worker'], 'command': [],
        'network_mode': 'none', 'read_only': True, 'cap_drop': ['ALL'],
        'security_opt': ['no-new-privileges:true'], 'init': True,
        'ulimits': {'core': {'soft': 0, 'hard': 0}},
        'mem_limit': PDF_MEMORY, 'memswap_limit': PDF_MEMORY, 'cpus': 1.0, 'pids_limit': 64,
        # runc/cgroups otherwise omits explicit zero from the systemd scope;
        # daemon-reload can then undo the cgroupfs zero-swap limit.
        'annotations': dict(PDF_SYSTEMD_ANNOTATIONS),
        'volumes': [{'type': 'volume', 'source': 'pdf_ipc', 'target': PDF_IPC}],
        'healthcheck': {'test': ['CMD', '/app/app/bin/pdf-worker', 'probe'],
                        'interval': '10s', 'timeout': '3s', 'retries': 3, 'start_period': '5s'}}


class PdfWorkerAdmission:
    def pdf_mount(self, mounts, *, writable):
        require(len(mounts) == 1 and mounts[0].get('Type') == 'volume'
                and mounts[0].get('Name') == self.project + '_pdf_ipc'
                and mounts[0].get('Destination') == PDF_IPC and mounts[0].get('RW') is writable
                and not mounts[0].get('SubPath'),
                'PDF_IPC_MOUNT_MISMATCH')
        volume = json.loads(self.run(['docker', 'volume', 'inspect', self.project + '_pdf_ipc']))[0]
        require(volume.get('Driver') == 'local' and volume.get('Options') == PDF_VOLUME_OPTIONS
                and volume.get('Labels', {}).get('com.docker.compose.project') == self.project
                and volume.get('Labels', {}).get('com.docker.compose.volume') == 'pdf_ipc', 'PDF_IPC_VOLUME_MISMATCH')

    def pdf_host_mount(self, host, *, writable):
        # Compose may encode a named volume in Binds rather than HostConfig.Mounts.
        # Accept only the exact project-owned volume/path/mode in either representation.
        mounts = host.get('Mounts') or []
        binds = host.get('Binds') or []
        if binds:
            mode = 'rw' if writable else 'ro'
            require(not mounts and binds == [self.project + '_pdf_ipc:' + PDF_IPC + ':' + mode],
                    'PDF_IPC_HOST_MOUNT_MISMATCH')
        else:
            require(len(mounts) == 1 and mounts[0].get('Type') == 'volume'
                    and mounts[0].get('Source') == self.project + '_pdf_ipc'
                    and mounts[0].get('Target') == PDF_IPC and bool(mounts[0].get('ReadOnly')) is not writable
                    and not (mounts[0].get('VolumeOptions') or {}).get('Subpath'), 'PDF_IPC_HOST_MOUNT_MISMATCH')

    def observe_pdf_worker(self, worker, image):
        require(worker['Image'] == image['id'] and worker['State']['Running']
                and worker['State'].get('Health', {}).get('Status') == 'healthy', 'PDF_WORKER_NOT_HEALTHY')
        cfg, host = worker['Config'], worker['HostConfig']
        require(cfg.get('User') == '10001:10001' and cfg.get('Entrypoint') == ['/app/app/bin/pdf-worker']
                and not cfg.get('Cmd') and digest(sorted(cfg.get('Env', []))) == image.get('pdf_worker_env_hash'),
                'PDF_WORKER_CONFIG_MISMATCH')
        require(host.get('NetworkMode') == 'none' and set(worker['NetworkSettings']['Networks']) == {'none'}
                and not host.get('PortBindings') and not host.get('PublishAllPorts')
                and host.get('ReadonlyRootfs') is True and host.get('Privileged') is False
                and host.get('CapDrop') == ['ALL'] and not host.get('CapAdd') and not host.get('Devices')
                and host.get('SecurityOpt') == ['no-new-privileges:true'] and host.get('Init') is True
                and host.get('Memory') == PDF_MEMORY and host.get('MemorySwap') == PDF_MEMORY
                and host.get('NanoCpus') == 1000000000 and host.get('PidsLimit') == 64
                and host.get('Ulimits') == [{'Name': 'core', 'Soft': 0, 'Hard': 0}]
                and host.get('RestartPolicy') == {'Name': 'unless-stopped', 'MaximumRetryCount': 0}
                and host.get('PidMode', '') == '' and host.get('IpcMode') == 'private'
                and not host.get('Tmpfs'), 'PDF_WORKER_ISOLATION_MISMATCH')
        self.pdf_host_mount(host, writable=True)
        self.pdf_mount(worker['Mounts'], writable=True)
        require(cfg.get('Labels', {}).get('com.docker.compose.project.working_dir') == str(self.root),
                'COMPOSE_DIRECTORY_MISMATCH')
        # Old managed Compose hashes remain valid before an ordinary update. Only
        # the declared old absence is compatible; an annotated worker must match
        # exactly, and every worker must enforce zero swap in the kernel now.
        expected = PDF_SYSTEMD_ANNOTATIONS
        if self.compose_file.exists():
            expected = private_json(self.compose_file)['services']['pdf-worker'].get('annotations', {})
        require(expected in ({}, PDF_SYSTEMD_ANNOTATIONS)
                and (host.get('Annotations') or {}) == expected, 'PDF_WORKER_ANNOTATIONS_MISMATCH')
        limits = self.pdf_swap_state(worker)
        require(limits['cgroup'] == '0', 'PDF_WORKER_SWAP_NOT_ZERO')
        if expected and limits['driver'] == 'systemd':
            require(limits['systemd'] == '0', 'PDF_WORKER_SYSTEMD_SWAP_NOT_ZERO')

    def pdf_swap_state(self, worker):
        # Read only a fixed kernel file in the exact inspected worker; never run
        # a shell or modify its cgroup. This also catches a stale healthy status.
        cid = worker.get('Id', '')
        require(isinstance(cid, str) and re.fullmatch(r'[0-9a-f]{64}', cid), 'PDF_WORKER_ID_INVALID')
        driver = self.run(['docker', 'info', '--format', '{{.CgroupDriver}}'], timeout=10).decode().strip()
        require(driver in ('systemd', 'cgroupfs'), 'PDF_WORKER_CGROUP_DRIVER_UNKNOWN')
        actual = self.run(['docker', 'exec', cid, '/bin/cat', '/sys/fs/cgroup/memory.swap.max'], timeout=5).decode().strip()
        systemd = None
        if driver == 'systemd':
            systemd = self.run(['systemctl', 'show', 'docker-' + cid + '.scope',
                                '--property=MemorySwapMax', '--value'], timeout=5).decode().strip()
            require(systemd != '', 'PDF_WORKER_SYSTEMD_SCOPE_UNKNOWN')
        return {'driver': driver, 'cgroup': actual, 'systemd': systemd}


PARTICIPATION_SOURCE = ('207d5f1fcb410f1c89d6df391ed920f5334c6f1b',
                        'sha256:f82acbf199faa917e7eea1d82e3404367332db7cc6c98ef3e9dd0f583c950222',
                        'd1474a3b83ce086761a058edf124cecb3ca6d5687462a2bc868c2118e1f87b39')
PARTICIPATION_TARGET = ('581ee73b26805acb150a5765ffa2839cbbeb3da4',
                        'sha256:6b5e984903624606662c63e63773dbdcf93aa71c037aa851fe231e7803824980',
                        '111a982031d430f7528f0c87c1b8d150680b5e307188430a630d4439271ec97a')


def participation_identity(image):
    require(re.fullmatch(IMAGE_RE, image['image']), 'CUTOVER_IMAGE_REFERENCE_INVALID')
    return image['revision'], image['image'].split('@')[-1], digest(image['manifest'])


def billing_cutover_manifests(old, new):
    require(len(old) == 150 and len(new) == 151 and new[:150] == old
            and (digest(old), digest(new)) == BILLING_CUTOVER_MANIFESTS,
            'BILLING_CUTOVER_MANIFEST_MISMATCH')


def reservation_cutover_manifests(old, new):
    require(len(old) == 152 and len(new) == 153 and new[:152] == old
            and (digest(old), digest(new)) == RESERVATION_CUTOVER_MANIFESTS,
            'RESERVATION_CUTOVER_MANIFEST_MISMATCH')


def operational_visit_cutover_manifests(old, new):
    require(len(old) == 153 and len(new) == 155 and new[:153] == old
            and (digest(old), digest(new)) == OPERATIONAL_VISIT_MANIFESTS,
            'OPERATIONAL_VISIT_CUTOVER_MANIFEST_MISMATCH')


def split_bills_cutover_manifests(old, new):
    require(len(old) == 155 and len(new) == 156 and new[:155] == old
            and (digest(old), digest(new)) == SPLIT_BILLS_MANIFESTS,
            'SPLIT_BILLS_CUTOVER_MANIFEST_MISMATCH')


def browser_image(jar, schema=160):
    # Inspection alone is not release admission. Only the final combined writer may serve the new schema.
    config = {
        160: 'e3c2b2d014a3c61988f0350b1a7b345778ee74c622c4116251e5be7de3a62d51',
        UNIFIED_TARGET: '2f45efc0790280610de2a9234e39480a07a6eecf82744ca41fc2c7c392aa4739',
        DUTY_TARGET: '2f45efc0790280610de2a9234e39480a07a6eecf82744ca41fc2c7c392aa4739',
        VISIBILITY_TARGET: '2f45efc0790280610de2a9234e39480a07a6eecf82744ca41fc2c7c392aa4739',
    }.get(schema)
    return (config is not None and 'com/hookah/platform/backend/web/BrowserConfig.class' in jar.namelist()
            and (schema != VISIBILITY_TARGET or (
                'com/hookah/platform/backend/miniapp/venue/staff/StaffTodayVisibilityKt.class' in jar.namelist()
                and 'com/hookah/platform/backend/miniapp/venue/staff/VenueStaffProfileRepository.class' in jar.namelist()))
            and (schema not in (DUTY_TARGET, VISIBILITY_TARGET) or (
                'com/hookah/platform/backend/miniapp/venue/DutyAccess.class' in jar.namelist()
                and 'com/hookah/platform/backend/miniapp/venue/PersonalDuties.class' in jar.namelist()
                and 'com/hookah/platform/backend/telegram/db/DutyDelivery.class' in jar.namelist()))
            and (schema not in (UNIFIED_TARGET, DUTY_TARGET, VISIBILITY_TARGET) or (
                'com/hookah/platform/backend/web/IdentityProviders.class' in jar.namelist()
                and 'com/hookah/platform/backend/miniapp/guest/BrowserTableVisits.class' in jar.namelist()))
            and 'application.conf' in jar.namelist()
            and hashlib.sha256(jar.read('application.conf')).hexdigest() == config)


def duty_cutover_manifests(old, new):
    require(len(old) == DUTY_SOURCE and len(new) == DUTY_TARGET and new[:len(old)] == old
            and (digest(old), digest(new)) == DUTY_MANIFESTS, 'DUTY_CUTOVER_MANIFEST_MISMATCH')


def visibility_cutover_manifests(old, new):
    require(len(old) == VISIBILITY_SOURCE and len(new) == VISIBILITY_TARGET and new[:len(old)] == old
            and (digest(old), digest(new)) == VISIBILITY_MANIFESTS, 'VISIBILITY_CUTOVER_MANIFEST_MISMATCH')


def unified_cutover_manifests(old, new):
    require(len(old) == UNIFIED_SOURCE and len(new) == UNIFIED_TARGET and new[:len(old)] == old
            and digest(new[:UNIFIED_PARTIAL]) == UNIFIED_PARTIAL_MANIFEST
            and (digest(old), digest(new)) == UNIFIED_MANIFESTS, 'UNIFIED_CUTOVER_MANIFEST_MISMATCH')


def browser_cutover_manifests(old, new):
    require(len(old) == 158 and len(new) == 160 and new[:158] == old
            and (digest(old), digest(new)) == BROWSER_MANIFESTS,
            'BROWSER_CUTOVER_MANIFEST_MISMATCH')


class Staging(PdfWorkerAdmission):
    project = 'hookah-bot'
    port = 8080
    readiness_seconds = 120

    def __init__(self, directory, runner=run):
        self.root = Path(directory)
        require(self.root.is_absolute() and self.root.resolve() == self.root and self.root.is_dir(), 'ABSOLUTE_PRIVATE_DIRECTORY_REQUIRED')
        st = self.root.stat()
        require(st.st_uid == os.geteuid() and not st.st_mode & 0o077, 'DIRECTORY_MODE_OR_OWNER')
        self.run = runner
        self.config = private_json(self.root / 'config.json')
        validate_config(self.config)
        self.state_file = self.root / 'result.json'
        self.compose_file = self.root / 'compose.json'

    def host_check(self):
        require(sys.platform == 'linux' and os.geteuid() == 0, 'LINUX_TRUSTED_SYSTEM_OPERATOR_REQUIRED')
        require(socket.gethostname() == self.config['host'], 'WRONG_HOST')
        require(not any(k.startswith(('DOCKER_', 'COMPOSE_')) for k in os.environ), 'DOCKER_ENV_OVERRIDE_REFUSED')
        self.run(['docker', 'compose', 'version'], timeout=10)
        info = json.loads(self.run(['docker', 'info', '--format', '{{json .}}'], timeout=10))
        arch = {'x86_64': 'amd64', 'aarch64': 'arm64'}.get(info['Architecture'], info['Architecture'])
        require(info['OSType'] == 'linux' and arch == self.config['architecture'], 'DAEMON_ARCHITECTURE_MISMATCH')

    def compose(self, *args, payload=None, timeout=120):
        return self.run(['docker', 'compose', '--project-name', self.project, '--project-directory', str(self.root),
                         '--env-file', '/dev/null', '-f', str(self.compose_file), *args], payload=payload, timeout=timeout)

    def document(self, image):
        c = self.config
        env = dict(c['runtime'], APP_ENV='staging', APP_VERSION=image['revision'], APP_HTTP_PORT='8080',
                   DB_JDBC_URL='jdbc:postgresql://postgres:5432/hookah', DB_USER='hookah', DB_PASSWORD=c['postgres_password'],
                   TELEGRAM_TRAFFIC_POLICY='PRODUCT', TELEGRAM_ALLOWED_USER_IDS='', TELEGRAM_ALLOWED_CHAT_IDS='',
                   STAGING_MAINTENANCE_MODE='OFF', STAGING_MAINTENANCE_ALLOWED_USER_IDS='', STAGING_MAINTENANCE_ALLOWED_CHAT_IDS='',
                   TELEGRAM_BOT_MODE='long_polling', TELEGRAM_WEBAPP_PUBLIC_URL='https://staging.hookahtootah.club/miniapp/',
                   MINIAPP_STATIC_DIR='/app/miniapp', MINIAPP_DEV_SERVER_URL='', MINIAPP_ENTRY_ENABLED='true',
                   CORS_ALLOWED_HOSTS=STAGING_WEB_ORIGIN, AI_ASSISTANT_ENABLED='false', BILLING_PROVIDER='fake')
        doc = {'services': {
            'postgres': {'image': c['postgres_image'], 'platform': 'linux/' + c['architecture'], 'restart': 'unless-stopped',
                         'environment': {'POSTGRES_DB': 'hookah', 'POSTGRES_USER': 'hookah', 'POSTGRES_PASSWORD': c['postgres_password']},
                         'volumes': ['pgdata:/var/lib/postgresql/data'],
                         'healthcheck': {'test': ['CMD-SHELL', 'pg_isready -U hookah -d hookah'], 'interval': '2s', 'timeout': '3s', 'retries': 30}},
            'backend': {'image': image['image'], 'platform': 'linux/' + c['architecture'], 'restart': 'unless-stopped',
                        'environment': env, 'ports': [f'127.0.0.1:{self.port}:8080'],
                        'depends_on': {'postgres': {'condition': 'service_healthy'}}}},
            'volumes': {'pgdata': {}}, 'networks': {'default': {}}}
        if self.config['runtime'].get(PDF_FLAG) == 'true':
            add_pdf_worker(doc, image['image'], 'linux/' + c['architecture'])
        return doc

    def inspect_image(self, ref, *, pull=True):
        if pull:
            self.run(['docker', 'pull', '--platform', 'linux/' + self.config['architecture'], ref], timeout=600)
        data = json.loads(self.run(['docker', 'image', 'inspect', '--platform', 'linux/' + self.config['architecture'], ref]))[0]
        require(data.get('Os') == 'linux' and data.get('Architecture') == self.config['architecture'], 'IMAGE_ARCHITECTURE_MISMATCH')
        require(ref in data.get('RepoDigests', []), 'IMAGE_DIGEST_MISMATCH')
        return data

    def candidate(self, record, *, expected_attempt=None):
        require(set(record) == {'image', 'revision', 'ci_run'}, 'CANDIDATE_FIELDS_INVALID')
        require(re.fullmatch(IMAGE_RE, record['image']), 'HOOKAH_IMMUTABLE_IMAGE_REQUIRED')
        ci = verify_ci(record['revision'], record['ci_run'], expected_attempt=expected_attempt)
        data = self.inspect_image(record['image'])
        labels = data.get('Config', {}).get('Labels') or {}
        require(labels.get('org.opencontainers.image.source') == SOURCE
                and labels.get('org.opencontainers.image.revision') == record['revision'], 'IMAGE_SOURCE_REVISION_MISMATCH')
        require(not data['Config'].get('Volumes'), 'BACKEND_IMAGE_VOLUMES_FORBIDDEN')
        # Copy only the packaged application JAR from a never-started, uniquely named container.
        name = self.project + '-inspect-' + uuid.uuid4().hex
        cid = self.run(['docker', 'create', '--name', name, '--network', 'none', '--label', 'ht.simple.inspect=' + name,
                        '--entrypoint', '/bin/true', record['image']]).decode().strip()
        try:
            raw = self.run(['docker', 'cp', cid + ':/app/app/lib/app-0.1.0.jar', '-'])
            with tarfile.open(fileobj=io.BytesIO(raw)) as archive:
                files = [m for m in archive if m.isfile()]
                require(len(files) == 1 and files[0].size < 64 * 1024 * 1024, 'PACKAGED_JAR_INVALID')
                jar_bytes = archive.extractfile(files[0]).read()
                rows = manifest(jar_bytes)
                if len(rows) in (UNIFIED_SOURCE, UNIFIED_PARTIAL, UNIFIED_TARGET, DUTY_TARGET, VISIBILITY_TARGET):
                    with zipfile.ZipFile(io.BytesIO(jar_bytes)) as jar:
                        require(browser_image(jar, len(rows)), 'BROWSER_IMAGE_CAPABILITY_REQUIRED')
                if self.config['runtime'].get(PDF_FLAG) == 'true':
                    with zipfile.ZipFile(io.BytesIO(jar_bytes)) as jar:
                        require('pdf-worker-protocol.txt' in jar.namelist()
                                and jar.read('pdf-worker-protocol.txt') == b'HTPDF1\n', 'PDF_WORKER_IMAGE_CAPABILITY_REQUIRED')
        finally:
            self.run(['docker', 'rm', cid])
        result = dict(record, id=data['Id'], manifest=rows, ci=ci)
        if self.config['runtime'].get(PDF_FLAG) == 'true':
            result['pdf_worker'] = 1
            result['pdf_worker_env_hash'] = digest(sorted(data['Config'].get('Env', [])))
        return result

    def containers(self):
        ids = self.run(['docker', 'ps', '-aq', '--filter', 'label=com.docker.compose.project=' + self.project]).decode().split()
        return json.loads(self.run(['docker', 'inspect', *ids])) if ids else []

    def db(self, sql):
        return self.compose('exec', '-T', 'postgres', 'psql', '-X', '-v', 'ON_ERROR_STOP=1', '-U', 'hookah', '-d', 'hookah', '-At', '-c', sql).decode().strip()

    def history(self):
        if self.db("SELECT to_regclass('public.flyway_schema_history') IS NULL") == 't':
            require(self.db("SELECT count(*) FROM information_schema.tables WHERE table_schema='public'") == '0', 'NONEMPTY_UNMANAGED_DATABASE')
            return []
        rows = json.loads(self.db("SELECT coalesce(json_agg(t ORDER BY installed_rank),'[]'::json) FROM (SELECT installed_rank,version,script,checksum,success FROM public.flyway_schema_history) t"))
        require(all(r['success'] and str(r['version']).isdigit() for r in rows), 'FLYWAY_FAILED_OR_UNKNOWN_HISTORY')
        return [{'version': int(r['version']), 'script': r['script'], 'checksum': r['checksum']} for r in rows]

    def _inspect_binding(self):
        items = self.containers()
        allowed = {'backend', 'postgres'} | ({'pdf-worker'} if self.config['runtime'].get(PDF_FLAG) == 'true' else set())
        services = [i['Config']['Labels'].get('com.docker.compose.service') for i in items]
        require(set(services) <= allowed and services.count('pdf-worker') <= 1, 'UNEXPECTED_PROJECT_SERVICE')
        for worker in (i for i in items if i['Config']['Labels'].get('com.docker.compose.service') == 'pdf-worker'):
            state = self.state() or {}
            admitted = [candidate for candidate in (state.get('target'), state.get('previous'))
                        if candidate and candidate.get('pdf_worker') == 1 and candidate.get('id') == worker['Image']]
            require(admitted, 'PDF_WORKER_UNREGISTERED_IMAGE')
            self.observe_pdf_worker(worker, admitted[0])
        pgs = [i for i in items if i['Config']['Labels'].get('com.docker.compose.service') == 'postgres']
        require(len(pgs) == 1, 'POSTGRES_IDENTITY_UNKNOWN')
        pg = pgs[0]
        require(pg['State']['Running'] and not pg['HostConfig'].get('PortBindings'), 'POSTGRES_NOT_PRIVATE_OR_RUNNING')
        require(len(pg['Mounts']) == 1 and pg['Mounts'][0].get('Name') == self.project + '_pgdata'
                and pg['Mounts'][0]['Destination'] == '/var/lib/postgresql/data', 'POSTGRES_VOLUME_MISMATCH')
        require(set(pg['NetworkSettings']['Networks']) == {self.project + '_default'}, 'POSTGRES_NETWORK_MISMATCH')
        require(pg['Config']['Labels'].get('com.docker.compose.project.working_dir') == str(self.root), 'COMPOSE_DIRECTORY_MISMATCH')
        host_config = pg['HostConfig']
        observed = {'container': pg['Id'], 'image': pg['Image'], 'mounts': pg['Mounts'],
                    'config': digest(pg['Config']), 'host_config': digest(host_config),
                    'network': pg['NetworkSettings']['Networks'][self.project + '_default']['NetworkID'],
                    'system_id': self.db('SELECT system_identifier FROM pg_control_system()')}
        return observed, host_config

    def binding(self):
        observed, _ = self._inspect_binding()
        return observed

    def binding_matches(self, recorded):
        observed, host_config = self._inspect_binding()
        if not isinstance(recorded, dict):
            return False
        if observed['host_config'] != recorded.get('host_config'):
            # Moby can reload the three unset DNS fields as empty lists.
            dns_fields = ('Dns', 'DnsOptions', 'DnsSearch')
            if not all(host_config.get(key) == [] for key in dns_fields):
                return False
            observed['host_config'] = digest({**host_config, **dict.fromkeys(dns_fields)})
        # Compare every receipt field, including JSON types (e.g. mount RW=true versus 1).
        return json.dumps(observed, sort_keys=True) == json.dumps(recorded, sort_keys=True)

    def observe(self, image, binding, *, smoke_user=None, smoke_port=None):
        require(self.binding_matches(binding), 'POSTGRES_BINDING_CHANGED')
        require(self.history() == history_for(image['manifest']), 'DATABASE_HISTORY_MISMATCH')
        apps = [i for i in self.containers() if i['Config']['Labels'].get('com.docker.compose.service') == 'backend']
        require(len(apps) == 1, 'BACKEND_IDENTITY_UNKNOWN')
        app = apps[0]
        require(app['Image'] == image['id'] and app['State']['Running'], 'BACKEND_IMAGE_NOT_RUNNING')
        require(app['HostConfig']['PortBindings'] == {'8080/tcp': [{'HostIp': '127.0.0.1', 'HostPort': str(smoke_port or self.port)}]}
                and set(app['NetworkSettings']['Networks']) == {self.project + '_default'}, 'BACKEND_ISOLATION_MISMATCH')
        workers = [i for i in self.containers() if i['Config']['Labels'].get('com.docker.compose.service') == 'pdf-worker']
        if self.config['runtime'].get(PDF_FLAG) == 'true':
            require(image.get('pdf_worker') == 1 and len(workers) == 1, 'PDF_WORKER_IDENTITY_UNKNOWN')
            self.pdf_host_mount(app['HostConfig'], writable=False)
            self.pdf_mount(app['Mounts'], writable=False)
            self.observe_pdf_worker(workers[0], image)
        else:
            require(not app['Mounts'] and not workers, 'BACKEND_ISOLATION_MISMATCH')
        verify_web_environment(app['Config']['Env'], self.config['runtime'])
        actual = dict(x.split('=', 1) for x in app['Config']['Env'])
        require(all(actual.get(k) == v for k, v in self.participation_document(image, smoke_user, smoke_port)['services']['backend']['environment'].items()), 'BACKEND_RUNTIME_CONFIG_MISMATCH')
        require({k: v for k, v in actual.items() if k in OPTIONAL_RUNTIME_KEYS}
                == {k: v for k, v in self.config['runtime'].items() if k in OPTIONAL_RUNTIME_KEYS},
                'BACKEND_RUNTIME_CONFIG_MISMATCH')

    def ready(self, image, *, smoke_port=None):
        port = smoke_port or self.port
        catalog_status = 503 if smoke_port else 401
        deadline = time.monotonic() + self.readiness_seconds
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        while time.monotonic() < deadline:
            try:
                for path in ('/health', '/db/health', '/version', '/miniapp/', '/api/guest/catalog'):
                    try:
                        response = opener.open(f'http://127.0.0.1:{port}' + path, timeout=3)
                    except urllib.error.HTTPError as exc:
                        response = exc
                    with response:
                        body = response.read(1024 * 1024)
                        require(response.status == (catalog_status if path.startswith('/api/') else 200), 'HTTP_SMOKE_FAILED')
                    if path in ('/health', '/db/health'):
                        require(json.loads(body).get('status') == 'ok', 'HEALTH_BODY_INVALID')
                    elif path == '/version':
                        value = json.loads(body)
                        require(value.get('version') == image['revision'] and value.get('env') == 'staging'
                                and value.get('service') == 'backend', 'VERSION_MISMATCH')
                    elif path == '/miniapp/':
                        require(b'<html' in body.lower() and b'<script' in body.lower(), 'MINIAPP_BUNDLE_MISSING')
                        assets = re.findall(rb'(?:src|href)="(/miniapp/assets/[^"]+)"', body)
                        require(assets, 'MINIAPP_ASSETS_MISSING')
                        for asset in assets:
                            with opener.open(f'http://127.0.0.1:{port}' + asset.decode(), timeout=3) as resource:
                                require(resource.status == 200 and len(resource.read(1024 * 1024)) > 32, 'MINIAPP_ASSET_FAILED')
                return
            except (OSError, ValueError, Refused):
                time.sleep(1)
        raise Refused('READINESS_FAILED')

    def backup(self, binding):
        require(self.binding_matches(binding), 'POSTGRES_BINDING_CHANGED')
        path = self.root / ('backup-' + time.strftime('%Y%m%dT%H%M%SZ', time.gmtime()) + '-' + uuid.uuid4().hex[:8] + '.dump')
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        try:
            with os.fdopen(fd, 'wb') as out:
                raw = self.compose('exec', '-T', 'postgres', 'pg_dump', '-U', 'hookah', '-d', 'hookah', '-Fc', timeout=300)
                out.write(raw); out.flush(); os.fsync(out.fileno())
            self.compose('exec', '-T', 'postgres', 'pg_restore', '--list', payload=raw)
            record = {'path': str(path), 'sha256': hashlib.sha256(raw).hexdigest(), 'bytes': len(raw), 'binding': binding}
            atomic(path.with_suffix('.json'), record)
            return record
        except BaseException:
            # Keep failed artifacts for diagnosis; they have no successful sidecar.
            raise

    def state(self):
        return private_json(self.state_file) if self.state_file.exists() else None

    def save(self, state):
        atomic(self.state_file, state)
        atomic(self.root / ('operation-' + state['operation'] + '.json'), state)

    def config_binding(self):
        return digest({k: v for k, v in self.config.items() if k != 'runtime'})

    def apply(self, action, record=None, review=None, apply_config=False):
        self.host_check()
        state = self.state()
        if action == 'status':
            return {'status': state['status'] if state else 'NOT_INSTALLED',
                    'operation': state['operation'] if state else None,
                    **({'phase': state['phase'], 'smoke_port': state.get('smoke_port')}
                       if state and state.get('action') == 'participation-cutover' else {}),
                    'intended_image': state['target']['image'] if state else None,
                    'containers': [{'id': i['Id'], 'service': i['Config']['Labels'].get('com.docker.compose.service'),
                                    'running': i['State']['Running']} for i in self.containers()]}
        require(not (state and state.get('action') == 'participation-cutover' and state['status'] != 'SUCCESS'),
                'PARTICIPATION_CUTOVER_IN_PROGRESS')
        require(action in ('install', 'deploy', 'reconcile', 'rollback', 'backup'), 'ACTION_INVALID')
        if state:
            require(state['config_binding'] == self.config_binding(), 'DATABASE_OR_HOST_CONFIG_CHANGED')
            require(state['runtime_hash'] == digest(self.config['runtime']) or (action == 'deploy' and apply_config), 'RUNTIME_CONFIG_CHANGED_USE_APPLY_CONFIG')
            require(self.compose_file.exists() and digest(private_json(self.compose_file)) == state['compose_hash'], 'COMPOSE_CHANGED')
        if action in ('backup', 'reconcile', 'rollback'):
            require(state and state.get('binding'), 'DATABASE_BINDING_NOT_ESTABLISHED_MANUAL_INSPECTION_REQUIRED')
        if action == 'backup':
            return {'status': 'BACKUP_VERIFIED', **self.backup(state['binding'])}
        if action == 'reconcile':
            # No replay: accept only the exact intended running result after fresh checks.
            self.observe(state['target'], state['binding']); self.ready(state['target'])
            state['status'] = 'SUCCESS'; state.pop('error', None); self.save(state)
            return {'status': 'SUCCESS', 'operation': state['operation']}
        if action == 'rollback':
            require(state.get('previous') and state['previous']['manifest'] == state['target']['manifest'], 'SCHEMA_ROLLBACK_FORBIDDEN')
            require(state['runtime_hash'] == state.get('previous_runtime_hash'), 'CONFIG_ROLLBACK_REQUIRES_MANUAL_REVIEW')
            require(self.binding_matches(state['binding']) and self.history() == history_for(state['previous']['manifest']), 'ROLLBACK_DATABASE_NOT_PROVEN')
            target = self.candidate({k: state['previous'][k] for k in ('image', 'revision', 'ci_run')})
            require(target == state['previous'], 'ROLLBACK_IMAGE_CHANGED')
        else:
            require(not state or state['status'] == 'SUCCESS', 'UNFINISHED_OPERATION_RECONCILE_REQUIRED')
            require(action != 'deploy' or state, 'INSTALL_REQUIRED')
            target = self.candidate(record)
            if state:
                self.observe(state['target'], state['binding']) if not apply_config else self.check_previous(state)
                if action == 'install':
                    require(target == state['target'] and state['runtime_hash'] == digest(self.config['runtime']), 'ALREADY_INSTALLED_USE_DEPLOY')
                    self.ready(target)
                    return {'status': 'SUCCESS', 'operation': state['operation'], 'unchanged': True}
                compatibility(state['target']['manifest'], target['manifest'], review)
            else:
                require(len(target['manifest']) == 126, 'INITIAL_INSTALL_REQUIRES_EXACT_V126')
                require(self.config['runtime']['TELEGRAM_BOT_ENABLED'] == 'false', 'INITIAL_TELEGRAM_MUST_BE_OFF')
                require(not self.containers(), 'INITIAL_PROJECT_EXISTS')
                for kind, name in [('volume', self.project + '_pgdata'), ('network', self.project + '_default')]:
                    existing = self.run(['docker', kind, 'ls', '--format', '{{.Name}}']).decode().splitlines()
                    require(name not in existing, 'INITIAL_RESOURCE_EXISTS')
                pg = self.inspect_image(self.config['postgres_image'])
                require('PG_MAJOR=17' in pg['Config']['Env'], 'POSTGRES_17_REQUIRED')
        require(WEB_KEYS.isdisjoint(self.config['runtime']) or len(target['manifest']) in (160, UNIFIED_TARGET, DUTY_TARGET, VISIBILITY_TARGET),
                'WEB_AUTH_REQUIRES_V160')
        require(PROVIDER_KEYS.isdisjoint(self.config['runtime']) or len(target['manifest']) in (UNIFIED_TARGET, DUTY_TARGET, VISIBILITY_TARGET),
                'PROVIDER_SCHEMA_REQUIRED')
        old_pdf = bool(state and self.compose_file.exists() and 'pdf-worker' in private_json(self.compose_file)['services'])
        require(self.config['runtime'].get(BRANDING_FLAG) != 'true' or len(target['manifest']) >= VENUE_BRANDING_SCHEMA,
                'BRANDING_REQUIRES_SCHEMA_V150')
        new_pdf = self.config['runtime'].get(PDF_FLAG) == 'true'
        require(not old_pdf or new_pdf, 'PDF_WORKER_TOPOLOGY_DOWNGRADE_REQUIRES_REVIEW')
        if new_pdf:
            require(target.get('pdf_worker') == 1, 'PDF_WORKER_IMAGE_CAPABILITY_REQUIRED')
        if new_pdf and not old_pdf:
            require(action == 'deploy' and apply_config, 'PDF_WORKER_TOPOLOGY_ADMISSION_REQUIRED')
            names = self.run(['docker', 'volume', 'ls', '--format', '{{.Name}}']).decode().splitlines()
            require(self.project + '_pdf_ipc' not in names, 'PDF_IPC_RESOURCE_ALREADY_EXISTS')
        doc = self.document(target)
        operation = {'status': 'APPLYING', 'operation': uuid.uuid4().hex, 'action': action, 'target': target,
                     'previous': state['target'] if state else None,
                     'previous_runtime_hash': state['runtime_hash'] if state else None,
                     'config_binding': self.config_binding(), 'runtime_hash': digest(self.config['runtime']),
                     'compose_hash': digest(doc), 'binding': state['binding'] if state else None}
        # Durable intent before first app/DB write. A crash leaves APPLYING, which blocks deploy.
        self.save(operation)
        try:
            atomic(self.compose_file, doc)
            if not state:
                self.compose('up', '-d', '--no-build', '--pull', 'never', '--wait', '--wait-timeout', '90', 'postgres')
                operation['binding'] = self.binding(); self.save(operation)
                require(self.history() == [], 'INITIAL_DATABASE_NOT_EMPTY')
            if state and target['manifest'] != state['target']['manifest']:
                # Quiesce this app before the consistent snapshot. Other projects
                # keep running; no down/volume/database operation is involved.
                self.compose('stop', '--timeout', '30', 'backend')
                operation['backup'] = self.backup(operation['binding']); self.save(operation)
            if new_pdf:
                self.compose('up', '-d', '--no-build', '--pull', 'never', '--no-deps', '--force-recreate',
                             '--wait', '--wait-timeout', '30', 'pdf-worker')
            self.compose('up', '-d', '--no-build', '--pull', 'never', '--no-deps', '--force-recreate', 'backend')
            self.ready(target)
            self.observe(target, operation['binding'])
            operation['status'] = 'SUCCESS'; self.save(operation)
            return {'status': 'SUCCESS', 'operation': operation['operation'], 'schema': len(target['manifest']),
                    'image': target['image'], 'telegram': self.config['runtime']['TELEGRAM_BOT_ENABLED']}
        except BaseException as exc:
            operation['status'] = 'UNKNOWN'
            operation['error'] = str(exc) if isinstance(exc, Refused) else type(exc).__name__
            self.save(operation)
            raise

    def check_smoke_port(self, port):
        require(type(port) is int and 1 <= port <= 65535, 'CUTOVER_SMOKE_PORT_REQUIRED')
        require(port not in (self.port, 18080), 'CUTOVER_SMOKE_PORT_RESERVED')

    def require_free_smoke_port(self, port):
        try:
            with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
                probe.bind(('127.0.0.1', port))
        except OSError as exc:
            raise Refused('CUTOVER_SMOKE_PORT_UNAVAILABLE') from exc
        # Docker can publish via NAT without a host listener.
        ids = self.run(['docker', 'ps', '--quiet', '--no-trunc']).decode().splitlines()
        if ids:
            published = self.run(['docker', 'inspect', '--type', 'container',
                                  '--format', '{{json .NetworkSettings.Ports}}', *ids]).decode().splitlines()
            require(len(published) == len(ids), 'CUTOVER_SMOKE_PORT_INVENTORY_INCOMPLETE')
            for line in published:
                ports = json.loads(line) or {}
                require(all(binding['HostPort'] != str(port)
                            for endpoint, bindings in ports.items() if endpoint.endswith('/tcp')
                            for binding in (bindings or [])), 'CUTOVER_SMOKE_PORT_UNAVAILABLE')

    def participation_document(self, image, smoke_user, smoke_port):
        doc = self.document(image)
        if smoke_user:
            app = doc['services']['backend']
            app['ports'] = [f'127.0.0.1:{smoke_port}:8080']
            app['restart'] = 'no'
            app['environment'].update(STAGING_MAINTENANCE_MODE='V126_SMOKE',
                                      STAGING_MAINTENANCE_ALLOWED_USER_IDS=smoke_user,
                                      STAGING_MAINTENANCE_ALLOWED_CHAT_IDS=smoke_user)
        return doc

    def participation_backends(self):
        return [c for c in self.containers() if c['Config']['Labels']['com.docker.compose.service'] == 'backend']

    def quiet_database(self, state, *, migrated=False):
        reference = state['target' if migrated else 'previous']
        history = self.history()
        transition = state.get('strict_transition')
        if transition in RESUMABLE_BROWSER_CUTOVERS and state['phase'] == 'START' and not migrated:
            # A stopped, already bound target can have committed either Flyway step.
            reference = state['target']
            require(len(state['previous']['manifest']) <= len(history) <= len(reference['manifest']),
                    'CUTOVER_SOURCE_DATABASE_CHANGED')
            expected = history_for(reference['manifest'])[:len(history)]
        else:
            expected = history_for(reference['manifest'])
        require(self.binding_matches(state['binding']) and history == expected, 'CUTOVER_SOURCE_DATABASE_CHANGED')
        require(self.db("SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() "
                        "AND backend_type='client backend' AND pid<>pg_backend_pid()") == '0',
                'CUTOVER_DATABASE_CLIENT_REMAINS')
        network = json.loads(self.run(['docker', 'network', 'inspect', self.project + '_default']))[0]
        require(set(network['Containers']) == {state['binding']['container']}, 'CUTOVER_NETWORK_NOT_QUIESCENT')
        if transition in RESUMABLE_BROWSER_CUTOVERS:
            require(self.db("SELECT NOT pg_is_in_recovery() AND NOT EXISTS (SELECT FROM pg_prepared_xacts "
                            "WHERE database=current_database()) AND NOT EXISTS (SELECT FROM pg_subscription "
                            "WHERE subdbid=(SELECT oid FROM pg_database WHERE datname=current_database()) "
                            "AND subenabled)") == 't', 'BROWSER_DATABASE_NOT_QUIESCENT')
            if transition == DUTY_CUTOVER:
                files = self.cutover_files(DUTY_SQL, 'DUTY')
                checks = DUTY_TARGET_CHECKS if len(history) == DUTY_TARGET else DUTY_SOURCE_CHECKS
                self.verify_cutover_sql(files, checks, DUTY_SOURCE, 'DUTY')
                return
            if transition == VISIBILITY_CUTOVER:
                files = self.cutover_files(VISIBILITY_SQL, 'VISIBILITY')
                checks = VISIBILITY_TARGET_CHECKS if len(history) == VISIBILITY_TARGET else VISIBILITY_SOURCE_CHECKS
                self.verify_cutover_sql(files, checks, VISIBILITY_SOURCE, 'VISIBILITY')
                return
            if transition == UNIFIED_CUTOVER:
                files = self.cutover_files(UNIFIED_SQL, 'UNIFIED')
                checks = UNIFIED_TARGET_CHECKS if len(history) == UNIFIED_TARGET else UNIFIED_SOURCE_CHECKS
                if len(history) == UNIFIED_PARTIAL:
                    checks = UNIFIED_PARTIAL_CHECKS
                    files['unified-account-pristine.sql'] = (
                        b'\\set unified_partial_161 1\n' + files['unified-account-pristine.sql'])
                self.verify_cutover_sql(files, checks, UNIFIED_SOURCE, 'UNIFIED')
                return
            files = self.cutover_files(BROWSER_SQL, 'BROWSER')
            checks = BROWSER_TARGET_CHECKS if len(history) == 160 else BROWSER_SOURCE_CHECKS
            if len(history) == 159:
                files['browser-access-pristine.sql'] = b'\\set browser_partial_159 1\n' + files['browser-access-pristine.sql']
                checks = (*checks, 'user-identity-schema.sql', 'browser-access-pristine.sql')
            self.verify_cutover_sql(files, checks, 158, 'BROWSER')

    def cutover_backend(self, target, user=None, smoke_port=None):
        apps = self.participation_backends()
        require(len(apps) == 1 and apps[0]['Image'] == target['id'], 'CUTOVER_BACKEND_IDENTITY_CHANGED')
        app = apps[0]
        expected = self.participation_document(target, user, smoke_port)['services']['backend']
        verify_web_environment(app['Config']['Env'], expected['environment'])
        env = dict(v.split('=', 1) for v in app['Config']['Env'])
        port = str(smoke_port or self.port)
        require(all(env.get(k) == v for k, v in expected['environment'].items())
                and app['Config']['Labels'].get('com.docker.compose.project.working_dir') == str(self.root)
                and app['HostConfig']['RestartPolicy']['Name'] == expected['restart']
                and app['HostConfig']['PortBindings'] == {'8080/tcp': [{'HostIp': '127.0.0.1', 'HostPort': port}]},
                'CUTOVER_BACKEND_CONFIGURATION_CHANGED')
        return app

    def verify_participation_backup(self, st):
        backup = st['backup']
        path = Path(backup['path'])
        require(path.parent == self.root and path.resolve() == path and backup['binding'] == st['binding']
                and private_json(path.with_suffix('.json')) == backup
                and hashlib.sha256(path.read_bytes()).hexdigest() == backup['sha256'], 'CUTOVER_BACKUP_CHANGED')

    def participation_history(self):
        # Keep full historical Flyway records, including installation timestamps/ranks.
        return self.db("SELECT md5(jsonb_agg(to_jsonb(h) ORDER BY installed_rank)::text) "
                       "FROM flyway_schema_history h WHERE version::int <= 143")

    def cutover_files(self, checksums, label):
        files = {}
        for name, checksum in checksums.items():
            path = self.root / name
            st = path.lstat()
            require(stat.S_ISREG(st.st_mode) and st.st_uid == os.geteuid()
                    and not st.st_mode & 0o077, label + '_CUTOVER_SQL_NOT_PRIVATE')
            raw = path.read_bytes()
            require(hashlib.sha256(raw).hexdigest() == checksum, label + '_CUTOVER_SQL_CHANGED')
            files[name] = raw
        return files

    def cutover_query(self, files, name, source):
        return self.compose('exec', '-T', 'postgres', 'psql', '-XqAtw', '-v', 'ON_ERROR_STOP=1',
                            '-v', f'cutover_from={source}', '-U', 'hookah', '-d', 'hookah',
                            payload=files[name])

    def cutover_inventory(self, files, name, source):
        result = self.cutover_query(files, name, source)
        require(bool(result.strip()), 'CUTOVER_EMPTY_INVENTORY')
        return hashlib.sha256(result).hexdigest()

    def verify_cutover_sql(self, files, checks, source, label):
        for name in checks:
            require(self.cutover_query(files, name, source).strip() == b't',
                    label + '_CUTOVER_SCHEMA_OR_OPERATIONS_CHANGED')

    def sql_cutover_checks(self, st):
        target = st['target']
        if st['strict_transition'] == DUTY_CUTOVER:
            duty_cutover_manifests(st['previous']['manifest'], target['manifest'])
            source, label, pins = DUTY_SOURCE, 'DUTY', DUTY_SQL
            inventory_name = 'personal-duty-inventory.sql'
            checks = DUTY_TARGET_CHECKS
        elif st['strict_transition'] == VISIBILITY_CUTOVER:
            visibility_cutover_manifests(st['previous']['manifest'], target['manifest'])
            source, label, pins = VISIBILITY_SOURCE, 'VISIBILITY', VISIBILITY_SQL
            inventory_name = 'staff-today-inventory.sql'
            checks = VISIBILITY_TARGET_CHECKS
        elif st['strict_transition'] == UNIFIED_CUTOVER:
            unified_cutover_manifests(st['previous']['manifest'], target['manifest'])
            source, label, pins = UNIFIED_SOURCE, 'UNIFIED', UNIFIED_SQL
            inventory_name = 'unified-account-inventory.sql'
            checks = UNIFIED_TARGET_CHECKS
        elif st['strict_transition'] == BROWSER_CUTOVER:
            browser_cutover_manifests(st['previous']['manifest'], target['manifest'])
            source, label, pins = 158, 'BROWSER', BROWSER_SQL
            inventory_name = 'browser-access-inventory.sql'
            checks = BROWSER_TARGET_CHECKS
        elif st['strict_transition'] == SPLIT_BILLS_CUTOVER:
            split_bills_cutover_manifests(st['previous']['manifest'], target['manifest'])
            source, label, pins = 155, 'SPLIT_BILLS', SPLIT_BILLS_SQL
            inventory_name = 'split-bills-inventory.sql'
            checks = (*SPLIT_BILLS_SOURCE_CHECKS, 'split-bills-schema.sql', 'split-bills-pristine.sql')
        else:
            require(st['strict_transition'] == BILLING_CUTOVER, 'CUTOVER_OPTIONS_INVALID')
            billing_cutover_manifests(st['previous']['manifest'], target['manifest'])
            source, label, pins = 150, 'BILLING', BILLING_CUTOVER_SQL
            inventory_name = 'participation-inventory.sql'
            checks = ('billing-corrections-schema.sql', 'billing-corrections-pristine.sql')
        files = self.cutover_files(pins, label)

        def inventory():
            return self.cutover_inventory(files, inventory_name, source)

        def verify():
            require(inventory() == st['historical_rows'], 'CUTOVER_HISTORICAL_ROWS_CHANGED')
            self.verify_cutover_sql(files, checks, source, label)

        return inventory, verify

    def reservation_cutover_inventory(self):
        return self.db("""
            SELECT row_to_json(s)::text FROM (
                SELECT
                    (SELECT encode(sha256(convert_to(jsonb_agg(to_jsonb(h) ORDER BY installed_rank)::text,
                                                     'UTF8')), 'hex')
                     FROM public.flyway_schema_history h WHERE version::int <= 152) AS history,
                    (SELECT encode(sha256(convert_to(COALESCE(string_agg(
                         (to_jsonb(b)-'open_period_agreed')::text, E'\\n' ORDER BY id), ''), 'UTF8')), 'hex')
                     FROM public.bookings b) AS bookings
            ) s
        """)

    def verify_reservation_cutover(self, st):
        require(self.reservation_cutover_inventory() == st['historical_rows'],
                'CUTOVER_HISTORICAL_ROWS_CHANGED')
        require(self.db("""
            SELECT (EXISTS (
                SELECT 1 FROM pg_constraint WHERE conrelid='public.bookings'::regclass
                  AND conname='booking_table_interval_valid' AND contype='c' AND convalidated
            ) AND NOT EXISTS (
                SELECT 1 FROM pg_constraint WHERE conrelid='public.bookings'::regclass
                  AND conname='booking_table_interval'
            ) AND NOT EXISTS (
                SELECT 1 FROM public.bookings WHERE open_period_agreed IS DISTINCT FROM FALSE
            ))::text
        """) == 'true', 'RESERVATION_CUTOVER_SCHEMA_OR_DATA_CHANGED')

    def operational_visit_inventory(self):
        # Compare the source projection, including the full Flyway receipts for V1–V153.
        relations = {
            'flyway_schema_history': ((), 'WHERE version::int <= 153'),
            'visits': (('operational_arrived_at', 'operational_ended_at', 'operational_party_size'), ''),
            'orders': (('operational_visit_id',), ''),
            'bookings': ((), ''),
            'table_seatings': ((), ''),
            'table_sessions': ((), ''),
            'tab': ((), ''),
            'tab_member': ((), ''),
            'order_batches': ((), ''),
            'order_batch_items': ((), ''),
            'venue_accounting_shifts': ((), ''),
            'venue_accounting_sales': ((), ''),
            'venue_accounting_events': ((), ''),
        }
        fields = []
        for table, (new_columns, where) in relations.items():
            row = 'to_jsonb(r)' + ''.join(f" - '{column}'" for column in new_columns)
            fields.append(
                f"'{table}', (SELECT encode(sha256(convert_to(COALESCE(string_agg("
                "entry, chr(10) ORDER BY entry COLLATE \"C\"), ''), 'UTF8')), 'hex') FROM "
                f"(SELECT ({row})::text AS entry FROM public.{table} r {where}) scoped)"
            )
        return self.db("SET TIME ZONE 'UTC'; SELECT jsonb_build_object(" + ','.join(fields) + ")::text").splitlines()[-1]

    def verify_operational_visit_cutover(self, st):
        require(self.operational_visit_inventory() == st['historical_rows'],
                'CUTOVER_HISTORICAL_ROWS_CHANGED')
        require(self.db("""
            SELECT (
                (SELECT count(*) FROM pg_constraint WHERE convalidated AND (
                    (conrelid='public.visits'::regclass AND conname IN
                        ('visits_operational_interval', 'uq_visits_venue_id')) OR
                    (conrelid='public.orders'::regclass AND conname IN
                        ('fk_orders_operational_visit', 'chk_orders_operational_location'))
                )) = 4
                AND EXISTS (
                    SELECT 1 FROM pg_index WHERE indexrelid=to_regclass('public.uq_orders_active_operational_visit')
                      AND indrelid='public.orders'::regclass AND indisunique AND indisvalid AND indpred IS NOT NULL
                )
                AND NOT EXISTS (SELECT 1 FROM public.visits WHERE operational_arrived_at IS NOT NULL
                    OR operational_ended_at IS NOT NULL OR operational_party_size IS NOT NULL)
                AND NOT EXISTS (SELECT 1 FROM public.orders WHERE operational_visit_id IS NOT NULL
                    OR table_id IS NULL OR table_session_id IS NULL)
                AND NOT EXISTS (SELECT 1 FROM public.staff_order_submissions)
            )::text
        """) == 'true', 'OPERATIONAL_VISIT_CUTOVER_SCHEMA_OR_DATA_CHANGED')

    def open_strict_product(self, st, target, product, verify):
        apps = self.participation_backends()
        require(len(apps) <= 1, 'CUTOVER_UNKNOWN_WRITER')
        if apps and apps[0]['Id'] == st['smoke_container']:
            smoke = self.cutover_backend(target, st['smoke_user'], st['smoke_port'])
            self.run(['docker', 'update', '--restart=no', smoke['Id']])
            if smoke['State']['Running']:
                self.run(['docker', 'stop', '--time', '30', smoke['Id']])
            self.run(['docker', 'rm', smoke['Id']])
            apps = self.participation_backends()
            require(not apps, 'CUTOVER_SMOKE_WRITER_REMAINS')

        if not apps:
            self.quiet_database(st, migrated=True)
            verify()
            atomic(self.compose_file, product)
            self.compose('up', '--no-start', '--no-deps', '--pull', 'never', 'backend')

        require(digest(private_json(self.compose_file)) == digest(product), 'CUTOVER_COMPOSE_CHANGED')
        app = self.cutover_backend(target)
        require(app['Id'] != st['smoke_container'], 'CUTOVER_SMOKE_WRITER_REMAINS')
        if app['State']['Status'] == 'created':
            if st.get('strict_transition') in (SPLIT_BILLS_CUTOVER, *RESUMABLE_BROWSER_CUTOVERS):
                self.verify_participation_backup(st)
            self.quiet_database(st, migrated=True)
            verify()
            self.run(['docker', 'start', app['Id']])
        else:
            require(app['State']['Running'], 'CUTOVER_PRODUCT_OUTCOME_UNKNOWN')

    def begin_participation(self, st, record, user, smoke_port, *, strict=None, attempt=None):
        self.check_smoke_port(smoke_port)
        self.require_free_smoke_port(smoke_port)
        old = st['target']
        require(digest(private_json(self.compose_file)) == st['compose_hash'], 'CUTOVER_SOURCE_MISMATCH')
        if strict == BILLING_CUTOVER:
            require(len(old['manifest']) == 150 and digest(old['manifest']) == BILLING_CUTOVER_MANIFESTS[0],
                    'CUTOVER_SOURCE_MISMATCH')
            self.cutover_files(BILLING_CUTOVER_SQL, 'BILLING')
        elif strict == RESERVATION_CUTOVER:
            require(len(old['manifest']) == 152 and digest(old['manifest']) == RESERVATION_CUTOVER_MANIFESTS[0],
                    'CUTOVER_SOURCE_MISMATCH')
        elif strict == OPERATIONAL_VISIT_CUTOVER:
            require(len(old['manifest']) == 153 and digest(old['manifest']) == OPERATIONAL_VISIT_MANIFESTS[0],
                    'CUTOVER_SOURCE_MISMATCH')
        elif strict == DUTY_CUTOVER:
            require(len(old['manifest']) == DUTY_SOURCE and digest(old['manifest']) == DUTY_MANIFESTS[0],
                    'CUTOVER_SOURCE_MISMATCH')
            files = self.cutover_files(DUTY_SQL, 'DUTY')
        elif strict == VISIBILITY_CUTOVER:
            require(len(old['manifest']) == VISIBILITY_SOURCE and digest(old['manifest']) == VISIBILITY_MANIFESTS[0],
                    'CUTOVER_SOURCE_MISMATCH')
            files = self.cutover_files(VISIBILITY_SQL, 'VISIBILITY')
        elif strict == UNIFIED_CUTOVER:
            require(len(old['manifest']) == UNIFIED_SOURCE and digest(old['manifest']) == UNIFIED_MANIFESTS[0],
                    'CUTOVER_SOURCE_MISMATCH')
            files = self.cutover_files(UNIFIED_SQL, 'UNIFIED')
        elif strict == BROWSER_CUTOVER:
            require(len(old['manifest']) == 158 and digest(old['manifest']) == BROWSER_MANIFESTS[0],
                    'CUTOVER_SOURCE_MISMATCH')
            files = self.cutover_files(BROWSER_SQL, 'BROWSER')
        elif strict == SPLIT_BILLS_CUTOVER:
            require(len(old['manifest']) == 155 and digest(old['manifest']) == SPLIT_BILLS_MANIFESTS[0],
                    'CUTOVER_SOURCE_MISMATCH')
            files = self.cutover_files(SPLIT_BILLS_SQL, 'SPLIT_BILLS')
        else:
            require(participation_identity(old) == PARTICIPATION_SOURCE, 'CUTOVER_SOURCE_MISMATCH')
        require(self.config['runtime'].get(PDF_FLAG) == 'true', 'CUTOVER_PDF_REQUIRED')
        if strict in RESUMABLE_BROWSER_CUTOVERS:
            require(WEB_KEYS <= self.config['runtime'].keys(), 'WEB_AUTH_SETTINGS_REQUIRED')
            self.check_previous(st)
        else:
            self.observe(old, st['binding'])
        self.ready(old)
        if strict:
            require(type(attempt) is int and attempt > 0 and record and record['revision'] != old['revision']
                    and record['image'] != old['image'], 'CUTOVER_CANDIDATE_MISMATCH')
        else:
            require(record and record.get('ci_run') == 45891729670 and record.get('revision') == PARTICIPATION_TARGET[0]
                    and record.get('image') == 'ghcr.io/koteev-m/hookah_bot/backend@' + PARTICIPATION_TARGET[1],
                    'CUTOVER_CANDIDATE_MISMATCH')
        source_info = self.inspect_image(old['image'], pull=False)
        labels = source_info['Config'].get('Labels', {})
        require(source_info['Id'] == old['id'] and labels.get('org.opencontainers.image.revision') == old['revision']
                and labels.get('org.opencontainers.image.source') == SOURCE, 'CUTOVER_SOURCE_IMAGE_CHANGED')
        require(re.fullmatch(r'17[0-9]{4}', self.db('SHOW server_version_num')),
                'CUTOVER_POSTGRES_17_REQUIRED')
        new = self.candidate(record, expected_attempt=attempt if strict else 2)
        if strict == BILLING_CUTOVER:
            billing_cutover_manifests(old['manifest'], new['manifest'])
        elif strict == RESERVATION_CUTOVER:
            reservation_cutover_manifests(old['manifest'], new['manifest'])
        elif strict == OPERATIONAL_VISIT_CUTOVER:
            operational_visit_cutover_manifests(old['manifest'], new['manifest'])
        elif strict == DUTY_CUTOVER:
            duty_cutover_manifests(old['manifest'], new['manifest'])
            self.verify_cutover_sql(files, DUTY_SOURCE_CHECKS, DUTY_SOURCE, 'DUTY')
        elif strict == VISIBILITY_CUTOVER:
            visibility_cutover_manifests(old['manifest'], new['manifest'])
            self.verify_cutover_sql(files, VISIBILITY_SOURCE_CHECKS, VISIBILITY_SOURCE, 'VISIBILITY')
        elif strict == UNIFIED_CUTOVER:
            unified_cutover_manifests(old['manifest'], new['manifest'])
            self.verify_cutover_sql(files, UNIFIED_SOURCE_CHECKS, UNIFIED_SOURCE, 'UNIFIED')
        elif strict == BROWSER_CUTOVER:
            browser_cutover_manifests(old['manifest'], new['manifest'])
            self.verify_cutover_sql(files, BROWSER_SOURCE_CHECKS, 158, 'BROWSER')
        elif strict == SPLIT_BILLS_CUTOVER:
            split_bills_cutover_manifests(old['manifest'], new['manifest'])
            self.verify_cutover_sql(files, SPLIT_BILLS_SOURCE_CHECKS, 155, 'SPLIT_BILLS')
        else:
            require(participation_identity(new) == PARTICIPATION_TARGET and new['manifest'][:143] == old['manifest'],
                    'CUTOVER_TARGET_MISMATCH')
        self.require_free_smoke_port(smoke_port)
        st = dict(status='APPLYING', operation=uuid.uuid4().hex, action='participation-cutover', phase='FENCE', target=new,
                  previous=old, binding=st['binding'], runtime_hash=digest(self.config['runtime']),
                  previous_runtime_hash=st['runtime_hash'], config_binding=st['config_binding'],
                  compose_hash=st['compose_hash'], smoke_user=user, smoke_port=smoke_port,
                  old_backend=self.participation_backends()[0]['Id'])
        if strict:
            st.update(strict_transition=strict, ci_attempt=attempt)
        self.save(st)
        return st

    def participation(self, action, record, user, operation, *, smoke_port=None, strict=None, attempt=None,
                      restored_backup_sha256=None):
        self.host_check()
        st = self.state()
        require((strict is None and attempt is None) or
                (strict in STRICT_CUTOVERS and type(attempt) is int and attempt > 0),
                'CUTOVER_OPTIONS_INVALID')
        expected = self.config['runtime']
        if strict == UNIFIED_CUTOVER:
            # The existing V160 runtime, including its original web key, must match exactly.
            expected = {k: v for k, v in expected.items() if k not in PROVIDER_KEYS}
        elif strict == BROWSER_CUTOVER:
            # Verify the live V158 writer against its original private runtime, then pin both new settings.
            expected = {k: v for k, v in expected.items() if k not in WEB_KEYS}
        require(PROVIDER_KEYS.isdisjoint(expected) or strict in (DUTY_CUTOVER, VISIBILITY_CUTOVER)
                or (st and st.get('strict_transition') in (UNIFIED_CUTOVER, DUTY_CUTOVER, VISIBILITY_CUTOVER)),
                'PROVIDER_SCHEMA_REQUIRED')
        require(st and st['config_binding'] == self.config_binding() and
                st['runtime_hash'] == digest(expected), 'CUTOVER_CONFIG_CHANGED')
        if restored_backup_sha256 is not None:
            require(action == 'participation-cutover' and st.get('strict_transition') in EXTERNAL_RESTORE_CUTOVERS
                    and st.get('status') == 'APPLYING' and st.get('phase') == 'PREPARE'
                    and operation == st['operation'] and
                    re.fullmatch(r'[0-9a-f]{64}', restored_backup_sha256), 'CUTOVER_RESTORE_OPTIONS_INVALID')
        if (action == 'participation-open' and st.get('action') == 'participation-cutover'
                and st['status'] == 'SUCCESS' and st.get('phase') == 'COMPLETE'):
            require(operation == st['operation'] and record is None and user is None and smoke_port is None
                    and strict is None and attempt is None,
                    'CUTOVER_RESUME_ID_REQUIRED')
            require(digest(private_json(self.compose_file)) == st['compose_hash'], 'CUTOVER_COMPOSE_CHANGED')
            self.observe(st['target'], st['binding']); self.ready(st['target'])
            # Complete the operation copy if the process died between HT70's two atomic saves.
            self.save(st)
            return {'operation': operation, 'status': 'SUCCESS', 'phase': 'COMPLETE', 'smoke_port': st['smoke_port']}
        if st.get('action') != 'participation-cutover' or st['status'] == 'SUCCESS':
            require(action == 'participation-cutover' and st['status'] == 'SUCCESS' and not operation
                    and isinstance(user, str) and re.fullmatch(r'[1-9][0-9]{0,17}', user), 'CUTOVER_ADMISSION_REQUIRED')
            if strict:
                st = self.begin_participation(st, record, user, smoke_port, strict=strict, attempt=attempt)
            else:
                st = self.begin_participation(st, record, user, smoke_port)
        else:
            require(operation == st['operation'] and record is None and user is None and smoke_port is None
                    and strict is None and attempt is None,
                    'CUTOVER_RESUME_ID_REQUIRED')

        smoke_port = st.get('smoke_port')
        self.check_smoke_port(smoke_port)
        target, binding = st['target'], st['binding']
        inventory = self.participation_history
        verify = None
        requires_restore = st.get('strict_transition') in EXTERNAL_RESTORE_CUTOVERS
        if st.get('strict_transition') in (BILLING_CUTOVER, SPLIT_BILLS_CUTOVER, *RESUMABLE_BROWSER_CUTOVERS):
            inventory, verify = self.sql_cutover_checks(st)
        elif st.get('strict_transition') == RESERVATION_CUTOVER:
            reservation_cutover_manifests(st['previous']['manifest'], target['manifest'])
            inventory = self.reservation_cutover_inventory
            verify = lambda: self.verify_reservation_cutover(st)
        elif st.get('strict_transition') == OPERATIONAL_VISIT_CUTOVER:
            operational_visit_cutover_manifests(st['previous']['manifest'], target['manifest'])
            inventory = self.operational_visit_inventory
            verify = lambda: self.verify_operational_visit_cutover(st)
        else:
            require('strict_transition' not in st and participation_identity(target) == PARTICIPATION_TARGET
                    and participation_identity(st['previous']) == PARTICIPATION_SOURCE, 'CUTOVER_BINDING_CHANGED')
        require(self.binding_matches(binding), 'CUTOVER_BINDING_CHANGED')
        smoke = self.participation_document(target, st['smoke_user'], smoke_port)
        product = self.document(target)
        fenced = self.document(st['previous'])
        del fenced['services']['backend']
        # Only the two exact documents adjacent to a durable transition may occur across a crash.
        allowed = {st['compose_hash']}
        if st['phase'] == 'FENCE':
            self.require_free_smoke_port(smoke_port)
            allowed.add(digest(fenced))
        if st['phase'] == 'PREPARE':
            allowed.add(digest(smoke))
        if st['phase'] == 'OPENING':
            allowed.add(digest(product))
        require(digest(private_json(self.compose_file)) in allowed, 'CUTOVER_COMPOSE_CHANGED')
        require(action in ('participation-cutover', 'participation-open') and
                st['phase'] in ('FENCE', 'PREPARE', 'START', 'ACCEPTANCE', 'OPENING'), 'CUTOVER_PHASE_INVALID')
        require(action != 'participation-open' or st['phase'] in ('ACCEPTANCE', 'OPENING'), 'CUTOVER_NOT_ACCEPTED')
        if requires_restore and st['phase'] in ('START', 'ACCEPTANCE', 'OPENING'):
            require(st.get('restored_backup_sha256') == st['backup']['sha256'],
                    'CUTOVER_EXTERNAL_RESTORE_REQUIRED')
        if st.get('strict_transition') in (SPLIT_BILLS_CUTOVER, *RESUMABLE_BROWSER_CUTOVERS) and st['phase'] == 'ACCEPTANCE':
            # A resumed acceptance must still describe the closed, untouched target.
            self.verify_participation_backup(st)
            require(self.cutover_backend(target, st['smoke_user'], smoke_port)['Id'] == st['smoke_container'],
                    'CUTOVER_START_ID_CHANGED')
            if action == 'participation-cutover':
                self.ready(target, smoke_port=smoke_port)
                self.observe(target, binding, smoke_user=st['smoke_user'], smoke_port=smoke_port)
            verify()

        def checkpoint(phase):
            st['phase'] = phase
            self.save(st)

        if st['phase'] == 'FENCE':
            # A supervisor using the managed Compose file can no longer recreate the old writer.
            atomic(self.compose_file, fenced)
            for app in self.participation_backends():
                require(app['Id'] == st['old_backend'] and app['Image'] == st['previous']['id'], 'CUTOVER_UNKNOWN_WRITER')
                self.run(['docker', 'update', '--restart=no', app['Id']])
                self.run(['docker', 'stop', '--time', '30', app['Id']])
                self.run(['docker', 'rm', app['Id']])
            self.quiet_database(st)
            st['historical_rows'] = inventory()
            st['backup'] = self.backup(binding)
            st['compose_hash'] = digest(fenced)
            checkpoint('PREPARE')
            # Give the operator the fenced source recovery point to retain off-host.
            return {'operation': st['operation'], 'status': st['status'], 'phase': 'PREPARE',
                    'backup': st['backup']['path'], 'sha256': st['backup']['sha256'], 'smoke_port': smoke_port}
        if st['phase'] == 'PREPARE':
            self.require_free_smoke_port(smoke_port)
            self.quiet_database(st)
            self.verify_participation_backup(st)
            if requires_restore:
                proof = restored_backup_sha256 or st.get('restored_backup_sha256')
                require(proof == st['backup']['sha256'], 'CUTOVER_EXTERNAL_RESTORE_REQUIRED')
                st['restored_backup_sha256'] = proof
                self.save(st)
            if verify:
                require(inventory() == st['historical_rows'],
                        'CUTOVER_HISTORICAL_ROWS_CHANGED')
            atomic(self.compose_file, smoke)
            self.compose('up', '-d', '--no-deps', '--pull', 'never', '--wait', 'pdf-worker')
            self.compose('up', '--no-start', '--no-deps', '--pull', 'never', 'backend')
            app = self.cutover_backend(target, st['smoke_user'], smoke_port)
            require(app['State']['Status'] == 'created', 'CUTOVER_CREATED_BACKEND_REQUIRED')
            st['smoke_container'] = app['Id']
            st['compose_hash'] = digest(smoke)
            checkpoint('START')
        if st['phase'] == 'START':
            app = self.cutover_backend(target, st['smoke_user'], smoke_port)
            require(app['Id'] == st['smoke_container'], 'CUTOVER_START_ID_CHANGED')
            restart = (st.get('strict_transition') in RESUMABLE_BROWSER_CUTOVERS
                       and app['State']['Status'] == 'exited'
                       and not app['State']['Running'])
            if app['State']['Status'] == 'created' or restart:
                self.verify_participation_backup(st)
                self.quiet_database(st)
                if verify:
                    require(inventory() == st['historical_rows'],
                            'CUTOVER_HISTORICAL_ROWS_CHANGED')
                self.require_free_smoke_port(smoke_port)
                self.run(['docker', 'start', app['Id']])
            else:
                require(app['State']['Running'], 'CUTOVER_START_OUTCOME_UNKNOWN')
            self.ready(target, smoke_port=smoke_port)
            self.observe(target, binding, smoke_user=st['smoke_user'], smoke_port=smoke_port)
            if verify:
                verify()
            else:
                require(self.participation_history() == st['historical_rows'], 'CUTOVER_HISTORICAL_ROWS_CHANGED')
            checkpoint('ACCEPTANCE')
        if action == 'participation-open' and st['phase'] == 'ACCEPTANCE':
            self.ready(target, smoke_port=smoke_port)
            self.observe(target, binding, smoke_user=st['smoke_user'], smoke_port=smoke_port)
            st['accepted_at'] = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())
            checkpoint('OPENING')
        if st['phase'] == 'OPENING':
            require(action == 'participation-open', 'CUTOVER_OPEN_CONFIRMATION_REQUIRED')
            require(self.history() == history_for(target['manifest']), 'CUTOVER_HISTORY_CHANGED')
            if verify:
                self.open_strict_product(st, target, product, verify)
            else:
                atomic(self.compose_file, product)
                apps = self.participation_backends()
                if not apps or (len(apps) == 1 and apps[0]['Id'] == st['smoke_container']):
                    self.compose('up', '--no-start', '--no-deps', '--pull', 'never', 'backend')
                app = self.cutover_backend(target)
                if app['State']['Status'] == 'created':
                    self.run(['docker', 'start', app['Id']])
                else:
                    require(app['State']['Running'], 'CUTOVER_PRODUCT_OUTCOME_UNKNOWN')
            self.ready(target); self.observe(target, binding)
            st['compose_hash'] = digest(product)
            st['status'] = 'SUCCESS'
            checkpoint('COMPLETE')
        return {'operation': st['operation'], 'status': st['status'], 'phase': st['phase'], 'smoke_port': smoke_port}

    def check_previous(self, state):
        # Config changes are explicit; verify the old running environment before replacing it.
        desired = self.config
        old_doc = private_json(self.compose_file)
        require(digest(old_doc) == state['compose_hash'], 'COMPOSE_CHANGED')
        old_env = old_doc['services']['backend']['environment']
        old_runtime = {k: v for k, v in old_env.items() if k in RUNTIME_KEYS}
        require(digest(old_runtime) == state['runtime_hash'], 'PREVIOUS_RUNTIME_HASH_MISMATCH')
        if not WEB_KEYS.isdisjoint(old_runtime):
            require(all(old_runtime[k] == desired['runtime'].get(k) for k in WEB_KEYS), 'WEB_AUTH_ROTATION_FORBIDDEN')
        previous = dict(desired, runtime=old_runtime)
        validate_config(previous)
        self.config = previous
        try:
            self.observe(state['target'], state['binding'])
        finally:
            self.config = desired


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['init-config', 'inspect', 'verify-ci', 'install', 'deploy', 'status', 'backup', 'reconcile', 'rollback', 'participation-cutover', 'participation-open'])
    parser.add_argument('--directory', type=Path)
    parser.add_argument('--smoke-user')
    parser.add_argument('--smoke-port', type=int, help='loopback port for a new participation cutover')
    parser.add_argument('--operation')
    parser.add_argument('--strict-transition', choices=STRICT_CUTOVERS)
    parser.add_argument('--restored-backup-sha256', help='SHA-256 of the cold dump verified by off-host restore')
    parser.add_argument('--attempt', type=int)
    parser.add_argument('--candidate', type=Path)
    parser.add_argument('--compatibility-review', type=Path)
    parser.add_argument('--apply-config', action='store_true')
    parser.add_argument('--revision')
    parser.add_argument('--ci-run')
    parser.add_argument('--host')
    parser.add_argument('--postgres-image')
    parser.add_argument('--architecture', choices=['amd64', 'arm64'], default='amd64')
    parser.add_argument('--lock-wait', type=int, default=30)
    args = parser.parse_args()
    try:
        require(args.smoke_port is None or args.action == 'participation-cutover', 'CUTOVER_OPTIONS_INVALID')
        require(args.restored_backup_sha256 is None or
                (args.action == 'participation-cutover' and args.operation and args.strict_transition is None),
                'CUTOVER_RESTORE_OPTIONS_INVALID')
        require((args.strict_transition is None and args.attempt is None) or
                (args.action == 'participation-cutover' and args.strict_transition and args.attempt and args.attempt > 0),
                'CUTOVER_OPTIONS_INVALID')
        if args.action == 'verify-ci':
            result = verify_ci(args.revision or '', args.ci_run or '')
        else:
            require(args.directory is not None, 'DIRECTORY_REQUIRED')
            require(sys.platform == 'linux' and os.geteuid() == 0, 'LINUX_TRUSTED_SYSTEM_OPERATOR_REQUIRED')
            with shared_lock(wait=args.lock_wait) as lease:
                if args.action == 'init-config':
                    require(args.directory.is_dir() and args.directory.resolve() == args.directory
                            and args.directory.stat().st_uid == 0
                            and not args.directory.stat().st_mode & 0o077, 'PRIVATE_DIRECTORY_REQUIRED')
                    require(args.host == socket.gethostname(), 'WRONG_HOST')
                    require(not (args.directory / 'config.json').exists(), 'CONFIG_ALREADY_EXISTS')
                    c = {'host': args.host, 'architecture': args.architecture, 'postgres_image': args.postgres_image,
                         'postgres_password': secrets.token_hex(32), 'runtime': {
                             key: secrets.token_hex(32) for key in (
                                 'API_SESSION_JWT_SECRET', 'TELEGRAM_STAFF_CHAT_LINK_SECRET_PEPPER',
                                 'VENUE_STAFF_INVITE_SECRET_PEPPER')}}
                    c['runtime'].update(TELEGRAM_BOT_ENABLED='false', TELEGRAM_BOT_TOKEN='',
                                        TELEGRAM_BOT_USERNAME='', PLATFORM_OWNER_TELEGRAM_ID='')
                    validate_config(c)
                    atomic(args.directory / 'config.json', c)
                    print(json.dumps({'status': 'CONFIG_CREATED', 'telegram': 'false'}))
                    return 0
                runtime = Staging(args.directory, runner=partial(run, lease=lease))
                record = private_json(args.candidate) if args.candidate else None
                review = private_json(args.compatibility_review) if args.compatibility_review else None
                require(args.action not in ('install', 'deploy') or record is not None, 'CANDIDATE_REQUIRED')
                if args.action in ('participation-cutover', 'participation-open'):
                    require(not args.apply_config and review is None, 'CUTOVER_OPTIONS_INVALID')
                    options = (dict(strict=args.strict_transition, attempt=args.attempt)
                               if args.strict_transition else {})
                    if args.restored_backup_sha256 is not None:
                        options['restored_backup_sha256'] = args.restored_backup_sha256
                    result = runtime.participation(args.action, record, args.smoke_user, args.operation,
                                                   smoke_port=args.smoke_port, **options)
                elif args.action == 'inspect':
                    runtime.host_check()
                    require(record is not None, 'CANDIDATE_REQUIRED')
                    result = runtime.candidate(record)
                else:
                    result = runtime.apply(args.action, record, review, args.apply_config)
        print(json.dumps(result, sort_keys=True))
    except (Refused, OSError, ValueError, KeyError, TypeError) as exc:
        # No subprocess stderr, configuration, token or HTTP response is emitted.
        next_step = ('Read status and the cutover phase. Resume only the recorded operation ID; '
                     'keep traffic fenced on unexpected history or process identity.'
                     if args.action.startswith('participation-') or str(exc) == 'PARTICIPATION_CUTOVER_IN_PROGRESS'
                     else 'Read result.json and status; reconcile only a verified running result. Do not delete data or retry UNKNOWN.')
        print(json.dumps({'status': 'STOP', 'reason': str(exc) if isinstance(exc, Refused) else type(exc).__name__,
                          'next': next_step}))
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
