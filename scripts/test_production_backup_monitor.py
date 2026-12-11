"""Validate backup alarm semantics and the public Caddy response using local state only."""

from contextlib import closing
from datetime import datetime, timezone
import http.client
from importlib.util import module_from_spec, spec_from_file_location
import io
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import tempfile
import time
import unittest
from unittest.mock import patch

from test_production_backup_points import bp, point

spec = spec_from_file_location("monitor", Path(bp.__file__).with_name("backup-monitor.py"))
monitor = module_from_spec(spec)
spec.loader.exec_module(monitor)

HEALTHY, UNAVAILABLE = "HOOKAH_BACKUP_OK", "BACKUP_UNAVAILABLE"


class BackupMonitorTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.server, self.external, self.receipts = (self.root / n for n in ("server", "external", "receipts"))
        for directory in (self.server, self.external, self.receipts):
            directory.mkdir(mode=0o700)
        self.now = int(datetime(2026, 12, 11, 8, 10, tzinfo=timezone.utc).timestamp())
        slot = monitor.due_slot(self.now)
        name = datetime.fromtimestamp(slot + 3, timezone.utc).strftime(bp.STAMP)
        self.fixture = point(self.server, name)
        self.pin = bp.verified(self.fixture)
        self.report = dict(observed=self.now, slot=slot, point=name, pin=self.pin,
                           external="verified", rotation="verified", restore="current", hold=False, pending=False)

    def evaluate(self, service="success", **updates):
        return monitor.evaluate(dict(self.report, **updates), self.now, self.server, service)

    def test_alerts_distinguish_data_and_custody_failures(self):
        self.assertEqual(self.evaluate(hold=True), [])
        self.assertEqual(self.evaluate(external="missing", point=None, pin=None, restore="missing"),
                         ["transfer_missing", "qualification_missing"])
        self.assertEqual(self.evaluate(external="receipt_missing", pin=None, restore="missing"),
                         ["receipt_missing", "qualification_missing"])
        self.assertEqual(self.evaluate(rotation="overdue", restore="late", pending=True),
                         ["mac_rotation_overdue", "qualification_late", "restore_pending"])
        self.assertEqual(self.evaluate("exit-code"), ["server_rotation_unverified"])
        self.assertEqual(self.evaluate(pin="0"*64), ["receipt_source_mismatch"])
        (self.fixture / "database.dump.age").write_bytes(b"corrupt server dump")
        self.assertEqual(self.evaluate(), ["server_copy_unverified"])
        shutil.rmtree(self.fixture)
        self.assertEqual(self.evaluate(), ["server_copy_missing"])
        self.assertEqual(self.evaluate("exit-code"), ["server_copy_missing", "server_cycle_failed"])

    def test_stale_future_and_wrong_slot_refuse_even_with_otherwise_valid_data(self):
        for overrides in (dict(observed=self.now-monitor.INTERVAL), dict(observed=self.now+11),
                          dict(slot=self.report["slot"]-monitor.SLOT), dict(pending=None),
                          dict(point=None)):
            with self.subTest(overrides=overrides), self.assertRaises(bp.Refused):
                self.evaluate(**overrides)

    def test_only_compatible_on_time_point_qualifies(self):
        evidence = dict(point=self.fixture.name, pin=self.pin, schema="143", source="fixture", postgres="fixture")
        proof = self.receipts / "release-restore.json"
        slot = self.report["slot"]
        with patch.object(bp.media_backup, "recovery_tools", return_value="tools"):
            def record(**updates):
                bp.atomic(proof, dict(dict(evidence, completed=slot+monitor.GRACE, tools="tools", result="PASS"),
                                      **updates))
                return monitor.restore_result(self.receipts, evidence, slot, self.now)
            self.assertEqual(record(), "current")
            self.assertEqual(record(completed=slot+monitor.GRACE+1), "late")
            self.assertEqual(record(point="full-20261210T180003Z"), "missing")
            self.assertEqual(record(pin="0"*64), "missing")
            self.assertEqual(record(tools="previous"), "missing")

    def test_mac_requires_the_real_archive_and_independent_receipt(self):
        local = self.external / "Hookah-Production-Scheduled"
        local.mkdir(mode=0o700)
        with patch.object(bp, "VOLUME", self.external), patch.object(
                bp, "external_disk", return_value={"DeviceNode": "/fake"}), patch.object(
                monitor, "restore_result", return_value="current"):
            real_stat = Path.stat

            def stat(p, **kwargs):
                if str(p) == "/fake":
                    return type("Device", (), {"st_rdev": local.stat().st_dev})()
                return real_stat(p, **kwargs)

            with patch.object(Path, "stat", stat):
                self.assertEqual(monitor.observe_mac("fixture", self.receipts, self.now)["external"], "missing")
                dest = local / self.fixture.name
                shutil.copytree(self.fixture, dest)
                self.assertEqual(monitor.observe_mac("fixture", self.receipts, self.now)["external"], "receipt_missing")
                bp.record(self.receipts, self.fixture.name, self.pin)
                (self.receipts / "release-hold").touch()
                report = monitor.observe_mac("fixture", self.receipts, self.now)
                self.assertEqual((report["external"], report["pin"], report["hold"]), ("verified", self.pin, True))
                (dest / "database.dump.age").write_bytes(b"corrupted")
                self.assertEqual(monitor.observe_mac("fixture", self.receipts, self.now)["external"], "unverified")
                (dest / "database.dump.age").write_bytes((self.fixture / "database.dump.age").read_bytes())
                with patch.object(monitor, "external_rotation", side_effect=monitor.ObservationTimeout):
                    bp.external_disk.reset_mock()
                    with self.assertRaises(monitor.ObservationTimeout):
                        monitor.observe_mac("fixture", self.receipts, self.now)
                    bp.external_disk.assert_called_once_with("fixture")

    def test_old_message_does_not_replace_newer_failure(self):
        state = self.receipts
        with patch.object(monitor, "STATUS", state), patch.object(monitor, "SPOOL", self.server), \
                patch.object(monitor.time, "time", return_value=self.now), \
                patch.object(monitor.subprocess, "check_output", return_value="success"):
            def send(doc):
                frame = io.BytesIO((json.dumps(doc)+"\n").encode())
                with patch.object(monitor.sys, "stdin", type("Input", (), {"buffer": frame})()):
                    monitor.receive()
            send(dict(self.report, rotation="overdue"))
            self.assert_deadline(state, 0)
            send(dict(self.report, observed=self.now-5))
            self.assert_deadline(state, 0)
            send(dict(self.report, observed=self.now+1))
            self.assert_deadline(state, self.now+300)

    def assert_deadline(self, directory, expires):
        marker = directory / "status.txt"
        self.assertEqual(marker.read_bytes(), b"")
        self.assertEqual(marker.stat().st_mtime, expires)

    def test_down_revokes_previous_ok_even_if_private_diagnostic_write_fails(self):
        expires = self.now + monitor.INTERVAL
        monitor.publish_status(self.receipts, [], expires)
        with patch.object(monitor, "atomic", side_effect=OSError("fixture disk error")):
            with self.assertRaises(OSError):
                monitor.publish_status(self.receipts, ["receipt_missing"], expires)
        self.assert_deadline(self.receipts, 0)

    def test_fresh_report_expires_when_the_next_slot_becomes_due(self):
        boundary = self.report["slot"] + monitor.SLOT + monitor.GRACE
        now = boundary - 10
        frame = io.BytesIO((json.dumps(dict(self.report, observed=now))+"\n").encode())
        with patch.object(monitor, "STATUS", self.receipts), patch.object(monitor, "SPOOL", self.server), \
                patch.object(monitor.time, "time", return_value=now), \
                patch.object(monitor.subprocess, "check_output", return_value="success"), \
                patch.object(monitor.sys, "stdin", type("Input", (), {"buffer": frame})()):
            monitor.receive()
        state = json.loads((self.receipts / "diagnostic.json").read_text())
        self.assertEqual(state["expires"], boundary)
        self.assertEqual(state["problems"], [])

    def test_ssh_wrapper_dispatches_only_the_fixed_monitor_command(self):
        wrapper = self.root / "backup-monitor-ssh.sh"
        recorder = self.root / "record"
        recorder.write_text('#!/bin/sh\nprintf "%s\\n" "$@"\n')
        recorder.chmod(0o700)
        source = (Path(bp.__file__).parent / wrapper.name).read_text()
        wrapper.write_text(source.replace("/usr/bin/python3", str(recorder)).replace("/usr/bin/rrsync", str(recorder)))

        def request(command):
            return subprocess.check_output(["/bin/sh", str(wrapper)], text=True,
                                           env=dict(os.environ, SSH_ORIGINAL_COMMAND=command)).splitlines()

        self.assertEqual(request(monitor.SSH_COMMAND), ["-B", str(self.root / "backup-monitor.py"), "receive"])
        for command in ("rsync --server --sender", "hookah-backup-monitor-v1 extra", "$SHELL"):
            self.assertEqual(request(command), ["-ro", "/var/lib/hookah-production/scheduled"])

    def test_public_caddy_response_expires_without_another_write(self):
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        path = self.root / "Caddyfile"
        site = (Path(bp.__file__).parent / "Caddyfile").read_text()
        template = self.root / "templates"
        template.mkdir()
        shutil.copyfile(Path(bp.__file__).parent / "backup-monitor-status.txt", template / "backup-monitor-status.txt")
        path.write_text("{\n debug\n admin off\n auto_https off\n}\n" +
                        site.replace("hookahtootah.club {", f"http://hookahtootah.club:{port} {{\n bind 127.0.0.1", 1)
                        .replace("/var/lib/hookah-production/ingress", str(self.root))
                        .replace(str(monitor.STATUS), str(self.receipts))
                        .replace("/etc/caddy/hookah-backup-monitor", str(template)))
        env = dict(os.environ, HOME=str(self.root), XDG_CONFIG_HOME=str(self.root), XDG_DATA_HOME=str(self.root))

        def get(route):
            with closing(http.client.HTTPConnection("127.0.0.1", port, timeout=1)) as c:
                c.request("GET", route, headers={"Host": "hookahtootah.club"})
                response = c.getresponse()
                return response.status, response.read().decode(), response.getheader("Cache-Control")

        log = self.root / "caddy.log"
        with log.open("w") as diagnostics, subprocess.Popen(
                ["caddy", "run", "--config", str(path)], env=env,
                stdout=subprocess.DEVNULL, stderr=diagnostics) as caddy:
            try:
                for _ in range(100):
                    if caddy.poll() is not None:
                        self.fail("Caddy failed to start")
                    try:
                        self.assertEqual(get("/ops/backup-status"), (200, UNAVAILABLE + "\n", "no-store, max-age=0"))
                        break
                    except OSError:
                        time.sleep(.03)
                else:
                    self.fail("Caddy never listened")
                self.assertEqual(get("/miniapp/")[0], 503)
                monitor.publish_status(self.receipts, [], int(time.time()) + 3)
                self.assertEqual(get("/ops/backup-status"), (200, HEALTHY + "\n", "no-store, max-age=0"))
                for _ in range(50):
                    observed = get("/ops/backup-status")
                    if HEALTHY not in observed[1]:
                        break
                    time.sleep(.1)
                self.assertEqual(observed, (200, UNAVAILABLE + "\n", "no-store, max-age=0"))
                self.assertEqual(get("/ops/diagnostic.json")[0], 503)
                marker = self.receipts / "status.txt"
                now = int(time.time())
                for data in ('{{ env "PATH" }}', str(now + 60)):
                    marker.write_text(data)
                    os.utime(marker, (now + 60, now + 60))
                    self.assertEqual(get("/ops/backup-status"), observed)
                monitor.public_deadline(self.receipts, now + 3600)
                self.assertEqual(get("/ops/backup-status"), observed)
                marker.unlink()
                marker.mkdir()
                self.assertEqual(get("/ops/backup-status"), observed)
                marker.rmdir()
                monitor.publish_status(self.receipts, ["receipt_missing"], int(time.time()) + 300)
                self.assertEqual(get("/ops/backup-status"), observed)
                monitor.publish_status(self.receipts, [], int(time.time()) + 300)
                self.assertIn(HEALTHY, get("/ops/backup-status")[1])
            except Exception as error:
                error.add_note(log.read_text()[-6000:])
                raise
            finally:
                caddy.terminate()
