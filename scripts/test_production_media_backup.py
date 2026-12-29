"""Media backup contracts with synthetic objects and no provider access."""
from contextlib import nullcontext
import hashlib
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

from production_profile import MENU_ITEM_PHOTO_SCHEMA, PROFILE, VENUE_BRANDING_SCHEMA, Refused, check_history, plan_schema
sys.path.insert(0, str(PROFILE))
import media_backup as media
import restore_test as recovery


class ProductionMediaBackupTest(unittest.TestCase):
    def setUp(self):
        self.key = "venue-info/12345678-0000-0000-0000-000000000001.pdf"
        self.data = b"%PDF-1.4 synthetic recovery fixture"
        self.raw = json.dumps([[self.key, len(self.data), hashlib.sha256(self.data).hexdigest(), "a"*64, True]])
        self.rows = media.inventory(self.raw)
        self.client = Mock()
        self.client.get_object.return_value = {"Body": io.BytesIO(self.data)}

    def packed(self):
        stream = io.BytesIO()
        media.archive(self.rows, self.client, stream)
        self.client.get_object.assert_called_once_with(Bucket=media.PRODUCTION_BUCKET, Key=self.key)
        stream.seek(0)
        return stream

    def test_future_media_contract_is_schema_scoped_and_preserves_old_inventory(self):
        key = "venue-branding/12345678-0000-0000-0000-000000000001.png"
        row = [key, 10, "a" * 64, "b" * 64, True]
        future = max(media.RESTORABLE_SCHEMAS) + 1
        contract = media.MediaInventory(media.BRANDING_INVENTORY, ((rf"venue-branding/{media.UUID}\.png", 10),))
        with patch.object(media, "RESTORABLE_SCHEMAS", (*media.RESTORABLE_SCHEMAS, future)), \
                self.assertRaisesRegex(Refused, "explicit media inventory"):
            media.inventory_sql(future)
        with patch.object(media, "RESTORABLE_SCHEMAS", (*media.RESTORABLE_SCHEMAS, future)), \
                patch.dict(media.MEDIA_INVENTORIES, {future: contract}):
            with self.assertRaisesRegex(Refused, "invalid media inventory"):
                media.inventory(json.dumps([row]), 149)
            self.assertEqual(media.inventory(json.dumps([row]), future)[key], tuple(row[1:]))
            row[1] += 1
            with self.assertRaisesRegex(Refused, "invalid media inventory"):
                media.inventory(json.dumps([row]), future)
            self.assertEqual(media.inventory(self.raw, future), self.rows)
            self.assertEqual(media.inventory_sql(future).count("SELECT json_array_elements(("), 4)

    def test_closed_branding_is_selected_only_in_quarantine_against_the_exact_later_row(self):
        public = self.rows[self.key]
        closed = (*public[:3], False)
        stable, replaced, deleted, changed, unrelated, new = [
            f"venue-info/12345678-0000-0000-0000-{i:012d}.png" for i in range(2, 8)]
        archived = {self.key: public, **dict.fromkeys((stable, replaced, deleted, changed, unrelated), closed)}
        current = {self.key: public, stable: closed, unrelated: closed, changed: (*closed[:2], "b"*64, False), new: closed}
        keys = {stable, changed, new}
        self.client.get_object.side_effect = lambda **kw: {"Body": io.BytesIO(self.data)}
        data = io.BytesIO()
        media.archive(archived, self.client, data)
        for eligible, expected in ((set(), {self.key}), (keys, {self.key, stable})):
            selected = {}
            counts = media.unpack(io.BytesIO(data.getvalue()), archived, current, selected.__setitem__,
                                  quarantine_branding=eligible)
            self.assertEqual(counts, {"selected": len(expected), "excluded": len(archived) - len(expected),
                                      "newer_without_bytes": 1})
            self.assertEqual(selected, dict.fromkeys(expected, self.data))
        current[stable] = (closed[0], "0"*64, *closed[2:])
        with self.assertRaisesRegex(Refused, "immutable media key has conflicting content"):
            media.unpack(io.BytesIO(data.getvalue()), archived, current, quarantine_branding=keys)

    def test_backup_refuses_stale_plan_and_uses_installed_backend_mode(self):
        import production_traffic as traffic
        flags = ("STAFF_PHOTOS_R2_ENABLED", "VENUE_INFO_MEDIA_R2_ENABLED", "VENUE_INFO_PDF_WORKER_ENABLED")
        with tempfile.TemporaryDirectory() as tmp, patch.object(media, "verified_database", return_value="pg"), \
                patch.object(traffic, "compose", return_value="backend"), patch.object(traffic, "state") as state, \
                patch.object(subprocess, "check_output") as inspect:
            plan = Path(tmp) / "plan"
            point = Path(tmp) / "point"
            state.return_value = "OLD stopped"
            for wanted, actual in (("false", "true"), ("true", "false"), ("true", "true"), ("false", "false")):
                plan.write_text(json.dumps({"services": {"backend": {"environment": dict.fromkeys(flags, wanted)}}}))
                inspect.return_value = json.dumps([{"Id": "backend", "Config": {"Env": [f"{k}={actual}" for k in flags]}}])
                if wanted != actual:
                    with patch.object(sys, "argv", ["media_backup.py", "backup", str(plan), str(point), "recipient"]), \
                            patch.object(media.host, "operator_lock", return_value=nullcontext()), patch.object(media.os, "umask"), \
                            patch.object(media, "capture") as dump, \
                            self.assertRaisesRegex(Refused, "^installed media mode differs from backup plan$"):
                        media.main()
                    inspect.assert_called_with(["docker", "inspect", "backend"])
                    dump.assert_not_called()
                    self.assertFalse((point / "SHA256SUMS").exists())
                else:
                    self.assertEqual(media.backup_target(plan, "recipient"), ("pg", "backend", actual))
            state.return_value = "unknown"
            with self.assertRaises(Refused):
                media.backup_target(plan, "recipient")

    def test_changed_inventory_restores_only_matching_private_objects(self):
        row = self.rows[self.key]
        keys = [self.key.replace("0001.pdf", f"000{i}.pdf") for i in range(2, 7)]
        deleted, hidden, permissions_changed, replaced, new = keys
        archived = dict.fromkeys([self.key, deleted, hidden, permissions_changed, replaced], row)
        metadata = {self.key: row, hidden: (*row[:3], False), permissions_changed: (*row[:2], "b"*64, True), new: row}
        self.client.get_object.side_effect = lambda **kw: {"Body": io.BytesIO(self.data)}
        data = io.BytesIO()
        media.archive(archived, self.client, data)
        selected = {}
        counts = media.unpack(io.BytesIO(data.getvalue()), archived, metadata, selected.__setitem__)
        self.assertEqual(counts, {"selected": 1, "excluded": 4, "newer_without_bytes": 1})
        self.assertEqual(selected, {self.key: self.data})
        with self.assertRaises(Refused):
            media.unpack(io.BytesIO(data.getvalue()), archived, {new: row, self.key: (row[0], "0"*64, *row[2:])})

    def test_quarantine_requires_custody_and_orders_same_cluster_points(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            image = "postgres@sha256:" + "a"*64
            (root / "postgres-image").write_text(image)
            (root / "database.dump.age").write_bytes(b"fixture")
            manifest = "".join(hashlib.sha256((root / name).read_bytes()).hexdigest() + "  " + name + "\n"
                               for name in ("database.dump.age", "postgres-image"))
            (root / "SHA256SUMS").write_text(manifest)
            recovery.verify_archive(root, image, hashlib.sha256(manifest.encode()).hexdigest())
            with self.assertRaises(Refused):
                recovery.verify_archive(root, image, "f"*64)
            with patch.dict(recovery.os.environ, XDG_STATE_HOME=folder), patch.object(recovery, "docker", side_effect=lambda *cmd: "daemon" if cmd[0] == "info" else ""), \
                    patch.object(sys, "argv", ["restore", folder, "key", image, "--keep-quarantine"]), \
                    patch.object(recovery, "restore") as run, self.assertRaisesRegex(Refused, "custody checksum required"):
                recovery.main()
            run.assert_not_called()
            later = root / "later"
            later.mkdir()
            (root / "source-coordinate").write_text("1|42|2|A/FF")
            for value in ("1|42|2|A/FF", "1|42|2|A/01", "1|42|3|B/00", "2|42|2|B/00", "incomplete"):
                (later / "source-coordinate").write_text(value)
                with self.subTest(value=value), self.assertRaises(Refused):
                    recovery.check_pair(root, later)
            (later / "source-coordinate").write_text("1|42|2|B/00")
            recovery.check_pair(root, later)

            (root / "schema-version").write_text(str(MENU_ITEM_PHOTO_SCHEMA))
            (later / "schema-version").write_text("148")
            with self.assertRaisesRegex(Refused, "older schema"):
                recovery.check_pair(root, later)

    def test_restore_manifests_and_queries_do_not_grant_production_admission(self):
        from production_profile import history_for, recovery_admission_sql, source_manifest

        self.assertTrue({148, 149, 150, 151, 155, 156, 158, 159, 160, 161, 162, 163, 164}.issubset(media.RESTORABLE_SCHEMAS))
        for schema, rows in ((147, source_manifest()), *((n, source_manifest(restore_schema=n))
                             for n in media.RESTORABLE_SCHEMAS if n > 147)):
            with self.subTest(schema=schema):
                raw = [dict(row, success=True) for row in history_for(rows)]
                check_history(json.dumps(raw), [schema])
                self.assertIn("staff_profile_photos", media.inventory_sql(schema))
                self.assertEqual("menu_item_photos" in media.inventory_sql(schema), schema >= MENU_ITEM_PHOTO_SCHEMA)
                self.assertEqual("menu_item_photo_cleanup" in recovery_admission_sql(schema), schema >= MENU_ITEM_PHOTO_SCHEMA)
                self.assertEqual("venue_branding_assets" in media.inventory_sql(schema), schema >= VENUE_BRANDING_SCHEMA)
                self.assertEqual("venue_branding_assets" in recovery_admission_sql(schema), schema >= VENUE_BRANDING_SCHEMA)
                with self.assertRaises(Refused):
                    check_history(json.dumps(raw[:-1]), [schema])
                if schema > 147:
                    with self.assertRaises(Refused):
                        plan_schema({"x-hookah-schema": schema})

    def test_database_digest_uses_the_whole_psql_stream_and_rejects_partial_or_empty_output(self):
        raw = b"browser_identities\ntable_browser_visits\n" + b"d" * 70000 + b"\n"
        with patch.object(subprocess, "Popen") as popen:
            reader = popen.return_value.__enter__.return_value
            for schema in (160, 162, 163, 164):
                for payload, status in ((raw, 1), (b"", 0), (raw, 0)):
                    reader.stdout = io.BytesIO(payload)
                    reader.wait.return_value = status
                    if status or not payload:
                        with self.assertRaises(Refused):
                            media.database_inventory("db", "unified-account-inventory.sql", schema)
                    else:
                        self.assertEqual(media.database_inventory("db", "unified-account-inventory.sql", schema),
                                         hashlib.sha256(raw).hexdigest())
                        self.assertIn(f"cutover_from={schema}", popen.call_args.args[0])
                        self.assertIn("-XqAtw", popen.call_args.args[0])

    def test_split_bill_sql_is_bound_to_the_qualified_restore_tools(self):
        root = PROFILE.parents[1]
        approved = media.recovery_tools(root)
        original = Path.read_bytes
        for part in ("split-bills-inventory", "split-bills-pristine", "split-bills-schema",
                     "staff-sessions-inventory", "staff-sessions-pristine", "staff-sessions-schema", "tab-transfer-schema", "user-identity-schema",
                     "browser-access-inventory", "browser-access-pristine", "browser-access-schema",
                     "unified-account-inventory", "unified-account-pristine", "unified-account-schema",
                     "unified-account-source", "table-browser-visits-schema",
                     "personal-duty-inventory", "personal-duty-source", "personal-duty-schema", "personal-duty-pristine",
                     "staff-today-inventory", "staff-today-source", "staff-today-schema", "staff-today-pristine",
                     "media-inventory-through-v163", "media-inventory"):
            changed = PROFILE / f"{part}.sql"
            with self.subTest(part=part), patch.object(
                    Path, "read_bytes", lambda path: original(path) + (b"\n" if path == changed else b"")):
                self.assertNotEqual(media.recovery_tools(root), approved)

    def test_financial_and_order_migrations_have_no_new_media_keys_or_repair_tables(self):
        flatten = lambda n: tuple(table for contract in media.media_inventories(n) for table in contract.repair_tables)
        for schema in (151, 155, 156, 158, 159, 160, 161, 162, 163):
            with self.subTest(schema=schema):
                self.assertEqual(media.inventory_sql(150), media.inventory_sql(schema))
                self.assertEqual(media.branding_inventory_sql(150), media.branding_inventory_sql(schema))
                self.assertEqual(flatten(150), flatten(schema))

        self.assertNotIn("staff_today_visibility", media.inventory_sql(163))
        self.assertIn("staff_today_visibility", media.inventory_sql(164))
        self.assertNotIn("shifts.manual_candidate", media.inventory_sql(164))
        self.assertEqual(media.branding_inventory_sql(163), media.branding_inventory_sql(164))
        self.assertEqual(flatten(163), flatten(164))
        self.assertEqual(media.media_inventories(163)[0].key_limits, media.media_inventories(164)[0].key_limits)

    def test_stale_local_inventory_cannot_enable_export(self):
        result = subprocess.run([sys.executable, "-B", recovery.__file__, "point", "key", "image",
                                 "--current-media-inventory", "stale.json", "--export-media", "objects"],
                                capture_output=True)
        self.assertEqual(result.returncode, 2)
        self.assertIn(b"unrecognized arguments", result.stderr)
        for raw in ("{}", "null", '[[]]', self.raw.replace("true", "null")):
            with self.subTest(raw=raw), self.assertRaises(Refused):
                media.inventory(raw)

    def test_missing_extra_or_corrupt_objects_fail(self):
        raw = self.packed().getvalue()
        for rows, payload in (({}, raw), (self.rows, bytes(10240)),
                              (self.rows, raw.replace(self.data, b"X"*len(self.data)))):
            with self.assertRaises(Refused):
                media.unpack(io.BytesIO(payload), rows, rows, None)
        self.client.get_object.return_value = {"Body": io.BytesIO(b"wrong")}
        with self.assertRaises(Refused):
            media.archive(self.rows, self.client, io.BytesIO())
        self.client.get_object.side_effect = OSError("synthetic unavailable")
        with self.assertRaises(OSError):
            media.archive(self.rows, self.client, io.BytesIO())

    def test_authenticated_recovery_and_incomplete_ciphertext(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            identity = root / "fixture.key"
            subprocess.run(["age-keygen", "-o", identity], check=True, capture_output=True)
            recipient = subprocess.check_output(["age-keygen", "-y", identity], text=True).strip()
            ciphertext = root / "media.tar.age"
            subprocess.run(["age", "-r", recipient, "-o", ciphertext], input=self.packed().read(), check=True)
            stored = {}
            counts = media.restore(root, identity, self.rows, self.rows, stored.__setitem__)
            self.assertEqual((counts["selected"], stored), (1, {self.key: self.data}))
            ciphertext.write_bytes(ciphertext.read_bytes()[:-4])
            with self.assertRaises((Refused, media.tarfile.TarError)):
                media.restore(root, identity, self.rows, self.rows)
