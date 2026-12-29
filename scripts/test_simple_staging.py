"""Focused portable tests: exact CI, migrations, boundaries, intent/recovery and locks."""
import copy
import contextlib
from email.message import Message
import http.client
import io
import json
import os
from pathlib import Path
import ssl
import stat
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import Mock, patch
import urllib.error
import urllib.response
import zipfile

import simple_staging as s


def config():
    return {'host': 'fixture', 'architecture': 'amd64', 'postgres_image': 'postgres@sha256:' + '1' * 64,
            'postgres_password': 'p' * 40, 'runtime': {
                'API_SESSION_JWT_SECRET': 's' * 40, 'TELEGRAM_STAFF_CHAT_LINK_SECRET_PEPPER': 't' * 40,
                'VENUE_STAFF_INVITE_SECRET_PEPPER': 'v' * 40, 'TELEGRAM_BOT_ENABLED': 'false',
                'TELEGRAM_BOT_TOKEN': '', 'TELEGRAM_BOT_USERNAME': '', 'PLATFORM_OWNER_TELEGRAM_ID': ''}}


def image(letter='a', count=126):
    return {'image': 'ghcr.io/koteev-m/hookah_bot/backend@sha256:' + letter * 64,
            'id': 'sha256:' + letter * 64, 'revision': letter * 40, 'ci_run': 1,
            'manifest': [{'version': n, 'script': f'V{n}__fixture.sql', 'sha256': str(n), 'checksum': n} for n in range(1, count + 1)],
            'ci': {'id': 1}}


def real_manifest(historical=False):
    root = Path(__file__).resolve().parents[1]
    location = 'backend/app/src/main/resources/db/migration/postgresql'
    raw = io.BytesIO()
    if historical:
        revision = 'ecb09601975678a41d89e5c824cc7812c7876481'
        names = subprocess.check_output(['git', '--no-optional-locks', '-C', str(root),
                                         'ls-tree', '--name-only', revision + ':' + location], text=True).splitlines()
    else:
        names = [p.name for p in (root / location).glob('*.sql')]
    with zipfile.ZipFile(raw, 'w') as out:
        for name in names:
            data = (subprocess.check_output(['git', '--no-optional-locks', '-C', str(root),
                                            'show', revision + ':' + location + '/' + name])
                    if historical else (root / location / name).read_bytes())
            out.writestr('db/migration/postgresql/' + name, data)
    return s.manifest(raw.getvalue())


def record(img):
    return {k: img[k] for k in ('image', 'revision', 'ci_run')}


class MemoryStaging(s.Staging):
    """Fake Docker transport; all install/update orchestration is production code."""
    def __init__(self, root):
        s.atomic(root / 'config.json', config())
        super().__init__(root, runner=self.command)
        self.calls = []
        self.images = {image(c)['image']: image(c) for c in 'abc'}
        self.items = []
        self.pg = None
        self.rows = []
        self.app = None
        self.payload = ['guest-existing-order']
        self.bad = False
        self.backups = []
        self.neighbor = {'container': 'clubs', 'volume': 'clubs_pg', 'data': ['sentinel']}

    def host_check(self): pass
    def command(self, argv, **kwargs):
        self.calls.append(argv)
        return b''
    def candidate(self, rec): return copy.deepcopy(self.images[rec['image']])
    def inspect_image(self, ref, **kwargs): return {'Config': {'Env': ['PG_MAJOR=17']}}
    def containers(self): return self.items
    def binding(self):
        s.require(self.pg is not None, 'POSTGRES_IDENTITY_UNKNOWN')
        return copy.deepcopy(self.pg)
    def binding_matches(self, recorded):
        return self.binding() == recorded
    def history(self): return copy.deepcopy(self.rows)
    def observe(self, target, binding):
        s.require(self.binding() == binding, 'POSTGRES_BINDING_CHANGED')
        s.require(self.history() == s.history_for(target['manifest']), 'DATABASE_HISTORY_MISMATCH')
        s.require(self.app == target['id'], 'BACKEND_IMAGE_NOT_RUNNING')
    def ready(self, target): s.require(not self.bad, 'READINESS_FAILED')
    def compose(self, *args, **kwargs):
        self.calls.append(list(args))
        if args[-1] == 'postgres':
            self.pg = {'container': 'db-original', 'system_id': 'system-original', 'volume': 'pg-original'}
            self.items = [{'postgres': True}]
        elif args[0] == 'up' and args[-1] == 'backend':
            target = self.state()['target']
            self.app = target['id']; self.rows = s.history_for(target['manifest'])
        return b''
    def backup(self, binding):
        self.calls.append(['backup'])
        self.backups.append(copy.deepcopy(self.payload))
        return {'path': 'fixture.dump', 'sha256': 'b' * 64}


def r2_config(jurisdiction='eu'):
    # Deliberately synthetic; no provider credentials or network calls.
    suffix = 'eu.' if jurisdiction == 'eu' else ''
    return {'STAFF_PHOTOS_R2_ENABLED': 'true',
            'STAFF_PHOTOS_R2_ENDPOINT': 'https://' + 'a' * 32 + '.' + suffix + 'r2.cloudflarestorage.com',
            'STAFF_PHOTOS_R2_BUCKET': 'hookah-tootah-media-staging-eu',
            'STAFF_PHOTOS_R2_ACCESS_KEY': 'fixture-access-key-only',
            'STAFF_PHOTOS_R2_SECRET_KEY': 'fixture-secret-key-only-' * 2,
            'STAFF_PHOTOS_R2_REGION': 'auto', 'STAFF_PHOTOS_R2_JURISDICTION': jurisdiction,
            'STAFF_PHOTOS_MAX_INPUT_BYTES': '5242880'}


class RuntimeStaging(MemoryStaging):
    """Capture the launched environment; exercise the real previous-backend observer."""
    def compose(self, *args, **kwargs):
        result = super().compose(*args, **kwargs)
        if args[0] == 'up' and args[-1] == 'backend':
            self.app_env = copy.deepcopy(s.private_json(self.compose_file)['services']['backend']['environment'])
        return result

    def observe(self, target, binding):
        app = {'Image': self.app, 'State': {'Running': True}, 'Mounts': [],
               'Config': {'Labels': {'com.docker.compose.service': 'backend'},
                          'Env': [k + '=' + v for k, v in self.app_env.items()]},
               'HostConfig': {'PortBindings': {'8080/tcp': [{'HostIp': '127.0.0.1', 'HostPort': '8080'}]}},
               'NetworkSettings': {'Networks': {'hookah-bot_default': {}}}}
        with patch.object(self, 'containers', return_value=[app]):
            s.Staging.observe(self, target, binding)


class PostgresBindingTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name).resolve()
        s.atomic(root / 'config.json', config())
        self.r = s.Staging(root, runner=Mock(side_effect=AssertionError('unexpected external command')))
        self.target = image()
        doc = self.r.document(self.target)
        s.atomic(self.r.compose_file, doc)
        self.pg = {
            'Id': 'fixture-container', 'Image': 'fixture-postgres', 'State': {'Running': True},
            'Config': {'Labels': {'com.docker.compose.service': 'postgres',
                                  'com.docker.compose.project.working_dir': str(root)}},
            'HostConfig': {'Dns': None, 'DnsOptions': None, 'DnsSearch': None, 'Privileged': False,
                           'Memory': 0, 'NanoCpus': 0, 'PortBindings': {}},
            'Mounts': [{'Name': 'hookah-bot_pgdata', 'Destination': '/var/lib/postgresql/data', 'RW': True}],
            'NetworkSettings': {'Networks': {'hookah-bot_default': {'NetworkID': 'fixture-network'}}},
        }
        app = {'Image': self.target['id'], 'State': {'Running': True}, 'Mounts': [],
               'Config': {'Labels': {'com.docker.compose.service': 'backend'},
                          'Env': [k + '=' + v for k, v in doc['services']['backend']['environment'].items()]},
               'HostConfig': {'PortBindings': {'8080/tcp': [{'HostIp': '127.0.0.1', 'HostPort': '8080'}]}},
               'NetworkSettings': {'Networks': {'hookah-bot_default': {}}}}
        self.r.containers = Mock(return_value=[self.pg, app])
        self.r.db = Mock(return_value='fixture-system')
        self.r.history = Mock(return_value=s.history_for(self.target['manifest']))
        self.r.compose = Mock(return_value=b'fixture dump')
        self.r.host_check = Mock()
        self.r.ready = Mock()
        self.r.candidate = Mock(return_value=self.target)

        self.saved = copy.deepcopy(self.r.binding())
        self.r.save({'status': 'SUCCESS', 'operation': 'fixture-install', 'target': self.target,
                     'previous': self.target, 'binding': self.saved, 'runtime_hash': s.digest(self.r.config['runtime']),
                     'previous_runtime_hash': s.digest(self.r.config['runtime']),
                     'config_binding': self.r.config_binding(), 'compose_hash': s.digest(doc)})
        self.pg['HostConfig'].update(Dns=[], DnsOptions=[], DnsSearch=[])

    def test_exact_current_digest_precedes_dns_fallback(self):
        current = self.r.binding()
        self.assertEqual(current['host_config'], s.digest(self.pg['HostConfig']))
        self.assertNotEqual(current['host_config'], self.saved['host_config'])
        historical = dict(self.pg['HostConfig'], Dns=None, DnsOptions=None, DnsSearch=None)
        with patch.object(s, 'digest', wraps=s.digest) as hashed:
            self.r.observe(self.target, current)
        self.assertNotIn((historical,), [c.args for c in hashed.call_args_list])

    def test_historical_binding_survives_all_operator_paths(self):
        host = copy.deepcopy(self.pg['HostConfig'])
        receipt = self.r.root / 'operation-fixture-install.json'
        original = receipt.read_bytes()
        self.r.observe(self.target, self.saved)
        backup = self.r.apply('backup')
        self.assertEqual(backup['status'], 'BACKUP_VERIFIED')
        self.assertEqual(s.private_json(Path(backup['path']).with_suffix('.json'))['binding'], self.saved)
        for action, options in [('deploy', {}), ('deploy', {'apply_config': True}), ('reconcile', {}), ('rollback', {})]:
            with self.subTest(action=action, options=options):
                self.assertEqual(self.r.apply(action, record(self.target), **options)['status'], 'SUCCESS')
                self.assertEqual(self.r.state()['binding'], self.saved)
        self.assertEqual(receipt.read_bytes(), original)
        self.assertEqual(self.saved, json.loads(original)['binding'])
        self.assertEqual(self.pg['HostConfig'], host)

    def test_changed_host_config_is_rejected(self):
        host = self.pg['HostConfig']
        for key, value in [('Dns', ['192.0.2.1']), ('DnsOptions', ['ndots:2']), ('DnsSearch', ['example.test']),
                           ('PortBindings', {'5432/tcp': [{'HostPort': '15432'}]}), ('Privileged', True),
                           ('NanoCpus', 500000000), ('Memory', 256 << 20), ('ExtraHosts', ['fixture:192.0.2.2'])]:
            reason = 'POSTGRES_NOT_PRIVATE_OR_RUNNING' if key == 'PortBindings' else 'POSTGRES_BINDING_CHANGED'
            with self.subTest(key=key), patch.dict(host, {key: value}), self.assertRaisesRegex(s.Refused, reason):
                self.r.observe(self.target, self.saved)

    def test_fallback_requires_all_three_present_as_empty_lists_and_exact_historical_hash(self):
        host = self.pg['HostConfig']
        for key in ('Dns', 'DnsOptions', 'DnsSearch'):
            for invalid in (None, {}, '', False):
                with self.subTest(key=key, value=invalid), patch.dict(host, {key: invalid}):
                    self.assertFalse(self.r.binding_matches(self.saved))
            with self.subTest(missing=key), patch.dict(host):
                del host[key]
                self.assertFalse(self.r.binding_matches(self.saved))
        self.assertFalse(self.r.binding_matches(dict(self.saved, host_config='f' * 64)))
        mixed = dict(host, Dns=None, DnsOptions=None)
        self.assertFalse(self.r.binding_matches(dict(self.saved, host_config=s.digest(mixed))))
        current = self.r.binding()
        with patch.dict(host, Dns=None, DnsOptions=None, DnsSearch=None):
            self.assertFalse(self.r.binding_matches(current))
            self.assertTrue(self.r.binding_matches(self.saved))

    def test_other_binding_fields_still_identify_the_exact_database(self):
        for changes, reason in [
                ({'Id': 'other-container'}, 'POSTGRES_BINDING_CHANGED'),
                ({'Image': 'other-image'}, 'POSTGRES_BINDING_CHANGED'),
                ({'Mounts': [dict(self.pg['Mounts'][0], Name='other-volume')]}, 'POSTGRES_VOLUME_MISMATCH'),
                ({'Mounts': [dict(self.pg['Mounts'][0], RW=False)]}, 'POSTGRES_BINDING_CHANGED'),
                ({'Mounts': [dict(self.pg['Mounts'][0], RW=1)]}, 'POSTGRES_BINDING_CHANGED'),
                ({'NetworkSettings': {'Networks': {'extra': {}, 'hookah-bot_default': {}}}}, 'POSTGRES_NETWORK_MISMATCH'),
                ({'NetworkSettings': {'Networks': {'hookah-bot_default': {'NetworkID': 'other'}}}}, 'POSTGRES_BINDING_CHANGED')]:
            with self.subTest(changes=changes), patch.dict(self.pg, changes), self.assertRaisesRegex(s.Refused, reason):
                self.r.observe(self.target, self.saved)
        self.r.db.return_value = 'different-cluster'
        with self.assertRaisesRegex(s.Refused, 'POSTGRES_BINDING_CHANGED'):
            self.r.observe(self.target, self.saved)

    def test_drift_blocks_each_operator_path_before_writes(self):
        before = self.r.state_file.read_bytes()
        self.pg['HostConfig']['Privileged'] = True
        for action in ('backup', 'deploy', 'reconcile', 'rollback'):
            reason = 'ROLLBACK_DATABASE_NOT_PROVEN' if action == 'rollback' else 'POSTGRES_BINDING_CHANGED'
            with self.subTest(action=action), self.assertRaisesRegex(s.Refused, reason):
                self.r.apply(action, record(self.target))
        self.r.compose.assert_not_called()
        self.assertEqual(self.r.state_file.read_bytes(), before)
        self.assertFalse(list(self.r.root.glob('backup-*')))


class VenueBrandingAdmissionTests(unittest.TestCase):
    def test_flag_requires_existing_private_media_profile(self):
        fixture = config()
        runtime = fixture['runtime']
        runtime[s.BRANDING_FLAG] = 'yes'
        with self.assertRaisesRegex(s.Refused, 'BRANDING_FLAG_INVALID'):
            s.validate_config(fixture)
        runtime[s.BRANDING_FLAG] = 'true'
        with self.assertRaisesRegex(s.Refused, 'BRANDING_REQUIRES_PRIVATE_MEDIA'):
            s.validate_config(fixture)
        runtime['VENUE_INFO_MEDIA_R2_ENABLED'] = 'true'
        with self.assertRaisesRegex(s.Refused, 'R2_CONFIG_INCOMPLETE'):
            s.validate_config(fixture)
        runtime.update(r2_config())
        s.validate_config(fixture)

    def test_exact_manifest_review_and_explicit_runtime_change_preserve_the_database(self):
        with tempfile.TemporaryDirectory() as tmp:
            runner = RuntimeStaging(Path(tmp).resolve())
            runner.config['runtime'].update(r2_config(), VENUE_INFO_MEDIA_R2_ENABLED='true')
            old, target = image('b', 149), image('c', 150)
            runner.images.update({candidate['image']: candidate for candidate in (old, target)})
            runner.compose('up', 'postgres')
            current_doc = runner.document(old)
            s.atomic(runner.compose_file, current_doc)
            runner.save({'status': 'SUCCESS', 'operation': 'fixture-v149', 'target': old,
                         'binding': runner.binding(), 'runtime_hash': s.digest(runner.config['runtime']),
                         'config_binding': runner.config_binding(), 'compose_hash': s.digest(current_doc)})
            runner.compose('up', 'backend')
            before = runner.state()
            binding = copy.deepcopy(runner.pg)
            runner.config['runtime'][s.BRANDING_FLAG] = 'true'
            with self.assertRaisesRegex(s.Refused, 'RUNTIME_CONFIG_CHANGED_USE_APPLY_CONFIG'):
                runner.apply('deploy', record(old))
            with self.assertRaisesRegex(s.Refused, 'BRANDING_REQUIRES_SCHEMA_V150'):
                runner.apply('deploy', record(old), apply_config=True)
            with self.assertRaisesRegex(s.Refused, 'EXACT_COMPATIBILITY_REVIEW_REQUIRED'):
                runner.apply('deploy', record(target), apply_config=True)
            self.assertEqual(runner.state(), before)
            review = {'from_manifest': s.digest(old['manifest']), 'to_manifest': s.digest(target['manifest']),
                      'backward_compatible': True, 'reason': 'V150 adds separate venue branding tables'}
            self.assertEqual(runner.apply('deploy', record(target), review, apply_config=True)['schema'], 150)
            self.assertEqual(runner.app_env[s.BRANDING_FLAG], 'true')
            self.assertEqual(runner.pg, binding)
            with self.assertRaisesRegex(s.Refused, 'SCHEMA_ROLLBACK_FORBIDDEN'):
                runner.apply('rollback')


