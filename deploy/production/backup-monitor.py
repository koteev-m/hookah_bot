"""Read backup evidence and publish an expiring, redacted Keyword-monitor response."""

import argparse
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import signal
import subprocess
import sys
import tempfile
import time

import backup_points as backup
from production_profile import Refused, require, sync_directory
from simple_staging import atomic

SPOOL = Path("/var/lib/hookah-production/scheduled")
STATUS = Path("/var/lib/hookah-production/backup-monitor")
SSH_COMMAND = "hookah-backup-monitor-v1"
INTERVAL = 300
CHECK_TIMEOUT = 90
SLOT = 6 * 3600
GRACE = 2 * 3600
PIN = re.compile(r"[a-f0-9]{64}")
OBSERVATION_KEYS = {"observed", "slot", "point", "pin", "external", "rotation", "restore", "hold", "pending"}


class ObservationTimeout(Exception):
    pass


def due_slot(now):
    return (now - GRACE) // SLOT * SLOT


def slot_points(directory, slot):
    start = datetime.fromtimestamp(slot, timezone.utc).strftime(backup.STAMP)
    end = datetime.fromtimestamp(slot + SLOT, timezone.utc).strftime(backup.STAMP)
    return sorted(p for p in directory.iterdir()
                  if backup.NAME.fullmatch(p.name) and start <= p.name < end)


def external_rotation(directory, receipts, now):
    names = sorted(p.name for p in directory.iterdir() if backup.NAME.fullmatch(p.name))
    # Let the existing half-hour pull complete before reporting an overdue removal.
    cutoff = datetime.fromtimestamp(now - 7 * 86400 - backup.EXTERNAL_ROTATION_GRACE_SECONDS, timezone.utc).strftime(backup.STAMP)
    overdue = {n for n in names[:-2] if n < cutoff}
    if not overdue:
        return True
    qualified = receipts / "qualified.sha256"
    backup.private_file(qualified)
    pins = {}
    for row in qualified.read_text().splitlines():
        match = re.fullmatch(r"([a-f0-9]{64})  (full-[0-9]{8}T[0-9]{6}Z)", row)
        require(match and match[2] not in pins, "invalid restore qualification pins")
        pins[match[2]] = match[1]
    require(len(pins) == 2, "two qualification pins required")
    for name, pin in pins.items():
        backup.verified(directory / name, pin)
    return not overdue.difference(pins)


def restore_result(receipts, evidence, slot, now):
    proof = receipts / "release-restore.json"
    if not os.path.lexists(proof):
        return "missing"
    backup.private_file(proof)
    doc = json.loads(proof.read_bytes())
    tools = backup.media_backup.recovery_tools(Path(__file__).resolve().parents[2])
    completed = doc.get("completed")
    if (doc.get("result") != "PASS" or doc.get("tools") != tools
            or any(doc.get(k) != v for k, v in evidence.items())
            or type(completed) not in (int, float)
            or not backup.timestamp(evidence["point"]) <= completed <= now):
        return "missing"
    return "current" if completed <= slot + GRACE else "late"


def observe_mac(volume_uuid, receipts, now):
    slot = due_slot(now)
    result = dict(observed=now, slot=slot, point=None, pin=None, external="unverified",
                  rotation="unverified", restore="missing", hold=True, pending=True)
    try:
        backup.private_directory(receipts)
        result["hold"] = os.path.lexists(receipts / "release-hold")
        result["pending"] = any(os.path.lexists(receipts / name)
                                for name in ("restore-pending", "on-demand/restore-pending",
                                             "participation/restore-pending"))
        disk = backup.external_disk(volume_uuid)
        directory = backup.VOLUME / "Hookah-Production-Scheduled"
        backup.private_directory(directory)
        dev = Path(disk["DeviceNode"]).stat().st_rdev
        require(directory.stat().st_dev == dev, "external mount changed")
        points = slot_points(directory, slot)
        if not points:
            result["external"] = "missing"
        elif len(points) == 1:
            name = points[0].name
            result["point"] = name
            backup.members(points[0])
            receipt = receipts / (name + ".sha256")
            if not os.path.lexists(receipt):
                result["external"] = "receipt_missing"
            else:
                evidence = backup.external_point(directory, receipts, name)
                result.update(external="verified", pin=evidence["pin"])
                try:
                    result["restore"] = restore_result(receipts, evidence, slot, now)
                except (OSError, ValueError, Refused):
                    result["restore"] = "missing"
        try:
            result["rotation"] = "verified" if external_rotation(directory, receipts, now) else "overdue"
        except (OSError, ValueError, Refused):
            result["rotation"] = "unverified"
        require(backup.external_disk(volume_uuid)["DeviceNode"] == disk["DeviceNode"]
                and directory.stat().st_dev == dev, "external mount changed")
    except (OSError, ValueError, KeyError, AttributeError, subprocess.SubprocessError, Refused):
        result.update(external="unverified", pin=None, rotation="unverified", restore="missing")
    return result


