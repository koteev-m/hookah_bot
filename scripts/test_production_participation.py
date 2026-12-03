"""Production maintenance policy and approval regression tests; external boundaries are isolated."""
import contextlib
import json
from pathlib import Path
import subprocess
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch
import uuid

import production_update as release
import production_profile as profile
import production_traffic as traffic


class CutoverPolicy(unittest.TestCase):
    def test_locked_entry_with_retained_successor_receipt(self):
        with tempfile.TemporaryDirectory() as tmp, contextlib.ExitStack() as stack:
            root = Path(tmp).resolve()
            gate = root / "open"
            stack.enter_context(patch.object(profile, "GATE", gate))
            args = SimpleNamespace(participation_cutover=True, approved_sha="b"*40, compatible_from="a"*40,
                                   run=32, attempt=1, digest="sha256:"+"c"*64)
            old, new = root / "old", root / "new"
            for plan in (old, new):
                profile.publish_plan(plan, b"{}")
            recipient = root / "recipient.txt"
            recipient.write_text("fixture-recipient")
            db = {"container": "source", "cluster_and_db": "123|456"}
            binding = dict(db, recipient=recipient.read_text(), successor_review_sha256="e"*64)
            binding_path = root / "postgres-binding.json"
            binding_path.write_text(json.dumps(binding))
            receipt = {"mode": "install-successor", "registered": True, "pristine": db,
                       "target": {"path": str(old)}, "recipient": recipient.read_text(),
                       "retirement_review_sha256": binding["successor_review_sha256"]}
            path = root / ".install-intent"
            path.touch(mode=0o600)
            path.write_text(json.dumps(receipt))
            original = path.read_bytes(), binding_path.read_bytes()
            operation = stack.enter_context(patch.object(release, "ParticipationCutover")).return_value
            operation.old, operation.new = old, new
            operation.config = {"AGE_RECIPIENT_FILE": recipient}
            operation.run.return_value = "acceptance"
            observed = stack.enter_context(patch.object(profile, "database_identity", return_value=db))
            for phase, plan, transition in [(None, old, None), ("closing", old, None),
                                            ("cold-backup", old, None), ("replacement", old, None),
                                            ("migration", new, old), ("acceptance", new, None),
                                            ("opening", new, None), ("done", new, None)]:
                with self.subTest(phase=phase):
                    operation.record = {"phase": phase} if phase else {}
                    self.assertEqual(release.run_locked_update(args), "acceptance")
                    observed.assert_called_with(plan, transition)
                    self.assertEqual((path.read_bytes(), binding_path.read_bytes()), original)
            operation.run.reset_mock()
            operation.record = {}
            for changed in ({"registered": False}, {"mode": "install-db"}, {"retirement_review_sha256": "f"*64},
                            {"pristine": {"container": "other"}}, {"recipient": "another"},
                            {"target": {"path": "/foreign/operator/plan"}}):
                with self.subTest(changed=changed):
                    path.write_text(json.dumps({**receipt, **changed}))
                    with self.assertRaises(profile.Refused):
                        release.run_locked_update(args)
            path.unlink()
            with self.assertRaisesRegex(profile.Refused, "missing successor"):
                release.run_locked_update(args)
            path.touch(mode=0o600)
            path.write_bytes(original[0])
            observed.return_value = {**db, "container": "foreign"}
            with self.assertRaisesRegex(profile.Refused, "differs from installation binding"):
                release.run_locked_update(args)
            observed.return_value = db
            args.participation_cutover = False
            with patch.object(release, "Update", return_value=operation):
                self.assertEqual(release.run_locked_update(args), "acceptance")
                observed.assert_called_with(old, None)
                operation.run.reset_mock()
                path.write_text(json.dumps({**receipt, "registered": False}))
                with self.assertRaisesRegex(profile.Refused, "installation in progress"):
                    release.run_locked_update(args)
                path.write_bytes(original[0])
            args.participation_cutover = True
            gate.with_name("recovery-hold").touch()
            with self.assertRaises(profile.Refused):
                release.run_locked_update(args)
            operation.run.assert_not_called()
            self.assertEqual((path.read_bytes(), binding_path.read_bytes()), original)
            gate.with_name("recovery-hold").unlink()
            path.unlink()
            binding_path.write_text(json.dumps(dict(db, recipient=recipient.read_text())))
            self.assertEqual(release.run_locked_update(args), "acceptance")

    def test_offline_only_exact_pair_and_history(self):
        migration_path = "backend/app/src/main/resources/db/migration/postgresql"
        with tempfile.TemporaryDirectory() as fixture:
            fixture_root = Path(fixture)
            target = fixture_root / migration_path
            target.mkdir(parents=True)
            for sql in (profile.ROOT / migration_path).glob("V*__*.sql"):
                if int(sql.name.split("__", 1)[0][1:]) <= 147:
                    (target / sql.name).write_bytes(sql.read_bytes())
            with patch.object(profile, "ROOT", fixture_root):
                rows = [dict(r, success=True) for r in profile.history_for(profile.source_manifest())]
                for version in (142, 143, 147):
                    profile.check_history(json.dumps(rows[:version]), [version])
                with self.assertRaises(profile.Refused):
                    profile.check_history(json.dumps(rows), [143])
                rows[143]["checksum"] += 1
                with self.assertRaises(profile.Refused):
                    profile.check_history(json.dumps(rows), [147])
        with tempfile.TemporaryDirectory() as tmp:
            old = Path(tmp) / "old"
            def plan(schema, revision, image):
                return {"services": {"backend": {"image": image, "environment": {"APP_VERSION": revision}}},
                        "x-hookah-schema": schema}
            source = profile.PARTICIPATION_SOURCE
            target = dict(revision="b"*40, image=source["image"].split("@")[0] + "@sha256:" + "b"*64)
            old.write_text(json.dumps(plan(143, **source)))
            new = plan(147, **target)
            new["x-hookah-transition"] = {"from": source, "to": target}
            raw = json.dumps(new).encode()
            profile.confirm_transition(old, raw, offline=True)
            with self.assertRaises(profile.Refused):
                profile.confirm_transition(old, raw)
            old.write_text(json.dumps(plan(143, "a"*40, source["image"])))
            with self.assertRaises(profile.Refused):
                profile.confirm_transition(old, raw, offline=True)

    def test_v149_requires_the_pinned_release_and_rejects_ordinary_update(self):
        source, target = profile.CUMULATIVE_SOURCE, profile.CUMULATIVE_TARGET

        def plan(schema, release_identity):
            return {"services": {"backend": {"image": release_identity["image"],
                                            "environment": {"APP_VERSION": release_identity["revision"]}}},
                    "x-hookah-schema": schema}

        with tempfile.TemporaryDirectory() as tmp:
            old, new = Path(tmp) / "old", Path(tmp) / "new"
            old.write_text(json.dumps(plan(147, source)))
            target_plan = plan(149, target)
            target_plan["x-hookah-transition"] = {"from": source, "to": target}
            new.write_text(json.dumps(target_plan))
            profile.confirm_transition(old, new.read_bytes(), offline=True)
            for previous, desired in ((old, new), (new, old)):
                with self.assertRaises(profile.Refused):
                    profile.confirm_transition(previous, desired.read_bytes())
            rows = [dict(row, success=True) for row in profile.history_for(profile.source_manifest(restore_schema=149))]
            with patch.object(profile, "cluster_identity", return_value={"container": "fixture"}), \
                    patch.object(profile, "pg_query") as query:
                for schema in (147, 148, 149):
                    query.return_value = json.dumps(rows[:schema])
                    self.assertEqual(profile.database_identity(new, old)["container"], "fixture")
                    if schema < 149:
                        with self.assertRaises(profile.Refused):
                            profile.database_identity(new)
                rows[147]["checksum"] += 1
                query.return_value = json.dumps(rows)
                with self.assertRaises(profile.Refused):
                    profile.database_identity(new, old)
            target_plan["services"]["backend"]["image"] = source["image"]
            with self.assertRaises(profile.Refused):
                profile.confirm_transition(old, json.dumps(target_plan).encode(), offline=True)

        args = SimpleNamespace(cumulative_cutover=True, operator_sha="e" * 40,
                               approved_sha=target["revision"], compatible_from=source["revision"],
                               digest=target["image"].split("@")[1], run=profile.CUMULATIVE_RUN,
                               attempt=profile.CUMULATIVE_ATTEMPT)
        release.flags(args)
        for difference in ({"attempt": 1}, {"run": 1}, {"operator_sha": None}):
            with self.assertRaises(profile.Refused):
                release.flags(SimpleNamespace(**{**vars(args), **difference}))

    def test_admit_pins_the_schema_checked_in_the_packaged_image(self):
        with contextlib.ExitStack() as stack, tempfile.TemporaryDirectory() as tmp:
            output = Path(tmp) / "plan"
            def stub(name, result=None):
                return stack.enter_context(patch.object(profile, name, return_value=result))
            stub("runtime", {})
            stub("candidate", profile.PARTICIPATION_SOURCE)
            stub("render", b'{"services":{}}')
            stub("verify_published", {"candidate": profile.PARTICIPATION_SOURCE})
            verify = stub("verify_images")
            stub("verify_bot")
            for version in (143, 147):
                plan = output.with_suffix("." + str(version))
                args = SimpleNamespace(action="admit", schema=version, runtime=None, candidate=None,
                                       output=plan, previous=None, evidence=None, evidence_sha256=None, image_sizes=None)
                profile.execute(args)
                verify.assert_called_with({}, profile.PARTICIPATION_SOURCE, None, [], schema=version)
                profile.verify_plan_pin(plan)
                self.assertEqual(profile.plan_schema(json.loads(plan.read_bytes())), version)

    def test_acceptance_requires_exact_reviewed_jvm_and_finish_can_resume_after_open(self):
        with tempfile.TemporaryDirectory() as tmp, contextlib.ExitStack() as stack:
            root = Path(tmp)
            gate = root / "open"
            op = release.ParticipationCutover.__new__(release.ParticipationCutover)
            op.old, op.new, op.journal = root / "old", root / "new", root / "journal"
            op.args = SimpleNamespace(accept_jvm=None)
            op.record = {"phase": "acceptance", "target_id": "pinned-container"}
            op.release = {"revision": "b" * 40}
            instance = str(uuid.uuid4())
            decision = op.release["revision"] + " " + instance
            op.plans = Mock()
            op.closed = Mock()
            def open_target(args):
                self.assertEqual((args.action, args.plan, args.expected_instance), ("open", op.new, instance))
                gate.write_text(decision)
                raise InterruptedError("lost open response")
            opened = stack.enter_context(patch.object(traffic, "dispatch_locked", side_effect=open_target))
            stack.enter_context(patch.object(profile, "GATE", gate))
            stack.enter_context(patch.object(profile.host, "lock_args", return_value={}))
            stack.enter_context(patch.object(subprocess, "run"))
            stack.enter_context(patch.object(traffic, "state", return_value="NEW running"))
            stack.enter_context(patch.object(traffic, "image_assets"))
            stack.enter_context(patch.object(traffic, "await_readiness", return_value=instance))
            stack.enter_context(patch.object(profile, "verified_database"))
            stack.enter_context(patch.object(release, "closed_smoke"))
            stack.enter_context(patch.object(release, "check_open"))
            stack.enter_context(patch.object(release, "schedule"))
            stack.enter_context(patch.object(release, "settings", return_value={"ADMITTED_PLAN": op.new, "BACKUP_TOOL": profile.PROFILE / "backup_points.py"}))
            self.assertEqual(op.run(), "acceptance")
            op.args.accept_jvm = str(uuid.uuid4())
            with self.assertRaisesRegex(profile.Refused, "another JVM"):
                op.run()
            opened.assert_not_called()
            op.args.accept_jvm = instance
            op.arm_backups = Mock()
            with self.assertRaises(InterruptedError):
                op.run()
            op.record = json.loads(op.journal.read_text())
            self.assertEqual(op.record, dict(phase="opening", target_id="pinned-container",
                                             accepted_jvm=instance, backup_plan=str(op.new)))
            self.assertEqual(op.run(), "done")
            opened.assert_called_once()
            op.arm_backups.assert_called_once()


if __name__ == "__main__":
    unittest.main()