class PublicLinkOriginTests(unittest.TestCase):
    key = 'VENUE_PUBLIC_LINK_ORIGIN'
    origin = 'https://hookahtootah.club'

    def test_only_exact_explicit_origin_is_admitted(self):
        for value in ('', 'https://example.org', 'http://hookahtootah.club', 'https://www.hookahtootah.club',
                      self.origin + '/', self.origin + ':443', self.origin + '/v',
                      self.origin + '?query', self.origin + '#fragment', 'https://user@hookahtootah.club'):
            with self.subTest(value=value):
                c = config()
                c['runtime'][self.key] = value
                with self.assertRaisesRegex(s.Refused, 'VENUE_PUBLIC_LINK_ORIGIN_INVALID'):
                    s.validate_config(c)

    def test_enable_and_remove_preserve_legacy_hashes_and_require_apply_config(self):
        with tempfile.TemporaryDirectory() as tmp:
            r = RuntimeStaging(Path(tmp).resolve())
            candidate = record(image())
            r.apply('install', candidate)
            legacy_env = copy.deepcopy(r.app_env)
            self.assertNotIn(self.key, legacy_env)
            self.assertEqual(legacy_env['APP_ENV'], 'staging')
            self.assertEqual(legacy_env['TELEGRAM_WEBAPP_PUBLIC_URL'], 'https://staging.hookahtootah.club/miniapp/')
            legacy_state = r.state()
            db, neighbor = copy.deepcopy(r.pg), copy.deepcopy(r.neighbor)

            for enabled in (True, False):
                with self.subTest(enabled=enabled):
                    if enabled:
                        r.config['runtime'][self.key] = self.origin
                    else:
                        del r.config['runtime'][self.key]
                    s.validate_config(r.config)
                    state, compose, calls = r.state(), r.compose_file.read_bytes(), len(r.calls)
                    with self.assertRaisesRegex(s.Refused, 'RUNTIME_CONFIG_CHANGED_USE_APPLY_CONFIG'):
                        r.apply('deploy', candidate)
                    self.assertEqual(r.state(), state)
                    self.assertEqual(r.compose_file.read_bytes(), compose)
                    self.assertEqual(len(r.calls), calls)
                    self.assertEqual(r.apply('deploy', candidate, apply_config=True)['status'], 'SUCCESS')
                    self.assertEqual(r.app_env, dict(legacy_env, **{self.key: self.origin}) if enabled else legacy_env)
                    self.assertEqual(r.calls[calls:],
                                     [['up', '-d', '--no-build', '--pull', 'never', '--no-deps', '--force-recreate', 'backend']])
                    self.assertEqual((r.pg, r.neighbor), (db, neighbor))

            for key in ('runtime_hash', 'compose_hash', 'config_binding'):
                self.assertEqual(r.state()[key], legacy_state[key])
            self.assertEqual(r.apply('deploy', candidate)['status'], 'SUCCESS')

    def test_untracked_live_origin_blocks_apply_config_before_changes(self):
        with tempfile.TemporaryDirectory() as tmp:
            r = RuntimeStaging(Path(tmp).resolve())
            candidate = record(image())
            r.apply('install', candidate)
            r.app_env[self.key] = self.origin
            r.config['runtime'][self.key] = self.origin
            before, calls = r.state(), len(r.calls)
            with self.assertRaisesRegex(s.Refused, 'BACKEND_RUNTIME_CONFIG_MISMATCH'):
                r.apply('deploy', candidate, apply_config=True)
            self.assertEqual(r.state(), before)
            self.assertEqual(len(r.calls), calls)

    def test_subdomain_format_uses_same_apply_config_gate_and_keeps_path_origin(self):
        key = 'VENUE_PUBLIC_LINK_FORMAT'
        for invalid in ('', 'SUBDOMAIN', 'subdomain ', 'https://another.example'):
            with self.subTest(invalid=invalid):
                c = config()
                c['runtime'][key] = invalid
                with self.assertRaisesRegex(s.Refused, 'VENUE_PUBLIC_LINK_FORMAT_INVALID'):
                    s.validate_config(c)

        with tempfile.TemporaryDirectory() as tmp:
            r = RuntimeStaging(Path(tmp).resolve())
            candidate = record(image())
            r.config['runtime'][self.key] = self.origin
            r.apply('install', candidate)
            legacy_env = copy.deepcopy(r.app_env)
            legacy_state = r.state()
            self.assertNotIn(key, legacy_env)

            r.config['runtime'][key] = 'subdomain'
            s.validate_config(r.config)
            with self.assertRaisesRegex(s.Refused, 'RUNTIME_CONFIG_CHANGED_USE_APPLY_CONFIG'):
                r.apply('deploy', candidate)
            self.assertEqual(r.state(), legacy_state)
            self.assertEqual(r.apply('deploy', candidate, apply_config=True)['status'], 'SUCCESS')
            self.assertEqual(r.app_env, dict(legacy_env, VENUE_PUBLIC_LINK_FORMAT='subdomain'))

            del r.config['runtime'][key]
            r.app_env[key] = 'path'
            with self.assertRaisesRegex(s.Refused, 'BACKEND_RUNTIME_CONFIG_MISMATCH'):
                r.apply('deploy', candidate, apply_config=True)
            r.app_env[key] = 'subdomain'
            self.assertEqual(r.apply('deploy', candidate, apply_config=True)['status'], 'SUCCESS')
            self.assertEqual(r.app_env, legacy_env)
            for name in ('runtime_hash', 'compose_hash', 'config_binding'):
                self.assertEqual(r.state()[name], legacy_state[name])


class MainMiniAppConfigTests(unittest.TestCase):
    key = 'TELEGRAM_MAIN_MINI_APP_CONFIGURED'

    def test_flag_is_explicit_and_strict(self):
        legacy = config()
        before = copy.deepcopy(legacy)
        s.validate_config(legacy)
        self.assertEqual(legacy, before)
        self.assertNotIn(self.key, legacy['runtime'])
        for value in ('true', 'false'):
            c = config(); c['runtime'][self.key] = value
            s.validate_config(c)
        for value in ('', 'TRUE', '1', 'yes', 'true ', True):
            with self.subTest(value=value):
                c = config(); c['runtime'][self.key] = value
                with self.assertRaises(s.Refused):
                    s.validate_config(c)

    def test_apply_config_preserves_other_runtime_db_and_old_hashes(self):
        with tempfile.TemporaryDirectory() as tmp:
            r = RuntimeStaging(Path(tmp).resolve())
            candidate = record(image())
            r.config['runtime']['VENUE_PUBLIC_LINK_FORMAT'] = 'subdomain'
            r.apply('install', candidate)
            old_state, old_env = r.state(), copy.deepcopy(r.app_env)
            db, neighbor = copy.deepcopy(r.pg), copy.deepcopy(r.neighbor)
            for value in ('true', 'false', None):
                if value is None:
                    del r.config['runtime'][self.key]
                else:
                    r.config['runtime'][self.key] = value
                s.validate_config(r.config)
                state, compose, calls = r.state(), r.compose_file.read_bytes(), len(r.calls)
                with self.assertRaisesRegex(s.Refused, 'RUNTIME_CONFIG_CHANGED_USE_APPLY_CONFIG'):
                    r.apply('deploy', candidate)
                self.assertEqual((r.state(), r.compose_file.read_bytes(), len(r.calls)), (state, compose, calls))
                self.assertEqual(r.apply('deploy', candidate, apply_config=True)['status'], 'SUCCESS')
                self.assertEqual(r.app_env, dict(old_env, **{self.key: value}) if value is not None else old_env)
                self.assertEqual((r.pg, r.neighbor), (db, neighbor))
                self.assertEqual(r.calls[calls:],
                                 [['up', '-d', '--no-build', '--pull', 'never', '--no-deps', '--force-recreate', 'backend']])
            for key in ('runtime_hash', 'compose_hash', 'config_binding'):
                self.assertEqual(r.state()[key], old_state[key])

    def test_untracked_live_main_mini_app_flag_blocks_activation(self):
        with tempfile.TemporaryDirectory() as tmp:
            r = RuntimeStaging(Path(tmp).resolve())
            candidate = record(image())
            r.apply('install', candidate)
            r.app_env[self.key] = 'true'
            r.config['runtime'][self.key] = 'true'
            before, calls = r.state(), len(r.calls)
            with self.assertRaisesRegex(s.Refused, 'BACKEND_RUNTIME_CONFIG_MISMATCH'):
                r.apply('deploy', candidate, apply_config=True)
            self.assertEqual((r.state(), len(r.calls)), (before, calls))


class R2ConfigTests(unittest.TestCase):
    def test_old_runtime_is_unchanged_and_r2_defaults_off(self):
        c = config(); original = copy.deepcopy(c)
        s.validate_config(c)
        self.assertEqual(c, original)
        with tempfile.TemporaryDirectory() as tmp:
            r = MemoryStaging(Path(tmp).resolve())
            env = r.document(image())['services']['backend']['environment']
            self.assertFalse(s.PHOTO_RUNTIME_KEYS & set(env))
        for optional in ({'STAFF_PHOTOS_R2_ENABLED': 'false'}, {'STAFF_PHOTOS_MAX_INPUT_BYTES': '1024'}):
            c = config(); c['runtime'].update(optional); s.validate_config(c)
            self.assertNotEqual(c['runtime'].get('STAFF_PHOTOS_R2_ENABLED'), 'true')

    def test_complete_config_reaches_only_backend_for_each_jurisdiction(self):
        for jurisdiction in ('default', 'eu'):
            with self.subTest(jurisdiction=jurisdiction), tempfile.TemporaryDirectory() as tmp:
                r = MemoryStaging(Path(tmp).resolve()); r.config['runtime'].update(r2_config(jurisdiction))
                s.validate_config(r.config)
                doc = r.document(image())
                self.assertEqual({k: v for k, v in doc['services']['backend']['environment'].items()
                                  if k in s.PHOTO_RUNTIME_KEYS}, r2_config(jurisdiction))
                self.assertFalse(s.PHOTO_RUNTIME_KEYS & set(doc['services']['postgres']['environment']))
                self.assertEqual(set(doc['services']), {'postgres', 'backend'})
                self.assertEqual(doc['services']['backend']['ports'], ['127.0.0.1:8080:8080'])

    def test_required_fields_and_explicit_flag_even_for_disabled_connection_block(self):
        for flag in ('true', 'false'):
            for missing in s.R2_CONNECTION_KEYS | {'STAFF_PHOTOS_R2_ENABLED'}:
                c = config(); c['runtime'].update(r2_config()); c['runtime']['STAFF_PHOTOS_R2_ENABLED'] = flag
                del c['runtime'][missing]
                with self.subTest(flag=flag, missing=missing), self.assertRaisesRegex(s.Refused, 'R2_CONFIG_INCOMPLETE'):
                    s.validate_config(c)
        c = config(); c['runtime']['STAFF_PHOTOS_R2_ENABLED'] = 'true'
        with self.assertRaisesRegex(s.Refused, 'R2_CONFIG_INCOMPLETE'): s.validate_config(c)
        c = config(); c['runtime'].update(r2_config()); del c['runtime']['STAFF_PHOTOS_MAX_INPUT_BYTES']
        s.validate_config(c)

    def test_invalid_fields_fail_closed_without_secret_values(self):
        endpoint = r2_config()['STAFF_PHOTOS_R2_ENDPOINT']
        bad = {
            'STAFF_PHOTOS_R2_ENABLED': ['TRUE', '', True, None],
            'STAFF_PHOTOS_R2_ENDPOINT': ['http://' + endpoint[8:], endpoint + '/', endpoint + '?x=1',
                endpoint + '#x', endpoint + ':443', endpoint.replace('https://', 'https://user@'),
                endpoint.replace('.eu.', '.'), 'https://example.com',
                endpoint.replace('a' * 32, 'a' * 31), endpoint + '.evil.invalid'],
            'STAFF_PHOTOS_R2_JURISDICTION': ['default', 'EU', '', 'unknown'],
            'STAFF_PHOTOS_R2_BUCKET': ['foreign-bucket', '', 'hookah-tootah-media-staging-eu/'],
            'STAFF_PHOTOS_R2_REGION': ['', 'eu', 'us-east-1'],
            'STAFF_PHOTOS_R2_ACCESS_KEY': ['', 'short', 'a' * 129, 'bad key' * 8, 'x' * 32 + '\x00'],
            'STAFF_PHOTOS_R2_SECRET_KEY': ['', 'short', 'x' * 257, 'x' * 32 + '\n',
                'x' * 32 + '\r', 'x' * 32 + '$value', 'x' * 32 + ' ', 'x' * 32 + '\t'],
            'STAFF_PHOTOS_MAX_INPUT_BYTES': ['0', '1023', '5242881', '-1', '1.5', '1e6', ' 1024',
                '01024', '9' * 10000, 1024],
            'STAFF_PHOTOS_R2_UNKNOWN': ['value'], 'AWS_SECRET_ACCESS_KEY': ['value'],
        }
        for key, values in bad.items():
            for index, value in enumerate(values):
                c = config(); c['runtime'].update(r2_config()); c['runtime'][key] = value
                with self.subTest(key=key, case=index):
                    with self.assertRaises(s.Refused) as raised: s.validate_config(c)
                    self.assertRegex(str(raised.exception), r'^[A-Z0-9_]+$')
                    for secret in r2_config().values():
                        if secret.startswith('fixture-'): self.assertNotIn(secret, str(raised.exception))

    def test_cli_errors_are_redacted(self):
        c = config(); c['runtime'].update(r2_config()); c['runtime']['STAFF_PHOTOS_R2_SECRET_KEY'] += ' bad'
        out = io.StringIO()
        with patch.object(sys, 'argv', ['simple_staging', 'deploy', '--directory', '/synthetic']), \
                patch.object(s.sys, 'platform', 'linux'), patch.object(s.os, 'geteuid', return_value=0), \
                patch.object(s, 'shared_lock', return_value=contextlib.nullcontext()), \
                patch.object(s, 'Staging', side_effect=lambda _, **kw: s.validate_config(c)), contextlib.redirect_stdout(out):
            self.assertEqual(s.main(), 1)
        self.assertEqual(json.loads(out.getvalue())['reason'], 'R2_CREDENTIALS_INVALID')
        self.assertNotIn('fixture-access', out.getvalue()); self.assertNotIn('fixture-secret', out.getvalue())