def validate_report(doc, now):
    require(isinstance(doc, dict) and doc.keys() == OBSERVATION_KEYS, "invalid observation")
    observed = doc["observed"]
    require(type(observed) is int and now - INTERVAL < observed <= now + 10
            and type(doc["slot"]) is int and doc["slot"] == due_slot(now), "stale or mismatched observation")
    require(all(type(doc[name]) is bool for name in ("hold", "pending"))
            and doc["rotation"] in ("verified", "overdue", "unverified")
            and doc["external"] in ("unverified", "missing", "receipt_missing", "verified")
            and doc["restore"] in ("missing", "current", "late"), "invalid observation state")
    name, pin = doc["point"], doc["pin"]
    require(name is None or (isinstance(name, str) and backup.NAME.fullmatch(name)
            and doc["slot"] <= backup.timestamp(name) < doc["slot"] + SLOT), "invalid observed point")
    require((doc["external"] == "verified" and name and isinstance(pin, str) and PIN.fullmatch(pin))
            or (doc["external"] != "verified" and pin is None and doc["restore"] == "missing"),
            "invalid independent receipt")


def evaluate(doc, now, spool, service_result):
    validate_report(doc, now)
    problems = []
    points = slot_points(spool, doc["slot"])
    if len(points) != 1:
        problems.append("server_copy_missing" if not points else "server_slot_ambiguous")
    else:
        try:
            source_pin = backup.verified(points[0])
        except (OSError, Refused):
            problems.append("server_copy_unverified")
        else:
            if doc["external"] != "verified":
                problems.append({"missing": "transfer_missing", "receipt_missing": "receipt_missing",
                                 "unverified": "external_unverified"}[doc["external"]])
            elif (doc["point"], doc["pin"]) != (points[0].name, source_pin):
                problems.append("receipt_source_mismatch")
    if service_result != "success":
        # A service failure with a published copy may be after capture, including retention.
        problems.append("server_rotation_unverified" if points else "server_cycle_failed")
    if doc["rotation"] != "verified":
        problems.append("mac_rotation_" + doc["rotation"])
    if doc["restore"] != "current":
        problems.append("qualification_" + doc["restore"])
    if doc["pending"]:
        problems.append("restore_pending")
    return problems


def public_deadline(directory, expires):
    # Caddy 2.6 reads the expiry from the empty marker's mtime without rendering its content.
    with tempfile.NamedTemporaryFile(dir=directory, delete=False) as out:
        temporary = Path(out.name)
        try:
            os.fchmod(out.fileno(), 0o640)
            os.utime(out.fileno(), (expires, expires))
            os.fsync(out.fileno())
            os.replace(temporary, directory / "status.txt")
            sync_directory(directory)
        finally:
            temporary.unlink(missing_ok=True)


def publish_status(directory, problems, expires, *, observed=0, hold=None):
    backup.private_directory(directory)
    if problems:
        public_deadline(directory, 0)
    # Persist the replay watermark before exposing a new healthy response.
    atomic(directory / "diagnostic.json", dict(problems=problems, expires=expires, observed=observed, hold=hold))
    if not problems:
        public_deadline(directory, expires)


def receive():
    raw = sys.stdin.buffer.readline(4097)
    with backup.exclusive(STATUS):
        diagnostic = STATUS / "diagnostic.json"
        previous = backup.private_json(diagnostic)["observed"] if diagnostic.exists() else 0
        now = int(time.time())
        observed, expires, hold = previous, now, None
        problems = ["observer_unverified"]
        try:
            require(len(raw) <= 4096 and raw.endswith(b"\n"), "invalid observation frame")
            doc = json.loads(raw)
            validate_report(doc, now)
            if doc["observed"] <= previous:
                return
            service = subprocess.check_output(
                ["/usr/bin/systemctl", "show", "--value", "-p", "Result", "hookah-production-backup.service"],
                text=True, timeout=8).strip()
            problems = evaluate(doc, now, SPOOL, service)
            observed, hold = doc["observed"], doc["hold"]
            expires = min(min(now, observed) + INTERVAL, doc["slot"] + SLOT + GRACE)
        except (OSError, ValueError, subprocess.SubprocessError, Refused, ObservationTimeout):
            pass
        publish_status(STATUS, problems, expires, observed=observed, hold=hold)


def check_timeout(_signum, _frame):
    raise ObservationTimeout("backup observation timed out")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_subparsers(dest="mode", required=True)
    client = modes.add_parser("send")
    client.add_argument("volume_uuid")
    client.add_argument("receipts", type=Path)
    modes.add_parser("receive")
    args = parser.parse_args()
    signal.signal(signal.SIGALRM, check_timeout)
    signal.alarm(CHECK_TIMEOUT)
    try:
        if args.mode == "receive":
            receive()
            return
        report = observe_mac(args.volume_uuid, args.receipts, int(time.time()))
        subprocess.run(["/usr/bin/ssh", "-T", "-o", "BatchMode=yes", "-o", "ConnectTimeout=8",
                        "ht-production-backup-read", SSH_COMMAND],
                       input=json.dumps(report) + "\n", text=True, timeout=CHECK_TIMEOUT, check=True)
    finally:
        signal.alarm(0)


if __name__ == "__main__":
    main()
