"""Offline release policy and interruption tests. External boundaries use synthetic fixtures."""
from datetime import datetime, timedelta, timezone
import io
from pathlib import Path
import json
import os
import subprocess
import shutil
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import production_update as u
from test_production_backup_points import point

p, bp = u.profile, u.points
OLD, NEW = "a" * 40, "b" * 40


class Fixture(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()

    def replace(self, obj, name, *args, **kwargs):
        mocked = patch.object(obj, name, *args, **kwargs)
        self.addCleanup(mocked.stop)
        return mocked.start()


class OrdinaryUpdateTest(Fixture):
    def setUp(self):
        super().setUp()
        operator = self.root / "operator"
        operator.mkdir(mode=0o700)
        self.replace(u, "OPERATOR", operator)
        self.env = self.root / "backup.env"
        self.replace(u, "BACKUP_ENV", self.env)
        self.gate = self.root / "open"
        self.replace(p, "GATE", self.gate)
        self.gate.write_text(OLD)
        self.args = SimpleNamespace(approved_sha=NEW, compatible_from=OLD, run=212, attempt=2, digest="sha256:"+"2"*64)
        self.release = u.flags(self.args)
        self.old = operator / "previous.json"
        self.new = operator / ("plan-" + NEW + ".json")
        self.old_doc = {"services": {"backend": {"image": self.release["image"].replace("2"*64, "1"*64),
                        "environment": {"APP_VERSION": OLD}}, "postgres": {"image": "postgres@sha256:"+"3"*64}},
                        "x-hookah-schema": 143}
        self.old_doc["x-hookah-release-evidence"] = {"candidate": p.release_identity(self.old_doc)}
        p.publish_plan(self.old, json.dumps(self.old_doc).encode())
        new_doc = json.loads(json.dumps(self.old_doc))
        new_doc["services"]["backend"].update(image=self.release["image"], environment={"APP_VERSION": NEW})
        new_doc["x-hookah-release-evidence"] = dict(candidate=self.release, attempt=2)
        new_doc["x-hookah-transition"] = {"from": p.release_identity(self.old_doc), "to": p.release_identity(new_doc)}
        p.publish_plan(self.new, json.dumps(new_doc).encode())
        self.recipient = operator / "recipient.txt"
        self.recipient.write_text("synthetic-public-recipient")
        self.env.write_text(f"# operator settings\nADMITTED_PLAN={self.old}\nBACKUP_TOOL={p.PROFILE}/backup_points.py\n"
                            f"BACKUP_SPOOL={self.root}/scheduled\nQUALIFIED_POINTS={operator}/qualified.sha256\n"
                            f"AGE_RECIPIENT_FILE={self.recipient}\n")
        self.env.chmod(0o600)
        self.initial_env = self.env.read_text()
        self.backend = "OLD running"
        self.timer = True
        self.actions = []
        self.replace(u, "check_open", side_effect=self.check_open)
        self.schedule = self.replace(u, "schedule", side_effect=self.check_schedule)
        self.replace(u, "ask", return_value="eGlw")
        self.staging = self.replace(u, "staging")
        self.publish = self.replace(p, "verify_published")
        self.backup = self.replace(u, "verify_backup")
        self.smoke = self.replace(u, "closed_smoke", side_effect=self.closed)
        self.replace(u.traffic, "check_edge_closed", side_effect=lambda: self.assertFalse(self.gate.exists()))
        self.replace(u.traffic, "state", side_effect=lambda *args: self.backend)
        self.replace(u.media_backup, "backup_target")
        self.native = self.replace(u, "native", side_effect=self.operate)
        self.systemctl = self.replace(subprocess, "run", side_effect=self.system)

    def check_schedule(self, active, **opts):
        if active:
            self.assertTrue(self.timer)

    def system(self, cmd, **opts):
        self.assertEqual([cmd[0], cmd[2]], ["systemctl", u.TIMER])
        self.timer = cmd[1] == "start"

    def check_open(self, plan):
        self.assertEqual(self.gate.read_text(), u.traffic.backend(plan)["environment"]["APP_VERSION"])
        self.assertEqual(self.backend, ("OLD" if plan == self.old else "NEW") + " running")

    def closed(self, plan):
        self.assertFalse(self.gate.exists())
        self.assertFalse(self.timer)
        self.assertEqual(self.backend, ("OLD" if plan == self.old else "NEW") + " running")

    def operate(self, action, plan, previous=None):
        self.actions.append(action)
        ident = "OLD" if plan == self.old else "NEW"
        if action == "close":
            self.gate.unlink(missing_ok=True)
            self.backend = ident + " stopped"
        elif action in ("stage", "resume", "rollback"):
            self.assertFalse(self.gate.exists())
            self.assertFalse(self.timer)
            self.backend = ("OLD" if action == "rollback" else "NEW") + " running"
        elif action == "open":
            self.closed(plan)
            self.gate.write_text(OLD if plan == self.old else NEW)

    def update(self):
        return u.Update(self.args, self.release).run()

    def check_catchup(self, admitted):
        cfg = u.settings()
        spool = cfg["BACKUP_SPOOL"]
        spool.mkdir(exist_ok=True)
        def capture(plan, dest, recipient, metadata_only, *, online):
            self.assertTrue(online)
            self.assertEqual(plan, admitted)
            point(dest.parent, dest.name)
        with patch.object(u.media_backup, "backup", side_effect=capture) as backup:
            for plan in (self.old if admitted == self.new else self.new, admitted):
                bp.create(plan, self.recipient, spool, cfg["QUALIFIED_POINTS"])
            backup.assert_called_once()

    def test_success_and_idempotent_replay(self):
        self.assertEqual(self.update(), "done")
        self.assertEqual(self.update(), "done")
        self.assertEqual(self.actions, ["close", "stage", "inspect", "open"])
        self.assertEqual(self.env.read_text(), self.initial_env.replace(str(self.old), str(self.new)))
        self.assertEqual(self.env.stat().st_mode & 0o777, 0o600)
        self.assertTrue(self.timer)
        self.publish.assert_called_once_with(self.release, archive=b"xip", expected_attempt=2)

    def test_ordinary_v149_uses_the_live_schema_and_resumes_on_the_same_demand_point(self):
        for plan in (self.old, self.new):
            document = json.loads(plan.read_bytes())
            document["x-hookah-schema"] = 149
            document["x-hookah-sql-manifest"] = p.RESTORE_MANIFESTS[149]
            document.setdefault("x-hookah-transition", {"from": p.CUMULATIVE_TARGET, "to": p.release_identity(document)})
            plan.unlink()
            p.admission_pin(plan).unlink()
            p.publish_plan(plan, json.dumps(document).encode())
        self.args.on_demand_point = "full-20261203T191200Z"
        self.args.operator_sha = "c" * 40
        self.assertEqual(u.Update(self.args, self.release).target_schema, 149)
        self.assertEqual(self.update(), "done")
        self.assertEqual(self.update(), "done")
        self.backup.assert_called_once_with(self.old, u.settings() | {"ADMITTED_PLAN": self.old},
                                           on_demand_point=self.args.on_demand_point)
        journal = u.private_json(self.old.parent / "ordinary-update.json")
        self.assertEqual(journal["key"]["on_demand_point"], self.args.on_demand_point)
        self.assertEqual(journal["key"]["operator_sha"], self.args.operator_sha)

    def test_expired_backup_or_wrong_staging_stops_before_close(self):
        for check in (self.staging, self.backup):
            check.side_effect = u.Refused("unverified")
            with self.assertRaisesRegex(u.Refused, "unverified"):
                self.update()
            check.side_effect = None
        self.assertTrue(self.timer)
        self.assertFalse(self.actions)
        self.systemctl.assert_not_called()

    def test_strict_resume_and_existing_plan_require_the_same_branding_approval(self):
        self.args.strict_transition = "149:150"
        self.args.operator_sha = "c"*40
        self.args.enable_venue_branding = True
        operation = u.StrictCutover(self.args, u.flags(self.args))
        self.assertIs(operation.key[p.BRANDING_APPROVAL], True)
        u.atomic(operation.journal, {"key": operation.key, "phase": "closing", "old": str(self.old)})
        self.args.enable_venue_branding = False
        with self.assertRaisesRegex(u.Refused, "another update needs reconciliation"):
            u.StrictCutover(self.args, u.flags(self.args))
        self.args.enable_venue_branding = True
        operation = u.StrictCutover(self.args, u.flags(self.args))
        self.assertEqual(operation.record["phase"], "closing")
        with patch.object(p, "confirm_transition"), self.assertRaisesRegex(u.Refused, "admitted branding approval differs"):
            operation.plans()
        del self.args.strict_transition
        with self.assertRaisesRegex(u.Refused, "only for strict V149 to V150"):
            u.flags(self.args)

    def test_resumed_branding_fence_refreshes_admission_only_while_old_is_open(self):
        self.args.strict_transition = "149:150"
        self.args.operator_sha = "c"*40
        self.args.enable_venue_branding = True
        self.args.accept_jvm = None
        operation = u.StrictCutover(self.args, u.flags(self.args))
        record = {"key": operation.key, "phase": "closing", "old": str(self.old), "writers": ["backend", "pdf"]}
        operation.record = record
        u.atomic(operation.journal, record)
        self.timer = False
        with patch.object(operation, "plans"), patch.object(operation, "old_writers", return_value=record["writers"]), \
                patch.object(operation, "fence", side_effect=KeyboardInterrupt) as fence:
            self.backup.side_effect = u.Refused("expired outside point")
            with self.assertRaisesRegex(u.Refused, "expired outside point"):
                operation.run()
            self.staging.assert_called_once_with(self.release, venue_branding=True)
            fence.assert_not_called()
            self.systemctl.assert_called_once_with(["systemctl", "start", u.TIMER], check=True)
            self.assertTrue(self.timer)
            self.assertFalse(operation.journal.exists())
            self.assertTrue(self.gate.exists())
        u.atomic(operation.journal, record)
        resumed = u.StrictCutover(self.args, u.flags(self.args))
        with patch.object(resumed, "plans"), patch.object(resumed, "fence", side_effect=KeyboardInterrupt) as fence:
            self.gate.unlink()
            with self.assertRaises(KeyboardInterrupt):
                resumed.run()
            fence.assert_called_once()
            self.backup.assert_called_once()

    def test_resumed_v155_requires_fresh_admission_before_fencing_an_open_v151(self):
        self.check_resumed_fence("151:155")

    def test_resumed_v156_requires_fresh_admission_before_fencing_an_open_v155(self):
        self.check_resumed_fence("155:156")

    def test_resumed_v158_requires_fresh_admission_before_fencing_an_open_v155(self):
        self.check_resumed_fence("155:158")

    def test_browser_requires_readmission_before_fencing(self):
        self.check_resumed_fence("158:160")

    def test_unified_account_requires_readmission_before_fencing(self):
        self.check_resumed_fence("160:162")

    def test_duty_resumed_fence(self):
        self.check_resumed_fence("162:163")

    def test_visibility_resumed_fence(self):
        self.check_resumed_fence("163:164")

    def check_resumed_fence(self, transition):
        self.args.strict_transition = transition
        self.args.operator_sha = "c"*40
        self.args.accept_jvm = None
        op = u.StrictCutover(self.args, u.flags(self.args))
        record = {"key": op.key, "phase": "closing", "old": str(self.old), "writers": ["backend", "pdf"]}
        op.record = record
        u.atomic(op.journal, record)
        self.timer = False
        with patch.object(op, "plans"), patch.object(op, "old_writers", return_value=record["writers"]), \
                patch.object(op, "fence", side_effect=KeyboardInterrupt) as fence:
            self.args.accept_jvm = "an-unqualified-jvm"
            with self.assertRaisesRegex(u.Refused, "complete closed technical acceptance"):
                op.run()
            self.backup.assert_not_called()
            self.assertTrue(op.journal.exists())
            self.args.accept_jvm = None
            self.backup.side_effect = u.Refused("expired outside point")
            with self.assertRaisesRegex(u.Refused, "expired outside point"):
                op.run()
            self.staging.assert_called_once_with(self.release, **({"browser": True} if transition in ("158:160", "160:162", "162:163", "163:164") else {}))
            fence.assert_not_called()
            self.assertTrue(self.gate.exists())
            self.assertTrue(self.timer)
            self.assertFalse(op.journal.exists())
            u.atomic(op.journal, record)
            self.gate.unlink()
            with self.assertRaises(KeyboardInterrupt):
                op.run()
            fence.assert_called_once()
            self.backup.assert_called_once()

    def test_v155_opening_rechecks_custodian_hold_without_requiring_another_backup(self):
        self.check_opening_hold("151:155")

    def test_v156_opening_rechecks_custodian_hold_without_requiring_another_backup(self):
        self.check_opening_hold("155:156")

    def test_v158_opening_rechecks_custodian_hold_without_requiring_another_backup(self):
        self.check_opening_hold("155:158")

    def test_browser_requires_opening_clearance(self):
        self.check_opening_hold("158:160")

    def test_unified_account_requires_opening_clearance(self):
        self.check_opening_hold("160:162")

    def test_duty_opening_hold(self):
        self.check_opening_hold("162:163")

    def test_visibility_opening_hold(self):
        self.check_opening_hold("163:164")

    def check_opening_hold(self, transition):
        instance = "reviewed-instance"
        receipts = self.root / "receipts"
        receipts.mkdir(mode=0o700)
        args = SimpleNamespace(strict_transition=transition, accept_jvm=instance)
        request = {"kind": "allow-opening", "instance": instance}
        self.assertIs(u.handle_request(request, {"receipts": str(receipts)}, args, 0, self.release), True)
        for name in ("release-hold", "restore-pending"):
            latch = receipts / name
            latch.touch()
            with self.assertRaisesRegex(u.Refused, "unresolved backup or restore issue"):
                u.handle_request(request, {"receipts": str(receipts)}, args, 0, self.release)
            latch.unlink()
        for child in (bp.ON_DEMAND, "participation"):
            directory = receipts / child
            self.assertFalse(directory.exists())
            directory.mkdir(mode=0o700)
            latch = directory / "restore-pending"
            latch.touch()
            for point in (None, "full-20260114T120001Z"):
                args.on_demand_point = point
                with self.subTest(child=child, point=point), self.assertRaisesRegex(
                        u.Refused, "unresolved backup or restore issue"):
                    u.handle_request(request, {"receipts": str(receipts)}, args, 0, self.release)
            latch.unlink()
        self.assertIs(u.handle_request(request, {"receipts": str(receipts)}, args, 0, self.release), True)
        with self.assertRaisesRegex(u.Refused, "unexpected opening request"):
            u.handle_request(dict(request, instance="other"), {"receipts": str(receipts)}, args, 0, self.release)

    def split_cutover(self, target):
        source = {164: 163, 163: 162, 162: 160, 160: 158}.get(target, 155)
        self.args.strict_transition = f"{source}:{target}"
        prefix = {156: "split-bills", 158: "staff-sessions", 160: "browser-access", 162: "unified-account",
                  163: "personal-duty", 164: "staff-today"}[target]
        self.args.operator_sha = "c"*40
        self.args.accept_jvm = None
        op = u.StrictCutover(self.args, u.flags(self.args))
        self.assertEqual(op.maintenance, f"strict-{source}-{target}")
        self.assertEqual(op.inventory_file, f"{prefix}-inventory.sql")
        self.assertEqual(op.pristine_sql, (p.PROFILE / f"{prefix}-pristine.sql").read_text())
        self.gate.unlink()
        self.timer = False
        self.replace(op, "plans")
        op.record = dict(key=op.key, old=str(self.old), point="full-20261210T010203Z", inventory="before",
                         writers=["legacy-backend", "legacy-pdf"])
        return op

    def test_split_cutover_does_not_replace_writers_without_quiet_database_and_exact_cold_restore(self):
        self.check_cold_restore(156)

    def test_staff_sessions_cold_restore(self):
        self.check_cold_restore(158)

    def test_browser_cold_restore(self):
        self.check_cold_restore(160)

    def test_unified_account_cold_restore(self):
        self.check_cold_restore(162)

    def test_duty_cold_restore(self):
        self.check_cold_restore(163)

    def test_visibility_cold_restore(self):
        self.check_cold_restore(164)

    def check_cold_restore(self, target):
        op = self.split_cutover(target)
        op.phase("cold-backup")
        self.backend = "OLD stopped"
        op.config["AGE_RECIPIENT_FILE"].write_text("test-recipient")
        self.replace(p, "verified_database", return_value="pg")
        output = self.replace(u, "output", return_value=json.dumps([{"Containers": {"pg": {}, "extra": {}}}]))
        query = self.replace(p, "pg_query", return_value="f")
        qualify = self.replace(op, "qualify_point", side_effect=u.Refused("off-site maintenance restore did not match"))
        replace = self.replace(op, "replace", side_effect=AssertionError("unsafe replacement"))
        with self.assertRaisesRegex(u.Refused, "another database network attachment"):
            op.run()
        output.return_value = json.dumps([{"Containers": {"pg": {}}}])
        with self.assertRaisesRegex(u.Refused, "other clients"):
            op.run()
        qualify.assert_not_called()
        query.return_value = "t"
        with self.assertRaisesRegex(u.Refused, "restore did not match"):
            op.run()
        qualify.assert_called_once_with(self.old, "pg", op.point(), {164: 163, 163: 162, 162: 160, 160: 158}.get(target, 155), online=False)
        qualify.side_effect = None
        self.replace(op, "inventory", return_value="changed")
        with self.assertRaisesRegex(u.Refused, "source changed during backup"):
            op.run()
        replace.assert_not_called()
        self.assertEqual(u.private_json(op.journal)["phase"], "cold-backup")

    def test_unified_restore_requires_matching_content_on_both_sides_and_after_interruption(self):
        self.check_restore_inventory(160, 162)

    def test_duty_restore_requires_both_inventory_receipts_on_resume(self):
        self.check_restore_inventory(162, 163)

    def test_visibility_restore_requires_both_inventory_receipts_on_resume(self):
        self.check_restore_inventory(163, 164)

    def check_restore_inventory(self, before, after):
        op = self.split_cutover(after)
        spool = op.config["BACKUP_SPOOL"]
        spool.mkdir(mode=0o700)
        point = spool / "participation" / "full-20261210T010203Z"
        point.mkdir(mode=0o700, parents=True)
        self.replace(bp, "verified", return_value="pin")
        self.replace(p, "pg_query", return_value="123|456|1")
        ask = self.replace(u, "ask")
        for schema, target, field, receipt in ((before, self.old, "inventory", "restore"),
                                                (after, self.new, "target_inventory", "target_restore")):
            digest = ("b" if schema == before else "c") * 64
            op.record[field] = digest
            proof = dict(point=point.name, pin="pin", source="123|456|1", schema=str(schema),
                         postgres="postgres@sha256:" + "3"*64, tools=u.media_backup.recovery_tools(p.ROOT),
                         result="PASS")
            for wrong in (proof, dict(proof, inventory_sha256="a"*64)):
                ask.return_value = wrong
                with self.assertRaisesRegex(p.Refused, "restore did not match"):
                    op.qualify_point(target, "pg", point, schema, online=schema == after)
            ask.return_value = dict(proof, inventory_sha256=digest)
            op.record[receipt] = op.qualify_point(target, "pg", point, schema, online=schema == after)
            op.check_qualified_inventories()
            op.record[receipt]["inventory_sha256"] = "d"*64
            with self.assertRaisesRegex(u.Refused, "inventory or recovery tools changed"):
                op.check_qualified_inventories()
            op.record[receipt]["inventory_sha256"] = digest

    def test_split_closed_acceptance_requires_pristine_target_restore_same_jvm_and_mac_clearance(self):
        self.check_closed_acceptance(156)

    def test_staff_sessions_closed_acceptance(self):
        self.check_closed_acceptance(158)

    def test_browser_closed_acceptance(self):
        self.check_closed_acceptance(160)

    def test_unified_account_closed_acceptance(self):
        self.check_closed_acceptance(162)

    def test_duty_closed_acceptance(self):
        self.check_closed_acceptance(163)

    def test_visibility_closed_acceptance(self):
        self.check_closed_acceptance(164)

    def check_closed_acceptance(self, target):
        op = self.split_cutover(target)
        op.record.update(target_id="target", phase="acceptance")
        self.backend = "NEW running"
        self.replace(p, "verified_database", return_value="pg")
        query = self.replace(p, "pg_query", return_value="f")
        self.replace(u.traffic, "image_assets", return_value={})
        self.replace(u.traffic, "await_readiness", return_value="instance")
        self.replace(op, "inventory", side_effect=lambda cid, schema=None: {None: "before", target: "full"}[schema])
        qualify = self.replace(op, "qualify_point", side_effect=u.Refused("restore mismatch"))
        arm = self.replace(op, "arm_backups", side_effect=KeyboardInterrupt)
        with self.assertRaisesRegex(u.Refused, "migration data changed"):
            op.run()
        qualify.assert_not_called()
        query.return_value = "t"
        with self.assertRaisesRegex(u.Refused, "restore mismatch"):
            op.run()
        qualify.assert_called_once_with(self.new, "pg", op.point("target_point"), target, online=True)
        self.args.accept_jvm = "instance"
        with self.assertRaisesRegex(u.Refused, f"qualify V{target}"):
            op.run()
        self.args.accept_jvm = None
        qualify.side_effect = None
        qualify.return_value = dict(pin="target-pin", result="PASS", tools=u.media_backup.recovery_tools(p.ROOT))
        if target in (162, 163, 164):
            qualify.return_value["inventory_sha256"] = "full"
        self.assertEqual(op.run(), "acceptance")
        self.assertEqual(op.record["target_inventory"], "full")
        self.args.accept_jvm = "other"
        with self.assertRaisesRegex(u.Refused, "another JVM"):
            op.run()
        self.args.accept_jvm = "instance"
        self.replace(bp, "verified", return_value="target-pin")
        with patch.object(u, "ask", return_value=False) as ask:
            with self.assertRaisesRegex(u.Refused, "Mac did not authorize"):
                op.run()
            ask.assert_called_once_with("allow-opening", instance="instance")
            arm.assert_not_called()
            ask.return_value = True
            with self.assertRaises(KeyboardInterrupt):
                op.run()
            arm.assert_called_once()
        self.assertFalse(self.gate.exists())
        self.assertEqual(qualify.call_count, 2)

    def test_browser_reacceptance_after_traffic_preserves_new_accounts_and_requalifies(self):
        self.check_browser_reacceptance(160)

    def test_unified_account_reacceptance_preserves_later_provider_links(self):
        self.check_browser_reacceptance(162)

    def test_duty_browser_reacceptance(self):
        self.check_browser_reacceptance(163)

    def test_visibility_browser_reacceptance(self):
        self.check_browser_reacceptance(164)

    def check_browser_reacceptance(self, target):
        op = self.split_cutover(target)
        op.record.update(target_id="target", phase="opening", accepted_jvm="prior", target_inventory="prior",
                         target_restore={"pin": "prior", "inventory_sha256": "prior",
                                         "tools": u.media_backup.recovery_tools(p.ROOT)}, target_point="prior-point")
        self.backend = "NEW running"
        self.replace(p, "verified_database", return_value="pg")
        query = self.replace(p, "pg_query", side_effect=AssertionError("pristine after activation"))
        self.replace(u.traffic, "image_assets", return_value={})
        self.replace(u.traffic, "await_readiness", return_value="new-instance")
        self.replace(op, "inventory", side_effect=lambda cid, schema: "populated" if schema == target else None)
        proof = dict(pin="fresh", result="PASS", tools=u.media_backup.recovery_tools(p.ROOT),
                     inventory_sha256="populated")
        qualify = self.replace(op, "qualify_point", return_value=proof)
        self.assertEqual(op.run(), "acceptance")
        self.assertEqual(op.record["target_inventory"], "populated")
        self.assertEqual(op.record["restore_jvm"], "new-instance")
        self.assertEqual(op.record["target_restore"], proof)
        qualify.assert_called_once_with(self.new, "pg", op.point("target_point"), target, online=True)
        query.assert_not_called()
        self.assertFalse(self.gate.exists())

    def test_failure_while_closed_restores_predecessor_and_timer(self):
        self.smoke.side_effect = [u.Refused("new failed"), None]
        def catchup(cmd, **kwargs):
            self.system(cmd)
            if cmd[1] == "start":
                self.check_catchup(self.old)
        self.systemctl.side_effect = catchup
        self.assertEqual(self.update(), "rolled-back")
        self.assertEqual(self.actions, ["close", "stage", "inspect", "close", "rollback", "open"])
        self.assertEqual(self.update(), "rolled-back")
        self.assertEqual(self.env.read_text(), self.initial_env)
        self.assertTrue(self.timer)

    def test_resume_after_close_after_replacement_or_after_open(self):
        # Each interruption happens after the external effect, before the journal checkpoint.
        for action in ("close", "stage", "open"):
            with self.subTest(action=action):
                def crash(step, *args):
                    self.operate(step, *args)
                    if step == action:
                        raise KeyboardInterrupt()
                self.native.side_effect = crash
                with self.assertRaises(KeyboardInterrupt):
                    self.update()
                self.native.side_effect = self.operate
                self.assertEqual(self.update(), "done")
                self.assertEqual(self.actions.count("open"), 1)
                self.assertEqual(self.actions.count("stage"), 1)
                self.assertTrue(self.timer)
                self.assertEqual(u.settings()["ADMITTED_PLAN"], self.new)
                (u.OPERATOR / "ordinary-update.json").unlink()
                self.env.write_text(self.initial_env)
                self.gate.write_text(OLD)
                self.backend = "OLD running"
                self.actions.clear()

    def test_closed_ordinary_resume_rolls_back_expired_point_without_activating_candidate(self):
        self.args.on_demand_point = "full-20261203T191200Z"
        def interrupt_before_open(action, *args):
            if action == "open":
                raise KeyboardInterrupt()
            self.operate(action, *args)
        self.native.side_effect = interrupt_before_open
        with self.assertRaises(KeyboardInterrupt):
            self.update()
        self.assertEqual(u.private_json(self.old.parent / "ordinary-update.json")["phase"], "opening")
        self.native.side_effect = self.operate
        self.backup.side_effect = u.Refused("expired on-demand point")
        activation = self.gate.with_name("activate")
        activation.touch()
        with self.assertRaisesRegex(u.Refused, "activation must be reconciled"):
            self.update()
        self.assertEqual(self.backend, "NEW running")
        activation.unlink()
        self.assertEqual(self.update(), "rolled-back")
        self.assertEqual(self.gate.read_text(), OLD)
        self.assertTrue(self.timer)

    def test_interrupted_after_timer_stop_and_stale_backup_restarts_old_schedule(self):
        def stop_then_interrupt(cmd, **kwargs):
            self.system(cmd)
            raise KeyboardInterrupt()
        self.systemctl.side_effect = stop_then_interrupt
        with self.assertRaises(KeyboardInterrupt):
            self.update()
        self.assertFalse(self.timer)
        self.assertEqual(self.gate.read_text(), OLD)
        self.systemctl.side_effect = self.system
        self.backup.side_effect = u.Refused("external disk unavailable")
        with self.assertRaisesRegex(u.Refused, "external disk"):
            self.update()
        self.assertTrue(self.timer)
        self.assertEqual(self.env.read_text(), self.initial_env)
        self.assertFalse(self.actions)
        self.assertFalse((u.OPERATOR / "ordinary-update.json").exists())
        self.backup.side_effect = None
        self.assertEqual(self.update(), "done")

    def test_timer_catchup_uses_switched_plan_before_final_checkpoint(self):
        def catchup(cmd, **kwargs):
            self.system(cmd)
            if cmd[1] == "start":
                self.assertEqual(u.settings()["ADMITTED_PLAN"], self.new)
                self.check_catchup(self.new)
        self.systemctl.side_effect = catchup
        self.assertEqual(self.update(), "done")

    def test_interrupted_backup_switch_or_timer_start_finishes_without_reopening(self):
        for after_start in (False, True):
            with self.subTest(after_start=after_start):
                def system(cmd, **kwargs):
                    if cmd[1] == "start":
                        if after_start:
                            self.system(cmd)
                        raise KeyboardInterrupt()
                    self.system(cmd)
                self.systemctl.side_effect = system
                with self.assertRaises(KeyboardInterrupt):
                    self.update()
                self.assertEqual(u.settings()["ADMITTED_PLAN"], self.new)
                with self.assertRaisesRegex(u.Refused, "another update"):
                    u.Update(self.args, dict(self.release, ci_run=55))
                self.systemctl.side_effect = self.system
                self.assertEqual(self.update(), "done")
                self.assertEqual(self.actions.count("open"), 1)
                self.assertTrue(self.timer)
                (u.OPERATOR / "ordinary-update.json").unlink()
                self.env.write_text(self.initial_env)
                self.gate.write_text(OLD)
                self.backend = "OLD running"
                self.actions.clear()

    def test_unknown_runtime_or_polling_ticket_blocks_automatic_rollback(self):
        def unsafe(plan):
            self.gate.with_name("activate").touch()
            raise u.Refused("unexpected activation")
        self.smoke.side_effect = unsafe
        with self.assertRaisesRegex(u.Refused, "polling possible"):
            self.update()
        self.assertNotIn("rollback", self.actions)
        self.gate.with_name("activate").unlink()
        self.backend = "UNKNOWN"
        with self.assertRaisesRegex(u.Refused, "unknown deployment"):
            self.update()
        self.assertNotIn("open", self.actions)

    def test_drifted_plan_pin_and_third_backup_target_fail_closed(self):
        self.env.write_text(self.initial_env.replace(str(self.old), str(u.OPERATOR / "unrelated")))
        with self.assertRaisesRegex(u.Refused, "independently"):
            u.switch_backup(self.old, self.new)
        self.env.write_text(self.initial_env)
        self.new.write_bytes(self.new.read_bytes() + b" ")
        with self.assertRaisesRegex(u.Refused, "receipt"):
            self.update()
        self.assertFalse(self.actions)


class ReleaseBackupTest(Fixture):
    def setUp(self):
        super().setUp()
        self.disk, self.state = self.root / "disk", self.root / "receipts"
        for d in (self.disk, self.state):
            d.mkdir(mode=0o700)
        self.now = datetime.now(timezone.utc).replace(microsecond=0)
        self.old = self.add_point(self.now - timedelta(days=7, hours=1))
        self.fresh = self.add_point(self.now - timedelta(hours=8))
        self.proof = self.state / "release-restore.json"
        self.tested = dict(bp.external_point(self.disk, self.state, self.old), result="PASS", tools="tools",
                           completed=(self.now-timedelta(days=7)).timestamp())
        u.atomic(self.proof, self.tested)

    def add_point(self, at):
        name = at.strftime(bp.STAMP)
        dest = point(self.disk, name)
        bp.record(self.state, name, bp.verified(dest))
        return name

    def check(self):
        return bp.release_backup(self.disk, self.state, self.now.timestamp(), "tools")

    def test_distinct_points_inclusive_8h_7d_and_expiry(self):
        self.assertEqual(self.check(), {"fresh": bp.external_point(self.disk, self.state, self.fresh), "tested": self.old})
        self.now += timedelta(seconds=1)
        with self.assertRaisesRegex(u.Refused, "eight-hour"):
            self.check()
        self.add_point(self.now)
        with self.assertRaisesRegex(u.Refused, "rehearsal required"):
            self.check()

    def test_failed_future_incompatible_and_unresolved_rehearsals(self):
        for change in (dict(result="FAIL"), dict(tools="previous implementation"), dict(pin="0"*64),
                       dict(completed=self.now.timestamp()+1), dict(schema="142"), dict(source="other")):
            with self.subTest(change=change):
                u.atomic(self.proof, dict(self.tested, **change))
                with self.assertRaises(u.Refused):
                    self.check()
        u.atomic(self.proof, self.tested)
        for name in ("release-hold", "restore-pending"):
            (self.state / name).touch()
            with self.assertRaisesRegex(u.Refused, "unresolved"):
                self.check()
            (self.state / name).unlink()
        (self.disk / self.fresh / "media.tar.age").write_bytes(b"corrupt")
        with self.assertRaisesRegex(u.Refused, "integrity mismatch"):
            self.check()

    def test_periodic_failure_stays_pending_and_retries_only_after_real_success(self):
        self.fresh = self.add_point(self.now)
        runner = self.root / "runner"
        runner.touch(mode=0o700)
        self.replace(u.media_backup, "recovery_tools", return_value="tools")
        expected = dict(bp.external_point(self.disk, self.state, self.fresh), tools="tools", result="PASS")
        run = self.replace(subprocess, "run", side_effect=[subprocess.CalledProcessError(1, "test"),
                           SimpleNamespace(stdout=b"{}"), SimpleNamespace(stdout=json.dumps(expected).encode())])
        for error in (subprocess.CalledProcessError, u.Refused):
            with self.assertRaises(error):
                bp.rehearse_if_due(self.disk, self.state, runner)
            self.assertTrue((self.state / "restore-pending").exists())
            with self.assertRaisesRegex(u.Refused, "unresolved"):
                self.check()
        bp.rehearse_if_due(self.disk, self.state, runner)
        bp.rehearse_if_due(self.disk, self.state, runner)
        self.assertEqual(run.call_count, 3)
        self.assertFalse((self.state / "restore-pending").exists())
        self.assertEqual(json.loads(self.proof.read_bytes())["point"], self.fresh)
        (self.state / "release-hold").touch()
        run.side_effect = None
        run.return_value = SimpleNamespace(stdout=json.dumps(expected).encode())
        bp.rehearse_if_due(self.disk, self.state, runner, force=True)
        with self.assertRaisesRegex(u.Refused, "unresolved"):
            self.check()

    def test_current_producer_and_matching_live_cluster_required(self):
        spool = self.root / "spool"
        shutil.copytree(self.disk, spool)
        point(spool, self.now.strftime(bp.STAMP))  # Encrypted locally, still in transit to the external disk.
        cfg = {"BACKUP_SPOOL": spool, "AGE_RECIPIENT_FILE": self.state / "recipient",
               "QUALIFIED_POINTS": self.state / "qualified", "BACKUP_TOOL": p.PROFILE / "backup_points.py"}
        cfg["AGE_RECIPIENT_FILE"].write_text("custodian")
        producer = bp.producer(cfg["AGE_RECIPIENT_FILE"])
        self.tested.update(tools=producer["tools"])
        u.atomic(self.proof, self.tested)
        plan = self.state / "plan"
        plan.write_text(json.dumps({"services":{"postgres":{"image":self.tested["postgres"]}}, "x-hookah-schema":143}))
        self.replace(bp, "status")
        self.replace(p, "verified_database", return_value="synthetic-db")
        self.replace(u.time, "time", return_value=self.now.timestamp())
        query = self.replace(p, "pg_query", return_value=self.tested["source"])
        self.replace(u, "ask", side_effect=lambda _, tools: bp.release_backup(self.disk, self.state, self.now.timestamp(), tools))
        marker = self.state / "scheduled-producer.json"
        u.atomic(marker, dict(version=producer, first=self.old))
        u.verify_backup(plan, cfg)
        query.return_value = "another-cluster"
        with self.assertRaisesRegex(u.Refused, "current production"):
            u.verify_backup(plan, cfg)
        u.atomic(marker, dict(version=producer, first=self.fresh))
        with self.assertRaisesRegex(u.Refused, "current backup producer"):
            u.verify_backup(plan, cfg)
        cfg["AGE_RECIPIENT_FILE"].write_text("new-public-recipient")
        with self.assertRaisesRegex(u.Refused, "enrolled backup implementation"):
            u.verify_backup(plan, cfg)

    def test_on_demand_admission_requires_exact_current_producer_pin_and_pass(self):
        spool = self.root / "spool"
        demand = spool / bp.ON_DEMAND
        demand.mkdir(parents=True)
        name = self.now.strftime(bp.STAMP)
        captured = point(demand, name)
        recipient = self.state / "recipient"
        recipient.write_text("custodian")
        config = {"BACKUP_SPOOL": spool, "AGE_RECIPIENT_FILE": recipient,
                  "QUALIFIED_POINTS": self.state / "qualified", "BACKUP_TOOL": p.PROFILE / "backup_points.py"}
        fresh = dict(point=name, pin=bp.verified(captured), postgres=self.tested["postgres"], source=self.tested["source"],
                     schema="143")
        marker = self.state / "on-demand-producer.json"
        u.atomic(marker, dict(version=bp.producer(recipient), point=name, pin=fresh["pin"]))
        plan = self.state / "plan"
        plan.write_text(json.dumps({"services": {"postgres": {"image": fresh["postgres"]}}, "x-hookah-schema": 143}))
        due = point(spool, (self.now - timedelta(hours=6)).strftime(bp.STAMP))
        scheduled = {"point": due.name, "pin": bp.verified(due)}
        monitor = self.replace(bp, "status", return_value=[due.name])
        self.replace(p, "verified_database", return_value="synthetic-db")
        self.replace(p, "pg_query", return_value=fresh["source"])
        self.replace(u.time, "time", return_value=self.now.timestamp())
        answer = self.replace(u, "ask", return_value={"fresh": fresh, "tested": name})
        u.verify_backup(plan, config, on_demand_point=name)
        monitor.assert_called_once()
        answer.assert_called_once_with("backup", tools=bp.producer(recipient)["tools"], point=name, scheduled=scheduled)
        monitor.return_value = [due.name, name]
        with self.assertRaisesRegex(u.Refused, "one complete point"):
            u.verify_backup(plan, config, on_demand_point=name)
        monitor.return_value = [due.name]
        answer.return_value["tested"] = self.old
        with self.assertRaisesRegex(u.Refused, "own restore PASS"):
            u.verify_backup(plan, config, on_demand_point=name)
        with self.assertRaisesRegex(u.Refused, "enrolled on-demand producer"):
            u.verify_backup(plan, config, on_demand_point=self.old)
        answer.return_value["tested"] = name
        monitor.side_effect = u.Refused("missing scheduled UTC slots")
        with self.assertRaisesRegex(u.Refused, "missing scheduled"):
            u.verify_backup(plan, config, on_demand_point=name)

    def test_persistent_timer_after_reboot_defers_without_relabeling_old_point(self):
        u.atomic(self.state / "ordinary-update.json", {"phase":"staging"})
        with patch.object(u.media_backup, "backup") as backup:
            bp.create(self.state / "plan", self.state / "recipient", self.disk, self.state / "qualified")
            backup.assert_not_called()
        self.assertFalse((self.state / "scheduled-producer.json").exists())


class BoundariesTest(Fixture):
    def test_scheduled_admission_still_requires_a_successful_launch_agent(self):
        state = self.root / "receipts"
        spool = self.root / "Hookah-Production-Scheduled"
        state.mkdir(mode=0o700)
        spool.mkdir(mode=0o700)
        with patch.object(bp, "VOLUME", self.root), patch.object(bp, "external_disk"), \
                patch.object(bp, "release_backup") as backup, patch.object(u, "output") as launch:
            launch.return_value = "last exit code = 1"
            with self.assertRaisesRegex(u.Refused, "transfer is unverified"):
                u.mac_backup({"receipts": str(state), "toshiba_uuid": "fixture"}, "tools")
            backup.assert_not_called()

    def test_scheduled_admission_refuses_unfinished_restore_in_any_receipt_scope(self):
        state = self.root / "receipts"
        spool = self.root / "Hookah-Production-Scheduled"
        state.mkdir(mode=0o700)
        spool.mkdir(mode=0o700)
        config = {"receipts": str(state), "toshiba_uuid": "fixture"}
        now = datetime.now(timezone.utc)
        name = (now - timedelta(hours=1)).strftime(bp.STAMP)
        bp.record(state, name, bp.verified(point(spool, name)))
        evidence = bp.external_point(spool, state, name)
        u.atomic(state / "release-restore.json", dict(evidence, result="PASS", tools="tools", completed=now.timestamp()))
        device = self.root / "device"
        stat = os.stat
        device_info = SimpleNamespace(st_rdev=spool.stat().st_dev)

        def disk_stat(path, *args, **kwargs):
            return device_info if path == device else stat(path, *args, **kwargs)

        with patch.object(bp, "VOLUME", self.root), \
                patch.object(bp, "external_disk", return_value={"DeviceNode": device}), \
                patch.object(u.os, "stat", side_effect=disk_stat), patch.object(u, "output", return_value="last exit code = 0"):
            self.assertEqual(u.mac_backup(config, "tools"), {"fresh": evidence, "tested": name})
            for child in (bp.ON_DEMAND, "participation"):
                directory = state / child
                directory.mkdir(mode=0o700)
                latch = directory / "restore-pending"
                latch.touch()
                with self.subTest(child=child), self.assertRaisesRegex(u.Refused, "unresolved"):
                    u.mac_backup(config, "tools")
                latch.unlink()
            self.assertEqual(u.mac_backup(config, "tools"), {"fresh": evidence, "tested": name})

    def test_on_demand_admission_uses_its_own_receipt_and_restore_instead_of_agent_exit(self):
        state = self.root / "receipts"
        receipts = state / bp.ON_DEMAND
        spool = self.root / "Hookah-Production-On-Demand"
        planned = self.root / "Hookah-Production-Scheduled"
        for directory in (state, receipts, spool, planned):
            directory.mkdir(mode=0o700)
        now = datetime.now(timezone.utc)
        planned_name = (now - timedelta(hours=6)).strftime(bp.STAMP)
        planned_point = point(planned, planned_name)
        scheduled = {"point": planned_name, "pin": bp.verified(planned_point)}
        bp.record(state, planned_name, scheduled["pin"])
        name = (now - timedelta(hours=1)).strftime(bp.STAMP)
        archive = point(spool, name)
        bp.record(receipts, name, bp.verified(archive))
        evidence = bp.external_point(spool, receipts, name)
        proof = receipts / "release-restore.json"
        result = dict(evidence, result="PASS", tools="tools", completed=now.timestamp())
        u.atomic(proof, result)
        device = self.root / "device"
        st = os.stat

        def disk_stat(path, *args, **kwargs):
            if path in (device, str(device)):
                return SimpleNamespace(st_rdev=st(spool).st_dev)
            return st(path, *args, **kwargs)

        config = {"receipts": str(state), "toshiba_uuid": "fixture"}
        with patch.object(bp, "VOLUME", self.root), \
                patch.object(bp, "external_disk", return_value={"DeviceNode": str(device)}), \
                patch.object(u.os, "stat", side_effect=disk_stat), \
                patch.object(u, "output", return_value="last exit code = 1") as launch:
            def check():
                return u.mac_backup(config, "tools", name=name, scheduled=scheduled)

            self.assertEqual(check(), {"fresh": evidence, "tested": name})
            launch.assert_not_called()
            receipt = state / (planned_name + ".sha256")
            receipt.unlink()
            with self.assertRaises(FileNotFoundError):
                check()
            bp.record(state, planned_name, scheduled["pin"])
            with self.assertRaisesRegex(u.Refused, "scheduled external point differs"):
                u.mac_backup(config, "tools", name=name, scheduled=dict(scheduled, pin="0" * 64))

            old, pin_a, pin_b = [point(planned, (now - timedelta(days=days)).strftime(bp.STAMP)) for days in (10, 9, 8)]
            qualified = state / "qualified.sha256"
            qualified.write_text("".join(bp.verified(p) + "  " + p.name + "\n" for p in (pin_a, pin_b)))
            qualified.chmod(0o600)
            with self.assertRaisesRegex(u.Refused, "scheduled external rotation is overdue"):
                check()
            self.assertTrue(old.exists())
            bp.expire(planned, qualified, now)
            self.assertFalse(old.exists())
            near = point(planned, (now - timedelta(days=7, minutes=10)).strftime(bp.STAMP))
            point(planned, (now - timedelta(hours=3)).strftime(bp.STAMP))
            self.assertEqual(check(), {"fresh": evidence, "tested": name})
            self.assertTrue(near.exists())
            for directory in (state, receipts):
                for marker in ("restore-pending", "release-hold"):
                    with self.subTest(directory=directory.name, marker=marker):
                        blocked = directory / marker
                        blocked.touch()
                        with self.assertRaisesRegex(u.Refused, "unresolved"):
                            check()
                        blocked.unlink()
            u.atomic(proof, dict(result, tools="old-tools"))
            with self.assertRaisesRegex(u.Refused, "compatible isolated rehearsal"):
                check()
            u.atomic(proof, result)
            (archive / "media.tar.age").write_bytes(b"corrupt")
            with self.assertRaisesRegex(u.Refused, "integrity mismatch"):
                check()

    def test_legacy_v149_plan_can_transition_forward_on_v149_but_not_to_unknown_sql(self):
        def plan(release, version):
            return {"x-hookah-schema": version, "services": {"backend": {
                "image": release["image"], "environment": {"APP_VERSION": release["revision"]}}}}

        old = self.root / "v149"
        legacy = plan(p.CUMULATIVE_TARGET, 149)
        legacy["x-hookah-transition"] = {"from": p.CUMULATIVE_SOURCE, "to": p.CUMULATIVE_TARGET}
        old.write_text(json.dumps(legacy))
        target = {"revision": NEW, "image": "ghcr.io/koteev-m/hookah_bot/backend@sha256:" + "2" * 64}
        new = plan(target, 149)
        new["x-hookah-transition"] = {"from": p.CUMULATIVE_TARGET, "to": target}
        new["x-hookah-sql-manifest"] = p.RESTORE_MANIFESTS[149]
        p.confirm_transition(old, json.dumps(new).encode())
        new["x-hookah-sql-manifest"] = "0" * 64
        with self.assertRaisesRegex(u.Refused, "unapproved plan schema"):
            p.confirm_transition(old, json.dumps(new).encode())
        new["x-hookah-schema"] = 150
        with self.assertRaisesRegex(u.Refused, "unapproved plan schema"):
            p.confirm_transition(old, json.dumps(new).encode(), offline=True)
        new["x-hookah-sql-manifest"] = p.RESTORE_MANIFESTS[150]
        with self.assertRaisesRegex(u.Refused, "offline"):
            p.confirm_transition(old, json.dumps(new).encode())
        p.confirm_transition(old, json.dumps(new).encode(), offline=True)
        old.write_text(json.dumps(new))
        subsequent = {"revision": "4" * 40, "image": "ghcr.io/koteev-m/hookah_bot/backend@sha256:" + "4" * 64}
        later = plan(subsequent, 150)
        later.update({"x-hookah-transition": {"from": target, "to": subsequent},
                      "x-hookah-sql-manifest": p.RESTORE_MANIFESTS[150]})
        p.confirm_transition(old, json.dumps(later).encode())
        with self.assertRaisesRegex(u.Refused, "no reviewed strict migration contract"):
            p.confirm_transition(old, json.dumps(later).encode(), offline=True)

    def test_omitted_systemctl_arrays_require_typed_empty_dbus_replies(self):
        hooks = ("ExecCondition", "ExecStartPre", "ExecStartPost", "ExecStop", "ExecStopPost")
        for unit, interface, names, empty in ((u.SERVICE, "Service", hooks, "a(sasbttttuii) 0"),
                                               (u.TIMER, "Timer", ("TimersMonotonic",), "a(stt) 0")):
            with self.subTest(unit=unit):
                path = "/org/freedesktop/systemd1/unit/hookah_2dproduction_2dbackup_2e" + interface.lower()
                expected = ("busctl", "--system", "get-property", "org.freedesktop.systemd1", path,
                            "org.freedesktop.systemd1." + interface, *names)
                with patch.object(u, "output", side_effect=["", "\n".join([empty] * len(names))]) as read:
                    shown = u.unit_properties(unit, *names)
                    u.require_empty_unit_arrays(unit, shown, names)
                    self.assertEqual(read.call_args.args, expected)
                prefix = [empty] * (len(names) - 1)
                for tail in ([], [empty, empty], ["as 0"], [empty[:-1] + "1 unexpected"]):
                    bad = "\n".join(prefix + tail)
                    with self.subTest(reply=bad), patch.object(u, "output", return_value=bad), self.assertRaises(u.Refused):
                        u.require_empty_unit_arrays(unit, {}, names)
                with patch.object(u, "output", side_effect=subprocess.CalledProcessError(1, "busctl")), \
                     self.assertRaises(subprocess.CalledProcessError):
                    u.require_empty_unit_arrays(unit, {}, names)

    def test_partially_shown_hooks_preserve_systemctl_evidence(self):
        names = ("ExecStartPre", "ExecStopPost")
        with patch.object(u, "output", return_value="a(sasbttttuii) 0") as bus:
            u.require_empty_unit_arrays(u.SERVICE, {"ExecStartPre": ""}, names)
            self.assertEqual(bus.call_args.args[6:], ("ExecStopPost",))
            bus.reset_mock()
            with self.assertRaises(u.Refused):
                u.require_empty_unit_arrays(u.SERVICE, {"ExecStartPre": "/unexpected"}, names)
            u.require_empty_unit_arrays(u.SERVICE, dict.fromkeys(names, ""), names)
            bus.assert_not_called()

    def test_need_daemon_reload_compares_effective_schedule_before_continuing(self):
        cmd = "/usr/bin/python3 -B ${BACKUP_TOOL} create ${ADMITTED_PLAN} ${AGE_RECIPIENT_FILE} ${BACKUP_SPOOL} ${QUALIFIED_POINTS}"
        service = dict(Environment="DOCKER_HOST=unix:///var/run/docker.sock", EnvironmentFiles=str(u.BACKUP_ENV)+" (ignore_errors=no)",
                       ExecStart="{ path=/usr/bin/python3 ; argv[]="+cmd+" ; }", Type="oneshot", ActiveState="inactive",
                       Result="success", User="", ExecStartPre="", ExecStartPost="", ExecCondition="", ExecStop="", ExecStopPost="")
        timer = dict(UnitFileState="enabled", Unit=u.SERVICE, TimersMonotonic="", Persistent="yes",
                     TimersCalendar="{ OnCalendar=*-*-* 00,06,12,18:00:00 UTC ; }", ActiveState="active",
                     NextElapseUSecRealtime="tomorrow")
        def properties(unit, *keys):
            values = dict(FragmentPath="/etc/systemd/system/"+unit, DropInPaths="", NeedDaemonReload="yes")
            values.update(timer if unit == u.TIMER else service)
            return {k:values[k] for k in keys if k in values}
        self.replace(u, "unit_properties", side_effect=properties)
        self.replace(Path, "read_bytes", return_value=b"same unit")
        u.schedule(True)
        with self.assertRaisesRegex(u.Refused, "timer did not stop"):
            u.schedule(False, expect_stopped=True)
        timer["ActiveState"] = "inactive"
        u.schedule(False, expect_stopped=True)
        timer["ActiveState"] = "active"
        for values, key, value in ((service, "ExecStartPre", "other"), (timer, "TimersMonotonic", "other"),
                                   (timer, "TimersCalendar", "changed"), (service, "ActiveState", "activating"),
                                   (service, "Result", "exit-code"), (timer, "NextElapseUSecRealtime", "n/a")):
            original = values[key]
            values[key] = value
            with self.assertRaises(u.Refused):
                u.schedule(True)
            values[key] = original
        for k in ("ExecCondition", "ExecStartPre", "ExecStartPost", "ExecStop", "ExecStopPost"):
            del service[k]
        del timer["TimersMonotonic"]
        with patch.object(u, "output", side_effect=["\n".join(["a(sasbttttuii) 0"] * 5), "a(stt) 0"]):
            u.schedule(True)

    def test_local_child_refuses_foreign_cwd_and_unreviewed_paths(self):
        with patch.object(Path, "cwd", return_value=self.root), self.assertRaisesRegex(u.Refused, "STOP_PROJECT_CONTEXT"):
            u.project_identity("HT-LOCAL-FIXTURE")
        with patch.object(subprocess, "run") as ancestor, patch.object(subprocess, "check_output") as changes:
            changes.return_value = b"miniapp/src/screen.ts\0"
            u.compatible_diff(OLD, NEW)
            self.assertEqual(ancestor.call_args.kwargs["cwd"], u.ROOT)
            self.assertEqual(changes.call_args.kwargs["cwd"], u.ROOT)
            changes.return_value += b"backend/app/src/main/resources/db/migration/postgresql/V144__next.sql\0"
            with self.assertRaisesRegex(u.Refused, "strict"):
                u.compatible_diff(OLD, NEW)

    def test_ordinary_diff_accepts_only_tooling_already_enrolled(self):
        operator = "c" * 40
        with patch.object(subprocess, "run") as runner, patch.object(subprocess, "check_output") as changes:
            changes.return_value = b"scripts/production_update.py\0miniapp/src/screen.ts\0"
            runner.return_value.returncode = 0
            u.compatible_diff(OLD, NEW, operator)
            self.assertEqual(runner.call_args.args[0][-5:],
                             ["--quiet", operator, NEW, "--", ":(literal)scripts/production_update.py"])
            runner.return_value.returncode = 1
            with self.assertRaisesRegex(u.Refused, "differs from the enrolled operator"):
                u.compatible_diff(OLD, NEW, operator)
            changes.return_value = b"scripts/dev/private.py\0"
            with self.assertRaisesRegex(u.Refused, "strict procedure required"):
                u.compatible_diff(OLD, NEW, operator)

    def test_strict_candidate_can_precede_its_controller_but_packaging_stays_exact(self):
        operator = "c"*40
        with patch.object(subprocess, "run") as runner, patch.object(subprocess, "check_output") as changes:
            changes.return_value = b"scripts/production_update.py\0settings.gradle.kts\0"
            runner.return_value.returncode = 0
            u.compatible_diff(OLD, NEW, operator, migrating=True)
            self.assertEqual(runner.call_args_list[1].args[0][-3:], ["--is-ancestor", NEW, operator])
            self.assertEqual(runner.call_args.args[0][-1:], [":(literal)settings.gradle.kts"])
            self.assertNotIn(":(literal)scripts/production_update.py", runner.call_args.args[0])
            runner.return_value.returncode = 1
            with self.assertRaisesRegex(u.Refused, "differs from the enrolled operator"):
                u.compatible_diff(OLD, NEW, operator, migrating=True)
            self.assertIn(":(literal)scripts/production_update.py", runner.call_args.args[0])

    def test_browser_release_pins_every_build_input_and_only_this_transition(self):
        operator = "c"*40
        with patch.object(subprocess, "run") as runner, patch.object(subprocess, "check_output") as changes:
            runner.return_value.returncode = 0
            changes.return_value = b"miniapp/web.html\0scripts/simple_staging.py\0backend/app/build.gradle.kts\0"
            u.compatible_diff(OLD, NEW, operator, migrating=True, strict_pair=(158, 160))
            expected = {"backend/app/src/main/resources/application.conf", "miniapp/package.json",
                        "miniapp/package-lock.json", "miniapp/vite.config.ts", "miniapp/web.html",
                        "backend/app/build.gradle.kts"}
            argv = runner.call_args.args[0]
            self.assertEqual(set(argv[argv.index("--")+1:]), {":(literal)" + path for path in expected})
            runner.return_value.returncode = 1
            with self.assertRaisesRegex(u.Refused, "differs from the enrolled"):
                u.compatible_diff(OLD, NEW, operator, migrating=True, strict_pair=(158, 160))
            for pair in (None, (155, 158), (158, 159)):
                with self.assertRaisesRegex(u.Refused, "outside ordinary"):
                    u.compatible_diff(OLD, NEW, operator, migrating=bool(pair), strict_pair=pair)
            changes.return_value = b"miniapp/index.html\0"
            with self.assertRaisesRegex(u.Refused, "outside ordinary"):
                u.compatible_diff(OLD, NEW, operator, migrating=True, strict_pair=(158, 160))

    def test_unified_release_also_pins_browser_inputs(self):
        with patch.object(subprocess, "run") as runner, patch.object(subprocess, "check_output") as changes:
            runner.return_value.returncode = 0
            changes.return_value = b"miniapp/table.html\0scripts/production_profile.py\0"
            for pair in (None, (158, 160), (160, 161), (161, 162)):
                with self.assertRaisesRegex(u.Refused, "outside ordinary"):
                    u.compatible_diff(OLD, NEW, NEW, migrating=bool(pair), strict_pair=pair)
            for changed in (changes.return_value, b"backend/app/src/main/resources/application.conf\0"):
                changes.return_value = changed
                u.compatible_diff(OLD, NEW, NEW, migrating=True, strict_pair=(160, 162))
                argv = runner.call_args.args[0]
                expected = u.BROWSER_INPUTS | {"miniapp/table.html"}
                self.assertEqual(set(argv[argv.index("--")+1:]), {":(literal)" + path for path in expected})
            runner.return_value.returncode = 1
            with self.assertRaisesRegex(u.Refused, "differs from the enrolled"):
                u.compatible_diff(OLD, NEW, NEW, migrating=True, strict_pair=(160, 162))

    def test_duty_release_pins_inputs_and_requires_reviewed_operator(self):
        with patch.object(subprocess, "run") as runner, patch.object(subprocess, "check_output") as changes:
            changes.return_value = b"miniapp/table.html\0deploy/production/personal-duty-schema.sql\0"
            runner.return_value.returncode = 0
            with self.assertRaisesRegex(u.Refused, "reviewed operator"):
                u.compatible_diff(OLD, NEW, migrating=True, strict_pair=(162, 163))
            u.compatible_diff(OLD, NEW, NEW, migrating=True, strict_pair=(162, 163))
            args = runner.call_args.args[0]
            expected = u.BROWSER_INPUTS | {"miniapp/table.html", "deploy/production/personal-duty-schema.sql"}
            self.assertEqual(set(args[args.index("--")+1:]), {":(literal)" + path for path in expected})

    def test_visibility_release_pins_inputs_and_requires_reviewed_operator(self):
        with patch.object(subprocess, "run") as runner, patch.object(subprocess, "check_output") as changes:
            changes.return_value = b"miniapp/table.html\0deploy/production/staff-today-schema.sql\0"
            runner.return_value.returncode = 0
            with self.assertRaisesRegex(u.Refused, "reviewed operator"):
                u.compatible_diff(OLD, NEW, migrating=True, strict_pair=(163, 164))
            u.compatible_diff(OLD, NEW, NEW, migrating=True, strict_pair=(163, 164))
            args = runner.call_args.args[0]
            expected = u.BROWSER_INPUTS | {"miniapp/table.html", "deploy/production/staff-today-schema.sql"}
            self.assertEqual(set(args[args.index("--")+1:]), {":(literal)" + path for path in expected})

    def test_browser_requires_a_different_staging_key_on_the_same_image(self):
        release = {"image": "fixture", "revision": NEW}
        key = u.base64.urlsafe_b64encode(bytes(range(32))).decode().rstrip("=")
        runtime = {"WEB_AUTH_ORIGIN": p.PRODUCTION_WEB_ORIGIN, "WEB_AUTH_SECRET": key}
        origin = u.STAGING_WEB_ORIGIN
        env = ["CORS_ALLOWED_HOSTS=" + origin, "WEB_AUTH_ORIGIN=" + origin]
        version = json.dumps({"env": "staging", "version": release["revision"]})
        other = u.base64.urlsafe_b64encode(bytes(reversed(range(32)))).decode().rstrip("=")
        with patch.object(u, "private_json", return_value={"status": "SUCCESS", "target": release}), \
                patch.object(p, "runtime", return_value=runtime), patch.object(u, "output") as read:
            for extras in ([], ["WEB_AUTH_SECRET=" + key], ["WEB_AUTH_SECRET=" + other]*2):
                read.side_effect = ["id", release["image"], version, json.dumps(env + extras)]
                with self.assertRaises(u.Refused):
                    u.staging(release, browser=True)
            read.side_effect = ["id", release["image"], version, json.dumps(env + ["WEB_AUTH_SECRET=" + other])]
            u.staging(release, browser=True)
            runtime["WEB_SMS_RU_API_ID"] = "shared"
            for account in ("shared", "separate"):
                read.side_effect = ["id", release["image"], version,
                                    json.dumps(env + ["WEB_AUTH_SECRET=" + other, "WEB_SMS_RU_API_ID=" + account])]
                if account == "shared":
                    with self.assertRaisesRegex(p.Refused, "independent HT70"):
                        u.staging(release, browser=True)
                else:
                    u.staging(release, browser=True)

    def test_only_split_cutover_may_use_descendant_media_registry_without_other_tool_drift(self):
        payload = ["deploy/production/media_backup.py", "scripts/test_production_media_backup.py",
                   "deploy/production/backup_points.py", "settings.gradle.kts"]
        with patch.object(subprocess, "run") as runner, patch.object(subprocess, "check_output") as paths:
            paths.return_value = ("\0".join(payload) + "\0").encode()
            for pair, descendant in (((155, 156), True), ((151, 155), True), ((155, 156), False),
                                     ((155, 158), True), ((155, 158), False)):
                with self.subTest(pair=pair, descendant=descendant):
                    runner.return_value.returncode = 0 if descendant else 1
                    if descendant:
                        u.compatible_diff(OLD, NEW, "c"*40, migrating=True, strict_pair=pair)
                    else:
                        with self.assertRaisesRegex(u.Refused, "differs from the enrolled"):
                            u.compatible_diff(OLD, NEW, "c"*40, migrating=True, strict_pair=pair)
                    checked = payload[2:] if pair in ((155, 156), (155, 158)) and descendant else payload
                    args = runner.call_args.args[0]
                    self.assertEqual(args[args.index("--")+1:], [":(literal)" + path for path in checked])

    def test_only_v155_strict_accepts_reviewed_build_and_ci_inputs_without_byte_drift(self):
        payload = "\0".join(sorted(u.V155_RELEASE_PATHS)).encode() + b"\0"
        operator = "c"*40
        with patch.object(subprocess, "run") as runner, patch.object(subprocess, "check_output") as changes:
            changes.return_value = payload
            runner.return_value.returncode = 0
            u.compatible_diff(OLD, NEW, operator, migrating=True, strict_pair=(151, 155))
            self.assertEqual(runner.call_args.args[0][-3:],
                             [":(literal)" + path for path in sorted(u.V155_RELEASE_PATHS)])
            for kwargs in ({}, {"migrating": True, "strict_pair": (150, 151)}):
                with self.assertRaisesRegex(u.Refused, "changes outside"):
                    u.compatible_diff(OLD, NEW, operator, **kwargs)
            runner.return_value.returncode = 1
            with self.assertRaisesRegex(u.Refused, "differs from the enrolled operator"):
                u.compatible_diff(OLD, NEW, operator, migrating=True, strict_pair=(151, 155))

    def test_split_cutover_checks_both_compose_helpers_even_with_descendant_controller(self):
        self.check_compose_helpers((155, 156))

    def test_staff_sessions_checks_both_compose_helpers_even_with_descendant_controller(self):
        self.check_compose_helpers((155, 158))

    def check_compose_helpers(self, pair):
        helpers = ["scripts/install-compose-ci-postgres.py", "scripts/test_install_compose_ci_postgres.py"]
        operator = "c" * 40
        paths = ["scripts/production_update.py", *helpers]
        with patch.object(subprocess, "run") as runner, patch.object(subprocess, "check_output") as changes:
            changes.return_value = ("\0".join(paths) + "\0").encode()
            runner.return_value.returncode = 0
            u.compatible_diff(OLD, NEW, operator, migrating=True, strict_pair=pair)
            self.assertEqual(runner.call_args_list[1].args[0][-3:], ["--is-ancestor", NEW, operator])
            self.assertEqual(runner.call_args.args[0][-6:],
                             ["--quiet", operator, NEW, "--", *[":(literal)" + path for path in helpers]])
            for helper in helpers:
                with self.subTest(helper=helper):
                    changes.return_value = (helper + "\0").encode()
                    runner.return_value.returncode = 1
                    with self.assertRaisesRegex(u.Refused, "differs from the enrolled operator"):
                        u.compatible_diff(OLD, NEW, operator, migrating=True, strict_pair=pair)

    def test_split_compose_exception_requires_exact_paths_pair_and_operator(self):
        operator = "c" * 40
        with patch.object(subprocess, "run"), patch.object(subprocess, "check_output") as changes:
            for path in ("scripts/install-compose-ci-postgres.py", "scripts/test_install_compose_ci_postgres.py"):
                changes.return_value = (path + "\0").encode()
                for sha, migrating, pair in ((operator, False, None), (operator, False, (155, 156)),
                                             (operator, True, None), (operator, True, (150, 151)),
                                             (None, True, (155, 156))):
                    with self.subTest(path=path, sha=sha, migrating=migrating, pair=pair):
                        with self.assertRaisesRegex(u.Refused, "changes outside"):
                            u.compatible_diff(OLD, NEW, sha, migrating=migrating, strict_pair=pair)
            for path in ("miniapp/vite.config.ts", "scripts/install-compose-ci-postgres.py.bak"):
                changes.return_value = (path + "\0").encode()
                with self.subTest(path=path), self.assertRaisesRegex(u.Refused, "changes outside"):
                    u.compatible_diff(OLD, NEW, operator, migrating=True, strict_pair=(155, 156))

    def test_only_exact_running_staging_release(self):
        release = {"revision": NEW, "image": "backend@sha256:"+"b"*64, "ci_run": 3}
        self.replace(u, "private_json", return_value={"status":"SUCCESS", "target":release})
        for version, image, ok in ((NEW, release["image"], True), (OLD, release["image"], False), (NEW,"wrong",False)):
            with patch.object(u, "output", side_effect=["container", image, json.dumps(dict(env="staging", version=version))]):
                if ok:
                    u.staging(release)
                else:
                    with self.assertRaises(u.Refused):
                        u.staging(release)
        with self.assertRaisesRegex(u.Refused, "differs from successful"):
            u.staging(dict(release, ci_run=4))

    def test_branding_requires_the_same_staging_image_with_its_private_media_enabled(self):
        release = {"revision": NEW, "image": "backend@sha256:"+"b"*64, "ci_run": 3}
        self.replace(u, "private_json", return_value={"status":"SUCCESS", "target":release})
        values = [p.BRANDING_FLAG + "=true", "VENUE_INFO_MEDIA_R2_ENABLED=true",
                  "STAFF_PHOTOS_R2_BUCKET=hookah-tootah-media-staging-eu"]
        for env in (values, values[1:], values[:-1], [*values, p.BRANDING_FLAG + "=false"]):
            with patch.object(u, "output", side_effect=["container", release["image"],
                    json.dumps(dict(env="staging", version=NEW)), json.dumps(env)]):
                if env == values:
                    u.staging(release, venue_branding=True)
                else:
                    with self.assertRaisesRegex(u.Refused, "not enabled venue branding"):
                        u.staging(release, venue_branding=True)

    def test_public_pages_reject_duplicates_truncation_and_mutating_result(self):
        rows = [{"id":i} for i in range(101)]
        for last in ([rows[-1]], [rows[0]], []):
            with patch.object(p, "github_get", side_effect=[dict(total_count=101, jobs=rows[:100]), dict(total_count=101, jobs=last)]):
                if last == [rows[-1]]:
                    self.assertEqual(p.github_pages("test", "jobs"), rows)
                else:
                    with self.assertRaises(u.Refused):
                        p.github_pages("test", "jobs")

    def test_strict_account_receipt_requires_isolated_digest_for_both_points(self):
        state = self.root / "receipts"
        state.mkdir(mode=0o700)
        device = self.root / "device"
        st = os.stat

        def disk_stat(path, *args, **kwargs):
            if path in (device, str(device)):
                return SimpleNamespace(st_rdev=st(self.root).st_dev)
            return st(path, *args, **kwargs)

        config = {"receipts": str(state), "toshiba_uuid": "fixture"}
        args = SimpleNamespace()
        self.replace(bp, "VOLUME", self.root)
        self.replace(bp, "external_disk", return_value={"DeviceNode": str(device)})
        self.replace(bp, "pull_point")
        external = self.replace(bp, "external_point")
        self.replace(u.os, "stat", side_effect=disk_stat)
        self.replace(u.media_backup, "recovery_tools", return_value="tools")
        runner = self.replace(subprocess, "check_output")
        for transition, kind, schema in (("160:162", "cold-restore", "160"), ("160:162", "target-restore", "162"),
                                         ("162:163", "cold-restore", "162"), ("162:163", "target-restore", "163"),
                                         ("163:164", "cold-restore", "163"), ("163:164", "target-restore", "164")):
            args.strict_transition = transition
            request = dict(kind=kind, point="full-20261220T122410Z", pin="b"*64)
            fixture = dict(schema=schema, pin=request["pin"], point=request["point"], postgres="pg", source="db")
            external.side_effect = lambda *args: fixture.copy()
            result = dict(fixture, tools="tools", result="PASS")
            runner.return_value = json.dumps(result)
            with self.assertRaisesRegex(p.Refused, "missing isolated account inventory"):
                u.handle_request(request, config, args, 0, {})
            result["inventory_sha256"] = "a"*64
            runner.return_value = json.dumps(result)
            self.assertEqual(u.handle_request(request, config, args, 0, {}), result)
            self.assertEqual(runner.call_args.args[0][-1], "--account-inventory")

    def test_unified_receipt_covers_cold_and_target_points_after_cleanup(self):
        import contextlib
        import sys
        import restore_test

        self.replace(restore_test, "docker", side_effect=lambda *cmd: "daemon" if cmd[0] == "info" else "")
        restore = self.replace(restore_test, "restore")
        cleanup = self.replace(restore_test, "cleanup", side_effect=lambda journal, daemon: journal.unlink())
        for version in (160, 162, 163, 164):
            name = f"full-20260312T0000{version-160:02d}Z"
            archive = point(self.root, name, schema=version)
            image, pin = (archive / "postgres-image").read_text(), bp.verified(archive)
            args = ["restore", str(archive), "volatile-key", image, "--point-sha256", pin, "--release-json",
                    "--account-inventory"]
            restore.return_value = {"inventory_sha256": ("c" if version == 160 else "d") * 64}
            cleanup.reset_mock()
            with patch.dict(os.environ, XDG_STATE_HOME=str(self.root)), patch.object(sys, "argv", args), \
                    contextlib.redirect_stdout(io.StringIO()) as stdout:
                restore_test.main()
            self.assertEqual(restore.call_args.kwargs, {"account_inventory": True})
            cleanup.assert_called_once()
            self.assertEqual(json.loads(stdout.getvalue()), dict(point=name, pin=pin, postgres=image,
                             source="123|456|1", schema=str(version), tools=u.media_backup.recovery_tools(p.ROOT),
                             result="PASS", **restore.return_value))

    def test_release_receipt_requires_completed_restore_and_cleanup(self):
        import contextlib
        import io
        import sys
        import restore_test
        name = "full-20260312T000000Z"
        archive = point(self.root, name)
        pin = bp.verified(archive)
        image = (archive / "postgres-image").read_text()
        args = ["restore", str(archive), "volatile-key", image, "--point-sha256", pin, "--release-json"]
        self.replace(restore_test, "docker", side_effect=lambda *cmd: "daemon" if cmd[0] == "info" else "")
        restore = self.replace(restore_test, "restore")
        cleanup = self.replace(restore_test, "cleanup", side_effect=lambda journal, daemon: journal.unlink())
        with patch.dict(os.environ, XDG_STATE_HOME=str(self.root)):
            with patch.object(sys, "argv", args + ["--keep-quarantine"]), self.assertRaises(u.Refused):
                restore_test.main()
            restore.assert_not_called()
            with patch.object(sys, "argv", args), contextlib.redirect_stdout(io.StringIO()) as stdout:
                restore_test.main()
                self.assertEqual(json.loads(stdout.getvalue()), dict(point=name, pin=pin, postgres=image, source="123|456|1",
                                 schema="143", tools=u.media_backup.recovery_tools(p.ROOT), result="PASS"))
                cleanup.assert_called_once()
            cleanup.side_effect = u.Refused("cleanup failed")
            with patch.object(sys, "argv", args), contextlib.redirect_stdout(io.StringIO()) as stdout:
                with self.assertRaisesRegex(u.Refused, "cleanup failed"):
                    restore_test.main()
                self.assertEqual(stdout.getvalue(), "")

    def test_mac_session_binds_context_keeps_credentials_local_and_reports_custody_failure(self):
        config = self.root / "update.json"
        key, hosts = self.root / "ssh-key", self.root / "hosts"
        key.touch(mode=0o600)
        hosts.touch(mode=0o600)
        checkout = "/opt/hookah-production/releases/" + OLD
        u.atomic(config, dict(host="fixture.invalid", machine_sha256="e"*64, checkout=checkout,
                              known_hosts=str(hosts), ssh_identity=str(key)))
        args = SimpleNamespace(approved_sha=NEW, compatible_from=OLD, run=1, attempt=1, digest="sha256:"+"2"*64,
                               config=config, task_id="HT-LOCAL-SESSION")
        gate = self.replace(u, "project_identity")
        self.replace(u, "compatible_diff")
        request = self.replace(u, "handle_request", side_effect=[u.Refused("TOSHIBA unavailable"), True])
        # Preserve the replies that would have been sent over the single operator connection.
        class Replies(io.StringIO):
            def close(self):
                self.sent = self.getvalue().splitlines()
                super().close()
        replies = Replies()
        wire = 'HT-UPDATE {"kind":"backup"}\nHT-UPDATE {"kind":"browser"}\nHT-RESULT rolled-back\n'
        proc = SimpleNamespace(stdin=replies, stdout=io.StringIO(wire), wait=lambda:2)
        start = self.replace(subprocess, "Popen", return_value=proc)
        self.replace(u, "public_smoke")
        from unittest.mock import MagicMock
        sock = MagicMock()
        sock.__enter__.return_value.getsockname.return_value = ("127.0.0.1", 32000)
        self.replace(u.socket, "socket", return_value=sock)
        with patch.dict(os.environ, GH_TOKEN="synthetic-marker"), self.assertRaisesRegex(u.Refused, "rolled-back"):
            u.mac(args, u.flags(args))
        self.assertEqual([json.loads(s) for s in replies.sent], [{"refused":"TOSHIBA unavailable"}, True])
        self.assertEqual(gate.call_count, 2)
        self.assertEqual(request.call_count, 2)
        command = start.call_args.args[0]
        self.assertEqual(start.call_args.kwargs["cwd"], u.ROOT)
        self.assertIn("ForwardAgent=no", command)
        self.assertIn("BatchMode=yes", command)
        self.assertIn("cd " + checkout + " && exec env -i ", command[-1])
        self.assertNotIn("synthetic-marker", " ".join(command))
        self.assertNotIn("GH_TOKEN", " ".join(command))