class R2TransitionTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(); self.addCleanup(self.temp.cleanup)
        self.r = RuntimeStaging(Path(self.temp.name).resolve())
        self.r.apply('install', record(image()))

    def enable(self):
        self.r.config['runtime'].update(r2_config()); s.validate_config(self.r.config)

    def test_old_to_r2_rotation_disable_and_removal_observe_actual_previous_backend(self):
        pg, neighbor = copy.deepcopy(self.r.pg), copy.deepcopy(self.r.neighbor)
        for change in ('enable', 'rotate', 'disable', 'remove'):
            with self.subTest(change=change):
                old_env = copy.deepcopy(self.r.app_env)
                if change == 'enable': self.enable()
                elif change == 'rotate': self.r.config['runtime']['STAFF_PHOTOS_R2_SECRET_KEY'] = 'rotated-fixture-secret-' * 3
                elif change == 'disable': self.r.config['runtime']['STAFF_PHOTOS_R2_ENABLED'] = 'false'
                else: self.r.config['runtime'] = config()['runtime']
                s.validate_config(self.r.config)
                calls = len(self.r.calls)
                with patch.object(self.r, 'observe', wraps=self.r.observe) as observer:
                    result = self.r.apply('deploy', record(image('b')), apply_config=True)
                self.assertEqual(result['status'], 'SUCCESS'); self.assertEqual(observer.call_count, 2)
                self.assertEqual(self.r.app_env, self.r.document(image('b'))['services']['backend']['environment'])
                self.assertEqual(self.r.state()['runtime_hash'], s.digest(self.r.config['runtime']))
                self.assertEqual(self.r.calls[calls:], [['up', '-d', '--no-build', '--pull', 'never', '--no-deps', '--force-recreate', 'backend']])
                self.assertNotEqual(self.r.app_env, old_env)
                self.assertEqual(self.r.pg, pg); self.assertEqual(self.r.neighbor, neighbor)
                for name in ('result.json', 'operation-' + self.r.state()['operation'] + '.json'):
                    text = (self.r.root / name).read_text()
                    self.assertNotIn('fixture-secret', text); self.assertNotIn('fixture-access', text)
                self.r.apply('deploy', record(image('b')))  # Unchanged runtime needs no flag.

    def test_without_apply_config_refuses_before_writes(self):
        before = self.r.state(); doc = self.r.compose_file.read_bytes(); calls = len(self.r.calls)
        self.enable()
        with self.assertRaisesRegex(s.Refused, 'RUNTIME_CONFIG_CHANGED_USE_APPLY_CONFIG'):
            self.r.apply('deploy', record(image('b')))
        self.assertEqual(self.r.state(), before); self.assertEqual(self.r.compose_file.read_bytes(), doc)
        self.assertEqual(len(self.r.calls), calls)

    def test_prior_hash_compose_binding_and_actual_runtime_tampering_block(self):
        for kind in ('runtime_hash', 'compose', 'db', 'legacy_env', 'unexpected_r2', 'r2_env'):
            with self.subTest(kind=kind), tempfile.TemporaryDirectory() as tmp:
                r = RuntimeStaging(Path(tmp).resolve()); r.apply('install', record(image()))
                if kind == 'r2_env':
                    r.config['runtime'].update(r2_config()); r.apply('deploy', record(image()), apply_config=True)
                    r.app_env['STAFF_PHOTOS_R2_SECRET_KEY'] = 'wrong-fixture-secret-' * 3
                elif kind == 'runtime_hash':
                    state = r.state(); state['runtime_hash'] = '0' * 64; s.atomic(r.state_file, state)
                elif kind == 'compose':
                    doc = s.private_json(r.compose_file); doc['services']['backend']['environment']['API_SESSION_JWT_SECRET'] = 'x' * 40
                    s.atomic(r.compose_file, doc)
                elif kind == 'db': r.pg['container'] = 'replacement'
                elif kind == 'legacy_env': r.app_env['API_SESSION_JWT_SECRET'] = 'wrong'
                else: r.app_env.update(r2_config())
                before = r.state(); doc = r.compose_file.read_bytes(); calls = len(r.calls)
                r.config['runtime'].update(r2_config())
                with self.assertRaises(s.Refused): r.apply('deploy', record(image('b')), apply_config=True)
                self.assertEqual(r.state(), before); self.assertEqual(r.compose_file.read_bytes(), doc)
                self.assertEqual(len(r.calls), calls)
                self.assertEqual(r.config['runtime']['STAFF_PHOTOS_R2_ENABLED'], 'true')

    def test_forward_migration_and_config_change_backup_unknown_and_no_schema_rollback(self):
        self.enable(); target = image('b', 127); self.r.images[target['image']] = target
        review = dict(from_manifest=s.digest(image()['manifest']), to_manifest=s.digest(target['manifest']),
                      backward_compatible=True, reason='Synthetic additive test review, not a staging approval.')
        with self.assertRaisesRegex(s.Refused, 'REVIEW'):
            self.r.apply('deploy', record(target), apply_config=True)
        with patch.object(self.r, 'ready', side_effect=s.Refused('READINESS_FAILED')):
            with self.assertRaisesRegex(s.Refused, 'READINESS_FAILED'):
                self.r.apply('deploy', record(target), review, apply_config=True)
        self.assertEqual(self.r.state()['status'], 'UNKNOWN'); self.assertEqual(len(self.r.backups), 1)
        self.assertLess(self.r.calls.index(['backup']), len(self.r.calls) - 1)
        with self.assertRaisesRegex(s.Refused, 'UNFINISHED'):
            self.r.apply('deploy', record(target), review, apply_config=True)
        self.r.apply('reconcile')
        with self.assertRaisesRegex(s.Refused, 'SCHEMA_ROLLBACK'): self.r.apply('rollback')
        self.assertEqual(self.r.neighbor['data'], ['sentinel'])


class DeploymentTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name).resolve()
        self.r = MemoryStaging(self.root)
    def tearDown(self): self.temp.cleanup()
    def install(self): return self.r.apply('install', record(image()))
    def test_empty_to_v126_and_repeated_install_preserves_data(self):
        self.assertEqual(self.install()['schema'], 126)
        self.r.payload.append('retained-order')
        before = copy.deepcopy(self.r.pg); calls = len(self.r.calls)
        self.assertTrue(self.install()['unchanged'])
        self.assertEqual(len(self.r.calls), calls)
        self.assertEqual(self.r.pg, before)
        self.assertEqual(self.r.payload[-1], 'retained-order')
    def test_ordinary_update_only_backend_and_no_neighbor_mutations(self):
        self.install(); start = len(self.r.calls)
        pg = copy.deepcopy(self.r.pg); neighbor = copy.deepcopy(self.r.neighbor)
        self.assertEqual(self.r.apply('deploy', record(image('b')))['status'], 'SUCCESS')
        self.assertEqual(self.r.pg, pg); self.assertEqual(self.r.neighbor, neighbor)
        self.assertEqual(self.r.calls[start:], [['up', '-d', '--no-build', '--pull', 'never', '--no-deps', '--force-recreate', 'backend']])
        self.assertEqual(self.r.payload, ['guest-existing-order'])
    def test_forward_requires_review_then_backup_and_forbids_rollback(self):
        self.install(); target = image('b', 127); self.r.images[target['image']] = target
        with self.assertRaisesRegex(s.Refused, 'REVIEW'): self.r.apply('deploy', record(target))
        review = {'from_manifest': s.digest(image()['manifest']), 'to_manifest': s.digest(target['manifest']),
                  'backward_compatible': True, 'reason': 'Reviewed additive nullable column, old app remains compatible.'}
        self.r.apply('deploy', record(target), review)
        self.assertEqual(self.r.backups, [['guest-existing-order']])
        self.assertLess(self.r.calls.index(['stop', '--timeout', '30', 'backend']), self.r.calls.index(['backup']))
        self.assertEqual(self.r.calls[-1][-1], 'backend')
        with self.assertRaisesRegex(s.Refused, 'SCHEMA_ROLLBACK'): self.r.apply('rollback')
    def test_pending_participation_only_accepts_its_scoped_resume(self):
        self.install()
        state = self.r.state()
        state.update(action='participation-cutover', phase='START', status='APPLYING')
        self.r.save(state)
        for action in ('install', 'deploy', 'reconcile', 'rollback', 'backup'):
            with self.subTest(action=action), self.assertRaisesRegex(s.Refused, 'PARTICIPATION_CUTOVER_IN_PROGRESS'):
                self.r.apply(action)
        with self.assertRaisesRegex(s.Refused, 'CUTOVER_RESUME_ID_REQUIRED'):
            self.r.participation('participation-open', None, None, 'other-operation')
        self.assertEqual(self.r.state(), state)

    def test_smoke_port_must_be_explicit_and_separate_from_product(self):
        self.install()
        for port, reason in ((None, 'REQUIRED'), (0, 'REQUIRED'), (65536, 'REQUIRED'),
                             (self.r.port, 'RESERVED'), (18080, 'RESERVED')):
            with self.subTest(port=port), self.assertRaisesRegex(s.Refused, 'CUTOVER_SMOKE_PORT_' + reason):
                self.r.participation('participation-cutover', None, '123', None, smoke_port=port)
        self.assertEqual(self.r.state()['status'], 'SUCCESS')

    def test_smoke_port_checks_docker_publish_even_without_host_listener(self):
        mapping = {'8080/tcp': [{'HostIp': '0.0.0.0', 'HostPort': '28080'}]}
        with patch.object(s.socket, 'socket') as sock, \
                patch.object(self.r, 'run', side_effect=[b'neighbor-container\n', json.dumps(mapping).encode()]), \
                self.assertRaisesRegex(s.Refused, 'CUTOVER_SMOKE_PORT_UNAVAILABLE'):
            self.r.require_free_smoke_port(28080)
        sock.return_value.__enter__.return_value.bind.assert_called_once_with(('127.0.0.1', 28080))

    def test_cli_passes_smoke_port_to_new_cutover(self):
        app = Mock()
        app.participation.return_value = {}
        argv = ['simple_staging.py', 'participation-cutover', '--directory', str(self.root), '--smoke-port', '28080']
        with patch.object(s.sys, 'argv', argv), patch.object(s.sys, 'platform', 'linux'), \
                patch.object(s.os, 'geteuid', return_value=0), patch.object(s, 'shared_lock', return_value=contextlib.nullcontext()), \
                patch.object(s, 'Staging', return_value=app), contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(s.main(), 0)
        app.participation.assert_called_once_with('participation-cutover', None, None, None, smoke_port=28080)

    def test_billing_cutover_uses_existing_resume_and_open_phases(self):
        self.install()
        runner = self.r
        old, target = copy.deepcopy(image('a')), copy.deepcopy(image('b'))
        old['manifest'], target['manifest'] = real_manifest()[:150], real_manifest()[:151]
        runner.config['runtime'][s.PDF_FLAG] = 'true'
        operation = runner.state()
        operation.update(status='APPLYING', action='participation-cutover', phase='START',
                         smoke_user='123', smoke_port=28080, strict_transition=s.BILLING_CUTOVER,
                         ci_attempt=2, previous=old, target=target, smoke_container='candidate',
                         historical_rows='fingerprint', runtime_hash=s.digest(runner.config['runtime']))
        state_doc = runner.participation_document(target, '123', 28080)
        s.atomic(runner.compose_file, state_doc)
        operation['compose_hash'] = s.digest(state_doc)
        runner.save(operation)
        runner.rows = s.history_for(target['manifest'])
        runner.app = target['id']
        app = {'Id': 'candidate', 'State': {'Status': 'running', 'Running': True}}
        product = {'Id': 'product', 'State': {'Status': 'created', 'Running': False}}
        with patch.object(runner, 'cutover_backend', side_effect=lambda _, user=None, port=None: app if user else product), \
                patch.object(runner, 'ready'), patch.object(runner, 'observe'), patch.object(runner, 'quiet_database'), \
                patch.object(runner, 'cutover_files', return_value={'proof': b'sql'}), \
                patch.object(runner, 'cutover_inventory', return_value='changed') as current, \
                patch.object(runner, 'cutover_query', return_value=b't') as check, \
                patch.object(runner, 'participation_backends', side_effect=[[app], []]):
            with self.assertRaisesRegex(s.Refused, 'HISTORICAL_ROWS_CHANGED'):
                runner.participation('participation-cutover', None, None, operation['operation'])
            self.assertEqual(runner.state()['phase'], 'START')
            current.return_value = 'fingerprint'
            check.return_value = b'f'
            with self.assertRaisesRegex(s.Refused, 'SCHEMA_OR_OPERATIONS_CHANGED'):
                runner.participation('participation-cutover', None, None, operation['operation'])
            check.return_value = b't'
            runner.participation('participation-cutover', None, None, operation['operation'])
            self.assertEqual(runner.state()['phase'], 'ACCEPTANCE')
            with self.assertRaisesRegex(s.Refused, 'CUTOVER_RESUME_ID_REQUIRED'):
                runner.participation('participation-open', None, None, 'other-operation')
            runner.participation('participation-open', None, None, operation['operation'])
            self.assertEqual(runner.state()['phase'], 'COMPLETE')
        self.assertEqual(s.private_json(runner.compose_file), runner.document(target))
        self.assertEqual(runner.binding(), operation['binding'])
        self.assertEqual(s.private_json(runner.compose_file)['services']['backend']['environment']['STAGING_MAINTENANCE_MODE'],
                         'OFF')

    def test_billing_open_resume_fences_smoke_before_inventory_even_with_product_plan(self):
        self.install()
        runner = self.r
        target = image('b')
        product = runner.document(target)
        s.atomic(runner.compose_file, product)
        smoke = {'Id': 'admitted-smoke', 'State': {'Status': 'running', 'Running': True}}
        operation = dict(smoke_container=smoke['Id'], smoke_user='123', smoke_port=28080,
                         historical_rows='recorded', strict_transition=s.BILLING_CUTOVER,
                         previous={'manifest': real_manifest()[:150]}, target={'manifest': real_manifest()[:151]})
        with patch.object(runner, 'participation_backends', side_effect=[[smoke], []]), \
                patch.object(runner, 'cutover_backend', return_value=smoke), \
                patch.object(runner, 'run') as docker, patch.object(runner, 'quiet_database') as quiet, \
                patch.object(runner, 'cutover_files', return_value={'proof': b'sql'}), \
                patch.object(runner, 'cutover_inventory', return_value='changed'), \
                patch.object(runner, 'compose') as compose:
            with self.assertRaisesRegex(s.Refused, 'HISTORICAL_ROWS_CHANGED'):
                _, verify = runner.sql_cutover_checks(operation)
                runner.open_strict_product(operation, target, product, verify)
        docker.assert_any_call(['docker', 'stop', '--time', '30', smoke['Id']])
        quiet.assert_called_once_with(operation, migrated=True)
        compose.assert_not_called()
        self.assertFalse(any(call.args[0][:2] == ['docker', 'start'] for call in docker.call_args_list))

    def test_billing_cutover_only_admits_pinned_sql_and_noneditable_manifest(self):
        rows = real_manifest()[:151]
        s.billing_cutover_manifests(rows[:150], rows)
        wrong = copy.deepcopy(rows)
        wrong[-1]['checksum'] = 0
        with self.assertRaisesRegex(s.Refused, 'MANIFEST_MISMATCH'):
            s.billing_cutover_manifests(rows[:150], wrong)
        source = Path(s.__file__).resolve().parents[1] / 'deploy/production'
        for name in s.BILLING_CUTOVER_SQL:
            path = self.root / name
            path.write_bytes((source / name).read_bytes())
            path.chmod(0o600)
        files = self.r.cutover_files(s.BILLING_CUTOVER_SQL, 'BILLING')
        self.assertEqual(set(files), set(s.BILLING_CUTOVER_SQL))
        (self.root / 'billing-corrections-pristine.sql').write_text('SELECT TRUE;')
        with self.assertRaisesRegex(s.Refused, 'SQL_CHANGED'):
            self.r.cutover_files(s.BILLING_CUTOVER_SQL, 'BILLING')

    def reservation_manifests(self):
        old = real_manifest()[:152]
        return old, real_manifest()[:153]

    def test_open_reservation_strict_contract_fences_ordinary_deploy_even_with_review(self):
        old, new = self.reservation_manifests()
        s.reservation_cutover_manifests(old, new)
        review = dict(from_manifest=s.digest(old), to_manifest=s.digest(new),
                      backward_compatible=True, reason='Synthetic ordinary compatibility attestation.')
        with self.assertRaisesRegex(s.Refused, 'RESERVATION_OFFLINE_CUTOVER_REQUIRED'):
            s.compatibility(old, new, review)
        s.compatibility(new, new)
        new[-1]['checksum'] = 0
        with self.assertRaisesRegex(s.Refused, 'RESERVATION_CUTOVER_MANIFEST_MISMATCH'):
            s.reservation_cutover_manifests(old, new)

    def test_open_reservation_requires_exact_cold_restore_before_start_and_separate_open(self):
        self.install()
        runner = self.r
        old, target = image('a'), image('b')
        old['manifest'], target['manifest'] = self.reservation_manifests()
        runner.config['runtime'][s.PDF_FLAG] = 'true'
        operation = runner.state()
        cold_sha = '1' * 64
        operation.update(status='APPLYING', action='participation-cutover', phase='PREPARE',
                         strict_transition=s.RESERVATION_CUTOVER, ci_attempt=1, smoke_user='123',
                         smoke_port=28080, previous=old, target=target, historical_rows='fingerprint',
                         backup={'sha256': cold_sha}, runtime_hash=s.digest(runner.config['runtime']))
        fenced = runner.document(old)
        del fenced['services']['backend']
        s.atomic(runner.compose_file, fenced)
        operation['compose_hash'] = s.digest(fenced)
        runner.save(operation)
        resume = ('participation-cutover', None, None, operation['operation'])
        closed = {'Id': 'closed', 'State': {'Status': 'created', 'Running': False}}
        product = {'Id': 'product', 'State': {'Status': 'created', 'Running': False}}
        with patch.object(runner, 'require_free_smoke_port'), patch.object(runner, 'quiet_database'), \
                patch.object(runner, 'verify_participation_backup'), patch.object(runner, 'compose') as compose, \
                patch.object(runner, 'reservation_cutover_inventory', return_value='fingerprint'), \
                patch.object(runner, 'verify_reservation_cutover') as verify, \
                patch.object(runner, 'cutover_backend', side_effect=lambda _, user=None, port=None: closed if user else product), \
                patch.object(runner, 'ready'), patch.object(runner, 'observe'), \
                patch.object(runner, 'participation_backends', side_effect=[[closed], []]), \
                patch.object(runner, 'run') as docker:
            for supplied in (None, '2' * 64):
                with self.assertRaisesRegex(s.Refused, 'CUTOVER_EXTERNAL_RESTORE_REQUIRED'):
                    runner.participation(*resume, restored_backup_sha256=supplied)
                self.assertEqual(runner.state()['phase'], 'PREPARE')
            compose.assert_not_called()
            docker.assert_not_called()
            runner.participation(*resume, restored_backup_sha256=cold_sha)
            self.assertEqual(runner.state()['restored_backup_sha256'], cold_sha)
            self.assertEqual(runner.state()['phase'], 'ACCEPTANCE')
            self.assertEqual(docker.call_args_list[0].args[0], ['docker', 'start', 'closed'])
            self.assertNotIn('product', [arg for call in docker.call_args_list for arg in call.args[0]])
            runner.rows = s.history_for(target['manifest'])
            runner.participation('participation-open', None, None, operation['operation'])
            self.assertEqual(runner.state()['phase'], 'COMPLETE')
            commands = [call.args[0] for call in docker.call_args_list]
            self.assertLess(commands.index(['docker', 'rm', 'closed']), commands.index(['docker', 'start', 'product']))
            self.assertEqual(verify.call_count, 3)

    def test_operational_visit_requires_exact_cold_restore_before_start_and_separate_open(self):
        self.install()
        runner = self.r
        old, target = image('a'), image('b')
        old['manifest'], target['manifest'] = (real_manifest()[:153], real_manifest()[:155])
        runner.config['runtime'][s.PDF_FLAG] = 'true'
        operation = runner.state()
        cold_sha = '1' * 64
        operation.update(status='APPLYING', action='participation-cutover', phase='PREPARE',
                         strict_transition=s.OPERATIONAL_VISIT_CUTOVER, ci_attempt=1, smoke_user='123',
                         smoke_port=28080, previous=old, target=target, historical_rows='fingerprint',
                         backup={'sha256': cold_sha}, runtime_hash=s.digest(runner.config['runtime']))
        fenced = runner.document(old)
        del fenced['services']['backend']
        s.atomic(runner.compose_file, fenced)
        operation['compose_hash'] = s.digest(fenced)
        runner.save(operation)
        resume = ('participation-cutover', None, None, operation['operation'])
        closed = {'Id': 'closed', 'State': {'Status': 'created', 'Running': False}}
        product = {'Id': 'product', 'State': {'Status': 'created', 'Running': False}}
        with patch.object(runner, 'require_free_smoke_port'), patch.object(runner, 'quiet_database'), \
                patch.object(runner, 'verify_participation_backup'), patch.object(runner, 'compose') as compose, \
                patch.object(runner, 'operational_visit_inventory', return_value='fingerprint'), \
                patch.object(runner, 'verify_operational_visit_cutover') as verify, \
                patch.object(runner, 'cutover_backend', side_effect=lambda _, user=None, port=None: closed if user else product), \
                patch.object(runner, 'ready'), patch.object(runner, 'observe'), \
                patch.object(runner, 'participation_backends', side_effect=[[closed], []]), \
                patch.object(runner, 'run') as docker:
            for supplied in (None, '2' * 64):
                with self.assertRaisesRegex(s.Refused, 'CUTOVER_EXTERNAL_RESTORE_REQUIRED'):
                    runner.participation(*resume, restored_backup_sha256=supplied)
                self.assertEqual(runner.state()['phase'], 'PREPARE')
            compose.assert_not_called()
            docker.assert_not_called()
            runner.participation(*resume, restored_backup_sha256=cold_sha)
            self.assertEqual(runner.state()['restored_backup_sha256'], cold_sha)
            self.assertEqual(runner.state()['phase'], 'ACCEPTANCE')
            self.assertEqual(docker.call_args_list[0].args[0], ['docker', 'start', 'closed'])
            self.assertNotIn('product', [arg for call in docker.call_args_list for arg in call.args[0]])
            runner.rows = s.history_for(target['manifest'])
            runner.participation('participation-open', None, None, operation['operation'])
            self.assertEqual(runner.state()['phase'], 'COMPLETE')
            commands = [call.args[0] for call in docker.call_args_list]
            self.assertLess(commands.index(['docker', 'rm', 'closed']), commands.index(['docker', 'start', 'product']))
            self.assertEqual(verify.call_count, 3)

    def install_split_sql(self, pins=s.SPLIT_BILLS_SQL):
        source = Path(s.__file__).resolve().parents[1] / 'deploy/production'
        for name in pins:
            path = self.root / name
            path.write_bytes((source / name).read_bytes())
            path.chmod(0o600)

    def test_split_bills_cli_separates_admission_restore_and_open(self):
        runner = Mock()
        runner.participation.return_value = {}
        proof, operation = 'a' * 64, 'b' * 32

        def invoke(action, *args):
            argv = ['simple_staging.py', action, '--directory', str(self.root), *args]
            with patch.object(s.sys, 'argv', argv), patch.object(s.sys, 'platform', 'linux'), \
                    patch.object(s.os, 'geteuid', return_value=0), contextlib.redirect_stdout(io.StringIO()):
                return s.main()

        with patch.object(s, 'shared_lock', side_effect=lambda **kw: contextlib.nullcontext()) as lock, \
                patch.object(s, 'Staging', return_value=runner):
            self.assertEqual(invoke('participation-cutover', '--strict-transition', '155:156'), 1)
            self.assertEqual(invoke('participation-open', '--operation', operation, '--restored-backup-sha256', proof), 1)
            runner.participation.assert_not_called()
            candidate = self.root / 'candidate.json'
            s.atomic(candidate, record(image('b')))
            # Validate the fixture under its real owner before simulating the Linux root CLI.
            with patch.object(s, 'private_json', return_value=s.private_json(candidate)) as read:
                self.assertEqual(invoke('participation-cutover', '--strict-transition', '155:156', '--attempt', '2',
                                        '--candidate', str(candidate), '--smoke-port', '28080', '--smoke-user', '123'), 0)
                read.assert_called_once_with(candidate)
            runner.participation.assert_called_once_with('participation-cutover', record(image('b')), '123', None,
                                                         smoke_port=28080, strict='155:156', attempt=2)
            self.assertEqual(invoke('participation-cutover', '--operation', operation, '--restored-backup-sha256', proof), 0)
            runner.participation.assert_called_with('participation-cutover', None, None, operation, smoke_port=None,
                                                    restored_backup_sha256=proof)
            self.assertEqual(invoke('participation-open', '--operation', operation), 0)
            runner.participation.assert_called_with('participation-open', None, None, operation, smoke_port=None)
            self.assertEqual(lock.call_count, 3)

    def test_split_bills_requires_exact_manifests_and_private_pinned_sql(self):
        rows = real_manifest()
        # The strict transition is pinned to V156 even when later migrations exist.
        s.split_bills_cutover_manifests(rows[:155], rows[:156])
        for version in (1, 155, 156):
            drift = copy.deepcopy(rows[:156])
            drift[version - 1]['checksum'] += 1
            with self.subTest(version=version), self.assertRaisesRegex(s.Refused, 'MANIFEST_MISMATCH'):
                s.split_bills_cutover_manifests(drift[:155], drift)
        for before, after in ((154, 156), (155, 155), (156, 155), (155, 157), (156, 157), (155, 158), (157, 158)):
            with self.subTest(before=before, after=after), self.assertRaisesRegex(s.Refused, 'MANIFEST_MISMATCH'):
                s.split_bills_cutover_manifests(rows[:before], rows[:after])
        self.install_split_sql()
        for name in s.SPLIT_BILLS_SQL:
            path = self.root / name
            original = path.read_bytes()
            path.chmod(0o644)
            with self.subTest(name=name), self.assertRaisesRegex(s.Refused, 'SQL_NOT_PRIVATE'):
                self.r.cutover_files(s.SPLIT_BILLS_SQL, 'SPLIT_BILLS')
            path.chmod(0o600)
            path.write_bytes(original + b'\n')
            with self.subTest(name=name), self.assertRaisesRegex(s.Refused, 'SQL_CHANGED'):
                self.r.cutover_files(s.SPLIT_BILLS_SQL, 'SPLIT_BILLS')
            path.write_bytes(original)

    def test_split_bills_fences_v155_until_restore_then_requires_separate_open(self):
        self.check_offline_product(155, 156)

    def test_browser_requires_closed_resume_after_v159_and_exact_open(self):
        self.check_offline_product(158, 160)

    def test_browser_manifests_refuse_review_shortcuts_and_wrong_environment(self):
        rows = real_manifest()
        s.browser_cutover_manifests(rows[:158], rows[:160])
        for version in (1, 158, 159, 160):
            changed = copy.deepcopy(rows[:160])
            changed[version-1]['checksum'] += 1
            with self.assertRaisesRegex(s.Refused, 'BROWSER_CUTOVER_MANIFEST'):
                s.browser_cutover_manifests(changed[:158], changed)
        for before, after in ((158, 159), (158, 160), (159, 160), (160, 161), (160, 162), (161, 162)):
            old, new = rows[:before], rows[:after]
            with self.assertRaisesRegex(s.Refused, 'BROWSER_OFFLINE'):
                s.compatibility(old, new, dict(from_manifest=s.digest(old), to_manifest=s.digest(new),
                                               backward_compatible=True, reason='This must never authorize mixed writers'))
        fixture = config()
        fixture['runtime'].update(WEB_AUTH_ORIGIN=s.STAGING_WEB_ORIGIN,
                                  WEB_AUTH_SECRET=s.base64.urlsafe_b64encode(bytes(range(32))).decode().rstrip('='))
        s.validate_config(fixture)
        fixture['runtime']['WEB_AUTH_ORIGIN'] = 'https://hookahtootah.club'
        with self.assertRaisesRegex(s.Refused, 'WEB_AUTH_SETTINGS_INVALID'):
            s.validate_config(fixture)

    def test_unified_account_requires_restored_cold_data_and_same_writer(self):
        self.check_offline_product(160, 162)

    def test_unified_account_rejects_unreviewed_schema_and_changed_history(self):
        rows = real_manifest()
        s.unified_cutover_manifests(rows[:160], rows[:162])
        self.assertIn('160:162', s.STRICT_CUTOVERS)
        self.assertNotIn('160:161', s.STRICT_CUTOVERS)
        self.assertNotIn('161:162', s.STRICT_CUTOVERS)
        for version in (1, 159, 160, 161, 162):
            changed = copy.deepcopy(rows[:162])
            changed[version-1]['checksum'] += 1
            with self.assertRaisesRegex(s.Refused, 'UNIFIED_CUTOVER_MANIFEST'):
                s.unified_cutover_manifests(changed[:160], changed)
        for before, after in ((rows[:159], rows[:162]), (rows[:160], rows[:161]), (rows[:161], rows[:162]),
                              (rows[:160], rows[:162] + [rows[-1]])):
            with self.assertRaisesRegex(s.Refused, 'UNIFIED_CUTOVER_MANIFEST'):
                s.unified_cutover_manifests(before, after)

    def test_duty_access_needs_exact_pair_quiet_restore_and_separate_open(self):
        self.check_offline_product(162, 163)

    def test_duty_access_refuses_reviewed_rolling_update_and_wrong_manifest(self):
        rows = real_manifest()
        old, new = rows[:162], rows[:163]
        self.assertIn('162:163', s.STRICT_CUTOVERS)
        s.duty_cutover_manifests(old, new)
        with self.assertRaisesRegex(s.Refused, 'DUTY_OFFLINE'):
            s.compatibility(old, new, dict(from_manifest=s.digest(old), to_manifest=s.digest(new),
                                           backward_compatible=True, reason='A V162 writer lacks duty enforcement'))
        for before, after in ((old[:-1], new), (old, old), (new, old), (old, new + [new[-1]])):
            with self.assertRaisesRegex(s.Refused, 'DUTY_CUTOVER_MANIFEST'):
                s.duty_cutover_manifests(before, after)
        for version in (1, 161, 162, 163):
            changed = copy.deepcopy(new)
            changed[version-1]['checksum'] += 1
            with self.assertRaisesRegex(s.Refused, 'DUTY_CUTOVER_MANIFEST'):
                s.duty_cutover_manifests(changed[:162], changed)

    def test_visibility_access_needs_exact_pair_quiet_restore_and_separate_open(self):
        self.check_offline_product(163, 164)

    def test_visibility_access_refuses_reviewed_rolling_update_and_wrong_manifest(self):
        rows = real_manifest()
        old, new = rows[:163], rows[:164]
        self.assertIn('163:164', s.STRICT_CUTOVERS)
        s.visibility_cutover_manifests(old, new)
        with self.assertRaisesRegex(s.Refused, 'VISIBILITY_OFFLINE'):
            s.compatibility(old, new, dict(from_manifest=s.digest(old), to_manifest=s.digest(new),
                                           backward_compatible=True, reason='A V163 writer still infers visibility from shifts'))
        for before, after in ((old[:-1], new), (old, old), (new, old), (old, new + [new[-1]])):
            with self.assertRaisesRegex(s.Refused, 'VISIBILITY_CUTOVER_MANIFEST'):
                s.visibility_cutover_manifests(before, after)
        for version in (1, 161, 163, 164):
            changed = copy.deepcopy(new)
            changed[version-1]['checksum'] += 1
            with self.assertRaisesRegex(s.Refused, 'VISIBILITY_CUTOVER_MANIFEST'):
                s.visibility_cutover_manifests(changed[:163], changed)

    def test_optional_web_providers_are_bound_to_the_backend_runtime(self):
        fixture = config()
        env = fixture['runtime']
        with self.assertRaisesRegex(s.Refused, 'PROVIDER_WEB_AUTH_REQUIRED'):
            s.validate_config(dict(fixture, runtime=dict(env, WEB_SMS_RU_API_ID='sample')))
        env.update(WEB_AUTH_ORIGIN=s.STAGING_WEB_ORIGIN,
                   WEB_AUTH_SECRET=s.base64.urlsafe_b64encode(bytes(range(32))).decode().rstrip('='))
        for group in s.PROVIDER_GROUPS:
            full = {k: 'qa@example.invalid' if k.endswith('FROM') else 'sample' for k in group}
            s.validate_config(dict(fixture, runtime=dict(env, **full)))
            for key in group:
                for value in ('', ' ', 'line break'):
                    partial = dict(full, **{key: value})
                    with self.assertRaisesRegex(s.Refused, 'PROVIDER_SETTINGS_INVALID'):
                        s.validate_config(dict(fixture, runtime=dict(env, **partial)))
                if len(group) > 1:
                    partial = dict(full)
                    del partial[key]
                    with self.assertRaisesRegex(s.Refused, 'PROVIDER_SETTINGS_INVALID'):
                        s.validate_config(dict(fixture, runtime=dict(env, **partial)))
                with self.assertRaisesRegex(s.Refused, 'WEB_AUTH_ENV_CHANGED'):
                    s.verify_web_environment([k + '=' + v for k, v in env.items()] + [key + '=unexpected'], env)

    def check_offline_product(self, previous, current):
        self.install()
        browser, unified, duty = current == 160, current == 162, current == 163
        visibility = current == 164
        resumable = browser or unified or duty or visibility
        pins, label, inventory_name = {
            156: (s.SPLIT_BILLS_SQL, 'SPLIT_BILLS', 'split-bills-inventory.sql'),
            160: (s.BROWSER_SQL, 'BROWSER', 'browser-access-inventory.sql'),
            162: (s.UNIFIED_SQL, 'UNIFIED', 'unified-account-inventory.sql'),
            163: (s.DUTY_SQL, 'DUTY', 'personal-duty-inventory.sql'),
            164: (s.VISIBILITY_SQL, 'VISIBILITY', 'staff-today-inventory.sql'),
        }[current]
        self.install_split_sql(pins)
        runner = self.r
        runner.config['runtime'][s.PDF_FLAG] = 'true'
        rows = real_manifest()
        old, new = image('a'), image('b')
        old['manifest'], new['manifest'] = rows[:previous], rows[:current]
        runner.rows = s.history_for(old['manifest'])
        if duty or visibility:
            runner.config['runtime']['WEB_SMS_RU_API_ID'] = 'fixture'
        if unified or duty or visibility:
            runner.config['runtime'].update(WEB_AUTH_ORIGIN=s.STAGING_WEB_ORIGIN,
                                            WEB_AUTH_SECRET=s.base64.urlsafe_b64encode(bytes(range(32))).decode().rstrip('='))
        product = runner.document(old)
        s.atomic(runner.compose_file, product)
        state = runner.state()
        state.update(target=old, compose_hash=s.digest(product), runtime_hash=s.digest(runner.config['runtime']))
        runner.save(state)
        source = {'Id': 'old', 'Image': old['id']}
        smoke = {'Id': 'closed', 'State': {'Status': 'created', 'Running': False}}
        opened = {'Id': 'opened', 'State': {'Status': 'created', 'Running': False}}
        metadata = {'Id': old['id'], 'Config': {'Labels': {'org.opencontainers.image.revision': old['revision'],
                                                            'org.opencontainers.image.source': s.SOURCE}}}
        if browser:
            runner.config['runtime'].update(WEB_AUTH_ORIGIN=s.STAGING_WEB_ORIGIN,
                                            WEB_AUTH_SECRET=s.base64.urlsafe_b64encode(bytes(range(32))).decode().rstrip('='))
        if unified:
            runner.config['runtime']['WEB_SMS_RU_API_ID'] = 'fixture'
        files = runner.cutover_files(pins, label)
        answers = {sql: b't\n' for sql in files.values()}
        inventory = files[inventory_name]
        answers[inventory] = b'original\n'

        def compose(*args, payload=None, **kwargs):
            if 'psql' in args:
                self.assertIn(f'cutover_from={previous}', args)
                return answers[payload]
            if 'pg_dump' in args:
                return b'synthetic-dump'
            return b''

        with contextlib.ExitStack() as stack:
            def mock(name, **kwargs):
                return stack.enter_context(patch.object(runner, name, **kwargs))

            mock('require_free_smoke_port')
            mock('inspect_image', return_value=metadata)
            mock('db', side_effect=lambda sql: '170011' if sql.startswith('SHOW') else
                 ('t' if 'pg_is_in_recovery' in sql else '0'))
            mock('compose', side_effect=compose)
            mock('backup', wraps=s.Staging.backup.__get__(runner))
            mock('ready')
            mock('observe')
            candidate = mock('candidate', return_value=new)
            backends = mock('participation_backends', side_effect=[[source], [source], [smoke], []])
            mock('cutover_backend', side_effect=lambda _, user=None, port=None: smoke if user else opened)
            docker = mock('run', return_value=b'[{"Containers":{"db-original":{}}}]')
            start = ('participation-cutover', record(new), '123', None)
            options = dict(strict=f'{previous}:{current}', smoke_port=28080, attempt=2)
            if unified or duty or visibility:
                with patch.dict(runner.config['runtime'], WEB_AUTH_SECRET='x'*43), self.assertRaisesRegex(
                        s.Refused, 'CUTOVER_CONFIG_CHANGED'):
                    runner.participation(*start, **options)
            if resumable:
                with patch.dict(runner.config['runtime'], API_SESSION_JWT_SECRET='r'*40),                         self.assertRaisesRegex(s.Refused, 'CUTOVER_CONFIG_CHANGED'):
                    runner.participation(*start, **options)
            answers[files['operational-orders-schema.sql']] = b'f'
            with self.assertRaisesRegex(s.Refused, 'SCHEMA_OR_OPERATIONS_CHANGED'):
                runner.participation(*start, **options)
            docker.assert_not_called()
            answers[files['operational-orders-schema.sql']] = b't'
            result = runner.participation(*start, **options)
            candidate.assert_called_with(record(new), expected_attempt=2)
            self.assertEqual(result['phase'], 'PREPARE')
            self.assertNotIn('backend', s.private_json(runner.compose_file)['services'])
            self.assertEqual(runner.state()['ci_attempt'], 2)
            resume = ('participation-cutover', None, None, result['operation'])
            opening = ('participation-open', None, None, result['operation'])
            with self.assertRaisesRegex(s.Refused, 'CUTOVER_NOT_ACCEPTED'):
                runner.participation(*opening)
            for proof in (None, '0' * 64):
                with self.assertRaisesRegex(s.Refused, 'EXTERNAL_RESTORE_REQUIRED'):
                    runner.participation(*resume, restored_backup_sha256=proof)
            self.assertFalse(any(c.args[0][:2] == ['docker', 'start'] for c in docker.call_args_list))
            answers[inventory] = b'changed'
            with self.assertRaisesRegex(s.Refused, 'HISTORICAL_ROWS_CHANGED'):
                runner.participation(*resume, restored_backup_sha256=result['sha256'])
            self.assertEqual(runner.state()['phase'], 'PREPARE')
            answers[inventory] = b'original\n'
            if resumable:
                with patch.object(runner, 'ready', side_effect=KeyboardInterrupt), self.assertRaises(KeyboardInterrupt):
                    runner.participation(*resume)
                self.assertEqual(runner.state()['phase'], 'START')
                smoke['State'].update(Status='exited', Running=False)
                runner.rows = s.history_for(rows[:current if duty or visibility else 161 if unified else 159])
                runner.rows[-1]['checksum'] += 1
                with self.assertRaisesRegex(s.Refused, 'SOURCE_DATABASE_CHANGED'):
                    runner.participation(*resume)
                runner.rows = s.history_for(rows[:current if duty or visibility else 161 if unified else 159])
                if unified or duty or visibility:
                    partial = (files['staff-today-pristine.sql'] if visibility else
                               files['personal-duty-pristine.sql'] if duty else
                               b'\\set unified_partial_161 1\n' + files['unified-account-pristine.sql'])
                    with patch.dict(runner.config['runtime'], WEB_SMS_RU_API_ID='changed'), self.assertRaisesRegex(
                            s.Refused, 'CUTOVER_CONFIG_CHANGED'):
                        runner.participation(*resume)
                    with self.assertRaisesRegex(s.Refused, 'PARTICIPATION_CUTOVER_IN_PROGRESS'):
                        runner.apply('rollback')
                else:
                    partial = b'\\set browser_partial_159 1\n' + files['browser-access-pristine.sql']
                answers[partial] = b'f'
                with self.assertRaisesRegex(s.Refused, 'SCHEMA_OR_OPERATIONS_CHANGED'):
                    runner.participation(*resume)
                answers[partial] = b't'
                with patch.dict(smoke, Id='other'), self.assertRaisesRegex(s.Refused, 'START_ID_CHANGED'):
                    runner.participation(*resume)
            self.assertEqual(runner.participation(*resume)['phase'], 'ACCEPTANCE')
            self.assertEqual(runner.state()['restored_backup_sha256'], result['sha256'])
            runner.rows = s.history_for(new['manifest'])
            smoke['State'].update(Status='running', Running=True)
            self.assertEqual(runner.participation(*resume)['phase'], 'ACCEPTANCE')
            dump = Path(result['backup'])
            saved = dump.read_bytes()
            dump.write_bytes(b'changed')
            with self.assertRaisesRegex(s.Refused, 'CUTOVER_BACKUP_CHANGED'):
                runner.participation(*opening)
            dump.write_bytes(saved)
            checks = (s.VISIBILITY_TARGET_CHECKS if visibility else
                      s.DUTY_TARGET_CHECKS if duty else s.UNIFIED_TARGET_CHECKS if unified else
                      s.BROWSER_TARGET_CHECKS if browser else None) or (
                *s.SPLIT_BILLS_SOURCE_CHECKS, 'split-bills-schema.sql', 'split-bills-pristine.sql')
            for name in checks:
                answers[files[name]] = b'f'
                with self.subTest(name=name), self.assertRaisesRegex(s.Refused, 'SCHEMA_OR_OPERATIONS_CHANGED'):
                    runner.participation(*opening)
                answers[files[name]] = b't'
                self.assertEqual(runner.state()['phase'], 'ACCEPTANCE')
            # Lose the response to compose --no-start, then resume with the created PRODUCT.
            def interrupted_create(*args, **kwargs):
                if '--no-start' in args:
                    raise KeyboardInterrupt
                return compose(*args, **kwargs)

            with patch.object(runner, 'compose', side_effect=interrupted_create), self.assertRaises(KeyboardInterrupt):
                runner.participation(*opening)
            self.assertEqual(runner.state()['phase'], 'OPENING')
            backends.side_effect = None
            backends.return_value = [opened]
            dump.write_bytes(b'changed')
            with self.assertRaisesRegex(s.Refused, 'CUTOVER_BACKUP_CHANGED'):
                runner.participation(*opening)
            dump.write_bytes(saved)
            sidecar = dump.with_suffix('.json')
            receipt = s.private_json(sidecar)
            s.atomic(sidecar, dict(receipt, sha256='0' * 64))
            with self.assertRaisesRegex(s.Refused, 'CUTOVER_BACKUP_CHANGED'):
                runner.participation(*opening)
            s.atomic(sidecar, receipt)
            self.assertNotIn(['docker', 'start', 'opened'], [c.args[0] for c in docker.call_args_list])
            with patch.object(runner, 'ready', side_effect=KeyboardInterrupt), self.assertRaises(KeyboardInterrupt):
                runner.participation(*opening)
            opened['State'].update(Status='running', Running=True)
            answers[inventory] = b'new product writes'
            self.assertEqual(runner.participation(*opening)['status'], 'SUCCESS')
            self.assertEqual(runner.participation(*opening)['phase'], 'COMPLETE')
            commands = [c.args[0] for c in docker.call_args_list]
            self.assertEqual([cmd for cmd in commands if cmd[1] in ('rm', 'start')],
                             [['docker', 'rm', 'old'], ['docker', 'start', 'closed'],
                              *([['docker', 'start', 'closed']] if resumable else []),
                              ['docker', 'rm', 'closed'], ['docker', 'start', 'opened']])
            self.assertEqual(runner.state()['binding'], state['binding'])
            self.assertEqual(s.private_json(runner.compose_file), runner.document(new))
            with self.assertRaisesRegex(s.Refused, 'SCHEMA_ROLLBACK_FORBIDDEN'):
                runner.apply('rollback')

    def test_v156_to_v157_requires_exact_review_and_backup_before_backend_update(self):
        self.assert_additive_transition_requires_review_and_backup(156, 'transfer request table')

    def test_v157_to_v158_requires_exact_review_and_backup_before_backend_update(self):
        self.assert_additive_transition_requires_review_and_backup(157, 'staff work session table')

    def assert_additive_transition_requires_review_and_backup(self, source_version, description):
        rows = real_manifest()
        old, target = image('a'), image('b')
        old['manifest'], target['manifest'] = rows[:source_version], rows[:source_version + 1]
        self.r.images.update({item['image']: item for item in (old, target)})
        self.r.compose('up', 'postgres')
        doc = self.r.document(old)
        s.atomic(self.r.compose_file, doc)
        self.r.save({'status': 'SUCCESS', 'operation': f'fixture-v{source_version}', 'target': old,
                     'binding': self.r.binding(), 'config_binding': self.r.config_binding(),
                     'runtime_hash': s.digest(self.r.config['runtime']), 'compose_hash': s.digest(doc)})
        self.r.compose('up', 'backend')
        before = self.r.state()
        start = len(self.r.calls)
        review = dict(from_manifest=s.digest(old['manifest']), to_manifest=s.digest(target['manifest']),
                      backward_compatible=True, reason=f'Synthetic review of the additive {description}.')
        for invalid in (None, dict(review, from_manifest=s.digest(rows[:source_version - 1])),
                        dict(review, to_manifest=s.digest(old['manifest'])), dict(review, backward_compatible=False)):
            with self.subTest(review=invalid), self.assertRaisesRegex(s.Refused, 'EXACT_COMPATIBILITY_REVIEW_REQUIRED'):
                self.r.apply('deploy', record(target), invalid)
        self.assertEqual(self.r.state(), before)
        self.assertEqual(self.r.calls[start:], [])

        result = self.r.apply('deploy', record(target), review)
        self.assertEqual((result['status'], result['schema']), ('SUCCESS', source_version + 1))
        self.assertEqual(self.r.calls[start:], [
            ['stop', '--timeout', '30', 'backend'], ['backup'],
            ['up', '-d', '--no-build', '--pull', 'never', '--no-deps', '--force-recreate', 'backend'],
        ])
        self.assertEqual(self.r.backups, [['guest-existing-order']])
        self.assertEqual(self.r.payload, self.r.backups[0])
        self.assertEqual(self.r.binding(), before['binding'])
        self.assertEqual(self.r.history(), s.history_for(target['manifest']))
        with self.assertRaisesRegex(s.Refused, 'SCHEMA_ROLLBACK_FORBIDDEN'):
            self.r.apply('rollback')

    def test_changed_historical_sql_rejected(self):
        self.install(); target = self.r.images[image('b')['image']]; target['manifest'][0]['sha256'] = 'changed'
        with self.assertRaisesRegex(s.Refused, 'APPEND_ONLY'): self.r.apply('deploy', record(target))
        self.assertEqual(self.r.app, image()['id'])
    def test_failure_blocks_retry_reconcile_verifies_then_accepts(self):
        self.install(); self.r.bad = True
        with self.assertRaisesRegex(s.Refused, 'READINESS'): self.r.apply('deploy', record(image('b')))
        self.assertEqual(self.r.state()['status'], 'UNKNOWN')
        with self.assertRaisesRegex(s.Refused, 'UNFINISHED'): self.r.apply('deploy', record(image('c')))
        with self.assertRaisesRegex(s.Refused, 'READINESS'): self.r.apply('reconcile')
        self.r.bad = False
        self.assertEqual(self.r.apply('reconcile')['status'], 'SUCCESS')
    def test_failed_update_can_explicitly_rollback_unchanged_schema(self):
        self.install(); self.r.bad = True
        with self.assertRaises(s.Refused): self.r.apply('deploy', record(image('b')))
        self.r.bad = False
        self.r.apply('rollback'); self.assertEqual(self.r.app, image()['id'])
        self.assertEqual(self.r.payload, ['guest-existing-order'])
    def test_unknown_after_command_never_loses_intent(self):
        self.install()
        with patch.object(self.r, 'compose', side_effect=s.Refused('COMMAND_TIMEOUT_OUTCOME_UNKNOWN')):
            with self.assertRaises(s.Refused): self.r.apply('deploy', record(image('b')))
        self.assertEqual(self.r.state()['status'], 'UNKNOWN')
        with self.assertRaisesRegex(s.Refused, 'BACKEND'): self.r.apply('reconcile')
        self.r.apply('rollback')
    def test_db_drift_and_config_drift_refused(self):
        self.install(); self.r.pg['container'] = 'replacement'
        with self.assertRaisesRegex(s.Refused, 'BINDING'): self.r.apply('deploy', record(image('b')))
        self.r.config['postgres_password'] = 'z' * 40
        with self.assertRaisesRegex(s.Refused, 'CONFIG'): self.r.apply('backup')
    def test_initial_enabled_telegram_and_non_v126_refused(self):
        self.r.config['runtime']['TELEGRAM_BOT_ENABLED'] = 'true'
        with self.assertRaisesRegex(s.Refused, 'TELEGRAM'): self.install()
        self.r.config['runtime']['TELEGRAM_BOT_ENABLED'] = 'false'
        self.r.images[image()['image']] = image('a', 127)
        with self.assertRaisesRegex(s.Refused, 'EXACT_V126'): self.install()
    def test_backup_failure_prevents_schema_change(self):
        self.install(); target = image('b', 127); self.r.images[target['image']] = target
        review = dict(from_manifest=s.digest(image()['manifest']), to_manifest=s.digest(target['manifest']),
                      backward_compatible=True, reason='Additive reviewed migration with compatibility retained')
        with patch.object(self.r, 'backup', side_effect=s.Refused('BACKUP_FAILED')):
            with self.assertRaisesRegex(s.Refused, 'BACKUP_FAILED'): self.r.apply('deploy', record(target), review)
        self.assertEqual(len(self.r.rows), 126); self.assertEqual(self.r.app, image()['id'])
    def test_tampered_compose_refused(self):
        self.install(); s.atomic(self.r.compose_file, {'services': {'clubs': {}}})
        with self.assertRaisesRegex(s.Refused, 'COMPOSE_CHANGED'): self.r.apply('deploy', record(image('b')))


