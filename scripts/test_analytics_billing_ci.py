#!/usr/bin/env python3
"""Exercise the actual CI billing result gate with isolated JUnit copies (no DB writes)."""
import ast
from collections import Counter
import contextlib
from datetime import datetime, timedelta, timezone
import io
import json
import os
from pathlib import Path
import re
import shutil
import tempfile
import unittest
from unittest.mock import patch
from xml.etree import ElementTree as ET

import check_ci_route_security as routes
import check_miniapp_smoke_results as smoke
import collect_accounting_live_diagnostics as diagnostics

ROOT = Path(__file__).resolve().parent.parent
WORKFLOW = ROOT / '.github/workflows/ci.yml'
H2 = 'com.hookah.platform.backend.analytics.PlatformBillingKpiH2Test'
PG = 'com.hookah.platform.backend.analytics.PlatformBillingKpiPostgresTest'
DENSE = 'dense PostgreSQL snapshot preserves results without a payment scan per invoice'
REPORT_PATH = 'backend/app/build/test-results/test'
IDENTITY = ('GITHUB_RUN_ID', 'GITHUB_RUN_ATTEMPT', 'GITHUB_SHA')


def step(workflow, name):
    return workflow.split('      - name: ' + name + '\n', 1)[1].split('\n      - name:', 1)[0]


def python_step(workflow, name):
    code = re.search(r"          python3 - <<'PY'\n(.*?)\n          PY", step(workflow, name), re.S).group(1)
    return '\n'.join(line[10:] for line in code.splitlines())


def literals(code):
    return {node.targets[0].id: ast.literal_eval(node.value)
            for node in ast.walk(ast.parse(code))
            if isinstance(node, ast.Assign) and isinstance(node.targets[0], ast.Name)
            and node.targets[0].id in {'expected_classes', 'required_minimums', 'required_test_names', 'billing_classes'}}


class AnalyticsBillingCiTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.workflow = WORKFLOW.read_text()
        cls.inventory = literals(Path(routes.__file__).read_text())
        cls.native_reports = os.environ.get('BILLING_CI_TEST_REPORTS')
        cls.native_marker = os.environ.get('BILLING_CI_TEST_MARKER')
        if bool(cls.native_reports) != bool(cls.native_marker):
            raise AssertionError('native report copies and their matching run marker must be supplied together')

    def scenario(self, mutate=None, passing=False, group=None):
        with tempfile.TemporaryDirectory(prefix='analytics-billing-ci-') as directory:
            base = Path(directory)
            reports = base / 'reports'
            reports.mkdir()
            marker = base / 'run.json'
            now = datetime.now(timezone.utc)
            metadata = json.loads(Path(self.native_marker).read_text()) if self.native_marker else {
                'GITHUB_RUN_ID': 'synthetic-parser-test', 'GITHUB_RUN_ATTEMPT': '1', 'GITHUB_SHA': 'a' * 40,
                'startedAt': (now - timedelta(seconds=2)).isoformat(),
            }
            marker.write_text(json.dumps(metadata))
            for name in self.inventory['expected_classes']:
                if group and routes.route_group(name) != group:
                    continue
                report = reports / f'TEST-{name}.xml'
                if self.native_reports:
                    shutil.copy2(Path(self.native_reports) / report.name, report)
                    continue
                names = sorted(self.inventory['required_test_names'].get(name, set()))
                minimum = self.inventory['required_minimums'].get(name, 1)
                names += [f'parser fixture {index}' for index in range(max(minimum - len(names), 0))]
                suite = ET.Element('testsuite', name=name, tests=str(len(names)), skipped='0', failures='0', errors='0',
                                   timestamp=(now - timedelta(seconds=1)).isoformat(), time='0.1')
                for case in names:
                    ET.SubElement(suite, 'testcase', name=case + '()', classname=name, time='0.01')
                ET.ElementTree(suite).write(report)
            env = {key: metadata[key] for key in IDENTITY}
            if mutate:
                mutate(reports, marker, env)
            output = io.StringIO()
            error = None
            with (patch.dict(os.environ, env), patch.object(routes, 'REPORT_DIR', reports),
                  patch.object(routes, 'MARKER_PATH', marker), contextlib.redirect_stdout(output)):
                try:
                    routes.verify(group)
                except (Exception, SystemExit) as caught:
                    error = caught
            if passing:
                self.assertIsNone(error, f'{error}\n{output.getvalue()}')
                self.assertIn('executed=', output.getvalue())
            else:
                self.assertIsNotNone(error, 'invalid billing evidence unexpectedly passed the actual CI gate')

    @staticmethod
    def edit(name, edit):
        def mutate(reports, marker, env):
            path = reports / f'TEST-{name}.xml'
            tree = ET.parse(path)
            edit(tree.getroot())
            tree.write(path)
        return mutate

    def test_guest_exit_backfill_requires_both_dialects_in_migration_job(self):
        suite = 'com.hookah.platform.backend.miniapp.guest.GuestExitEventMigrationTest'
        selector = step(self.workflow, 'Run migration sanity tests')
        self.assertEqual(selector.count(f'--tests "{suite}"'), 1)
        code = python_step(self.workflow, 'Assert mandatory migration test results')
        with tempfile.TemporaryDirectory() as directory:
            code = code.replace(REPORT_PATH, directory)
            setup, checks = code.split('problems = []', 1)
            env = {}
            exec(setup, env)
            exit_report = Path(directory) / f'TEST-{suite}.xml'
            for _, path, minimum in env['required_suites']:
                root = ET.Element('testsuite', tests=str(minimum))
                if path == exit_report:
                    for dialect in ('postgres', 'h2'):
                        for title in (
                            'backfills populated exit markers and generates a fresh identity per exit',
                            'preserves legacy chat without granting session access',
                        ):
                            ET.SubElement(root, 'testcase', classname=suite, name=f'{dialect} {title}()')
                ET.ElementTree(root).write(path)
            self.assertTrue(exit_report.exists())
            good = exit_report.read_bytes()

            def verify():
                with contextlib.redirect_stdout(io.StringIO()):
                    exec('problems = []' + checks, env)

            verify()
            exit_report.unlink()
            with self.assertRaisesRegex(SystemExit, 'missing JUnit XML'):
                verify()
            for index in range(4):
                for mutation in ('missing', 'duplicate', 'skipped', 'failure', 'error'):
                    with self.subTest(index=index, mutation=mutation):
                        root = ET.fromstring(good)
                        case = root.findall('testcase')[index]
                        if mutation == 'missing':
                            root.remove(case)
                        elif mutation == 'duplicate':
                            root.append(case)
                        else:
                            ET.SubElement(case, mutation)
                        ET.ElementTree(root).write(exit_report)
                        with self.assertRaisesRegex(SystemExit, 'guest migration'):
                            verify()

    def test_workflow_selects_exact_classes_in_existing_docker_jobs(self):
        sections = re.split(r'^  ([a-z][a-z-]+):\n', self.workflow.split('jobs:\n', 1)[1], flags=re.M)
        jobs = dict(zip(sections[1::2], sections[2::2]))
        groups = {'billing': 'backend-release-critical-routes', 'venue': 'backend-venue-booking-rbac',
                  'guest-telegram': 'backend-telegram-lightweight'}
        selected = []
        for group, job in groups.items():
            body = jobs[job]
            self.assertIn(f'check_ci_route_security.py run {group}', body)
            self.assertIn(f'check_ci_route_security.py verify {group}', body)
            self.assertIn('docker info', body)
            with patch.object(routes, 'prepare') as prepare, patch.object(routes.os, 'execvpe') as invoke:
                routes.run(group, [])
            prepare.assert_called_once_with()
            _, command, env = invoke.call_args.args
            selectors = [value for flag, value in zip(command, command[1:]) if flag == '--tests']
            self.assertTrue(selectors)
            self.assertIn('--rerun', command)
            self.assertIn('--no-build-cache', command)
            self.assertEqual(env['TZ'], 'UTC')
            selected.extend(selectors)
            self.scenario(passing=True, group=group)
            self.scenario(lambda reports, marker, env: (reports / f'TEST-{selectors[0]}.xml').unlink(), group=group)
        self.assertEqual(Counter(selected), Counter(self.inventory['expected_classes']))
        self.assertEqual(len(selected), len(set(selected)))
        for name, minimum in [(H2, 5), (PG, 6)]:
            self.assertEqual(routes.route_group(name), 'billing')
            self.assertEqual(self.inventory['required_minimums'][name], minimum)
            self.assertIn(name, self.inventory['billing_classes'])
        self.assertIn(DENSE, self.inventory['required_test_names'][PG])
        self.assertIn('scripts/test_analytics_billing_ci.py', jobs['backend-ktlint'])
        self.assertIn('  push:\n    branches: [main]\n  pull_request:\n    branches: [main]', self.workflow)
        source = (ROOT / 'backend/app/src/test/kotlin/com/hookah/platform/backend/analytics/PlatformBillingKpiTest.kt').read_text()
        self.assertIn('fun `' + DENSE + '`', source)
        self.assertIn('assertEquals(12012,', source)
        self.assertIn('assertEquals(10010,', source)
        self.assertIn('PostgresTestEnv.createDataSource(PostgresTestEnv.createDatabase())', source)

    def test_cumulative_route_suites_require_complete_passing_results(self):
        for suffix, group, minimum in [
            ('ai.VenueAssistantPostgresHttpTest', 'venue', 2),
            ('miniapp.venue.BookingReminderSettingsHttpTest', 'venue', 2),
            ('miniapp.venue.StaffCallFactsPostgresTest', 'venue', 2),
            ('platform.PlatformPipelineTest', 'venue', 2),
            ('promotions.PromotionRuleEngineTest', 'guest-telegram', 42),
        ]:
            with self.subTest(suite=suffix):
                full = 'com.hookah.platform.backend.' + suffix
                self.assertEqual(routes.route_group(full), group)
                self.assertEqual(self.inventory['expected_classes'].count(full), 1)
                self.assertEqual(self.inventory['required_minimums'][full], minimum)
                if suffix.endswith('StaffCallFactsPostgresTest'):
                    self.assertIn('active queue keeps tied calls beyond the first page when an earlier row leaves the queue',
                                  self.inventory['required_test_names'][full])
                self.scenario(lambda reports, marker, env: (reports / f'TEST-{full}.xml').unlink(), group=group)
                self.scenario(self.edit(full, lambda suite: ET.SubElement(suite.find('testcase'), 'skipped')), group=group)
                self.scenario(self.edit(full, lambda suite: suite.remove(suite.find('testcase'))), group=group)

    def test_split_payment_inventory_and_direct_browser_proof_are_required(self):
        prefix = 'com.hookah.platform.backend.miniapp.venue.accounting.'
        names = ['AccountingSplitPaymentH2Test', 'AccountingSplitPaymentPostgresTest',
                 'AccountingSplitPaymentPostgresHttpTest']
        for name, minimum in zip(names, [5, 7, 1]):
            full = prefix + name
            self.assertEqual(self.inventory['expected_classes'].count(full), 1)
            self.assertEqual(self.inventory['required_minimums'][full], minimum)
            self.assertEqual(len(self.inventory['required_test_names'][full]), minimum)
            self.scenario(lambda reports, marker, env: (reports / f'TEST-{full}.xml').unlink())
            self.scenario(self.edit(full, lambda suite: ET.SubElement(suite.find('testcase'), 'skipped')))
        self.assertIn('scripts/test-accounting-payment-live.py',
                      step(self.workflow, 'Verify accounting UI through PostgreSQL and restart'))
        inventory = smoke.REQUIRED_SPECS
        self.assertEqual(sum(count for (file, _), count in inventory.items()
                             if file == 'accounting-payments-finalize.spec.ts'), 19)

    def test_accounting_failure_artifacts_keep_diagnostics_without_session_or_secrets(self):
        with tempfile.TemporaryDirectory() as directory:
            base = Path(directory)
            src = base / 'build' / 'accounting-payment-live'
            session = src / 'session'
            session.mkdir(parents=True)
            (session / 'ready.json').write_text('session material')
            (src / 'trace.zip').write_text('trace material')
            token = 'eyJfixture.payload.signature'
            (src / 'backend.log').write_text(f'start failed\nAuthorization: Bearer {token}\ndb.password=fixture-password\n')
            (src / 'browser.log').write_text('expected locator absent\npostgresql://test:db-password@127.0.0.1/test')
            (src / 'browser.json').write_text(json.dumps({
                'stats': {'unexpected': 1},
                'errors': [{'message': f'expected locator\nJWT {token}', 'cookie': 'cookie-value',
                            'managerToken': 'fixture-manager-value'}],
                'attachments': [{'body': 'trace material'}],
            }))
            build = src.parent
            (build / 'accounting-create-live-chromium').symlink_to(src, target_is_directory=True)
            other = build / 'accounting-create-live-webkit'
            other.mkdir()
            (other / 'session').mkdir()
            (other / 'session' / 'ready.json').write_text('session material')
            (other / 'session' / 'server-first.log').write_text(f'Ktor boot\nBearer {token}')
            (other / 'browser.json').write_text('{"incomplete":')
            (other / 'backend.log').write_text('fixture stopped')
            output = base / 'artifact'
            diagnostics.collect(build, output)
            files = {p.relative_to(output).as_posix(): p.read_text() for p in output.rglob('*') if p.is_file()}
            self.assertEqual(set(files), {
                'accounting-payment-live/backend.log', 'accounting-payment-live/browser.log',
                'accounting-payment-live/browser.json', 'accounting-create-live-webkit/backend.log',
                'accounting-create-live-webkit/server-first.log',
            })
            combined = '\n'.join(files.values())
            for secret in (token, 'db-password', 'fixture-password', 'cookie-value', 'fixture-manager-value',
                           'trace material', 'session material'):
                self.assertNotIn(secret, combined)
            self.assertIn('start failed', combined)
            self.assertIn('expected locator', combined)
            self.assertIn('Ktor boot', combined)
            self.assertEqual(json.loads(files['accounting-payment-live/browser.json'])['stats'], {'unexpected': 1})
        collect = step(self.workflow, 'Collect safe accounting live diagnostics')
        upload = step(self.workflow, 'Upload accounting live diagnostics')
        self.assertIn("steps.accounting-live.outcome == 'failure'", collect)
        self.assertIn("steps.accounting-diagnostics.outcome == 'success'", upload)
        self.assertNotIn('session', upload)
        for name in ('Record synthetic PostgreSQL Testcontainers image identity', 'Assert billing route and security test results'):
            check = step(self.workflow, name)
            self.assertIn("steps.billing-routes.outcome == 'success'", check)
            self.assertIn("steps.billing-routes.outcome == 'failure'", check)

    def test_warmed_billing_run_is_offline_with_all_selectors_and_fresh_results(self):
        with patch.object(routes, 'prepare') as prepare, patch.object(routes.os, 'execvpe') as execute:
            routes.run('billing', [], offline=True)
        prepare.assert_called_once()
        command = execute.call_args.args[1]
        self.assertIn('--offline', command)
        self.assertIn('--rerun', command)
        self.assertIn('--no-build-cache', command)
        self.assertEqual([command[i + 1] for i, arg in enumerate(command) if arg == '--tests'],
                         [name for name in self.inventory['expected_classes'] if routes.route_group(name) == 'billing'])

    def test_create_result_inventory_rejects_missing_and_skipped_and_requires_both_live_browsers(self):
        prefix = 'com.hookah.platform.backend.miniapp.venue.accounting.'
        for name, minimum in [('AccountingCreateResultH2Test', 4), ('AccountingCreateResultPostgresTest', 5),
                              ('AccountingCreateReplayPostgresHttpTest', 1), ('AccountingMigrationTest', 4)]:
            full = prefix + name
            self.assertEqual(self.inventory['expected_classes'].count(full), 1)
            self.assertEqual(self.inventory['required_minimums'][full], minimum)
            self.assertEqual(len(self.inventory['required_test_names'][full]), minimum)
            self.scenario(lambda reports, marker, env: (reports / f'TEST-{full}.xml').unlink())
            self.scenario(self.edit(full, lambda suite: ET.SubElement(suite.find('testcase'), 'skipped')))
        live = step(self.workflow, 'Verify accounting UI through PostgreSQL and restart')
        self.assertIn('test-accounting-create-replay-live.py build/accounting-create-live-chromium chromium', live)
        self.assertIn('test-accounting-create-replay-live.py build/accounting-create-live-webkit webkit', live)

    def test_prepare_binds_marker_to_current_run_attempt_and_sha(self):
        with tempfile.TemporaryDirectory() as directory:
            marker = Path(directory) / 'marker.json'
            env = dict(zip(IDENTITY, ('test-run', '2', 'b' * 40)))
            with patch.dict(os.environ, env), patch.object(routes, 'MARKER_PATH', marker):
                routes.prepare()
            data = json.loads(marker.read_text())
            self.assertEqual({key: data[key] for key in IDENTITY}, env)
            self.assertLessEqual(datetime.fromisoformat(data['startedAt']), datetime.now(timezone.utc))

    def test_positive_all_mandatory_results_pass(self):
        self.scenario(passing=True)

    def test_missing_h2_postgres_or_both_fail(self):
        for names in [(H2,), (PG,), (H2, PG)]:
            with self.subTest(names=names):
                self.scenario(lambda reports, marker, env: [(reports / f'TEST-{name}.xml').unlink() for name in names])

    def test_too_few_executed_cases_fail_even_with_forged_summary(self):
        for name in [H2, PG]:
            for forged in [False, True]:
                with self.subTest(name=name, forged=forged):
                    def edit(suite):
                        suite.remove(suite.findall('testcase')[0])
                        if not forged:
                            suite.set('tests', str(len(suite.findall('testcase'))))
                    self.scenario(self.edit(name, edit))

    def test_missing_dense_case_fails_with_six_other_successes(self):
        def edit(suite):
            for case in suite.findall('testcase'):
                if case.attrib['name'].removesuffix('()') == DENSE:
                    case.set('name', 'different successful case()')
        self.scenario(self.edit(PG, edit))

    def test_skip_failure_or_error_fails_in_summary_or_case(self):
        for name in [H2, PG]:
            for tag, counter in [('skipped', 'skipped'), ('failure', 'failures'), ('error', 'errors')]:
                for level in ['summary', 'case', 'both']:
                    with self.subTest(name=name, tag=tag, level=level):
                        def edit(suite):
                            if level != 'case':
                                suite.set(counter, '1')
                            if level != 'summary':
                                ET.SubElement(suite.find('testcase'), tag)
                        self.scenario(self.edit(name, edit))

    def test_wrong_suite_or_testcase_identity_fails(self):
        for name in [H2, PG]:
            for target in ['suite', 'case']:
                with self.subTest(name=name, target=target):
                    self.scenario(self.edit(name, lambda s: s.set('name', 'wrong.Class') if target == 'suite'
                                            else s.find('testcase').set('classname', 'wrong.Class')))

    def test_stale_suite_timestamp_and_file_mtime_fail(self):
        for name in [H2, PG]:
            for target in ['timestamp', 'mtime']:
                with self.subTest(name=name, target=target):
                    def mutate(reports, marker, env):
                        old = datetime.fromisoformat(json.loads(marker.read_text())['startedAt']) - timedelta(seconds=1)
                        path = reports / f'TEST-{name}.xml'
                        if target == 'mtime':
                            os.utime(path, (old.timestamp(), old.timestamp()))
                        else:
                            tree = ET.parse(path)
                            tree.getroot().set('timestamp', old.isoformat())
                            tree.write(path)
                    self.scenario(mutate)

    def test_wrong_run_attempt_sha_or_missing_marker_fail(self):
        for key in [*IDENTITY, 'missing']:
            with self.subTest(key=key):
                def mutate(reports, marker, env):
                    if key == 'missing':
                        marker.unlink()
                    else:
                        data = json.loads(marker.read_text())
                        data[key] = 'previous-run'
                        marker.write_text(json.dumps(data))
                self.scenario(mutate)

    def test_missing_ci_identity_fails(self):
        self.scenario(lambda reports, marker, env: env.update(GITHUB_RUN_ID=''))

    def test_truncated_malformed_empty_or_wrong_root_xml_fail(self):
        for content in ['', '<testsuite', '<testsuites/>', '<testsuite name="wrong"/>']:
            with self.subTest(content=content):
                self.scenario(lambda reports, marker, env: (reports / f'TEST-{PG}.xml').write_text(content))

    def test_missing_required_metadata_fails(self):
        for key in ['tests', 'skipped', 'failures', 'errors', 'timestamp', 'time']:
            with self.subTest(key=key):
                self.scenario(self.edit(PG, lambda s: s.attrib.pop(key)))

    def test_future_naive_or_invalid_timestamp_fails(self):
        for stamp in [(datetime.now(timezone.utc) + timedelta(days=1)).isoformat(), '2026-01-01T00:00:00', 'invalid']:
            with self.subTest(timestamp=stamp):
                self.scenario(self.edit(PG, lambda s: s.set('timestamp', stamp)))

    def test_duplicate_unnamed_nested_or_unexecuted_cases_fail(self):
        edits = [lambda s: s.findall('testcase')[1].set('name', s.findall('testcase')[0].attrib['name']),
                 lambda s: s.find('testcase').attrib.pop('name'),
                 lambda s: s.find('testcase').set('status', 'notrun')]
        def nested(suite):
            case = suite.find('testcase')
            suite.remove(case)
            ET.SubElement(suite, 'testsuite').append(case)
        for edit in [*edits, nested]:
            with self.subTest(edit=edit):
                self.scenario(self.edit(PG, edit))

    def test_invalid_case_duration_fails_but_real_zero_is_valid(self):
        for value in ['nan', '-1', 'invalid']:
            with self.subTest(value=value):
                self.scenario(self.edit(H2, lambda s: s.find('testcase').set('time', value)))
        self.scenario(self.edit(H2, lambda s: s.find('testcase').set('time', '0')), passing=True)

    def test_old_mandatory_suite_and_minimum_still_fail_closed(self):
        name = 'com.hookah.platform.backend.analytics.KpiReadModelsH2Test'
        self.scenario(lambda reports, marker, env: (reports / f'TEST-{name}.xml').unlink())
        self.scenario(self.edit(name, lambda s: s.set('tests', '15')))

    def test_operations_postgres_http_is_mandatory_and_cannot_be_skipped(self):
        for name in ('com.hookah.platform.backend.analytics.VenueProductsCategoryPostgresHttpTest',
                     'com.hookah.platform.backend.analytics.VenueOperationsPostgresHttpTest',
                     'com.hookah.platform.backend.analytics.VenueBookingAttentionPostgresHttpTest'):
            self.assertEqual(self.inventory['required_minimums'][name], 1)
            self.scenario(lambda reports, marker, env: (reports / f'TEST-{name}.xml').unlink())
            self.scenario(self.edit(name, lambda suite: suite.set('skipped', '1')))
            self.scenario(self.edit(name, lambda suite: ET.SubElement(suite.find('testcase'), 'skipped')))


    def test_accounting_percent_cases_are_selected_mandatory_and_cannot_be_skipped(self):
        stem = 'com.hookah.platform.backend.miniapp.venue.accounting.'
        for suffix in ('AccountingRepositoryH2Test', 'AccountingRepositoryPostgresTest',
                       'AccountingPercentChannelsPostgresTest'):
            name = stem + suffix
            self.assertEqual(self.inventory['expected_classes'].count(name), 1)
            cases = self.inventory['required_test_names'][name]
            self.assertEqual(len(cases), 1 if 'Channels' in suffix else 6)
            self.scenario(lambda reports, marker, env: (reports / f'TEST-{name}.xml').unlink())
            for case in cases:
                def replace(suite):
                    target = next(t for t in suite.findall('testcase') if t.get('name').removesuffix('()') == case)
                    target.set('name', 'unrelated replacement()')
                self.scenario(self.edit(name, replace))
                def skip(suite):
                    target = next(t for t in suite.findall('testcase') if t.get('name').removesuffix('()') == case)
                    ET.SubElement(target, 'skipped')
                    suite.set('skipped', '1')
                self.scenario(self.edit(name, skip))

    def test_chat_reconciliation_cases_are_selected_mandatory_and_cannot_be_skipped(self):
        stem = 'com.hookah.platform.backend.miniapp.venue.accounting.'
        for suffix, count in [('H2Test', 4), ('PostgresTest', 5), ('PostgresHttpTest', 1)]:
            name = stem + 'AccountingChatReconciliation' + suffix
            self.assertEqual(self.inventory['expected_classes'].count(name), 1)
            self.assertEqual(self.inventory['required_minimums'][name], count)
            cases = self.inventory['required_test_names'][name]
            self.assertEqual(len(cases), count)
            self.scenario(lambda reports, marker, env: (reports / f'TEST-{name}.xml').unlink())
            for case in cases:
                def replace(suite):
                    target = next(t for t in suite.findall('testcase') if t.get('name').removesuffix('()') == case)
                    target.set('name', 'unrelated replacement()')
                self.scenario(self.edit(name, replace))
                def skip(suite):
                    target = next(t for t in suite.findall('testcase') if t.get('name').removesuffix('()') == case)
                    ET.SubElement(target, 'skipped')
                    suite.set('skipped', '1')
                self.scenario(self.edit(name, skip))

    def test_venue_review_kpi_cases_are_mandatory_and_cannot_be_skipped(self):
        for suffix in ('H2', 'Postgres'):
            name = f'com.hookah.platform.backend.analytics.KpiReadModels{suffix}Test'
            cases = {case for case in self.inventory['required_test_names'][name]
                     if case.startswith(('accounting EDIT', 'ambiguous accounting', 'completed additions',
                                         'booking attention', 'product category', 'product grouped', 'product search', 'product currency'))}
            self.assertEqual(len(cases), 9)
            for case in cases:
                def replace(suite):
                    target = next(t for t in suite.findall('testcase') if t.get('name').removesuffix('()') == case)
                    target.set('name', 'unrelated replacement()')
                self.scenario(self.edit(name, replace))
                def skip(suite):
                    target = next(t for t in suite.findall('testcase') if t.get('name').removesuffix('()') == case)
                    ET.SubElement(target, 'skipped')
                    suite.set('skipped', '1')
                self.scenario(self.edit(name, skip))

    def test_browser_shards_require_each_discovered_result_and_mandatory_spec(self):
        specs = [{'file': file, 'title': title, 'id': str(index),
                  'tests': [{'projectName': 'chromium' if project == 0 else f'browser-{project}',
                             'status': 'expected', 'expectedStatus': 'passed',
                             'results': [{'status': 'passed', 'retry': 0, 'errors': []}]}
                            for project in range(count)]}
                 for index, ((file, title), count) in enumerate(smoke.REQUIRED_SPECS.items())]
        review_cases = [
            index for index, spec in enumerate(specs)
            if spec['title'].startswith(('review F', 'payment total validation', 'legacy CREATE explicit',
                                         'legacy sales choice', 'legacy choice', 'ordinary CREATE authoritative',
                                         'stats financial redesign', 'stats shell', 'stats overview panel'))
            or spec['file'] in {'venue-booking-attention.spec.ts', 'venue-products-category.spec.ts',
                                'accounting-percent.spec.ts', 'accounting-chat-reconciliation.spec.ts',
                                'accounting-shift-clarity.spec.ts', 'accounting-midnight.spec.ts',
                                'accounting-sections.spec.ts'}
        ]
        self.assertEqual(len(review_cases), 146)
        while sum(len(spec['tests']) for spec in specs) < smoke.MINIMUM_EXECUTED:
            key = f'additional-{len(specs)}'
            specs.append({'file': 'additional.spec.ts', 'title': key, 'id': key, 'tests': [
                {'projectName': 'chromium', 'status': 'expected', 'expectedStatus': 'passed',
                 'results': [{'status': 'passed', 'retry': 0, 'errors': []}]}]})
        split = len(specs) // 2
        with tempfile.TemporaryDirectory(prefix='venue-review-browser-ci-') as directory:
            root = Path(directory)

            def write(name, selected, shard=None, list_only=False):
                selected = json.loads(json.dumps(selected))
                count = sum(len(spec['tests']) for spec in selected)
                if list_only:
                    for spec in selected:
                        for test in spec['tests']:
                            test.update(status='skipped', results=[])
                (root / name).write_text(json.dumps({
                    'suites': [{'specs': selected}], 'errors': [],
                    'config': {'shard': {'current': shard, 'total': 2} if shard else None},
                    'stats': {'expected': 0 if list_only else count, 'unexpected': 0,
                              'flaky': 0, 'skipped': count if list_only else 0},
                }))

            def discover(first, second):
                write('list-all.json', first + second, list_only=True)
                write('list-1.json', first, 1, list_only=True)
                write('list-2.json', second, 2, list_only=True)

            first, second = specs[:split], specs[split:]
            discover(first, second)
            for shard, selected in enumerate((first, second), start=1):
                write('results.json', selected, shard)
                smoke.verify(root, shard)
                with self.assertRaisesRegex(SystemExit, 'incorrect Playwright execution shard'):
                    smoke.verify(root, 3 - shard)
                write('results.json', selected[1:], shard)
                with self.assertRaisesRegex(SystemExit, 'execution inventory differs'):
                    smoke.verify(root, shard)
                for mutation in ({'status': 'skipped'}, {'results': []},
                                 {'results': [{'status': 'passed', 'retry': 1, 'errors': []}]}):
                    altered = json.loads(json.dumps(selected))
                    altered[0]['tests'][0].update(mutation)
                    write('results.json', altered, shard)
                    with self.assertRaisesRegex(SystemExit, 'non-passing Playwright result'):
                        smoke.verify(root, shard)
            write('list-2.json', [first[0], *second[1:]], 2, list_only=True)
            with self.assertRaisesRegex(SystemExit, 'do not partition'):
                smoke.verify(root, 1)
            discover([{**first[0], 'title': 'unrelated replacement'}, *first[1:]], second)
            with self.assertRaisesRegex(SystemExit, 'mandatory Playwright specs'):
                smoke.verify(root, 1)
            discover(first, second)
            for index in review_cases:
                shard = 1 if index < split else 2
                selected = first if shard == 1 else second
                offset = index if shard == 1 else index - split
                altered = json.loads(json.dumps(selected))
                with self.subTest(title=specs[index]['title']):
                    altered[offset]['title'] = 'unrelated replacement'
                    write('results.json', altered, shard)
                    with self.assertRaisesRegex(SystemExit, 'execution inventory differs'):
                        smoke.verify(root, shard)
                    altered[offset]['title'] = specs[index]['title']
                    altered[offset]['tests'][0]['status'] = 'skipped'
                    write('results.json', altered, shard)
                    with self.assertRaisesRegex(SystemExit, 'non-passing Playwright result'):
                        smoke.verify(root, shard)


if __name__ == '__main__':
    unittest.main(verbosity=2)
