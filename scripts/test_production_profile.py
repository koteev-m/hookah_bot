import base64
import contextlib
import copy
import hashlib
import io
import json
import subprocess
import sys
import os
from pathlib import Path
import tempfile
import textwrap
from types import SimpleNamespace
import unittest
import zipfile
from unittest.mock import patch

import production_profile as p
import test_production_backend as ci


class ProductionProfileTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name)
        self.path = self.folder / "runtime"
        self.values = {k: hashlib.sha256(("fixture-" + k).encode()).hexdigest() for k in p.SECRET_KEYS}
        self.values.update(POSTGRES_IMAGE="postgres@sha256:" + "a" * 64, TELEGRAM_BOT_ENABLED="false",
                           TELEGRAM_BOT_TOKEN="", PLATFORM_OWNER_TELEGRAM_ID="", TELEGRAM_MAIN_MINI_APP_CONFIGURED="false")
        self.release = {"image": "ghcr.io/koteev-m/hookah_bot/backend@sha256:" + "b" * 64,
                        "revision": "c" * 40, "ci_run": 10}
        self.write_values()

    def write_values(self, **overrides):
        self.path.write_text("".join(f"{k}={v}\n" for k, v in (self.values | overrides).items()))
        self.path.chmod(0o600)

    def test_backend_ci_requires_all_pilot_classes_and_successful_case_xml(self):
        required = {"ProductionTrafficGateTest", "billing.SubscriptionBillingEngineTest",
                    "billing.subscription.SubscriptionBillingConfigTest", "platform.PlatformBillingRoutesTest",
                    "billing.ProductionBillingPostgresTest", "billing.SubscriptionBillingPostgresTest"}
        self.assertTrue(required.issubset(ci.CLASSES))
        workflow = (ci.ROOT / ".github/workflows/ci.yml").read_text()
        self.assertIn("run: python3 -B scripts/test_production_backend.py", workflow)
        name = "com.hookah.platform.backend.ProductionTrafficGateTest"
        xml = self.folder / "report.xml"
        template = ('<testsuite name="%s" tests="1" failures="0" errors="0" skipped="0">'
                    '<testcase classname="%s" name="probe">%s</testcase></testsuite>')
        xml.write_text(template % (name, name, ""))
        with self.assertRaises(SystemExit):
            ci.check_report(xml, name)
        def report(names, result=""):
            cases = "".join(f'<testcase classname="{name}" name="{case}()">{result}</testcase>' for case in names)
            xml.write_text(f'<testsuite name="{name}" tests="{len(names)}" failures="0" errors="0" skipped="0">{cases}</testsuite>')
        report(ci.REQUIRED_GATE_CASES)
        self.assertEqual(len(ci.REQUIRED_GATE_CASES), ci.check_report(xml, name))
        for missing in ci.REQUIRED_GATE_CASES:
            report([case for case in ci.REQUIRED_GATE_CASES if case != missing])
            with self.assertRaises(SystemExit):
                ci.check_report(xml, name)
        for result in ("<skipped/>", "<failure/>", "<error/>"):
            report(ci.REQUIRED_GATE_CASES, result)
            with self.subTest(result=result), self.assertRaises(SystemExit):
                ci.check_report(xml, name)
        xml.unlink()
        with self.assertRaises(FileNotFoundError):
            ci.check_report(xml, name)

    def test_production_python_gate_rejects_missing_or_skipped_first_open(self):
        workflow = (p.ROOT / '.github/workflows/ci.yml').read_text()
        step = workflow.split('      - name: Test production pilot contracts\n', 1)[1].split('      - name:', 1)[0]
        code = textwrap.dedent(step.split("python3 -B - <<'PY'\n", 1)[1].split('          PY\n', 1)[0])
        first = 'test_production_operations.PilotOperationsTest.test_disaster_acceptance_is_bound_to_reviewed_database_and_first_open'
        encrypted = 'test_production_media_backup.ProductionMediaBackupTest.test_authenticated_recovery_and_incomplete_ciphertext'
        scheduled = (
            'test_production_backup_points.ScheduledPointsTest.test_same_slot_retries_do_not_take_a_second_snapshot',
            'test_production_backup_points.ScheduledPointsTest.test_transfer_checks_ciphertext_and_recovers_interrupted_receipt',
        )
        def synthetic(name, skip=False):
            def run():
                if skip:
                    raise unittest.SkipTest('synthetic skip')
            case = unittest.FunctionTestCase(run)
            case.id = lambda: name
            return case
        required = (first, encrypted, *scheduled, *('test_production_operations.PilotOperationsTest.' + name for name in (
            'test_open_requires_same_final_process_ready_and_polling_before_public_marker',
            'test_killed_normal_open_leaves_only_a_probe_permission',
            'test_recorded_telegram_backlog_requires_owner_review_even_after_expiry',
            'test_deferred_telegram_open_preserves_backlog_and_checks_real_poller_and_edge')))
        for case in required:
            for fault in ('missing', 'skipped', None):
                cases = [synthetic(name, name == case and fault == 'skipped') for name in required
                         if name != case or fault != 'missing']
                with self.subTest(case=case, fault=fault), patch.object(unittest.defaultTestLoader, 'discover', return_value=unittest.TestSuite(cases)), contextlib.redirect_stderr(io.StringIO()):
                    if fault:
                        with self.assertRaises(SystemExit):
                            exec(code, {})
                    else:
                        exec(code, {})

    def test_runtime_template_is_inert_and_schema_exact(self):
        template = (p.PROFILE / "runtime.env.example").read_text()
        self.assertEqual({s.partition("=")[0] for s in template.splitlines() if s and not s.startswith("#")}, p.KEYS | p.MEDIA_KEYS)
        self.path.write_text(template)
        with self.assertRaises(p.Refused):
            p.runtime(self.path)

    def test_flags_credentials_private_file_and_image(self):
        self.assertEqual(p.runtime(self.path), self.values)
        for bad in [dict(POSTGRES_IMAGE="postgres:17"), dict(API_SESSION_JWT_SECRET="local-dev-jwt-secret"),
                    dict(DB_PASSWORD=self.values["API_SESSION_JWT_SECRET"]), dict(TELEGRAM_BOT_TOKEN="staging"),
                    dict(TELEGRAM_BOT_ENABLED="yes"), dict(TELEGRAM_BOT_ENABLED="true"),
                    dict(TELEGRAM_MAIN_MINI_APP_CONFIGURED="true"), dict(STAFF_PHOTOS_R2_ENABLED="true"),
                    dict(DB_JDBC_URL="jdbc:postgresql://staging/db")]:
            with self.subTest(keys=list(bad)), self.assertRaises(p.Refused):
                self.write_values(**bad)
                p.runtime(self.path)
        self.write_values(TELEGRAM_BOT_ENABLED="true", TELEGRAM_BOT_TOKEN="123:" + "x"*35, PLATFORM_OWNER_TELEGRAM_ID="42")
        self.assertEqual(p.runtime(self.path)["TELEGRAM_BOT_ENABLED"], "true")
        self.path.chmod(0o644)
        with self.assertRaises(p.Refused):
            p.runtime(self.path)

    def test_compose_output_is_isolated_from_shell_and_staging(self):
        with patch.dict(os.environ, {"DB_PASSWORD": "ambient", "BACKEND_IMAGE": "other:latest",
                                    "BILLING_PROVIDER": "generic", "BILLING_SUBSCRIPTION_INTERVAL_SECONDS": "1",
                                    "COMPOSE_PROJECT_NAME": "staging"}):
            doc = json.loads(p.render(self.values, self.release))
        self.assertEqual(doc["name"], "hookah_production")
        self.assertEqual(set(doc["services"]), {"backend", "postgres"})
        pg, app = doc["services"]["postgres"], doc["services"]["backend"]
        env = app["environment"]
        self.assertNotIn("ports", pg)
        self.assertEqual(set(pg["networks"]), {"database"})
        self.assertTrue(doc["networks"]["database"]["internal"])
        self.assertEqual(doc["volumes"]["pgdata"]["name"], "hookah_production_pgdata")
        self.assertEqual(app["ports"][0]["host_ip"], "127.0.0.1")
        self.assertEqual(app["image"], self.release["image"])
        self.assertFalse("build" in app or "env_file" in app)
        self.assertTrue(app["read_only"])
        self.assertEqual(app["entrypoint"], ["/bin/sh", "/opt/hookah/traffic-gate.sh", "/run/hookah-ingress/open"])
        mounts = {mount["target"]: mount for mount in app["volumes"]}
        gate = mounts["/run/hookah-ingress"]
        self.assertTrue(gate["read_only"] and mounts["/opt/hookah/traffic-gate.sh"]["read_only"])
        self.assertEqual(gate["source"], "/var/lib/hookah-production/ingress")
        self.assertEqual(env["APP_ENV"], "prod")
        self.assertEqual(env["TELEGRAM_TRAFFIC_POLICY"], "PRODUCT")
        self.assertEqual(env["DB_USER"], "hookah_app")
        self.assertEqual(env["DB_PASSWORD"], self.values["DB_PASSWORD"])
        self.assertNotIn(self.values["POSTGRES_ADMIN_PASSWORD"], env.values())
        self.assertEqual(env["TELEGRAM_WEBAPP_PUBLIC_URL"], "https://hookahtootah.club/miniapp/")
        self.assertEqual(env["TELEGRAM_BOT_USERNAME"], "hookah_tootah_bot")
        self.assertEqual(env["BILLING_PROVIDER"], "fake")
        self.assertEqual(env.get("BILLING_SUBSCRIPTION_INTERVAL_SECONDS"), "0")
        for k in ("VENUE_INFO_MEDIA_R2_ENABLED", "STAFF_PHOTOS_R2_ENABLED", "VENUE_INFO_PDF_WORKER_ENABLED"):
            self.assertEqual(env[k], "false")

    def test_media_plan_admits_only_private_production_namespace_and_same_image_worker(self):
        values = dict(PRODUCTION_MEDIA_ENABLED="true", STAFF_PHOTOS_R2_BUCKET=p.PRODUCTION_BUCKET,
                      STAFF_PHOTOS_R2_REGION="auto", STAFF_PHOTOS_R2_JURISDICTION="eu",
                      STAFF_PHOTOS_R2_ENDPOINT="https://" + "d"*32 + ".eu.r2.cloudflarestorage.com",
                      STAFF_PHOTOS_R2_ACCESS_KEY="a"*32, STAFF_PHOTOS_R2_SECRET_KEY="b"*64)
        for override in (dict(STAFF_PHOTOS_R2_BUCKET="hookah-tootah-media-staging-eu"),
                         dict(STAFF_PHOTOS_R2_ENDPOINT="https://example.r2.dev"),
                         dict(STAFF_PHOTOS_R2_ENDPOINT=values["STAFF_PHOTOS_R2_ENDPOINT"] + "/bucket"),
                         dict(STAFF_PHOTOS_R2_SECRET_KEY=""), dict(STAFF_PHOTOS_R2_JURISDICTION="default"),
                         dict(PRODUCTION_MEDIA_ENABLED="false")):
            self.write_values(**(values | override))
            with self.assertRaises(p.Refused):
                p.runtime(self.path)
        self.write_values(**values)
        doc = json.loads(p.render(p.runtime(self.path), self.release))
        backend, worker = doc["services"]["backend"], doc["services"]["pdf-worker"]
        self.assertEqual(set(doc["services"]), {"backend", "postgres", "pdf-worker"})
        self.assertEqual(worker["image"], backend["image"])
        self.assertEqual(worker["ulimits"]["core"], {"soft": 0, "hard": 0})
        self.path.write_text(json.dumps(doc))
        subprocess.run(["docker", "compose", "--env-file", "/dev/null", "-f", str(self.path), "config", "--quiet"], check=True)
        self.assertEqual(worker["network_mode"], "none")
        self.assertNotIn("environment", worker)
        self.assertTrue(worker["read_only"])
        self.assertEqual(worker["user"], "10001:10001")
        self.assertEqual(int(worker["mem_limit"]), 384*1024**2)
        self.assertEqual(worker["mem_limit"], worker["memswap_limit"])
        self.assertEqual(worker["pids_limit"], 64)
        self.assertEqual(float(worker["cpus"]), 1)
        self.assertNotIn("pdf-worker", backend["depends_on"])
        self.assertTrue(next(v["read_only"] for v in backend["volumes"] if v["target"] == p.PDF_IPC))
        self.assertEqual(backend["environment"]["STAFF_PHOTOS_R2_BUCKET"], p.PRODUCTION_BUCKET)
        self.assertEqual(backend["environment"][p.PDF_FLAG], "true")
        self.assertEqual(doc["volumes"]["pdf_ipc"]["name"], "hookah_production_pdf_ipc")
        self.path.write_text(json.dumps(doc))
        new = copy.deepcopy(doc)
        new["services"]["backend"]["image"] = "ghcr.io/koteev-m/hookah_bot/backend@sha256:" + "e"*64
        with self.assertRaises(p.Refused):
            p.compare_update(self.path, json.dumps(new))
        new["services"]["pdf-worker"]["image"] = new["services"]["backend"]["image"]
        p.compare_update(self.path, json.dumps(new))

    def test_disabled_telegram_is_offline_and_enabled_token_must_match_bot(self):
        with patch("urllib.request.build_opener") as build:
            p.verify_bot(self.values)
            build.assert_not_called()
            enabled = self.values | {"TELEGRAM_BOT_ENABLED": "true", "TELEGRAM_BOT_TOKEN": "123:fixture"}
            for username, valid in (("h_t_stage_bot", False), ("hookah_tootah_bot", True)):
                reply = {"ok": True, "result": {"id": 123, "is_bot": True, "username": username}}
                build.return_value.open.return_value = io.BytesIO(json.dumps(reply).encode())
                if valid:
                    p.verify_bot(enabled)
                else:
                    with self.assertRaises(p.Refused):
                        p.verify_bot(enabled)

    def test_candidate_rejects_tags_and_wrong_repository(self):
        for image in ("ghcr.io/koteev-m/hookah_bot/backend:main", "other@sha256:" + "b" * 64):
            self.path.write_text(json.dumps(dict(self.release, image=image)))
            with self.assertRaises(p.Refused):
                p.candidate(self.path)

    def test_update_preserves_postgres_and_runtime(self):
        doc = json.loads(p.render(self.values, self.release))
        self.path.write_text(json.dumps(doc))
        new = copy.deepcopy(doc)
        new["services"]["backend"]["image"] += "1"
        new["services"]["backend"]["environment"]["APP_VERSION"] = "d"*40
        p.compare_update(self.path, json.dumps(new))
        new["services"]["postgres"]["volumes"] = []
        with self.assertRaises(p.Refused):
            p.compare_update(self.path, json.dumps(new))

    def test_admitted_branding_is_the_only_strict_delta_and_survives_ordinary_v150(self):
        self.write_values(PRODUCTION_MEDIA_ENABLED="true", STAFF_PHOTOS_R2_BUCKET=p.PRODUCTION_BUCKET,
                          STAFF_PHOTOS_R2_REGION="auto", STAFF_PHOTOS_R2_JURISDICTION="eu",
                          STAFF_PHOTOS_R2_ENDPOINT="https://" + "d"*32 + ".eu.r2.cloudflarestorage.com",
                          STAFF_PHOTOS_R2_ACCESS_KEY="a"*32, STAFF_PHOTOS_R2_SECRET_KEY="b"*64)
        runtime = self.path.read_bytes()
        old = self.folder / "v149.json"
        predecessor = json.loads(p.render(p.runtime(self.path), p.CUMULATIVE_TARGET))
        predecessor.update({"x-hookah-schema": 149, "x-hookah-transition": {
            "from": p.CUMULATIVE_SOURCE, "to": p.CUMULATIVE_TARGET}})
        old.write_text(json.dumps(predecessor))
        old_bytes = old.read_bytes()
        target, successor = (self.folder / name for name in ("v150.json", "next-v150.json"))
        candidate = self.folder / "candidate.json"
        candidate.write_text(json.dumps(self.release))
        args = SimpleNamespace(action="admit", runtime=self.path, candidate=candidate, output=target, previous=old,
                               schema=150, offline=True, enable_venue_branding=True, attempt=1,
                               evidence=None, evidence_sha256=None, image_sizes=None)
        with contextlib.ExitStack() as stack:
            for name in ("verify_forward", "verify_published", "verify_bot", "verified_database"):
                stack.enter_context(patch.object(p, name, return_value={}))
            stack.enter_context(patch.object(p.host, "image_space"))
            stack.enter_context(patch.object(p.host, "database_space", return_value=(self.folder, 0, 0)))
            images = stack.enter_context(patch.object(p, "verify_images"))
            p.execute(args)
            self.assertTrue(images.call_args.kwargs["venue_branding"])
            p.verify_plan_pin(target)
            admitted = json.loads(target.read_bytes())
            self.assertTrue(p.branding_enabled(admitted))
            self.assertIs(admitted["x-hookah-transition"][p.BRANDING_APPROVAL], True)
            self.assertEqual(p.plan_schema(admitted), 150)
            new_release = dict(self.release, revision="f"*40, image=p.CUMULATIVE_SOURCE["image"])
            candidate.write_text(json.dumps(new_release))
            args.previous, args.output, args.offline = target, successor, False
            with self.assertRaisesRegex(p.Refused, "only for strict"):
                p.execute(args)
            args.enable_venue_branding = False
            p.execute(args)
            next_plan = json.loads(successor.read_bytes())
            self.assertTrue(p.branding_enabled(next_plan))
            self.assertNotIn(p.BRANDING_APPROVAL, next_plan["x-hookah-transition"])
            self.assertTrue(images.call_args.kwargs["venue_branding"])
        with self.assertRaisesRegex(p.Refused, "only for strict"):
            p.confirm_transition(old, target.read_bytes())
        changes = (
            lambda doc: doc["x-hookah-transition"].pop(p.BRANDING_APPROVAL),
            lambda doc: doc["services"]["backend"]["environment"].update(AI_ASSISTANT_ENABLED="true"),
            lambda doc: doc["services"]["backend"]["environment"].update(BOOKING_REMINDER_WORKER_ENABLED="true"),
            lambda doc: doc["services"]["backend"]["environment"].update(STAFF_PHOTOS_R2_ACCESS_KEY="c"*32),
            lambda doc: doc["services"]["backend"]["environment"].update(VENUE_INFO_MEDIA_R2_ENABLED="false"),
            lambda doc: doc["services"]["postgres"].pop("volumes"),
        )
        for change in changes:
            changed = copy.deepcopy(admitted)
            change(changed)
            with self.assertRaises(p.Refused):
                p.confirm_transition(old, json.dumps(changed), offline=True)
        next_plan["services"]["backend"]["environment"].pop(p.BRANDING_FLAG)
        with self.assertRaisesRegex(p.Refused, "only the backend digest"):
            p.confirm_transition(target, json.dumps(next_plan))
        self.assertEqual(old.read_bytes(), old_bytes)
        self.assertEqual(self.path.read_bytes(), runtime)
        self.assertNotIn(p.BRANDING_FLAG.encode(), runtime)
        with self.assertRaisesRegex(p.Refused, "requires the admitted private production R2"):
            p.render(self.values, self.release, venue_branding=True)

    def test_v151_requires_exact_strict_transition_then_allows_ordinary_with_unchanged_runtime(self):
        self.write_values(PRODUCTION_MEDIA_ENABLED="true", STAFF_PHOTOS_R2_BUCKET=p.PRODUCTION_BUCKET,
                          STAFF_PHOTOS_R2_REGION="auto", STAFF_PHOTOS_R2_JURISDICTION="eu",
                          STAFF_PHOTOS_R2_ENDPOINT="https://" + "d"*32 + ".eu.r2.cloudflarestorage.com",
                          STAFF_PHOTOS_R2_ACCESS_KEY="a"*32, STAFF_PHOTOS_R2_SECRET_KEY="b"*64)
        def plan(n, previous, release):
            doc = json.loads(p.render(p.runtime(self.path), release, venue_branding=True))
            doc.update({"x-hookah-schema": n, "x-hookah-sql-manifest": p.RESTORE_MANIFESTS[n],
                        "x-hookah-transition": {"from": p.release_identity(previous), "to": p.release_identity(doc)}})
            return doc

        v149 = json.loads(p.render(p.runtime(self.path), p.CUMULATIVE_TARGET))
        v150 = plan(150, v149, self.release)
        self.path.with_suffix(".plan").write_text(json.dumps(v150))
        v151_path = self.path.with_suffix(".plan")
        new_release = dict(self.release, revision="3"*40, image=p.CUMULATIVE_SOURCE["image"])
        v151 = plan(151, v150, new_release)
        with self.assertRaisesRegex(p.Refused, "offline cutover"):
            p.confirm_transition(v151_path, json.dumps(v151).encode())
        p.confirm_transition(v151_path, json.dumps(v151).encode(), offline=True)
        for mutation in (
            lambda doc: doc.update({"x-hookah-sql-manifest": "0"*64}),
            lambda doc: doc["x-hookah-transition"].update({p.BRANDING_APPROVAL: True}),
            lambda doc: doc["services"]["backend"]["environment"].update(VENUE_BRANDING_ENABLED="false"),
            lambda doc: doc["services"]["backend"]["environment"].update(AI_ASSISTANT_ENABLED="true"),
            lambda doc: doc["services"]["backend"]["environment"].update(BOOKING_REMINDER_WORKER_ENABLED="true"),
        ):
            changed = copy.deepcopy(v151)
            mutation(changed)
            with self.assertRaises(p.Refused):
                p.confirm_transition(v151_path, json.dumps(changed).encode(), offline=True)
        v151_path.write_text(json.dumps(v151))
        newer = dict(self.release, revision="4"*40,
                     image="ghcr.io/koteev-m/hookah_bot/backend@sha256:" + "4"*64)
        after = plan(151, v151, newer)
        self.assertTrue(p.branding_enabled(after))
        p.confirm_transition(v151_path, json.dumps(after).encode())
        with self.assertRaisesRegex(p.Refused, "no reviewed strict migration contract"):
            p.confirm_transition(v151_path, json.dumps(after).encode(), offline=True)
        with self.assertRaisesRegex(p.Refused, "no reviewed strict migration contract"):
            p.strict_transition(149, 151)
        self.assertNotIn("billing_invoice_corrections", p.recovery_admission_sql(151))
        self.assertIn("venue_branding_assets", p.recovery_admission_sql(151))
        self.assertNotIn("billing_invoice_corrections", p.recovery_admission_sql(150))

    def test_v155_requires_closed_v151_transition_with_exact_flyway_history(self):
        old = json.loads(p.render(self.values, self.release))
        old.update({"x-hookah-schema": 151, "x-hookah-sql-manifest": p.RESTORE_MANIFESTS[151],
                    "x-hookah-transition": {"from": p.CUMULATIVE_TARGET, "to": p.release_identity(old)}})
        self.path.write_text(json.dumps(old))
        newer = dict(self.release, revision="4"*40,
                     image="ghcr.io/koteev-m/hookah_bot/backend@sha256:" + "4"*64)
        new = json.loads(p.render(self.values, newer))
        new.update({"x-hookah-schema": 155, "x-hookah-sql-manifest": p.RESTORE_MANIFESTS[155],
                    "x-hookah-transition": {"from": p.release_identity(old), "to": p.release_identity(new)}})
        p.confirm_transition(self.path, json.dumps(new).encode(), offline=True)
        with self.assertRaisesRegex(p.Refused, "offline cutover"):
            p.confirm_transition(self.path, json.dumps(new).encode())
        for source, target in ((151, 154), (152, 155), (155, 151)):
            with self.assertRaises(p.Refused):
                p.strict_transition(source, target)
        ordinary = json.loads(p.render(self.values, self.release))
        ordinary.update({"x-hookah-schema": 155, "x-hookah-sql-manifest": p.RESTORE_MANIFESTS[155],
                         "x-hookah-transition": {"from": p.release_identity(new), "to": p.release_identity(ordinary)}})
        self.path.write_text(json.dumps(new))
        p.confirm_transition(self.path, json.dumps(ordinary).encode())
        self.path.write_text(json.dumps(old))

        old_rows = p.source_manifest(restore_schema=151)
        new_rows = p.source_manifest(restore_schema=155)
        self.assertEqual(new_rows[:151], old_rows)
        self.assertNotIn("staff_order_submissions", p.recovery_admission_sql(155))
        self.assertIn("staff_order_submissions",
                      (p.PROFILE / p.strict_transition(151, 155).pristine_sql).read_text())
        history = [dict(row, success=True) for row in p.history_for(new_rows)]
        for prefix in range(151, 156):
            with self.subTest(prefix=prefix):
                contracts = p.schema_contracts(prefix)
                with patch.object(p, "cluster_identity", return_value={"container": "test"}), \
                        patch.object(p, "pg_query", side_effect=[json.dumps(history[:prefix]), *("t" for _ in contracts)]) as query:
                    next_plan = self.path.with_suffix(".new")
                    next_plan.write_text(json.dumps(new))
                    p.database_identity(next_plan, self.path)
                    self.assertEqual([call.args[2] for call in query.call_args_list[1:]],
                                     [(p.PROFILE / contract).read_text() for contract in contracts])
                    if prefix < 155:
                        query.side_effect = [json.dumps(history[:prefix])]
                        with self.assertRaisesRegex(p.Refused, "Flyway"):
                            p.database_identity(next_plan)
        broken = history[:153]
        broken[-1] = dict(broken[-1], checksum=0)
        with self.assertRaisesRegex(p.Refused, "Flyway"):
            p.check_history(json.dumps(broken), range(151, 156))

    def test_split_bills_requires_exact_v155_predecessor_and_full_v156_before_serving(self):
        old = json.loads(p.render(self.values, self.release))
        old.update({"x-hookah-schema": 155, "x-hookah-sql-manifest": p.RESTORE_MANIFESTS[155],
                    "x-hookah-transition": {"from": p.CUMULATIVE_TARGET, "to": p.release_identity(old)}})
        self.path.write_text(json.dumps(old))
        newer = dict(self.release, revision="4"*40,
                     image="ghcr.io/koteev-m/hookah_bot/backend@sha256:" + "4"*64)
        new = json.loads(p.render(self.values, newer))
        new.update({"x-hookah-schema": 156, "x-hookah-sql-manifest": p.RESTORE_MANIFESTS[156],
                    "x-hookah-transition": {"from": p.release_identity(old), "to": p.release_identity(new)}})
        target = self.folder / "target"
        target.write_text(json.dumps(new))
        p.confirm_transition(self.path, target.read_bytes(), offline=True)
        with self.assertRaisesRegex(p.Refused, "offline cutover"):
            p.confirm_transition(self.path, target.read_bytes())
        for pair in ((151, 156), (154, 156), (155, 157), (156, 155), (156, 156)):
            with self.subTest(pair=pair), self.assertRaises(p.Refused):
                p.strict_transition(*pair)
        with self.assertRaisesRegex(p.Refused, "unapproved plan schema"):
            p.plan_schema(new | {"x-hookah-sql-manifest": p.RESTORE_MANIFESTS[155]})
        successor = copy.deepcopy(old)
        successor.update({"x-hookah-schema": 156, "x-hookah-sql-manifest": p.RESTORE_MANIFESTS[156],
                          "x-hookah-transition": {"from": p.release_identity(new), "to": p.release_identity(old)}})
        p.confirm_transition(target, json.dumps(successor).encode())
        successor["services"]["backend"]["environment"]["TELEGRAM_BOT_ENABLED"] = "true"
        with self.assertRaisesRegex(p.Refused, "only the backend"):
            p.confirm_transition(target, json.dumps(successor).encode())

        rows = p.source_manifest(restore_schema=156)
        self.assertEqual(rows[:-1], p.source_manifest(restore_schema=155))
        self.assertEqual(rows[-1], dict(version=156, script="V156__split_bill_accounts.sql", checksum=-407369911,
                         sha256="85550462278f9fd79e1121155891862ea302337f81a5f3c7ce6ccb1c2dc00834"))
        history = [dict(row, success=True) for row in p.history_for(rows)]
        subprocess.run([sys.executable, "-B", p.__file__, "history", "--schema", "156"],
                       input=json.dumps(history), text=True, check=True)
        for field in (dict(checksum=0), dict(script="other.sql"), dict(success=False)):
            with self.subTest(field=field), self.assertRaises(p.Refused):
                p.check_history(json.dumps(history[:-1] + [history[-1] | field]), [156])
        with self.assertRaisesRegex(p.Refused, "Flyway"):
            p.check_history(json.dumps(history[:-1]), [156])
        self.assertEqual(p.schema_contracts(156), ("billing-corrections-schema.sql",
                         "operational-orders-schema.sql", "split-bills-schema.sql"))
        with patch.object(p, "cluster_identity", return_value={"container": "test"}), patch.object(p, "pg_query") as query:
            query.side_effect = [json.dumps(history[:-1]), "t", "t"]
            p.database_identity(target, self.path)
            query.side_effect = [json.dumps(history), "t", "t", "f"]
            with self.assertRaisesRegex(p.Refused, "split-bills-schema"):
                p.database_identity(target)
            query.side_effect = [json.dumps(history), "t", "t", "t"]
            p.database_identity(target)
        transition = p.strict_transition(155, 156)
        self.assertEqual(transition.inventory_sql, "split-bills-inventory.sql")
        self.assertEqual(transition.pristine_sql, "split-bills-pristine.sql")
        for table in ("order_tab_settlement_locks", "split_bill_tab_requests"):
            self.assertIn(table, (p.PROFILE / transition.pristine_sql).read_text())
            self.assertNotIn(table, p.recovery_admission_sql(156))

    def test_browser_image_needs_exact_config_and_auth_class(self):
        path = "backend/app/src/main/resources/application.conf"
        previous = subprocess.check_output(["git", "--no-optional-locks", "show",
                                            "98fd8b42c5edcfcb6f73a6685cb91db2e0490009:" + path], cwd=p.ROOT)
        current = (p.ROOT / path).read_bytes()
        for schema, raw, foreign in ((160, previous, current), (162, current, previous), (163, current, previous)):
            for config, implementation, providers, visits, delivery, expected in (
                (raw, True, True, True, True, True), (raw, False, True, True, True, False),
                (raw, True, False, True, True, schema == 160), (raw, True, True, False, True, schema == 160),
                (raw, True, True, True, False, schema != 163),
                (raw + b"\n", True, True, True, True, False), (None, True, True, True, True, False),
                (foreign, True, True, True, True, False),
            ):
                data = io.BytesIO()
                with zipfile.ZipFile(data, "w") as jar:
                    if schema == 163:
                        jar.writestr("com/hookah/platform/backend/miniapp/venue/DutyAccess.class", b"fixture")
                        jar.writestr("com/hookah/platform/backend/miniapp/venue/PersonalDuties.class", b"fixture")
                        if delivery:
                            jar.writestr("com/hookah/platform/backend/telegram/db/DutyDelivery.class", b"fixture")
                    if config is not None:
                        jar.writestr("application.conf", config)
                    if implementation:
                        jar.writestr("com/hookah/platform/backend/web/BrowserConfig.class", b"fixture")
                    if providers:
                        jar.writestr("com/hookah/platform/backend/web/IdentityProviders.class", b"fixture")
                    if visits:
                        jar.writestr("com/hookah/platform/backend/miniapp/guest/BrowserTableVisits.class", b"fixture")
                with zipfile.ZipFile(data) as jar:
                    self.assertFalse(p.browser_image(jar, 161))
                    if schema == 162:
                        self.assertFalse(p.browser_image(jar, 163))
                    self.assertEqual(p.browser_image(jar, schema), expected)
                    self.assertEqual(p.browser_image(jar), config == previous and implementation)

    def test_browser_settings_are_backend_only_canonical_independent_and_pinned(self):
        key = base64.urlsafe_b64encode(bytes(range(32))).decode().rstrip("=")
        same = base64.urlsafe_b64encode(bytes.fromhex(self.values["DB_PASSWORD"])).decode().rstrip("=")
        origin = p.PRODUCTION_WEB_ORIGIN
        for pair in ({"WEB_AUTH_ORIGIN": origin}, {"WEB_AUTH_SECRET": key},
                     *({"WEB_AUTH_ORIGIN": origin, "WEB_AUTH_SECRET": bad}
                       for bad in (key+"=", key[:-1]+"9", "0"*64, "A"*43, same)),
                     *({"WEB_AUTH_ORIGIN": bad, "WEB_AUTH_SECRET": key}
                       for bad in (origin+"/", origin+":443", "https://staging.hookahtootah.club", "http://hookahtootah.club"))):
            self.write_values(**pair)
            with self.assertRaises(p.Refused):
                p.runtime(self.path)
        self.write_values(WEB_AUTH_ORIGIN=origin, WEB_AUTH_SECRET=key)
        doc = json.loads(p.render(p.runtime(self.path), self.release))
        self.assertEqual(doc["services"]["backend"]["environment"]["WEB_AUTH_SECRET"], key)
        self.assertNotIn(key, json.dumps(doc["services"]["postgres"]))
        env = doc["services"]["backend"]["environment"]
        pairs = [k + "=" + env[k] for k in sorted(p.WEB_KEYS)]
        p.verify_web_environment(pairs, env)
        for drift in (pairs + pairs[:1], pairs[1:], [pairs[0], "WEB_AUTH_SECRET=other"]):
            with self.assertRaisesRegex(p.Refused, "WEB_AUTH_ENV_CHANGED"):
                p.verify_web_environment(drift, env)
        with self.assertRaisesRegex(p.Refused, "require V160"):
            p.plan_schema(doc)

    def test_browser_exact_prefix_resume_physical_contracts_and_recovery(self):
        source = json.loads(p.render(self.values, self.release))
        target_release = dict(self.release, revision="4"*40,
                              image="ghcr.io/koteev-m/hookah_bot/backend@sha256:" + "4"*64)
        key = base64.urlsafe_b64encode(bytes(range(32))).decode().rstrip("=")
        settings = dict(self.values, WEB_AUTH_ORIGIN=p.PRODUCTION_WEB_ORIGIN, WEB_AUTH_SECRET=key)
        target = json.loads(p.render(settings, target_release))
        for doc, schema, predecessor in ((source, 158, p.CUMULATIVE_TARGET), (target, 160, p.release_identity(source))):
            doc.update({"x-hookah-schema": schema, "x-hookah-sql-manifest": p.RESTORE_MANIFESTS[schema],
                        "x-hookah-transition": {"from": predecessor, "to": p.release_identity(doc)}})
        self.path.write_text(json.dumps(source))
        new = self.folder / "target"
        new.write_text(json.dumps(target))
        p.confirm_transition(self.path, new.read_bytes(), offline=True)
        with self.assertRaises(p.Refused):
            p.confirm_transition(self.path, new.read_bytes())
        for pair in ((158, 159), (159, 160), (155, 160), (160, 158)):
            with self.assertRaises(p.Refused):
                p.strict_transition(*pair)
        rows = p.source_manifest(restore_schema=160)
        self.assertEqual(rows[:-1], p.source_manifest(restore_schema=159))
        self.assertEqual(p.schema_contracts(160), p.schema_contracts(157) +
                         ("browser-access-schema.sql", "user-identity-schema.sql"))
        history = [dict(row, success=True) for row in p.history_for(rows)]
        for n in (158, 159, 160):
            with self.subTest(prefix=n), patch.object(p, "cluster_identity", return_value={"container": "pg"}), \
                    patch.object(p, "pg_query") as query:
                proof = [json.dumps(history[:n])] + ["t"] * (len(p.schema_contracts(n)) + int(n > 158))
                query.side_effect = proof
                p.database_identity(new, self.path, before_start=True)
                self.assertEqual(query.call_count, len(proof))
                if n > 158:
                    self.assertEqual(query.call_args.args[-1].startswith("\\set browser_partial_159"), n == 159)
                query.side_effect = proof[:-1] + ["f"]
                with self.assertRaises(p.Refused):
                    p.database_identity(new, self.path, before_start=True)
                corrupt = history[:n-1] + [dict(history[n-1], checksum=0)]
                query.side_effect = [json.dumps(corrupt)]
                with self.assertRaisesRegex(p.Refused, "Flyway"):
                    p.database_identity(new, self.path, before_start=True)
                query.side_effect = proof
                if n == 160:
                    # traffic.state(old, new) after an emergency close observes a populated target.
                    query.reset_mock()
                    query.side_effect = proof[:-1]
                    p.database_identity(new, self.path)
                    self.assertEqual(query.call_count, len(proof)-1)
                    query.side_effect = proof
                if n != 160:
                    with self.assertRaisesRegex(p.Refused, "Flyway"):
                        p.database_identity(new)
                else:
                    query.reset_mock()
                    p.database_identity(new)
                    self.assertEqual(query.call_count, len(proof)-1)  # live accounts are legitimate
        for table in ("staff_work_sessions", "browser_sessions", "browser_challenges", "browser_recovery_codes"):
            self.assertIn("NOT EXISTS (SELECT FROM " + table + ")", p.recovery_admission_sql(160))
        for table in ("browser_accounts", "browser_passkeys"):
            self.assertNotIn(table, p.recovery_admission_sql(160))
        later = copy.deepcopy(target)
        env = later["services"]["backend"]["environment"]
        env["APP_VERSION"] = "5"*40
        later["services"]["backend"]["image"] = target_release["image"].replace("4"*64, "5"*64)
        later["x-hookah-transition"] = {"from": p.release_identity(target), "to": p.release_identity(later)}
        p.confirm_transition(new, json.dumps(later))
        env["WEB_AUTH_SECRET"] = base64.urlsafe_b64encode(bytes(reversed(range(32)))).decode().rstrip("=")
        with self.assertRaisesRegex(p.Refused, "only the backend"):
            p.confirm_transition(new, json.dumps(later))

    def unified_pair(self, **providers):
        key = base64.urlsafe_b64encode(bytes(range(32))).decode().rstrip("=")
        settings = dict(self.values, WEB_AUTH_ORIGIN=p.PRODUCTION_WEB_ORIGIN, WEB_AUTH_SECRET=key)
        release = dict(self.release, revision="4"*40, image=self.release["image"].replace("b"*64, "4"*64))
        source = json.loads(p.render(settings, self.release))
        target = json.loads(p.render({**settings, **providers}, release))
        for doc, schema, predecessor in ((source, 160, p.CUMULATIVE_TARGET), (target, 162, p.release_identity(source))):
            doc.update({"x-hookah-schema": schema, "x-hookah-sql-manifest": p.RESTORE_MANIFESTS[schema],
                        "x-hookah-transition": {"from": predecessor, "to": p.release_identity(doc)}})
        self.path.write_text(json.dumps(source))
        new = self.folder / "target"
        new.write_text(json.dumps(target))
        return new

    def test_unified_account_is_offline_only_preserves_auth_key_and_isolates_optional_providers(self):
        providers = dict(WEB_SMS_RU_API_ID="sms-fixture", WEB_TELEGRAM_CLIENT_ID="123456",
                         WEB_TELEGRAM_CLIENT_SECRET="tg-fixture", WEB_YANDEX_CLIENT_ID="ya-fixture",
                         WEB_YANDEX_CLIENT_SECRET="ya-secret", WEB_POSTMARK_FROM="mail@example.test",
                         WEB_POSTMARK_TOKEN="post-fixture")
        self.assertEqual(set(providers), p.PROVIDER_KEYS)
        key = base64.urlsafe_b64encode(bytes(range(32))).decode().rstrip("=")
        for incomplete in (providers, {"WEB_POSTMARK_TOKEN": "missing-sender", "WEB_AUTH_SECRET": key,
                                      "WEB_AUTH_ORIGIN": p.PRODUCTION_WEB_ORIGIN}):
            self.write_values(**incomplete)
            with self.assertRaises(p.Refused):
                p.runtime(self.path)
        self.write_values(**providers, WEB_AUTH_SECRET=key, WEB_AUTH_ORIGIN=p.PRODUCTION_WEB_ORIGIN)
        self.assertEqual(p.runtime(self.path)["WEB_POSTMARK_FROM"], providers["WEB_POSTMARK_FROM"])
        new = self.unified_pair(**providers)
        source = json.loads(self.path.read_bytes())
        doc = json.loads(new.read_bytes())
        env = doc["services"]["backend"]["environment"]
        self.assertTrue(providers.items() <= env.items())
        self.assertTrue(p.BROWSER_KEYS.isdisjoint(doc["services"]["postgres"]["environment"]))
        p.confirm_transition(self.path, new.read_bytes(), offline=True)
        with self.assertRaisesRegex(p.Refused, "only the backend"):
            p.confirm_transition(self.path, new.read_bytes())
        partial = {**doc, "x-hookah-schema": 161, "x-hookah-sql-manifest": p.RESTORE_MANIFESTS[161]}
        with self.assertRaisesRegex(p.Refused, "unapproved plan schema"):
            p.plan_schema(partial)
        for pair in ((158, 162), (159, 162), (160, 161), (161, 162), (162, 160), (160, 163)):
            with self.assertRaises(p.Refused):
                p.strict_transition(*pair)
        source["services"]["backend"]["environment"].update(providers)
        with self.assertRaisesRegex(p.Refused, "require V162"):
            p.plan_schema(source)
        for change in ("rotate", "partial", "wrong-service"):
            with self.subTest(change=change), self.assertRaises(p.Refused):
                altered = copy.deepcopy(doc)
                if change == "rotate":
                    altered["services"]["backend"]["environment"]["WEB_AUTH_SECRET"] = (
                        base64.urlsafe_b64encode(bytes(reversed(range(32)))).decode().rstrip("="))
                elif change == "partial":
                    del altered["services"]["backend"]["environment"]["WEB_TELEGRAM_CLIENT_SECRET"]
                else:
                    altered["services"]["postgres"]["environment"].update(providers)
                p.confirm_transition(self.path, json.dumps(altered), offline=True)
        old = p.release_identity(doc)
        env["APP_VERSION"] = "5"*40
        doc["services"]["backend"]["image"] = old["image"].replace("4"*64, "5"*64)
        doc["x-hookah-transition"] = {"from": old, "to": p.release_identity(doc)}
        p.confirm_transition(new, json.dumps(doc))
        del env["WEB_SMS_RU_API_ID"]
        with self.assertRaisesRegex(p.Refused, "only the backend"):
            p.confirm_transition(new, json.dumps(doc))

    def test_unified_resume_needs_exact_history_source_or_pristine_target_and_rejects_old_writer(self):
        new = self.unified_pair()
        p.confirm_transition(self.path, new.read_bytes(), offline=True)
        with self.assertRaisesRegex(p.Refused, "offline cutover"):
            p.confirm_transition(self.path, new.read_bytes())
        self.assertTrue(p.PROVIDER_KEYS.isdisjoint(json.loads(new.read_bytes())["services"]["backend"]["environment"]))
        import simple_staging as staging
        self.assertEqual(p.UNIFIED_ACCOUNT_TRANSITION, (staging.UNIFIED_SOURCE, staging.UNIFIED_TARGET))
        self.assertEqual(tuple(p.RESTORE_MANIFESTS[schema] for schema in p.UNIFIED_ACCOUNT_TRANSITION),
                         staging.UNIFIED_MANIFESTS)
        self.assertEqual(p.RESTORE_MANIFESTS[161], staging.UNIFIED_PARTIAL_MANIFEST)
        rows = p.source_manifest(restore_schema=162)
        self.assertEqual(rows[:160], p.source_manifest(restore_schema=160))
        self.assertEqual(rows[:161], p.source_manifest(restore_schema=161))
        self.assertEqual(p.schema_contracts(161), p.schema_contracts(157) + ("unified-account-schema.sql",))
        self.assertEqual(p.schema_contracts(162), p.schema_contracts(161) + ("table-browser-visits-schema.sql",))
        history = [dict(row, success=True) for row in p.history_for(rows)]
        contract = p.strict_transition(160, 162)
        for n, extra in ((160, contract.source_sql), (161, contract.pristine_sql), (162, contract.pristine_sql)):
            with self.subTest(prefix=n), patch.object(p, "cluster_identity", return_value={"container": "pg"}), \
                    patch.object(p, "pg_query") as query:
                proof = [json.dumps(history[:n])] + ["t"] * len(p.schema_contracts(n))
                query.side_effect = proof + ["t"]
                p.database_identity(new, self.path, before_start=True)
                prefix = "\\set unified_partial_161 1\n" if n == 161 else ""
                self.assertEqual(query.call_args.args[-1], prefix + (p.PROFILE / extra).read_text())
                query.side_effect = proof + ["f"]
                with self.assertRaisesRegex(p.Refused, "objects or early writes"):
                    p.database_identity(new, self.path, before_start=True)
                query.side_effect = proof[:-1] + ["f"]
                with self.assertRaisesRegex(p.Refused, "schema differs"):
                    p.database_identity(new, self.path, before_start=True)
                query.side_effect = [json.dumps(history[:n-1] + [dict(history[n-1], checksum=0)])]
                with self.assertRaisesRegex(p.Refused, "Flyway"):
                    p.database_identity(new, self.path, before_start=True)
                query.side_effect = proof
                with self.assertRaisesRegex(p.Refused, "Flyway"):
                    p.database_identity(self.path if n == 162 else new)
                query.side_effect = proof
                if n == 161:
                    with self.assertRaisesRegex(p.Refused, "Flyway"):
                        p.database_identity(self.path)
                    query.side_effect = proof + ["f"]
                    with self.assertRaisesRegex(p.Refused, "objects or early writes"):
                        p.database_identity(new, self.path)
                else:
                    p.database_identity(new if n == 162 else self.path)
                if n == 162:
                    query.side_effect = proof
                    p.database_identity(new, self.path)  # accepted target may already be populated
        sql = p.recovery_admission_sql(162)
        self.assertNotIn("table_browser_visits", p.recovery_admission_sql(161))
        for table in ("staff_work_sessions", "browser_sessions", "browser_challenges", "browser_recovery_codes",
                      "table_browser_visits"):
            self.assertIn("NOT EXISTS (SELECT FROM " + table + ")", sql)
        for table in ("browser_accounts", "browser_passkeys", "browser_identities"):
            self.assertNotIn(table, sql)

    def test_visibility_image_requires_both_visibility_writer_and_previous_handlers(self):
        config = (p.ROOT / "backend/app/src/main/resources/application.conf").read_bytes()
        classes = ("web/BrowserConfig", "web/IdentityProviders", "miniapp/guest/BrowserTableVisits",
                   "miniapp/venue/DutyAccess", "miniapp/venue/PersonalDuties", "telegram/db/DutyDelivery",
                   "miniapp/venue/staff/StaffTodayVisibilityKt", "miniapp/venue/staff/VenueStaffProfileRepository")
        for omit in (*classes, "config", None):
            data = io.BytesIO()
            with zipfile.ZipFile(data, "w") as jar:
                jar.writestr("application.conf", config if omit != "config" else config + b"\n")
                for name in classes:
                    if name != omit:
                        jar.writestr("com/hookah/platform/backend/" + name + ".class", b"fixture")
            with self.subTest(omit=omit), zipfile.ZipFile(data) as jar:
                self.assertEqual(p.browser_image(jar, 164), omit is None)

    def test_duty_transition_pins_exact_history_physical_schema_and_browser_configuration(self):
        import simple_staging as staging
        old = self.unified_pair(WEB_SMS_RU_API_ID="fixture")
        self.check_staff_transition(old, p.DUTY_TRANSITION, (staging.DUTY_SOURCE, staging.DUTY_TARGET),
                                    staging.DUTY_MANIFESTS, "personal-duty")

    def test_visibility_transition_keeps_duty_and_requires_pinned_visibility_state(self):
        import simple_staging as staging
        old = self.unified_pair(WEB_SMS_RU_API_ID="fixture")
        duty = self.check_staff_transition(old, p.DUTY_TRANSITION, (staging.DUTY_SOURCE, staging.DUTY_TARGET),
                                           staging.DUTY_MANIFESTS, "personal-duty")
        self.check_staff_transition(duty, p.VISIBILITY_TRANSITION, (staging.VISIBILITY_SOURCE, staging.VISIBILITY_TARGET),
                                    staging.VISIBILITY_MANIFESTS, "staff-today")

    def check_staff_transition(self, old, pair, staging_pair, manifests, name):
        source, target = pair
        next_doc = json.loads(old.read_bytes())
        previous = p.release_identity(next_doc)
        service = next_doc["services"]["backend"]
        service["image"] = previous["image"].split("@")[0] + "@sha256:" + str(target - 158)*64
        service["environment"]["APP_VERSION"] = str(target - 158)*40
        next_doc.update({"x-hookah-schema": target, "x-hookah-sql-manifest": p.RESTORE_MANIFESTS[target],
                         "x-hookah-transition": {"from": previous, "to": p.release_identity(next_doc)}})
        new = self.folder / name
        new.write_text(json.dumps(next_doc))
        p.confirm_transition(old, new.read_bytes(), offline=True)
        with self.assertRaisesRegex(p.Refused, "offline cutover"):
            p.confirm_transition(old, new.read_bytes())
        for field in ("WEB_AUTH_SECRET", "WEB_SMS_RU_API_ID"):
            changed = copy.deepcopy(next_doc)
            del changed["services"]["backend"]["environment"][field]
            with self.assertRaises(p.Refused):
                p.confirm_transition(old, json.dumps(changed), offline=True)
        for invalid in ((160, target), (source-1, target), (target, source), (target, target)):
            with self.assertRaises(p.Refused):
                p.strict_transition(*invalid)
        self.assertEqual(pair, staging_pair)
        self.assertEqual(tuple(p.RESTORE_MANIFESTS[n] for n in pair), manifests)
        self.assertEqual(p.schema_contracts(target), p.schema_contracts(source) + (f"{name}-schema.sql",))
        self.assertEqual(p.recovery_admission_sql(target), p.recovery_admission_sql(source))
        rows = p.source_manifest(restore_schema=target)
        self.assertEqual(rows[:-1], p.source_manifest(restore_schema=source))
        history = [dict(row, success=True) for row in p.history_for(rows)]
        contract = p.strict_transition(source, target)
        for n, extra in ((source, contract.source_sql), (target, contract.pristine_sql)):
            with self.subTest(prefix=n), patch.object(p, "cluster_identity", return_value={"container": "pg"}), \
                    patch.object(p, "pg_query") as query:
                proof = [json.dumps(history[:n])] + ["t"] * len(p.schema_contracts(n))
                query.side_effect = proof + ["t"]
                p.database_identity(new, old, before_start=True)
                self.assertEqual(query.call_args.args[-1], (p.PROFILE / extra).read_text())
                query.side_effect = proof + ["f"]
                with self.assertRaisesRegex(p.Refused, "objects or early writes"):
                    p.database_identity(new, old, before_start=True)
                query.side_effect = proof[:-1] + ["f"]
                with self.assertRaisesRegex(p.Refused, "schema differs"):
                    p.database_identity(new, old, before_start=True)
                query.side_effect = [json.dumps(history[:n-1] + [dict(history[n-1], checksum=0)])]
                with self.assertRaisesRegex(p.Refused, "Flyway"):
                    p.database_identity(new, old, before_start=True)
                query.side_effect = proof
                with self.assertRaisesRegex(p.Refused, "Flyway"):
                    p.database_identity(old if n == target else new)
                query.side_effect = proof
                p.database_identity(new if n == target else old)
                if n == target:
                    query.side_effect = proof
                    p.database_identity(new, old)
        return new

    def test_cumulative_staff_sessions_exact_pair_interrupted_history_and_restore(self):
        source = json.loads(p.render(self.values, self.release))
        target = json.loads(p.render(self.values, dict(self.release, revision="4"*40,
                            image="ghcr.io/koteev-m/hookah_bot/backend@sha256:" + "4"*64)))
        source.update({"x-hookah-schema": 155, "x-hookah-sql-manifest": p.RESTORE_MANIFESTS[155],
                       "x-hookah-transition": {"from": p.CUMULATIVE_TARGET, "to": p.release_identity(source)}})
        target.update({"x-hookah-schema": 158, "x-hookah-sql-manifest": p.RESTORE_MANIFESTS[158],
                       "x-hookah-transition": {"from": p.release_identity(source), "to": p.release_identity(target)}})
        self.path.write_text(json.dumps(source))
        new = self.folder / "target"
        new.write_text(json.dumps(target))
        p.confirm_transition(self.path, new.read_bytes(), offline=True)
        for offline in (False, True):
            with self.assertRaises(p.Refused):
                p.confirm_transition(new, self.path.read_bytes(), offline=offline)
        with self.assertRaisesRegex(p.Refused, "offline cutover"):
            p.confirm_transition(self.path, new.read_bytes())
        for pair in ((151, 158), (155, 157), (156, 158), (157, 158), (158, 158), (155, 159)):
            with self.subTest(pair=pair), self.assertRaises(p.Refused):
                p.strict_transition(*pair)
        successor = source | {"x-hookah-schema": 158, "x-hookah-sql-manifest": p.RESTORE_MANIFESTS[158],
                              "x-hookah-transition": {"from": p.release_identity(target), "to": p.release_identity(source)}}
        p.confirm_transition(new, json.dumps(successor).encode())
        self.assertNotIn(157, p.RESTORABLE_SCHEMAS)
        self.assertNotIn(157, p.ORDINARY_SCHEMAS)
        with self.assertRaises(p.Refused):
            p.plan_schema(target | {"x-hookah-sql-manifest": p.RESTORE_MANIFESTS[156]})
        rows = p.source_manifest(restore_schema=158)
        self.assertEqual(rows[:156], p.source_manifest(restore_schema=156))
        self.assertEqual(rows[156:], [
            dict(version=157, script="V157__guest_tab_transfer_requests.sql", checksum=-1716503771,
                 sha256="6c103548bbab13a28733da95619c372671ec5394fb3b86a8593369e35c0af71b"),
            dict(version=158, script="V158__staff_work_sessions.sql", checksum=308549610,
                 sha256="c15d8914b7708aeec717f2a725ea148ca0cc1c9fa34e9253318d8b8ceae31959")])
        history = [dict(row, success=True) for row in p.history_for(rows)]
        self.assertEqual(p.schema_contracts(158), p.schema_contracts(156) +
                         ("tab-transfer-schema.sql", "staff-sessions-schema.sql"))
        for n in range(155, 159):
            with self.subTest(prefix=n), patch.object(p, "cluster_identity", return_value={"container": "test"}), \
                    patch.object(p, "pg_query") as query:
                contracts = p.schema_contracts(n)
                query.side_effect = [json.dumps(history[:n])] + ["t"] * len(contracts)
                p.database_identity(new, self.path)
                self.assertEqual(query.call_count, 1 + len(contracts))
                if n < 158:
                    query.side_effect = [json.dumps(history[:n])]
                    with self.assertRaisesRegex(p.Refused, "Flyway"):
                        p.database_identity(new)
                else:
                    query.side_effect = [json.dumps(history)] + ["t"] * len(contracts)
                    p.database_identity(new)
                query.side_effect = [json.dumps(history[:n])] + ["t"] * (len(contracts)-1) + ["f"]
                with self.assertRaisesRegex(p.Refused, contracts[-1]):
                    p.database_identity(new, self.path)
                with self.assertRaisesRegex(p.Refused, "Flyway"):
                    p.check_history(json.dumps(history[:n-1] + [history[n-1] | {"checksum": 0}]), range(155, 159))
        self.assertIn("staff_work_sessions", p.recovery_admission_sql(158))
        self.assertIn("guest_tab_transfer_requests WHERE status = 'PENDING'", p.recovery_admission_sql(158))
        self.assertNotIn("staff_work_sessions", p.recovery_admission_sql(156))

    def test_identity_restore_preserves_history_and_does_not_grant_deployment(self):
        rows = p.source_manifest(restore_schema=159)
        self.assertEqual(rows[:-1], p.source_manifest(restore_schema=158))
        self.assertEqual(rows[-1]["script"], "V159__user_identity.sql")
        self.assertEqual(p.schema_contracts(159), p.schema_contracts(158) + ("user-identity-schema.sql",))
        self.assertEqual(p.recovery_admission_sql(159), p.recovery_admission_sql(158))
        self.assertNotIn(159, p.ORDINARY_SCHEMAS)
        with self.assertRaises(p.Refused):
            p.strict_transition(158, 159)

    def test_rejects_green_ci_for_other_branch_without_downloading(self):
        run = {"id": 10, "repository": {"full_name": p.REPO}, "head_repository": {"full_name": p.REPO},
               "event": "push", "head_branch": "other", "head_sha": self.release["revision"],
               "status": "completed", "conclusion": "success", "path": ".github/workflows/ci.yml"}
        with patch.object(p, "github_get", return_value=run), patch("subprocess.run") as download:
            with self.assertRaises(p.Refused):
                p.verify_published(self.release)
            download.assert_not_called()

    def test_release_evidence_binds_live_artifact_to_custody_and_exact_attempt(self):
        run = dict(id=10, repository={"full_name": p.REPO}, head_repository={"full_name": p.REPO},
                   event="push", head_branch="main", head_sha=self.release["revision"], run_attempt=2,
                   status="completed", conclusion="success", path=".github/workflows/ci.yml")
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as z:
            z.writestr("candidate.json", json.dumps(self.release))
        raw = buf.getvalue()
        job = (p.ROOT / ".github/workflows/ci.yml").read_text().split("  publish-ghcr:", 1)[1]
        self.assertLess(job.index("Verify registry image and create candidate"), job.index("Upload immutable candidate"))
        self.assertLess(job.index("Upload immutable candidate"), job.index("Record verified image ${{ steps.build.outputs.digest }}"))
        publisher = {"id": 100, "name": "publish-ghcr", "head_sha": self.release["revision"], "conclusion": "success",
                     "run_id": 10, "run_attempt": 2, "steps": [{"name": "Record verified image sha256:" + "b"*64, "conclusion": "success"}]}
        jobs = [dict(publisher, name=n, id=i+1000, status="completed") for i, n in enumerate(p.REQUIRED_JOBS - {"publish-ghcr"})]
        publisher["status"] = "completed"
        jobs.append(publisher)
        def api(path):
            if "/artifacts?" in path:
                return dict(total_count=1, artifacts=[dict(id=23, name="ghcr-candidate-" + self.release["revision"] + "-2",
                        expired=False, size_in_bytes=len(raw), digest="sha256:" + hashlib.sha256(raw).hexdigest(),
                        workflow_run=dict(id=10, head_sha=self.release["revision"]))])
            if "/jobs?" in path:
                return dict(jobs=jobs, total_count=len(jobs))
            return run
        with patch.object(p, "github_get", side_effect=api), patch("subprocess.run", side_effect=AssertionError("no gh on VPS")):
            receipt = p.verify_published(self.release, archive=raw, expected_attempt=2)
            with self.assertRaises(p.Refused):
                p.verify_published(self.release, archive=raw[:-1], expected_attempt=2)
            with self.assertRaises(p.Refused):
                p.verify_published(self.release, archive=raw, expected_attempt=1)
            self.path.write_text(json.dumps(receipt))
            pin = hashlib.sha256(self.path.read_bytes()).hexdigest()
            self.assertEqual(p.verify_published(self.release, self.path, pin), receipt)
            for changed in (dict(self.release, image=self.release["image"][:-1]+"0"), dict(self.release, ci_run=9)):
                with self.assertRaises(p.Refused):
                    p.verify_published(changed, self.path, pin)
            publisher["steps"][0]["conclusion"] = "skipped"
            with self.assertRaises(p.Refused):
                p.verify_published(self.release, self.path, pin)
            publisher["steps"][0]["conclusion"] = "success"
            run["run_attempt"] += 1
            with self.assertRaises(p.Refused):
                p.verify_published(self.release, self.path, pin)
            run["run_attempt"] -= 1
            self.path.write_text(json.dumps(dict(receipt, attempt=1)))
            with self.assertRaises(p.Refused):
                p.verify_published(self.release, self.path, pin)

    def test_update_rejects_downgrade_and_divergence(self):
        for status, base in (("behind", "a"), ("identical", "a"), ("ahead", "b")):
            record = {"status": status, "merge_base_commit": {"sha": base * 40}}
            with self.subTest(status=status), patch.object(p, "github_get", return_value=record):
                with self.assertRaises(p.Refused):
                    p.verify_forward("a" * 40, "c" * 40)

    def test_running_platform_manifest_must_belong_to_admitted_index(self):
        ref = self.values["POSTGRES_IMAGE"]
        child = "sha256:" + "d" * 64
        image = {"Id": child, "Descriptor": {"digest": child}, "Os": "linux", "Architecture": "amd64"}
        container = {"Config": {"Image": ref}, "Image": ref.split("@")[1],
                     "ImageManifestDescriptor": {"digest": child}}
        self.assertTrue(p.matches_running_image(container, ref, image))
        container["ImageManifestDescriptor"]["digest"] = "sha256:" + "f" * 64
        self.assertFalse(p.matches_running_image(container, ref, image))

    def test_history_rejects_missing_failed_or_changed_migration(self):
        rows = [dict(row, success=True) for row in p.history_for(p.source_manifest(historical=True))]
        p.check_history(json.dumps(rows))
        for wrong in (rows[:-1], rows + [dict(rows[-1], version=144)], rows[:-1] + [dict(rows[-1], success=False)],
                      rows[:-1] + [dict(rows[-1], checksum=0)]):
            with self.assertRaises(p.Refused):
                p.check_history(json.dumps(wrong))

    def test_historical_reads_do_not_admit_later_or_modified_pilot_sql(self):
        directory = Path("backend/app/src/main/resources/db/migration/postgresql")
        fixture = self.folder / directory
        fixture.mkdir(parents=True)
        for row in p.source_manifest(historical=True):
            (fixture / row["script"]).write_bytes((p.ROOT / directory / row["script"]).read_bytes())
        with patch.object(p, "ROOT", self.folder):
            approved = p.source_manifest(historical=True)
            (fixture / "V144__later.sql").write_text("SELECT 1;\n")
            self.assertEqual(p.source_manifest(historical=True), approved)
            with self.assertRaises(p.Refused):
                p.source_manifest()
            with (fixture / approved[-1]["script"]).open("ab") as sql:
                sql.write(b"\n")  # Flyway CRC unchanged, approved bytes differ.
            with self.assertRaises(p.Refused):
                p.source_manifest(historical=True)


if __name__ == "__main__":
    unittest.main()