class ContractTests(unittest.TestCase):
    def test_wrong_digest_architecture_and_source_are_refused(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve(); s.atomic(root / 'config.json', config())
            ref = image()['image']
            data = {'Os': 'linux', 'Architecture': 'amd64', 'RepoDigests': [ref], 'Id': image()['id'],
                    'Config': {'Labels': {'org.opencontainers.image.source': s.SOURCE,
                                          'org.opencontainers.image.revision': 'a' * 40}}}
            calls = []
            def runner(argv, **kwargs):
                calls.append(argv)
                return json.dumps([data]).encode() if 'inspect' in argv else b''
            runtime = s.Staging(root, runner)
            self.assertEqual(runtime.inspect_image(ref)['Id'], image()['id'])
            data['RepoDigests'] = ['foreign@sha256:' + 'f' * 64]
            with self.assertRaisesRegex(s.Refused, 'DIGEST'): runtime.inspect_image(ref)
            data['RepoDigests'] = [ref]; data['Architecture'] = 'arm64'
            with self.assertRaisesRegex(s.Refused, 'ARCHITECTURE'): runtime.inspect_image(ref)
            data['Architecture'] = 'amd64'; data['Config']['Labels']['org.opencontainers.image.source'] = 'foreign'
            with patch.object(s, 'verify_ci', return_value={'id': 1}):
                with self.assertRaisesRegex(s.Refused, 'SOURCE_REVISION'): runtime.candidate(record(image()))
            self.assertFalse(any('create' in call for call in calls))

    def test_wrong_host_refused_before_docker(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve(); s.atomic(root / 'config.json', config())
            calls = []
            runtime = s.Staging(root, lambda *a, **kw: calls.append(a))
            with patch.object(s.sys, 'platform', 'linux'), patch.object(s.os, 'geteuid', return_value=0), \
                    patch.object(s.socket, 'gethostname', return_value='wrong-host'):
                with self.assertRaisesRegex(s.Refused, 'WRONG_HOST'): runtime.host_check()
            self.assertEqual(calls, [])

    def test_missing_migrations_refused(self):
        for count in (0, 125):
            raw = io.BytesIO()
            with zipfile.ZipFile(raw, 'w') as jar:
                for n in range(1, count + 1):
                    jar.writestr(f'db/migration/postgresql/V{n}__fixture.sql', 'SELECT 1;\n')
            with self.assertRaisesRegex(s.Refused, 'V126'): s.manifest(raw.getvalue())

    def test_compose_isolation_and_secrets_not_interpolated(self):
        with tempfile.TemporaryDirectory() as tmp:
            r = MemoryStaging(Path(tmp).resolve()); doc = r.document(image())
            self.assertEqual(set(doc['services']), {'postgres', 'backend'})
            self.assertNotIn('ports', doc['services']['postgres'])
            self.assertEqual(doc['services']['backend']['ports'], ['127.0.0.1:8080:8080'])
            self.assertNotIn('external', json.dumps(doc)); self.assertNotIn('8081', json.dumps(doc))
            self.assertEqual(doc['services']['backend']['environment']['TELEGRAM_BOT_ENABLED'], 'false')
    def test_info_media_r2_opt_in_reuses_validated_staging_connection_only(self):
        old = config(); before = copy.deepcopy(old); s.validate_config(old); self.assertEqual(old, before)
        c = config(); c['runtime']['VENUE_INFO_MEDIA_R2_ENABLED'] = 'true'
        with self.assertRaisesRegex(s.Refused, 'R2_CONFIG_INCOMPLETE'): s.validate_config(c)
        c['runtime'].update({'STAFF_PHOTOS_R2_ENABLED': 'false', 'STAFF_PHOTOS_R2_ENDPOINT': 'https://' + 'a'*32 + '.eu.r2.cloudflarestorage.com',
                             'STAFF_PHOTOS_R2_BUCKET': 'hookah-tootah-media-staging-eu', 'STAFF_PHOTOS_R2_ACCESS_KEY': 'a'*32,
                             'STAFF_PHOTOS_R2_SECRET_KEY': 'b'*64, 'STAFF_PHOTOS_R2_REGION': 'auto', 'STAFF_PHOTOS_R2_JURISDICTION': 'eu'})
        s.validate_config(c)
        c['runtime']['VENUE_INFO_MEDIA_R2_ENABLED'] = 'maybe'
        with self.assertRaisesRegex(s.Refused, 'INFO_MEDIA_FLAG_INVALID'): s.validate_config(c)

    def test_bad_configs_refused(self):
        for key, value in [('postgres_image', 'postgres:17'), ('postgres_password', 'change-me'), ('architecture', 'unknown')]:
            c = config(); c[key] = value
            with self.subTest(key=key), self.assertRaises(s.Refused): s.validate_config(c)
        c = config(); c['runtime']['DB_JDBC_URL'] = 'foreign'
        with self.assertRaises(s.Refused): s.validate_config(c)
    def test_real_migration_manifest_v1_to_v126(self):
        rows = real_manifest(historical=True)
        self.assertEqual([r['version'] for r in rows], list(range(1, 127)))
        self.assertEqual(rows[-1]['script'], 'V126__support_thread_read_message_cursor.sql')

    def test_current_manifest_is_exact_append_only_and_offline_versions_are_fenced(self):
        historical, current = real_manifest(True), real_manifest()
        self.assertEqual(current[:126], historical)
        self.assertEqual([r['version'] for r in current], list(range(1, 165)))
        self.assertEqual(current[126:144], [
            {'version': 127, 'script': 'V127__staff_profile_photos.sql',
             'sha256': '2034cdaf16b62e2f0eeacfc07bfd0d1941cad327cb5e6e7785af5e50ee514846', 'checksum': 881920632},
            {'version': 128, 'script': 'V128__venue_info_media_objects.sql',
             'sha256': '153579d56223a9cadd5f988081b86853cdc7394275e160b968c6200cff5fdaf9', 'checksum': 397301090},
            {'version': 129, 'script': 'V129__venue_public_addresses.sql',
             'sha256': 'fb21b03533360487287e4d72bc8fd43bdc5319271ac688aa96c0635d6839f4ec', 'checksum': -618822785},
            {'version': 130, 'script': 'V130__backfill_venue_public_addresses.sql',
             'sha256': '8cbeabf2d72b754310b4acfd0d919f736f0132f5e26aa1f91e8103f3f5b90d26', 'checksum': 123295140},
            {'version': 131, 'script': 'V131__venue_accounting_shifts.sql',
             'sha256': '8579a805509807d151004f9be95c356e4e3de543e6645d320e6fc8dd25555764', 'checksum': -882993773},
            {'version': 132, 'script': 'V132__halls_seating_table_booking.sql',
             'sha256': '2069100fbdeb3ee2fe4cd69db78f9bb11ff41572d50315d8607a1c5b26bd6500', 'checksum': 1841965168},
            {'version': 133, 'script': 'V133__venue_dashboard_monitor_indexes.sql',
             'sha256': 'b22025ab2f5a7f586f9f9c9db2ef3208e89568bfca6659eca2bc8451dbeda058', 'checksum': -265910801},
            {'version': 134, 'script': 'V134__menu_featured.sql',
             'sha256': 'c9aed98599540bad2cfbb5d7b9614a273ef910659e6b3bd6af82d04987c5b356', 'checksum': -2093614118},
            {'version': 135, 'script': 'V135__menu_featured_operations.sql',
             'sha256': 'a7e4cf7261d525fd724a10df71de85db2604d539e8de569aab93efd1b4185a2e', 'checksum': -19194965},
            {'version': 136, 'script': 'V136__loyalty_paid_lifecycle.sql',
             'sha256': 'a7a427fe485b97ed16f2d9cdbb58919ec632f87918fc6a419b8fcb15c3a6538a', 'checksum': 175921982},
            {'version': 137, 'script': 'V137__loyalty_unit_corrections.sql',
             'sha256': 'c0873f2adee8f39659a4c28f569425e8373517b7ba51a32a0615f6af919f27a5', 'checksum': 291752703},
            {'version': 138, 'script': 'V138__analytics_transition_facts.sql',
             'sha256': 'f164924add1fd946be41e4da9c987d6ba4a3c731a557c65044308fa3ead1bcad', 'checksum': -1365431134},
            {'version': 139, 'script': 'V139__order_closed_fact.sql',
             'sha256': '436d11999369fc24ce9730bec9423552956b0536eb42fba786e2798f77de7fe4', 'checksum': -1665224979},
            {'version': 140, 'script': 'V140__accounting_create_result.sql',
             'sha256': '15da3529b3799195956caf7c933267b5f89d4ed174a8fab36fd2049d5d48e56e', 'checksum': 2073263648},
            {'version': 141, 'script': 'V141__guest_exit_event_id.sql',
             'sha256': 'f101dfb5b7b3d572eeeadfed376f1b8a27277126b1a9cc5e90309a2c6e602f37', 'checksum': 1610445214},
            {'version': 142, 'script': 'V142__telegram_chat_table_session.sql',
             'sha256': '5b595fbe139f39b0e94c92aa5c233062f093c46e13635fad029ea2b3a7cdbf99', 'checksum': -58333985},
            {'version': 143, 'script': 'V143__billing_courtesy_operation.sql',
             'sha256': '5c691365880e08b2cbff794d60d1bd046d58737c78ad82a555d0c9a3e839ffa6', 'checksum': 1900727557},
            {'version': 144, 'script': 'V144__guest_visit_generations.sql',
             'sha256': 'c913bfc1523b20236934b5b740810875dce3b84cb836ac7d1a8900c16c6d71e6', 'checksum': -616427711},
        ])
        self.assertEqual([r['script'] for r in current[144:]], [
            'V145__bot_prepared_checkouts.sql',
            'V146__shift_extension_request_keys.sql',
            'V147__shift_extension_terms_revision.sql',
            'V148__venue_location_region.sql',
            'V149__menu_item_photos.sql',
            'V150__venue_branding.sql',
            'V151__billing_invoice_corrections.sql',
            'V152__suspension_provenance.sql',
            'V153__open_table_reservations.sql',
            'V154__operational_visits.sql',
            'V155__staff_visit_orders.sql',
            'V156__split_bill_accounts.sql',
            'V157__guest_tab_transfer_requests.sql',
            'V158__staff_work_sessions.sql',
            'V159__user_identity.sql',
            'V160__browser_access.sql',
            'V161__unified_account.sql',
            'V162__table_browser_visits.sql',
            'V163__personal_duty.sql',
            'V164__staff_today_visibility.sql',
        ])

        self.assertEqual(current[147], {
            'version': 148, 'script': 'V148__venue_location_region.sql',
            'sha256': 'fd83c624625c36655835f7a15ed75c798822b88902551002af36af0790fbd747',
            'checksum': 2097337739,
        })
        self.assertEqual(current[148], {
            'version': 149, 'script': 'V149__menu_item_photos.sql',
            'sha256': 'a852de1ad38a0074022d1285a634887768a87c863e38b3a1d0871fa658f0b2fe',
            'checksum': 1858912995,
        })

        self.assertEqual(current[149], {
            'version': 150, 'script': 'V150__venue_branding.sql',
            'sha256': '0d9596fe5a0dc595517fc419383f01bf45f2056bf128a1e3f1e3c07f0f354577',
            'checksum': -1062131183,
        })

        self.assertEqual(current[150], {
            'version': 151, 'script': 'V151__billing_invoice_corrections.sql',
            'sha256': '625ec4ed8d380a3fcb841c81fffcfa1b60e707a08f8a6cf430f346e1db3c2917',
            'checksum': 270021681,
        })

        self.assertEqual(current[151], {
            'version': 152, 'script': 'V152__suspension_provenance.sql',
            'sha256': 'f0b5656e2e977b64f782569a2a5fa3b9784704da1f92fe230ee92753c9ab0861',
            'checksum': 1486191707,
        })

        self.assertEqual(current[152], {
            'version': 153, 'script': 'V153__open_table_reservations.sql',
            'sha256': '96823fc2f7aad3d5892bb3e47e8bdc7cab13fc86cec71f29c57cfb92bd578b98',
            'checksum': 616683255,
        })

        self.assertEqual(current[153], {
            'version': 154, 'script': 'V154__operational_visits.sql',
            'sha256': '5f8e83d2d22213648bbb1f2400ce082ee4f141579b1507a3e01cbc90c6673321',
            'checksum': -891596303,
        })

        self.assertEqual(current[154], {
            'version': 155, 'script': 'V155__staff_visit_orders.sql',
            'sha256': 'b4244cf982aac8eb8d2311d759995b3fa96d5e0c7b508686b8f166f1f92835f7',
            'checksum': 766265550,
        })

        self.assertEqual(current[155], {
            'version': 156, 'script': 'V156__split_bill_accounts.sql',
            'sha256': '85550462278f9fd79e1121155891862ea302337f81a5f3c7ce6ccb1c2dc00834',
            'checksum': -407369911,
        })

        self.assertEqual(current[156], {
            'version': 157, 'script': 'V157__guest_tab_transfer_requests.sql',
            'sha256': '6c103548bbab13a28733da95619c372671ec5394fb3b86a8593369e35c0af71b',
            'checksum': -1716503771,
        })

        self.assertEqual(current[157], {
            'version': 158, 'script': 'V158__staff_work_sessions.sql',
            'sha256': 'c15d8914b7708aeec717f2a725ea148ca0cc1c9fa34e9253318d8b8ceae31959',
            'checksum': 308549610,
        })

        self.assertEqual(current[158], {
            'version': 159, 'script': 'V159__user_identity.sql',
            'sha256': '7d9b1763aca6fd7ac14dd1b7d1807f12a47546d46a7114c17e900e77cb70eb5b',
            'checksum': -774029112,
        })

        self.assertEqual(current[159], {
            'version': 160, 'script': 'V160__browser_access.sql',
            'sha256': '322ae2c1a5f66d9fc6413a10c6afb97ed48326b644a9b2109d83650b0a88ccfd',
            'checksum': 1703332064,
        })

        self.assertEqual(current[160], {
            'version': 161, 'script': 'V161__unified_account.sql',
            'sha256': 'e0509f503eef44f87a7aa53a5c97cdf656db509bfdff0c5b383afad27774fba7',
            'checksum': 1767075790,
        })
        self.assertEqual(current[161], {
            'version': 162, 'script': 'V162__table_browser_visits.sql',
            'sha256': '03eb3b57f2e99d331ca1c117424203be94d976e79e6dd52a7fe91b41e5586a8b',
            'checksum': 1983975540,
        })

        self.assertEqual(current[162], {
            'version': 163, 'script': 'V163__personal_duty.sql',
            'sha256': '6e081a01def39e85cb87c003eefeaf66ea62069cba40c12d7b17f4750271c47a',
            'checksum': -558252316,
        })

        self.assertEqual(current[163], {
            'version': 164, 'script': 'V164__staff_today_visibility.sql',
            'sha256': '63ce3b48ab18697b924d5246504f2eecdd575ba818657b479f50e36717d1c28d',
            'checksum': 941433662,
        })

        def reviewed(old, new):
            return dict(from_manifest=s.digest(old), to_manifest=s.digest(new),
                        backward_compatible=True, reason='Synthetic exact compatibility fixture only.')

        with self.assertRaisesRegex(s.Refused, 'EXACT_COMPATIBILITY_REVIEW'):
            s.compatibility(current[:147], current[:150])
        v150, v151, v152 = current[:150], current[:151], current[:152]
        with self.assertRaisesRegex(s.Refused, 'RESERVATION_OFFLINE_CUTOVER_REQUIRED'):
            s.compatibility(v152, current[:153])
        s.operational_visit_cutover_manifests(current[:153], current[:155])
        for start, end in ((153, 154), (153, 155), (154, 155)):
            old, new = current[:start], current[:end]
            for attestation in (None, reviewed(old, new)):
                with self.subTest(start=start, end=end), self.assertRaisesRegex(
                        s.Refused, 'OPERATIONAL_VISIT_OFFLINE_CUTOVER_REQUIRED'):
                    s.compatibility(old, new, attestation)
        s.compatibility(current[:155], current[:155])
        for version in (153, 154, 155):
            drift = copy.deepcopy(current[:155])
            drift[version - 1]['checksum'] = 0
            with self.subTest(version=version), self.assertRaisesRegex(s.Refused, 'MANIFEST_MISMATCH'):
                s.operational_visit_cutover_manifests(current[:153], drift)
        v155 = current[:155]
        for target in (current[:156], current[:157], current[:158], current[:159], current[:160], current[:162], current[:163], current):
            s.compatibility(target, target)
            for attestation in (None, reviewed(v155, target)):
                with self.subTest(end=len(target), reviewed=bool(attestation)), self.assertRaisesRegex(
                        s.Refused, 'SPLIT_BILLS_OFFLINE_CUTOVER_REQUIRED'):
                    s.compatibility(v155, target, attestation)
        with self.assertRaisesRegex(s.Refused, 'EXACT_COMPATIBILITY_REVIEW'):
            s.compatibility(v151, v152)
        with self.assertRaisesRegex(s.Refused, 'BILLING_OFFLINE_CUTOVER_REQUIRED'):
            s.compatibility(v150, v151)
        strict_review = reviewed(v150, v151)
        strict_review['backward_compatible'] = False
        strict_review['reason'] = 'V150 invoice writer relies on the exact-period constraint replaced by V151.'
        with self.assertRaisesRegex(s.Refused, 'BILLING_OFFLINE_CUTOVER_REQUIRED'):
            s.compatibility(v150, v151, strict_review)
        s.compatibility(v150[:-1], v150, reviewed(v150[:-1], v150))

        compatible = current[:143]
        review = reviewed(historical, compatible)
        s.compatibility(historical, compatible, review)
        with self.assertRaisesRegex(s.Refused, 'EXACT_COMPATIBILITY_REVIEW'):
            s.compatibility(historical, compatible)
        for field in ('sha256', 'checksum', 'script'):
            drift = copy.deepcopy(compatible); drift[0][field] = 'changed'
            with self.subTest(field=field), self.assertRaisesRegex(s.Refused, 'APPEND_ONLY'):
                s.compatibility(historical, drift, review)
        for version in range(127, 144):
            for field in ('sha256', 'checksum', 'script'):
                drift = copy.deepcopy(compatible); drift[version - 1][field] = 'changed'
                with self.subTest(version=version, field=field), self.assertRaisesRegex(s.Refused, 'EXACT_COMPATIBILITY_REVIEW'):
                    s.compatibility(historical, drift, review)
        for start, end in ((143, 144), (143, 145), (144, 145), (145, 146), (146, 147), (126, 147), (126, 148), (126, 149)):
            old, new = current[:start], current[:end]
            for attestation in (None, reviewed(old, new)):
                with self.subTest(start=start, end=end), self.assertRaisesRegex(s.Refused, 'PARTICIPATION_OFFLINE_CUTOVER'):
                    s.compatibility(old, new, attestation)
        with tempfile.TemporaryDirectory() as tmp:
            runtime = MemoryStaging(Path(tmp).resolve())
            bootstrap, target = image(), image('b', 127)
            bootstrap['manifest'], target['manifest'] = historical, current
            runtime.images.update({bootstrap['image']: bootstrap, target['image']: target})
            with self.assertRaisesRegex(s.Refused, 'EXACT_V126'): runtime.apply('install', record(target))
            self.assertEqual(runtime.calls, [])
            self.assertEqual(runtime.apply('install', record(bootstrap))['schema'], 126)
            with self.assertRaisesRegex(s.Refused, 'PARTICIPATION_OFFLINE_CUTOVER'):
                runtime.apply('deploy', record(target))
            self.assertEqual(runtime.history(), s.history_for(historical))
            with self.assertRaisesRegex(s.Refused, 'PARTICIPATION_OFFLINE_CUTOVER'):
                runtime.apply('deploy', record(target), reviewed(historical, current))
            self.assertEqual(runtime.history(), s.history_for(historical))
            self.assertEqual(len(runtime.backups), 0)

    def test_bad_image_rejected_before_docker(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve(); s.atomic(root / 'config.json', config())
            calls = []
            runtime = s.Staging(root, runner=lambda *a, **k: calls.append(a))
            with self.assertRaisesRegex(s.Refused, 'IMMUTABLE'): runtime.candidate(dict(image='clubs:latest', revision='a' * 40, ci_run=1))
            self.assertEqual(calls, [])


class PublicCiTests(unittest.TestCase):
    def setUp(self):
        self.info = {'id': 1, 'run_attempt': 1, 'head_sha': 'a' * 40, 'event': 'push',
                     'path': '.github/workflows/ci.yml', 'repository': {'full_name': s.REPO},
                     'head_repository': {'full_name': s.REPO}, 'status': 'completed',
                     'conclusion': 'success', 'html_url': s.SOURCE + '/actions/runs/1'}
        self.jobs = [self.job(n, name + ' (21)') for n, name in enumerate(sorted(s.REQUIRED_JOBS), 1)]
        self.base = 'https://api.github.com/repos/' + s.REPO + '/actions/runs/1'
        self.requests = []
        self.transport = patch.object(s.urllib.request.HTTPSHandler, 'https_open', side_effect=self.respond)
        self.http = self.transport.start()
        self.addCleanup(self.transport.stop)
        self.subprocess = patch.object(s.subprocess, 'run', side_effect=AssertionError('CI must not invoke gh'))
        self.subprocess.start()
        self.addCleanup(self.subprocess.stop)

    def job(self, number, name='extra'):
        return {'id': number, 'run_id': 1, 'head_sha': 'a' * 40, 'name': name,
                'status': 'completed', 'conclusion': 'success'}

    def response(self, request, value, *, raw=None, code=200, headers=None):
        raw = json.dumps(value).encode() if raw is None else raw
        metadata = Message()
        for key, value in (headers if headers is not None else {'Content-Length': str(len(raw))}).items():
            metadata[key] = value
        response = urllib.response.addinfourl(io.BytesIO(raw), metadata, request.full_url, code)
        response.msg = 'fixture'
        return response

    def respond(self, request):
        self.requests.append(request)
        self.assertEqual(request.get_method(), 'GET')
        self.assertEqual(request.host, 'api.github.com')
        self.assertFalse(request.has_proxy())
        self.assertGreater(request.timeout, 0)
        self.assertLessEqual(request.timeout, 10)
        headers = {k.lower(): v for k, v in request.header_items()}
        self.assertNotIn('authorization', headers)
        self.assertNotIn('proxy-authorization', headers)
        self.assertEqual(headers['accept'], 'application/vnd.github+json')
        self.assertEqual(headers['x-github-api-version'], '2026-03-10')
        self.assertTrue(headers['user-agent'])
        if request.full_url == self.base:
            return self.response(request, self.info)
        page = int(request.full_url.rsplit('=', 1)[1])
        self.assertEqual(request.full_url, self.base + f'/jobs?filter=latest&per_page=100&page={page}')
        return self.response(request, {'total_count': len(self.jobs), 'jobs': self.jobs[(page - 1) * 100:page * 100]})

    def verify(self):
        return s.verify_ci('a' * 40, '1')

    def test_cutover_requires_main_attempt_two_and_successful_publisher(self):
        def verify():
            return s.verify_ci('a' * 40, 1, expected_attempt=2)
        with self.assertRaisesRegex(s.Refused, 'CUTOVER_CI_ATTEMPT_CHANGED'):
            verify()
        self.info.update(run_attempt=2, head_branch='main')
        with self.assertRaisesRegex(s.Refused, 'CUTOVER_PUBLISH_JOB_REQUIRED'):
            verify()
        self.jobs.append(self.job(100, 'publish-ghcr'))
        self.assertEqual(verify()['sha'], 'a' * 40)

    def test_anonymous_exact_ci_ignores_tokens_proxy_and_gh(self):
        with patch.dict(os.environ, {'GH_TOKEN': 'unused', 'GITHUB_TOKEN': 'unused',
                                   'HTTPS_PROXY': 'http://user:password@invalid:9999'}):
            self.assertEqual(self.verify(), {'id': 1, 'sha': 'a' * 40, 'url': self.info['html_url']})
        self.assertEqual([r.full_url for r in self.requests],
                         [self.base, self.base + '/jobs?filter=latest&per_page=100&page=1', self.base])

    def test_invalid_input_never_requests_network(self):
        for revision, run_id in [('bad', 1), (None, 1)] + [
                ('a' * 40, v) for v in ('', 0, -1, True, '1?x=1', '١', '9' * 100)]:
            with self.subTest(revision=revision, run_id=run_id), self.assertRaisesRegex(s.Refused, 'CI_INPUT'):
                s.verify_ci(revision, run_id)
        self.http.assert_not_called()

    def test_wrong_or_missing_run_identity_and_non_green_run_refused(self):
        bad = [('id', 2), ('id', True), ('id', '1'), ('head_sha', 'b' * 40), ('event', 'pull_request'),
               ('path', '.github/workflows/other.yml'), ('repository', {'full_name': 'other/repo'}),
               ('head_repository', {'full_name': 'other/repo'}), ('repository', None),
               ('html_url', 'https://example.com/run/1'), ('run_attempt', 0), ('run_attempt', True)]
        bad += [('status', v) for v in ('queued', 'in_progress', None)]
        bad += [('conclusion', v) for v in ('failure', 'skipped', 'cancelled', 'timed_out', None)]
        for key, value in bad:
            with self.subTest(key=key, value=value), patch.dict(self.info, {key: value}):
                with self.assertRaisesRegex(s.Refused, 'EXACT_CI'): self.verify()
        for key in list(self.info):
            value = self.info.pop(key)
            with self.subTest(missing=key), self.assertRaisesRegex(s.Refused, 'EXACT_CI'): self.verify()
            self.info[key] = value

    def test_every_required_job_must_be_present(self):
        for job in self.jobs:
            with self.subTest(missing=job['name']), patch.dict(job, {'name': 'unrelated'}):
                with self.assertRaisesRegex(s.Refused, 'JOB_NOT_GREEN'): self.verify()

    def test_non_green_or_incomplete_jobs_including_extra_jobs_refused(self):
        self.jobs.append(self.job(999, 'publish-ghcr'))
        for job in (self.jobs[0], self.jobs[-1]):
            for key, values in [('conclusion', ('failure', 'skipped', 'cancelled', 'timed_out', 'neutral', None)),
                                ('status', ('queued', 'in_progress', None))]:
                for value in values:
                    with self.subTest(job=job['name'], key=key, value=value), patch.dict(job, {key: value}):
                        with self.assertRaisesRegex(s.Refused, 'JOB_NOT_GREEN'): self.verify()
                old = job.pop(key)
                with self.assertRaisesRegex(s.Refused, 'JOB_NOT_GREEN'): self.verify()
                job[key] = old

    def test_job_identity_malformed_or_duplicate_refused(self):
        for key, value in [('id', self.jobs[1]['id']), ('id', True), ('run_id', 2), ('run_id', True),
                           ('head_sha', 'b' * 40), ('name', None), ('name', '')]:
            with self.subTest(key=key, value=value), patch.dict(self.jobs[0], {key: value}):
                with self.assertRaisesRegex(s.Refused, 'JOB_IDENTITY'): self.verify()
        for key in ('id', 'run_id', 'head_sha', 'name'):
            value = self.jobs[0].pop(key)
            with self.subTest(missing=key), self.assertRaisesRegex(s.Refused, 'JOB_IDENTITY'): self.verify()
            self.jobs[0][key] = value
        self.jobs[0] = None
        with self.assertRaisesRegex(s.Refused, 'JOB_IDENTITY'): self.verify()

    def test_pagination_collects_required_jobs_on_last_page(self):
        required = self.jobs[:]
        for count in (100, 101, 200):
            self.jobs = [self.job(1000 + n) for n in range(count - len(required))] + required
            self.requests.clear()
            self.assertEqual(self.verify()['id'], 1)
            self.assertEqual(len(self.requests), 2 + (count + 99) // 100)

    def test_missing_later_page_changed_count_and_duplicate_page_refused(self):
        self.jobs += [self.job(1000 + n) for n in range(86)]  # All required names are on page 1.
        for page in ({'total_count': 101, 'jobs': []}, {'total_count': 102, 'jobs': [self.jobs[-1]]},
                     {'total_count': 101, 'jobs': [self.jobs[0]]}):
            def respond(request):
                return self.response(request, page) if request.full_url.endswith('page=2') else self.respond(request)
            self.http.side_effect = respond
            with self.subTest(page=page), self.assertRaises(s.Refused): self.verify()

    def test_malformed_jobs_response_and_bounded_page_count(self):
        values = [{}, {'jobs': self.jobs}, {'total_count': 15}, {'total_count': 15, 'jobs': {}},
                  {'total_count': 16, 'jobs': self.jobs}]
        values += [{'total_count': v, 'jobs': self.jobs} for v in (0, -1, True, '15', 1001)]
        for value in values:
            self.http.side_effect = lambda req: self.response(req, value) if '/jobs?' in req.full_url else self.respond(req)
            with self.subTest(value=value), self.assertRaisesRegex(s.Refused, 'JOBS_RESPONSE'): self.verify()

    def test_failed_later_page_is_not_ignored(self):
        self.jobs += [self.job(1000 + n) for n in range(86)]
        self.jobs[-1]['conclusion'] = 'failure'
        with self.assertRaisesRegex(s.Refused, 'JOB_NOT_GREEN'): self.verify()

    def test_rerun_or_non_green_run_after_jobs_refused(self):
        for change in ({'run_attempt': 2}, {'status': 'in_progress'}, {'conclusion': 'failure'}, {'id': 2}):
            self.requests.clear()
            def respond(request):
                if request.full_url == self.base and self.requests:
                    return self.response(request, dict(self.info, **change))
                return self.respond(request)
            self.http.side_effect = respond
            with self.subTest(change=change), self.assertRaises(s.Refused): self.verify()

    def test_http_errors_including_rate_limits_fail_without_retry(self):
        required = self.jobs[:]
        for target in ('run', 'jobs', 'last-page', 'final-run'):
            self.jobs = [self.job(1000 + n) for n in range(86)] + required
            for code in (401, 403, 404, 429, 500, 503):
                self.requests.clear()
                self.http.reset_mock()
                def respond(request):
                    fail = (target == 'run' or target == 'jobs' and '/jobs?' in request.full_url
                            or target == 'last-page' and request.full_url.endswith('page=2')
                            or target == 'final-run' and request.full_url == self.base and self.requests)
                    if fail: return self.response(request, {'message': 'private fixture'}, code=code)
                    return self.respond(request)
                self.http.side_effect = respond
                with self.subTest(target=target, code=code), self.assertRaisesRegex(s.Refused, f'CI_API_HTTP_{code}'):
                    self.verify()
                self.assertEqual(self.http.call_count, {'run': 1, 'jobs': 2, 'last-page': 3, 'final-run': 4}[target])

    def test_redirects_and_partial_http_status_refused(self):
        for code in (301, 302, 307, 308, 206):
            self.http.reset_mock()
            self.http.side_effect = lambda req: self.response(req, self.info, code=code,
                                                              headers={'Location': 'https://example.com/ci'})
            with self.subTest(code=code), self.assertRaisesRegex(s.Refused, 'CI_API_'): self.verify()
            self.assertEqual(self.http.call_count, 1)

    def test_network_timeout_tls_and_incomplete_read_refused(self):
        for error in (urllib.error.URLError('private fixture'), TimeoutError(),
                      urllib.error.URLError(ssl.SSLCertVerificationError()),
                      ConnectionResetError(), http.client.IncompleteRead(b'{', 20)):
            self.http.side_effect = error
            with self.subTest(error=type(error).__name__), self.assertRaisesRegex(s.Refused, 'CI_API_UNAVAILABLE'):
                self.verify()
        response = self.response(type('Request', (), {'full_url': self.base})(), self.info)
        response.read1 = lambda size: (_ for _ in ()).throw(http.client.IncompleteRead(b'{', 20))
        self.http.side_effect = lambda req: response
        with self.assertRaisesRegex(s.Refused, 'CI_API_UNAVAILABLE'): self.verify()

    def test_invalid_json_truncation_and_oversized_response_refused(self):
        for raw in (b'{', b'[]', b'null', b'\xff', b'[' * 2000 + b']' * 2000, b' ' * (4 * 1024 * 1024 + 1)):
            self.http.side_effect = lambda req: self.response(req, None, raw=raw, headers={})
            with self.subTest(size=len(raw)), self.assertRaisesRegex(s.Refused, 'CI_API_RESPONSE'): self.verify()
        for length in ('99999', '-1', 'invalid', str(4 * 1024 * 1024 + 1)):
            self.http.side_effect = lambda req: self.response(req, self.info, headers={'Content-Length': length})
            with self.subTest(length=length), self.assertRaisesRegex(s.Refused, 'CI_API_RESPONSE'): self.verify()

    def test_elapsed_deadline_refused(self):
        now = [0]
        def respond(request):
            now[0] = 61
            return self.respond(request)
        self.http.side_effect = respond
        with patch.object(s.time, 'monotonic', side_effect=lambda: now[0]):
            with self.assertRaisesRegex(s.Refused, 'CI_API_TIMEOUT'): self.verify()

    def test_ci_failure_blocks_candidate_before_docker(self):
        self.http.side_effect = TimeoutError()
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve(); s.atomic(root / 'config.json', config())
            runtime = s.Staging(root)
            with self.assertRaisesRegex(s.Refused, 'CI_API_UNAVAILABLE'): runtime.candidate(record(image()))

    def test_cli_reports_stop_without_response_or_credentials(self):
        self.http.side_effect = urllib.error.URLError('private fixture')
        output = io.StringIO()
        with patch.object(sys, 'argv', ['simple_staging.py', 'verify-ci', '--revision', 'a' * 40, '--ci-run', '1']), \
                contextlib.redirect_stdout(output):
            self.assertEqual(s.main(), 1)
        result = json.loads(output.getvalue())
        self.assertEqual((result['status'], result['reason']), ('STOP', 'CI_API_UNAVAILABLE'))
        self.assertNotIn('private fixture', output.getvalue())


class SharedLockTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name).resolve() / 'shared.lock'
        self.path.touch()
        self.path.chmod(0o660)
        self.fstat = os.fstat
        if not hasattr(os, 'listxattr'):
            # This macOS Python lacks xattr APIs; Linux runs use real FD metadata.
            self.xattrs = patch.object(s.os, 'listxattr', return_value=[], create=True)
            self.xattrs.start()
            self.addCleanup(self.xattrs.stop)
        if os.geteuid() != 0:
            # Portable tests simulate only root ownership; Linux/root runs use real metadata.
            self.root_owner = patch.object(s.os, 'fstat', side_effect=lambda fd: self.with_uid(self.fstat(fd), 0))
            self.root_owner.start()
            self.addCleanup(self.root_owner.stop)

    @staticmethod
    def with_uid(info, uid):
        values = list(info); values[4] = uid
        return os.stat_result(values)

    def probe(self):
        code = '''import fcntl, os, sys
fd = os.open(sys.argv[1], os.O_RDWR | os.O_NOFOLLOW)
try:
    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
except BlockingIOError:
    sys.exit(75)
finally:
    os.close(fd)
'''
        return subprocess.run([sys.executable, '-B', '-c', code, str(self.path)],
                              capture_output=True, timeout=5).returncode

    def replace(self):
        self.path.rename(self.path.with_suffix('.old'))
        self.path.touch()
        self.path.chmod(0o660)

    def test_existing_0660_lock_conflict_entire_body_and_unlock(self):
        before = self.path.stat()
        with s.shared_lock(self.path, 0):
            self.assertEqual(self.probe(), 75)
            self.assertEqual(self.probe(), 75)
        self.assertEqual(self.probe(), 0)
        after = self.path.stat()
        self.assertEqual((before.st_dev, before.st_ino), (after.st_dev, after.st_ino))
        self.assertEqual(stat.S_IMODE(after.st_mode), 0o660)

    def test_operator_sigkill_keeps_shared_inode_locked_until_compose_finishes(self):
        root = self.path.parent
        fake = root / "docker"
        fake.write_text("#!" + sys.executable + "\nimport sys,time,pathlib\nr=pathlib.Path(__file__).parent\n"
                        "assert sys.argv[1]=='compose' and sys.argv[-2:]==['stop','backend']\n"
                        "(r/'started').touch()\nwhile not (r/'finish').exists(): time.sleep(.02)\n")
        fake.chmod(0o700)
        # Exercise main's actual lock/runner wiring. Replace only the deployment
        # inventory and the daemon with a harmless blocking CLI on our temporary PATH.
        child = """import os,sys
from pathlib import Path
from unittest.mock import patch
import simple_staging as s
root=Path(sys.argv[1])
class Fixture(s.Staging):
    def __init__(self, directory, runner=s.run):
        self.root, self.compose_file, self.run = root, root/'plan', runner
    def apply(self,*args): self.compose('stop','backend')
lease=s.shared_lock
fstat=os.fstat
def provisioned(fd):
    st=list(fstat(fd))
    st[4]=0
    return os.stat_result(st)
sys.argv=['staging','backup','--directory',str(root)]
with patch.object(s,'Staging',Fixture), patch.object(s,'shared_lock',lambda **kw:lease(root/'shared.lock',0)), patch.object(sys,'platform','linux'), patch.object(os,'geteuid',return_value=0), patch.object(os,'fstat',provisioned), patch.object(os,'listxattr',return_value=[],create=True):
    sys.exit(s.main())
"""
        env = dict(os.environ, PATH=str(root) + os.pathsep + os.environ["PATH"],
                   PYTHONPATH=str(Path(s.__file__).parent))
        with subprocess.Popen([sys.executable, "-B", "-c", child, str(root)], env=env) as operator:
            try:
                deadline = time.monotonic() + 10
                while not (root / "started").exists():
                    self.assertIsNone(operator.poll())
                    self.assertLess(time.monotonic(), deadline)
                    time.sleep(.02)
                operator.kill()
                operator.wait(timeout=5)
                self.assertEqual(self.probe(), 75)
            finally:
                (root / "finish").touch()
                if operator.poll() is None:
                    operator.kill()
        deadline = time.monotonic() + 5
        while self.probe() == 75:
            self.assertLess(time.monotonic(), deadline)
        self.assertEqual(self.probe(), 0)

    def test_lease_is_not_inherited_by_other_executables(self):
        with s.shared_lock(self.path, 0) as lease, patch.object(s.subprocess, 'run') as child:
            child.return_value.returncode = 0
            s.run(['docker', 'pull', 'fixture'], lease=lease)
            self.assertEqual(child.call_args.kwargs['pass_fds'], (lease[0],))
            s.run(['systemctl', 'show', 'fixture'], lease=lease)
            self.assertEqual(child.call_args.kwargs['pass_fds'], ())

    def test_exception_releases_lock(self):
        with self.assertRaisesRegex(RuntimeError, 'operation failed'):
            with s.shared_lock(self.path, 0):
                raise RuntimeError('operation failed')
        self.assertEqual(self.probe(), 0)

    def test_inode_swap_inside_body_refused_and_descriptor_closed(self):
        real_open = os.open
        descriptors = []
        def opened(*args):
            fd = real_open(*args); descriptors.append(fd); return fd
        with patch.object(s.os, 'open', side_effect=opened):
            with self.assertRaisesRegex(s.Refused, 'LOCK_INODE_CHANGED'):
                with s.shared_lock(self.path, 0):
                    self.replace()
        with self.assertRaises(OSError): self.fstat(descriptors[0])
        self.assertEqual(self.probe(), 0)
        self.path.unlink()
        self.path.with_suffix('.old').rename(self.path)
        self.assertEqual(self.probe(), 0)

    def test_hard_links_refused_without_repair(self):
        alias = self.path.with_suffix('.alias')
        os.link(self.path, alias)
        with self.assertRaisesRegex(s.Refused, 'LOCK_LINK_COUNT_INVALID'):
            with s.shared_lock(self.path, 0): self.fail('operation admitted')
        self.assertEqual(self.path.stat().st_nlink, 2)
        self.assertEqual(alias.stat().st_ino, self.path.stat().st_ino)
        self.assertEqual(self.probe(), 0)

    def test_extended_attributes_refused_without_removal(self):
        if hasattr(os, 'setxattr'):
            os.setxattr(self.path, 'user.ht_flock_test', b'fixture')
            with self.assertRaisesRegex(s.Refused, 'LOCK_XATTR_PRESENT'):
                with s.shared_lock(self.path, 0): self.fail('operation admitted')
            self.assertEqual(os.getxattr(self.path, 'user.ht_flock_test'), b'fixture')
        else:
            with patch.object(s.os, 'listxattr', return_value=['user.ht_flock_test']) as attrs:
                with self.assertRaisesRegex(s.Refused, 'LOCK_XATTR_PRESENT'):
                    with s.shared_lock(self.path, 0): self.fail('operation admitted')
                self.assertIsInstance(attrs.call_args.args[0], int)
        self.assertEqual(self.probe(), 0)

    def test_unavailable_or_failed_xattr_check_refused_and_descriptor_closed(self):
        with patch.object(s.os, 'listxattr', None):
            with self.assertRaisesRegex(s.Refused, 'LOCK_XATTR_CHECK_UNAVAILABLE'):
                with s.shared_lock(self.path, 0): self.fail('operation admitted')
        with patch.object(s.os, 'listxattr', side_effect=OSError('xattr check failed')) as attrs:
            with self.assertRaisesRegex(OSError, 'xattr check failed'):
                with s.shared_lock(self.path, 0): self.fail('operation admitted')
            with self.assertRaises(OSError): self.fstat(attrs.call_args.args[0])
        self.assertEqual(self.probe(), 0)

    def test_hard_links_or_xattrs_added_inside_body_refused(self):
        alias = self.path.with_suffix('.alias')
        with self.assertRaisesRegex(s.Refused, 'LOCK_LINK_COUNT_INVALID'):
            with s.shared_lock(self.path, 0): os.link(self.path, alias)
        alias.unlink()
        with patch.object(s.os, 'listxattr', return_value=[]) as attrs:
            with self.assertRaisesRegex(s.Refused, 'LOCK_XATTR_PRESENT'):
                with s.shared_lock(self.path, 0): attrs.return_value = ['user.ht_flock_test']
        self.assertEqual(self.probe(), 0)

    def test_missing_lock_is_not_created(self):
        self.path.unlink()
        with self.assertRaises(FileNotFoundError):
            with s.shared_lock(self.path, 0): self.fail('operation admitted')
        self.assertFalse(self.path.exists())

    def test_exact_mode_required_without_repair(self):
        modes = (0o600, 0o640, 0o664, 0o666, 0o770, 0o1660)
        if os.geteuid() == 0:
            modes += (0o2660, 0o4660)
        for mode in modes:
            self.path.chmod(mode)
            with self.subTest(mode=oct(mode)), self.assertRaisesRegex(s.Refused, 'LOCK_OWNER_OR_MODE_INVALID'):
                with s.shared_lock(self.path, 0): self.fail('operation admitted')
            self.assertEqual(stat.S_IMODE(self.path.stat().st_mode), mode)

    def test_special_mode_bits_refused(self):
        # Non-root macOS can silently strip setgid/setuid on chmod.
        for mode in (0o2660, 0o4660):
            info = list(self.path.stat()); info[0] = stat.S_IFREG | mode; info[4] = 0
            with self.subTest(mode=oct(mode)), patch.object(s.os, 'fstat', return_value=os.stat_result(info)):
                with self.assertRaisesRegex(s.Refused, 'LOCK_OWNER_OR_MODE_INVALID'):
                    with s.shared_lock(self.path, 0): self.fail('operation admitted')

    def test_owner_must_be_root_even_if_caller_matches(self):
        with patch.object(s.os, 'fstat', side_effect=lambda fd: self.with_uid(self.fstat(fd), 1234)), \
                patch.object(s.os, 'geteuid', return_value=1234):
            with self.assertRaisesRegex(s.Refused, 'LOCK_OWNER_OR_MODE_INVALID'):
                with s.shared_lock(self.path, 0): self.fail('operation admitted')

    def test_symlink_refused(self):
        target = self.path.with_suffix('.target')
        self.path.rename(target)
        self.path.symlink_to(target)
        with self.assertRaises(OSError):
            with s.shared_lock(self.path, 0): self.fail('operation admitted')

    def test_fifo_refused_without_blocking(self):
        self.path.unlink(); os.mkfifo(self.path, 0o660); self.path.chmod(0o660)
        with self.assertRaisesRegex(s.Refused, 'LOCK_OWNER_OR_MODE_INVALID'):
            with s.shared_lock(self.path, 0): self.fail('operation admitted')

    def test_inode_swap_between_lstat_and_open_refused(self):
        real_open = os.open
        def swapped_open(*args):
            if not args[1] & os.O_CREAT:
                self.replace()
            return real_open(*args)
        with patch.object(s.os, 'open', side_effect=swapped_open):
            with self.assertRaisesRegex(s.Refused, 'LOCK_INODE_CHANGED'):
                with s.shared_lock(self.path, 0): self.fail('operation admitted')

    def test_inode_swap_after_flock_refused_and_descriptor_closed(self):
        real_flock = s.fcntl.flock
        descriptors = []
        def swapped_flock(fd, flags):
            real_flock(fd, flags); descriptors.append(fd); self.replace()
        with patch.object(s.fcntl, 'flock', side_effect=swapped_flock):
            with self.assertRaisesRegex(s.Refused, 'LOCK_INODE_CHANGED'):
                with s.shared_lock(self.path, 0): self.fail('operation admitted')
        with self.assertRaises(OSError): self.fstat(descriptors[0])
        self.assertEqual(self.probe(), 0)

    def test_busy_timeout_and_wait_for_release(self):
        fd = os.open(self.path, os.O_RDWR)
        try:
            s.fcntl.flock(fd, s.fcntl.LOCK_EX | s.fcntl.LOCK_NB)
            start = time.monotonic()
            with self.assertRaisesRegex(s.Refused, 'SHARED_DOCKER_LOCK_BUSY'):
                with s.shared_lock(self.path, 0.15): self.fail('operation admitted')
            self.assertGreaterEqual(time.monotonic() - start, 0.15)
            with patch.object(s.time, 'sleep', side_effect=lambda _: s.fcntl.flock(fd, s.fcntl.LOCK_UN)):
                with s.shared_lock(self.path, 1): self.assertEqual(self.probe(), 75)
        finally:
            os.close(fd)
        self.assertEqual(self.probe(), 0)

    def test_inode_or_permissions_changed_while_waiting_refused(self):
        for change, reason in ((self.replace, 'LOCK_INODE_CHANGED'),
                               (lambda: self.path.chmod(0o666), 'LOCK_OWNER_OR_MODE_INVALID')):
            fd = os.open(self.path, os.O_RDWR)
            try:
                s.fcntl.flock(fd, s.fcntl.LOCK_EX | s.fcntl.LOCK_NB)
                with self.subTest(reason=reason), patch.object(s.time, 'sleep', side_effect=lambda _: change()):
                    with self.assertRaisesRegex(s.Refused, reason):
                        with s.shared_lock(self.path, 1): self.fail('operation admitted')
            finally:
                os.close(fd)

    def test_default_wait_30_and_invalid_wait(self):
        for wait in (-1, 61):
            with self.subTest(wait=wait), self.assertRaisesRegex(s.Refused, 'LOCK_WAIT_INVALID'):
                with s.shared_lock(self.path, wait): self.fail('operation admitted')
        with patch.object(s.fcntl, 'flock', side_effect=BlockingIOError), \
                patch.object(s.time, 'monotonic', side_effect=[0, 29, 30]), patch.object(s.time, 'sleep') as sleep:
            with self.assertRaisesRegex(s.Refused, 'SHARED_DOCKER_LOCK_BUSY'):
                with s.shared_lock(self.path): self.fail('operation admitted')
            sleep.assert_called_once_with(0.1)


if __name__ == '__main__': unittest.main()
