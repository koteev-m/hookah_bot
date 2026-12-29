"""Rehearse production recovery from two PostgreSQL 17 points and from a stale point alone."""
import argparse
from contextlib import contextmanager, nullcontext
import hashlib
import io
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time
from unittest.mock import patch
from uuid import UUID

from production_profile import (BILLING_CORRECTIONS_CONTRACT, BILLING_CORRECTIONS_SCHEMA, MENU_ITEM_PHOTO_SCHEMA, VENUE_BRANDING_SCHEMA, PROFILE, ROOT, Refused,
                                recovery_admission_sql, require, require_empty_enrollment, strict_transition)

sys.path.insert(0, str(PROFILE))
import media_backup
import backup_points
import production_traffic as traffic
import restore_test as recovery


def sha(data):
    return hashlib.sha256(data).hexdigest()


def wait_postgres(cid, *, tcp=False):
    args = ["docker", "exec", cid, "pg_isready", "-q", "-U", "postgres"]
    deadline = time.monotonic() + 60
    while subprocess.run(args + (["-h", "127.0.0.1"] if tcp else []), capture_output=True).returncode:
        require(time.monotonic() < deadline, "fixture PostgreSQL startup timeout")
        time.sleep(0.3)


def sql(cid, query):
    return recovery.docker("exec", "-i", cid, "psql", "-XqAtw", "-v", "ON_ERROR_STOP=1",
                           "-U", "postgres", "-d", "hookah_prod", payload=query.encode())


def migrate_source(root, cid, schema):
    libs = ROOT / "backend/app/build/install/app/lib"
    require(any(libs.glob("flyway-core-*.jar")), "run :backend:app:installDist first")
    port = recovery.docker("port", cid, "5432/tcp").removeprefix("127.0.0.1:")
    require(port.isdecimal(), "source fixture must bind to loopback")
    java = root / "Migrate.java"
    java.write_text("""import org.flywaydb.core.Flyway;
class Migrate {
    public static void main(String[] args) {
        Flyway.configure().dataSource(args[0], "hookah_app", "synthetic-app")
            .locations("classpath:db/migration/postgresql").target(args[1]).load().migrate();
    }
}""")
    subprocess.run(["java", "-cp", str(libs / "*"), java, f"jdbc:postgresql://127.0.0.1:{port}/hookah_prod", str(schema)],
                   check=True, stdout=subprocess.DEVNULL)


@contextmanager
def migrated_source(root, image, schema=143):
    cid = recovery.docker("run", "--pull", "never", "-d", "--platform", "linux/amd64",
                          "--tmpfs", "/var/lib/postgresql/data", "-e", "POSTGRES_PASSWORD=synthetic-fixture",
                          "-e", "POSTGRES_DB=hookah_prod", "-p", "127.0.0.1::5432", image)
    try:
        wait_postgres(cid, tcp=True)
        sql(cid, "CREATE ROLE hookah_app LOGIN PASSWORD 'synthetic-app'; ALTER DATABASE hookah_prod OWNER TO hookah_app")
        if schema != 143:
            migrate_source(root, cid, schema)
            yield cid
            return
        traffic.check_successor_database(cid, pristine=True)
        sql(cid, "CREATE ROLE obsolete_custodian NOLOGIN")
        try:
            traffic.check_successor_database(cid, pristine=True)
        except Refused:
            pass
        else:
            raise AssertionError("successor accepted an inherited role")
        sql(cid, "DROP ROLE obsolete_custodian")
        migrate_source(root, cid, schema)
        traffic.check_successor_database(cid, pristine=False)
        with traffic.host.operator_lock(root / "open"), traffic.successor_binding_window(cid):
            writer = subprocess.run(["docker", "exec", "-i", cid, "psql", "-XqAtw", "-v", "ON_ERROR_STOP=1",
                                     "-v", "VERBOSITY=verbose", "-U", "hookah_app", "-d", "hookah_prod"],
                                    input="SET lock_timeout='250ms'; UPDATE loyalty_payment_policy SET first_item_id=2;",
                                    capture_output=True, text=True, timeout=10)
            require(writer.returncode and "55P03" in writer.stderr and "lock timeout" in writer.stderr,
                    "concurrent writer was not fenced by successor registration")
        sql(cid, "UPDATE loyalty_payment_policy SET first_item_id=2")
        try:
            traffic.check_successor_database(cid, pristine=False)
        except Refused:
            pass
        else:
            raise AssertionError("successor accepted a non-bootstrap loyalty policy")
        sql(cid, "UPDATE loyalty_payment_policy SET first_item_id=1")
        yield cid
    finally:
        recovery.docker("rm", "-f", cid)


class SyntheticStorage:
    def get_object(self, *, Bucket, Key):
        require(Bucket == media_backup.PRODUCTION_BUCKET, "unexpected fixture bucket")
        return {"Body": io.BytesIO(Key.encode())}


def rehearse_online(root, cid, recipient, identity, image, key, *, schema=143):
    """Exercise publication and restore with real writers, pg_dump and age, using a synthetic object store."""
    root.mkdir(mode=0o700, exist_ok=True)
    sql(cid, "CREATE TABLE online_backup_probe(n int); GRANT SELECT ON online_backup_probe TO hookah_app")
    plan = root / "online-plan"
    environment = {"APP_VERSION": traffic.profile.CUMULATIVE_TARGET["revision"]} if schema == 149 else {}
    doc = {"x-hookah-schema": schema, "services": {"backend": {"environment": environment}}}
    if schema == 149:
        doc["services"]["backend"]["image"] = traffic.profile.CUMULATIVE_TARGET["image"]
        doc["x-hookah-transition"] = {"from": traffic.profile.CUMULATIVE_SOURCE, "to": traffic.profile.CUMULATIVE_TARGET}
    plan.write_text(json.dumps(doc))
    export = media_backup.snapshot

    @contextmanager
    def concurrent(target, **kwargs):
        with export(target, **kwargs) as frozen:
            sql(cid, "INSERT INTO online_backup_probe VALUES (1)")
            yield frozen

    class Storage:
        fault = ""

        def get_object(self, *, Bucket, Key):
            data = Key.encode()
            if Key == key and self.fault == "corrupt":
                data = b"!" * len(data)
            return {"Body": io.BytesIO(data), "ETag": '"original"'}

        def head_object(self, *, Bucket, Key, IfMatch):
            require(IfMatch == '"original"' and Bucket == media_backup.PRODUCTION_BUCKET, "conditional R2 check missing")
            if Key == key:
                if self.fault == "removed":
                    raise FileNotFoundError("deleted after GET")
                if self.fault == "replaced":
                    raise OSError("precondition failed after replacement")
                if self.fault == "hidden":
                    sql(cid, f"UPDATE venue_info_section_media SET is_visible=false WHERE object_key='{key}'")
            return {"ETag": IfMatch, "ContentLength": len(Key)}

    client = Storage()
    cli_output = subprocess.check_output

    def output(cmd, **kwargs):
        if cmd[:3] == ["docker", "inspect", "--format"]:
            return (image + "\n").encode()
        return cli_output(cmd, **kwargs)

    with patch.object(media_backup.host, "operator_lock", return_value=nullcontext()), \
            patch.object(media_backup.host, "lock_args", return_value={}), \
            patch.object(media_backup.host, "database_space", return_value=(root, 16*1024**2, 0)), \
            patch.object(media_backup, "backup_target", return_value=(cid, "running", "true")), \
            patch.object(media_backup, "snapshot", concurrent), patch.object(media_backup, "storage_client", return_value=client), \
            patch.object(subprocess, "check_output", side_effect=output):
        spool, disk, receipts = (root / name for name in ("online-spool", "online-external", "online-receipts"))
        for folder in (spool, disk, receipts):
            folder.mkdir(mode=0o700)
        recipient_file = receipts / "recipient"
        recipient_file.write_text(recipient)
        with patch.object(media_backup, "snapshot", export):
            backup_points.create(plan, recipient_file, spool, receipts / "qualified.sha256")
        backup_points.create(plan, recipient_file, spool, receipts / "qualified.sha256", on_demand=True)
        demand = spool / backup_points.ON_DEMAND
        name = backup_points.newest(demand)
        backup_points.pull_point(str(demand) + "/", disk, receipts, name)
        proof = backup_points.external_point(disk, receipts, name)
        point = disk / name
        require(proof["pin"] == backup_points.verified(demand / name) and proof["schema"] == str(schema),
                "on-demand off-site receipt does not bind the source")
        recovery.verify_archive(point, image)
        recovery.coordinate(point)
        sql(cid, "CREATE DATABASE online_restored OWNER hookah_app")
        restore_sql = ["exec", "-i", cid, "psql", "-XqAtw", "-v", "ON_ERROR_STOP=1", "-U", "postgres", "-d", "online_restored"]
        recovery.load_database(point, identity, cid, "online_restored", restore_sql)
        require(recovery.docker(*restore_sql, payload=b"SELECT count(*) FROM online_backup_probe") == "0"
                and sql(cid, "SELECT count(*) FROM online_backup_probe") == "1", "dump includes a post-snapshot write")
        rows = media_backup.inventory(recovery.docker(*restore_sql, payload=media_backup.inventory_sql(schema).encode()),
                                      schema)
        require(key in rows, "missing fixture media")
        counts = media_backup.restore(point, identity, rows, rows)
        require(counts["selected"] + counts["excluded"] == len(rows), "incomplete online archive")
        sql(cid, "DROP DATABASE online_restored")
        for fault, cause in [("corrupt", "checksum mismatch"), ("removed", "deleted after GET"),
                             ("replaced", "precondition failed"), ("hidden", "required media changed")]:
            client.fault = fault
            failed = root / ("online-" + fault)
            try:
                media_backup.backup(plan, failed, recipient, False, online=True)
            except (OSError, Refused) as exc:
                require(cause in str(exc), "unexpected online failure boundary")
            else:
                raise AssertionError("unsafe online point accepted")
            require(not (failed / "SHA256SUMS").exists(), "failed online point was published")
    sql(cid, f"UPDATE venue_info_section_media SET is_visible=true WHERE object_key='{key}'; DROP TABLE online_backup_probe")
    print("PASS online snapshot + independent writer, encrypted PG and media restore, four refusal cases")
    return point


def rehearse_repair(root, cid, recipient, live_key, denied_keys):
    objects = {}
    class PrivateStorage:
        def put_object(self, *, Bucket, Key, IfNoneMatch, Body, ContentType, CacheControl):
            require(Bucket == media_backup.PRODUCTION_BUCKET and IfNoneMatch == "*" and Key not in objects,
                    "cannot overwrite a private object")
            require(CacheControl == "no-store" and ContentType == "image/jpeg", "wrong object metadata")
            objects[Key] = Body
        def get_object(self, *, Bucket, Key):
            require(Bucket == media_backup.PRODUCTION_BUCKET, "wrong bucket")
            return {"Body": io.BytesIO(objects[Key])}

    plan, source = root / "repair-plan", root / "repair-bytes"
    plan.write_text(json.dumps({"services": {"backend": {"environment": {}}}}))
    with patch.object(traffic, "GATE", root / "open"), patch.object(traffic, "check_edge_closed"), \
            patch.object(media_backup, "backup_target", return_value=(cid, "stopped", "true")), \
            patch.object(media_backup, "storage_client", return_value=PrivateStorage()):
        for key, data, valid in [(live_key, b"corrupt", False), (live_key, live_key.encode(), True),
                                 (live_key, live_key.encode(), False), *((k, k.encode(), False) for k in denied_keys)]:
            source.write_bytes(data)
            try:
                media_backup.repair_object(plan, recipient, key, source)
            except Refused:
                require(not valid, "current object repair failed")
            else:
                require(valid, "unsafe private repair accepted")
        require(objects == {live_key: live_key.encode()}, "repair changed other objects")
    print("PASS authoritative PostgreSQL private repair, checksum, conditional create, tombstones and hidden media")


def capture(point, cid, recipient, image, *, include_bytes, schema=143):
    point.mkdir()
    members = ["database.dump.age", "postgres-image", "schema-version"]
    with patch.object(media_backup, "storage_client", return_value=SyntheticStorage()):
        media_backup.capture(cid, {}, point, recipient, True, not include_bytes, expected_schema=schema)
    (point / "postgres-image").write_text(image + "\n")
    (point / "schema-version").write_text(f"{schema}\n")
    if include_bytes:
        members.append("media.tar.age")
    coordinate = sql(cid, "SELECT system_identifier,oid,timeline_id,pg_current_wal_insert_lsn() "
                          "FROM pg_control_system(),pg_control_checkpoint(),pg_database WHERE datname=current_database()")
    (point / "source-coordinate").write_text(coordinate + "\n")
    members.append("source-coordinate")
    manifest = "".join(f"{sha((point / member).read_bytes())}  {member}\n" for member in members).encode()
    (point / "SHA256SUMS").write_bytes(manifest)
    return sha(manifest)


def rehearse(root, image):
    identity = root / "fixture.agekey"
    subprocess.run(["age-keygen", "-o", identity], check=True, stderr=subprocess.DEVNULL)
    recipient = subprocess.check_output(["age-keygen", "-y", identity], text=True).strip()
    byte_point, metadata = root / "bytes", root / "metadata"
    keys = [f"venue-info/{UUID(int=n)}.jpg" for n in range(1, 6)]
    with migrated_source(root, image) as cid:
        venue = sql(cid, "INSERT INTO venues(name,status) VALUES('Fixture','PUBLISHED') RETURNING id")
        sql(cid, f"INSERT INTO venue_subscriptions(venue_id,status) VALUES ({venue},'ACTIVE') "
                 "ON CONFLICT (venue_id) DO UPDATE SET status='ACTIVE'")
        section = sql(cid, f"INSERT INTO venue_info_sections(venue_id,title,section_type) VALUES ({venue},'Fixture','text') RETURNING id")

        def upload(key):
            public = Path(key).stem
            sql(cid, "INSERT INTO venue_info_section_media(section_id,media_type,telegram_file_id,public_id,source_type,"
                     f"object_key,status,size_bytes,checksum_sha256) VALUES ({section},'image','','{public}','OBJECT_STORAGE',"
                     f"'{key}','READY',{len(key)},'{sha(key.encode())}'); "
                     "INSERT INTO venue_info_media_cleanup(object_key,public_id,actor_id,venue_id,section_id) "
                     f"VALUES('{key}','{public}',42,{venue},{section})")

        for key in keys[:4]:
            upload(key)
        rehearse_online(root, cid, recipient, identity, image, keys[0])
        sql(cid, f"INSERT INTO users(telegram_user_id) VALUES(42); INSERT INTO venue_members(venue_id,user_id,role) "
                 f"VALUES ({venue},42,'OWNER')")
        table = sql(cid, f"INSERT INTO venue_tables(venue_id,table_number) VALUES({venue},1) RETURNING id")
        session = sql(cid, "INSERT INTO table_sessions(venue_id,table_id,started_at,last_activity_at,expires_at,status) "
                           f"VALUES({venue},{table},now(),now(),now()+interval '1 hour','ACTIVE') RETURNING id")
        shared = sql(cid, f"INSERT INTO tab(venue_id,table_session_id,type) VALUES({venue},{session},'SHARED') RETURNING id")
        sql(cid, f"INSERT INTO tab_member(tab_id,user_id,role) VALUES({shared},42,'MEMBER')")
        try:
            require_empty_enrollment(cid, 143)
        except Refused:
            pass
        else:
            raise AssertionError("ordinary bind accepted an unmarked populated database")
        export_snapshot = media_backup.snapshot
        @contextmanager
        def concurrent_change(target, **kwargs):
            with export_snapshot(target, **kwargs) as frozen:
                sql(target, f"UPDATE venue_info_section_media SET is_visible=false WHERE object_key='{keys[0]}'")
                require(sql(target, f"SELECT is_visible FROM venue_info_section_media WHERE object_key='{keys[0]}'") == "f",
                        "concurrent transaction did not commit the visibility change")
                yield frozen
        with patch.object(media_backup, "snapshot", concurrent_change):
            old_pin = capture(byte_point, cid, recipient, image, include_bytes=True)
        sql(cid, f"UPDATE venue_info_section_media SET is_visible=true WHERE object_key='{keys[0]}'; "
                 f"DELETE FROM tab_member WHERE tab_id={shared}; UPDATE tab SET status='CLOSED' WHERE id={shared}; "
                 f"UPDATE table_sessions SET status='ENDED',ended_at=now() WHERE id={session}")
        removed = f"object_key IN ('{keys[1]}','{keys[3]}')"
        sql(cid, f"UPDATE venue_info_section_media SET status='DELETED',deleted_at=now() WHERE {removed}; "
                 f"UPDATE venue_info_media_cleanup SET due_at=now() WHERE {removed}; "
                 f"UPDATE venue_info_section_media SET is_visible=FALSE WHERE object_key='{keys[2]}'")
        sql(cid, f"DELETE FROM venue_members WHERE venue_id={venue} AND user_id=42")
        upload(keys[4])
        rehearse_repair(root, cid, recipient, keys[0], keys[1:4])
        new_pin = capture(metadata, cid, recipient, image, include_bytes=False)

    # The source container and its database no longer exist. Recover solely from the two points.
    state = root / "hookah-production-restore"
    try:
        subprocess.run(["bash", PROFILE / "restore-test.sh", byte_point, identity, image, "--point-sha256", old_pin,
                        "--metadata-point", metadata, "--metadata-sha256", new_pin, "--keep-quarantine"],
                       env=dict(os.environ, XDG_STATE_HOME=str(root)), check=True)
        receipt, = state.glob("*-quarantine.json")
        record = json.loads(receipt.read_bytes())
        require((record["point_sha256"], record["metadata_sha256"]) == (old_pin, new_pin), "wrong recovery receipt")
        recovered = "ht-restore-" + record["attempt"]
        recovery.docker("restart", recovered)
        wait_postgres(recovered)
        require(recovery.docker("inspect", "--format", "{{.HostConfig.NetworkMode}}", recovered) == "none", "recovery has a network")
        require(sql(recovered, "SELECT object_key,encode(sha256(content),'hex') FROM hookah_recovery.objects") ==
                keys[0] + "|" + sha(keys[0].encode()), "incorrect recovered bytes")
        require(sql(recovered, "SELECT count(*) FROM venue_info_media_cleanup WHERE due_at IS NOT NULL") == "2" and
                sql(recovered, "SELECT count(*) FROM venue_info_section_media WHERE status='READY' AND is_visible") == "2",
                "lost latest metadata or tombstones")
        denied = subprocess.run(["docker", "exec", recovered, "psql", "-Xqw", "-U", "hookah_app", "-d", "hookah_prod",
                                 "-c", "SELECT 1"], capture_output=True)
        require(denied.returncode != 0 and b"not permitted to log in" in denied.stderr, "unexpected application login result")
        recovery.cleanup(receipt, recovery.docker("info", "--format", "{{.ID}}"))

        # Recover only the pre-revocation point. It claims that the deleted file and former owner are current.
        subprocess.run(["bash", PROFILE / "restore-test.sh", byte_point, identity, image, "--point-sha256", old_pin,
                        "--keep-quarantine"], env=dict(os.environ, XDG_STATE_HOME=str(root)), check=True)
        receipt, = state.glob("*-quarantine.json")
        archive = "ht-restore-" + json.loads(receipt.read_bytes())["attempt"]
        recovery.docker("restart", archive)
        wait_postgres(archive)
        require(sql(archive, "SELECT count(*) FROM venue_members WHERE role='OWNER' AND user_id=42") == "1",
                "fixture lost the stale grant")
        require(sql(archive, "SELECT count(*) FROM tab_member m JOIN tab t ON m.tab_id=t.id "
                             "WHERE m.user_id=42 AND t.type='SHARED' AND t.status='ACTIVE'") == "1",
                "fixture did not restore the former shared bill participant")
        require(sql(archive, f"SELECT is_visible FROM venue_info_section_media WHERE object_key='{keys[0]}'") == "t",
                "pg_dump and R2 inventory did not observe the same snapshot")
        require(sql(archive, f"SELECT count(*) FROM hookah_recovery.objects WHERE object_key='{keys[1]}'") == "1",
                "fixture lost the stale archived object")
        require(recovery.docker("inspect", "--format", "{{.HostConfig.NetworkMode}}", archive) == "none"
                and sql(archive, "SELECT to_regnamespace('hookah_recovery') IS NULL") == "f"
                and sql(archive, "SELECT rolcanlogin FROM pg_roles WHERE rolname='hookah_app'") == "f",
                "archive became a serving target")
        refused = subprocess.run(["docker", "exec", archive, "psql", "-Xqw", "-U", "hookah_app", "-d", "hookah_prod",
                                  "-c", "SELECT content FROM hookah_recovery.objects LIMIT 1"], capture_output=True)
        require(refused.returncode and b"not permitted to log in" in refused.stderr and not refused.stdout,
                "archive app login or byte disclosure")
        admission = (PROFILE / "recovery-admission.sql").read_text()
        require(sql(archive, admission) == "", "pre-revocation snapshot passed admission")
        with migrated_source(root, image) as replacement:
            require_empty_enrollment(replacement, 143)
            require(bool(re.fullmatch(r"[0-9A-F]+/[0-9A-F]+", sql(replacement, admission))), "fresh admission failed")
            sql(replacement, "INSERT INTO venues(name,status) VALUES('Reconciled venue','DRAFT'); "
                             "INSERT INTO users(telegram_user_id) VALUES(42);")
            venue = sql(replacement, "SELECT id FROM venues WHERE name='Reconciled venue'")
            sql(replacement, f"INSERT INTO venue_members(venue_id,user_id,role) VALUES({venue},42,'OWNER')")
            require(sql(replacement, admission) == "", "copied venue authority passed admission")
            sql(replacement, "DELETE FROM venue_members")
            require(bool(sql(replacement, admission)), "reconciled users cannot be retained without historical grants")
            table = sql(replacement, f"INSERT INTO venue_tables(venue_id,table_number) VALUES({venue},1) RETURNING id")
            session = sql(replacement, "INSERT INTO table_sessions(venue_id,table_id,started_at,last_activity_at,expires_at,status) "
                                       f"VALUES({venue},{table},now(),now(),now()+interval '1 hour','ACTIVE') RETURNING id")
            require(not sql(replacement, admission), "active guest session can recreate a personal tab")
            for kind in ("PERSONAL", "SHARED"):
                tab = sql(replacement, "INSERT INTO tab(venue_id,table_session_id,type,owner_user_id) "
                                       f"VALUES({venue},{session},'{kind}',42) RETURNING id")
                sql(replacement, f"INSERT INTO tab_member(tab_id,user_id,role) VALUES({tab},42,'MEMBER')")
            sql(replacement, "UPDATE table_sessions SET status='ENDED',ended_at=now()")
            require(not sql(replacement, admission), "active historical tab still grants member access")
            sql(replacement, "UPDATE tab SET status='CLOSED',owner_user_id=NULL")
            order = sql(replacement, "INSERT INTO orders(venue_id,table_id,table_session_id,status,closed_at) "
                                     f"VALUES({venue},{table},{session},'CLOSED',now()) RETURNING id")
            sql(replacement, "INSERT INTO order_batches(order_id,source,status,items_snapshot,tab_id) "
                             f"""VALUES({order},'MINIAPP','DELIVERED','[{{"price":350}}]',{tab})""")
            require(not sql(replacement, admission), "historical membership still grants guest support order context")
            sql(replacement, "DELETE FROM tab_member")
            sql(replacement, "UPDATE tab SET owner_user_id=42 WHERE type='PERSONAL'")
            require(not sql(replacement, admission), "old personal owner can still confer guest visit attribution")
            sql(replacement, "UPDATE tab SET owner_user_id=NULL")
            require(bool(sql(replacement, admission)) and sql(replacement, "SELECT count(*) FROM tab WHERE status='CLOSED'") == "2"
                    and sql(replacement, f"SELECT items_snapshot->0->>'price' FROM order_batches WHERE order_id={order}") == "350",
                    "closed financial history must survive admission without granting access")
    finally:
        for receipt in state.glob("*.json"):
            recovery.cleanup(receipt, recovery.docker("info", "--format", "{{.ID}}"))


def rehearse_menu_photos(root, image):
    identity = root / "menu-fixture.agekey"
    subprocess.run(["age-keygen", "-o", identity], check=True, stderr=subprocess.DEVNULL)
    recipient = subprocess.check_output(["age-keygen", "-y", identity], text=True).strip()
    point, metadata = root / "menu-bytes", root / "menu-metadata"
    schema = MENU_ITEM_PHOTO_SCHEMA
    live, deleted, replaced, stopped, hidden, current = [f"venue-info/{UUID(int=n)}.jpg" for n in range(21, 27)]

    with migrated_source(root, image, 147) as cid:
        legacy = {}
        legacy_key = f"venue-info/{UUID(int=20)}.jpg"
        venue = sql(cid, "INSERT INTO venues(name,status) VALUES('Legacy fixture','PUBLISHED') RETURNING id")
        section = sql(cid, f"INSERT INTO venue_info_sections(venue_id,title,section_type) "
                           f"VALUES ({venue},'Legacy','text') RETURNING id")
        sql(cid, f"INSERT INTO venue_subscriptions(venue_id,status) VALUES ({venue},'ACTIVE') "
                 "ON CONFLICT (venue_id) DO UPDATE SET status='ACTIVE'; "
                 "INSERT INTO venue_info_section_media(section_id,media_type,telegram_file_id,public_id,source_type,"
                 f"object_key,status,size_bytes,checksum_sha256) VALUES ({section},'image','','{Path(legacy_key).stem}',"
                 f"'OBJECT_STORAGE','{legacy_key}','READY',{len(legacy_key)},'{sha(legacy_key.encode())}'); "
                 "INSERT INTO venue_info_media_cleanup(object_key,public_id,actor_id,venue_id,section_id) "
                 f"VALUES('{legacy_key}','{Path(legacy_key).stem}',42,{venue},{section})")
        for old_schema in (147, 148):
            if old_schema == 148:
                migrate_source(root, cid, old_schema)
            old_point = root / f"menu-legacy-{old_schema}"
            legacy[old_point] = capture(old_point, cid, recipient, image, include_bytes=True, schema=old_schema)
        migrate_source(root, cid, schema)
        rehearse_online(root / "v149-online", cid, recipient, identity, image, legacy_key, schema=schema)
        sql(cid, "DELETE FROM venue_info_section_media; DELETE FROM venue_info_media_cleanup; "
                 f"DELETE FROM venues WHERE id={venue}")
        admission = recovery_admission_sql(schema)
        require(bool(sql(cid, admission)), "clean current schema was refused")
        sql(cid, f"INSERT INTO menu_item_photo_cleanup(object_key, due_at, deleted_at) VALUES ('{deleted}',now(),now())")
        require(not sql(cid, admission), "historical menu-photo journal passed fresh replacement admission")
        sql(cid, "DELETE FROM menu_item_photo_cleanup")

        venue = sql(cid, "INSERT INTO venues(name,status) VALUES('Menu fixture','PUBLISHED') RETURNING id")
        sql(cid, f"INSERT INTO venue_subscriptions(venue_id,status) VALUES ({venue},'ACTIVE') "
                 "ON CONFLICT (venue_id) DO UPDATE SET status='ACTIVE'")
        category = sql(cid, f"INSERT INTO menu_categories(venue_id,name) VALUES ({venue},'Menu') RETURNING id")
        invisible = sql(cid, f"INSERT INTO menu_categories(venue_id,name,is_active) "
                             f"VALUES ({venue},'Hidden',false) RETURNING id")

        def upload(key, item):
            asset = Path(key).stem
            size, checksum = len(key), sha(key.encode())
            sql(cid, f"INSERT INTO menu_item_photo_cleanup(object_key) VALUES ('{key}'); "
                     "INSERT INTO menu_item_photos(id,venue_id,item_id,actor_id,request_id,input_sha256,"
                     "object_key,checksum_sha256,size_bytes,mime_type,status,current_slot) "
                     f"VALUES ('{asset}',{venue},{item},42,'{asset}','{checksum}',"
                     f"'{key}','{checksum}',{size},'image/jpeg','READY',1)")

        items = {}
        for key in (live, deleted, replaced, stopped, hidden):
            items[key] = sql(cid, f"INSERT INTO menu_items(venue_id,category_id,name,price_minor) "
                                  f"VALUES ({venue},{invisible if key == hidden else category},'Item',350) RETURNING id")
            upload(key, items[key])
        before = media_backup.inventory(sql(cid, media_backup.inventory_sql(schema)))
        require(set(before) == set(items) and not before[hidden][3], "menu bytes or hidden item missing from backup inventory")
        with media_backup.snapshot(cid, repair=True):
            writer = subprocess.run(["docker", "exec", "-i", cid, "psql", "-XqAtw", "-v", "ON_ERROR_STOP=1",
                                     "-v", "VERBOSITY=verbose", "-U", "hookah_app", "-d", "hookah_prod"],
                                    input=f"SET lock_timeout='250ms'; UPDATE menu_items SET is_available=false WHERE id={items[live]};",
                                    capture_output=True, text=True, timeout=10)
            require(writer.returncode and "55P03" in writer.stderr, "repair did not fence concurrent menu visibility changes")
        pin = capture(point, cid, recipient, image, include_bytes=True, schema=schema)
        tar = subprocess.check_output(["age", "-d", "-i", identity, point / "media.tar.age"])
        with media_backup.tarfile.open(fileobj=io.BytesIO(tar)) as archive:
            require({m.name: sha(archive.extractfile(m).read()) for m in archive} ==
                    {key: before[key][1] for key in items}, "backup did not retain and verify each menu photo")

        gone = f"object_key IN ('{deleted}','{replaced}')"
        sql(cid, f"UPDATE menu_item_photos SET status='DELETED',current_slot=NULL WHERE {gone}; "
                 f"UPDATE menu_item_photo_cleanup SET due_at=now()+interval '7 days' WHERE {gone}; "
                 f"UPDATE menu_items SET is_available=false WHERE id={items[stopped]}")
        upload(current, items[replaced])
        rehearse_repair(root, cid, recipient, live, (deleted, replaced, stopped, hidden))
        metadata_pin = capture(metadata, cid, recipient, image, include_bytes=False, schema=schema)

    state = root / "hookah-production-restore"
    options = {"env": dict(os.environ, XDG_STATE_HOME=str(root)), "check": True}
    for old_point, old_pin in legacy.items():
        subprocess.run(["bash", PROFILE / "restore-test.sh", old_point, identity, image, "--point-sha256", old_pin,
                        "--release-json"], **options)
    try:
        subprocess.run(["bash", PROFILE / "restore-test.sh", point, identity, image, "--point-sha256", pin,
                        "--metadata-point", metadata, "--metadata-sha256", metadata_pin, "--keep-quarantine"], **options)
        receipt, = state.glob("*-quarantine.json")
        recovered = "ht-restore-" + json.loads(receipt.read_bytes())["attempt"]
        recovery.docker("restart", recovered)
        wait_postgres(recovered)
        require(sql(recovered, "SELECT object_key,encode(sha256(content),'hex') FROM hookah_recovery.objects") ==
                live + "|" + sha(live.encode()), "deleted, replaced or hidden menu photo reappeared")
        require(sql(recovered, "SELECT count(*) FROM menu_item_photo_cleanup WHERE due_at IS NOT NULL") == "2" and
                sql(recovered, f"SELECT status FROM menu_item_photos WHERE object_key='{current}'") == "READY",
                "later menu-photo metadata or tombstones were lost")
        require(sql(recovered, "SELECT NOT rolcanlogin FROM pg_roles WHERE rolname='hookah_app'") == "t" and
                recovery.docker("inspect", "--format", "{{.HostConfig.NetworkMode}}", recovered) == "none",
                "menu photo restore escaped quarantine")
    finally:
        for receipt in state.glob("*.json"):
            recovery.cleanup(receipt, recovery.docker("info", "--format", "{{.ID}}"))
    print("PASS menu item photo inventory, encrypted bytes, isolated V147/V148 restores, V149 later metadata and repair")


def rehearse_branding(root, image):
    identity = root / "branding-fixture.agekey"
    subprocess.run(["age-keygen", "-o", identity], check=True, stderr=subprocess.DEVNULL)
    recipient = subprocess.check_output(["age-keygen", "-y", identity], text=True).strip()
    cold, point, metadata = (root / name for name in ("branding-v149", "branding-v150", "branding-later"))
    source, target = MENU_ITEM_PHOTO_SCHEMA, VENUE_BRANDING_SCHEMA
    contract = strict_transition(source, target)
    legacy, closed, public, replaced, deleted, new = [f"venue-info/{UUID(int=n)}.jpg" for n in range(31, 37)]
    def asset_id(key):
        return Path(key).stem

    def preserved_inventory(cid):
        return recovery.docker("exec", "-i", cid, "psql", "-XqAtw", "-v", "ON_ERROR_STOP=1",
                               "-v", f"cutover_from={source}", "-U", "postgres", "-d", "hookah_prod",
                               payload=(PROFILE / contract.inventory_sql).read_bytes())

    with migrated_source(root, image, source) as cid:
        live_venue = sql(cid, "INSERT INTO venues(name,status) VALUES('Open venue','PUBLISHED') RETURNING id")
        private_venue = sql(cid, "INSERT INTO venues(name,status) VALUES('Closed venue','DRAFT') RETURNING id")
        sql(cid, f"INSERT INTO venue_subscriptions(venue_id,status) VALUES ({live_venue},'ACTIVE') "
                 "ON CONFLICT (venue_id) DO UPDATE SET status='ACTIVE'")
        category = sql(cid, f"INSERT INTO menu_categories(venue_id,name) VALUES ({live_venue},'Menu') RETURNING id")
        item = sql(cid, f"INSERT INTO menu_items(venue_id,category_id,name,price_minor) "
                        f"VALUES ({live_venue},{category},'Item',350) RETURNING id")
        checksum = sha(legacy.encode())
        sql(cid, f"INSERT INTO menu_item_photo_cleanup(object_key) VALUES ('{legacy}'); "
                 "INSERT INTO menu_item_photos(id,venue_id,item_id,actor_id,request_id,input_sha256,"
                 "object_key,checksum_sha256,size_bytes,mime_type,status,current_slot) "
                 f"VALUES ('{asset_id(legacy)}',{live_venue},{item},42,'{asset_id(legacy)}','{checksum}',"
                 f"'{legacy}','{checksum}',{len(legacy)},'image/jpeg','READY',1)")
        before = preserved_inventory(cid)
        cold_pin = capture(cold, cid, recipient, image, include_bytes=True, schema=source)
        migrate_source(root, cid, target)
        require(preserved_inventory(cid) == before, "V150 changed V149 data or historical migrations")
        require(sql(cid, (PROFILE / contract.pristine_sql).read_text()) == "t", "branding is not pristine after migration")

        def upload(key, venue):
            sql(cid, "INSERT INTO venue_branding_assets(id,venue_id,object_key,size_bytes,mime_type,checksum_sha256) "
                     f"VALUES ('{asset_id(key)}',{venue},'{key}',{len(key)},'image/jpeg','{sha(key.encode())}')")

        for key, venue in ((closed, private_venue), (public, live_venue), (replaced, live_venue), (deleted, private_venue)):
            upload(key, venue)
        sql(cid, "INSERT INTO venue_branding(venue_id,revision,accent,crop_x,crop_y,logo_id,cover_id) VALUES "
                 f"({live_venue},1,'warm',50,50,'{asset_id(public)}','{asset_id(replaced)}'),"
                 f"({private_venue},1,'pine',50,50,'{asset_id(closed)}','{asset_id(deleted)}')")
        rows = media_backup.inventory(sql(cid, media_backup.inventory_sql(target)), target)
        require(set(rows) == {legacy, closed, public, replaced, deleted} and
                not rows[closed][3] and rows[public][3] and rows[legacy][3],
                "wrong V150 composed inventory")
        with media_backup.snapshot(cid, repair=True, expected_schema=target):
            writer = subprocess.run(["docker", "exec", "-i", cid, "psql", "-XqAtw", "-v", "ON_ERROR_STOP=1",
                                     "-v", "VERBOSITY=verbose", "-U", "hookah_app", "-d", "hookah_prod"],
                                    input="SET lock_timeout='250ms'; UPDATE venue_branding SET crop_x=20;",
                                    capture_output=True, text=True, timeout=10)
            require(writer.returncode and "55P03" in writer.stderr, "repair did not fence branding changes")
        pin = capture(point, cid, recipient, image, include_bytes=True, schema=target)
        upload(new, live_venue)
        sql(cid, f"UPDATE venue_branding SET cover_id='{asset_id(new)}',revision=2 WHERE venue_id={live_venue}; "
                 f"UPDATE venue_branding SET cover_id=NULL,revision=2 WHERE venue_id={private_venue}; "
                 "UPDATE venue_branding_assets SET due_at=now()+interval '7 days' "
                 f"WHERE object_key IN ('{replaced}','{deleted}')")
        rehearse_repair(root, cid, recipient, public, (closed, replaced, deleted))
        metadata_pin = capture(metadata, cid, recipient, image, include_bytes=False, schema=target)

    state = root / "hookah-production-restore"
    options = {"env": dict(os.environ, XDG_STATE_HOME=str(root)), "check": True}
    for archive, archive_pin in ((cold, cold_pin), (point, pin)):
        subprocess.run(["bash", PROFILE / "restore-test.sh", archive, identity, image, "--point-sha256", archive_pin,
                        "--release-json"], **options)
    try:
        subprocess.run(["bash", PROFILE / "restore-test.sh", point, identity, image, "--point-sha256", pin,
                        "--metadata-point", metadata, "--metadata-sha256", metadata_pin, "--keep-quarantine"], **options)
        receipt, = state.glob("*-quarantine.json")
        recovered = "ht-restore-" + json.loads(receipt.read_bytes())["attempt"]
        results = sql(recovered, "SELECT object_key,encode(sha256(content),'hex') "
                                 "FROM hookah_recovery.objects ORDER BY object_key").splitlines()
        require(results == sorted(f"{key}|{sha(key.encode())}" for key in (legacy, closed, public)),
                "wrong bytes or selection in V150 quarantine")
        require(sql(recovered, "SELECT count(*) FROM venue_branding_assets WHERE due_at IS NOT NULL") == "2" and
                sql(recovered, f"SELECT cover_id FROM venue_branding WHERE venue_id={live_venue}") == asset_id(new),
                "later branding metadata or tombstones were lost")
    finally:
        for receipt in state.glob("*.json"):
            recovery.cleanup(receipt, recovery.docker("info", "--format", "{{.ID}}"))
    print("PASS V149→V150 unchanged data, encrypted recovery, closed branding, suppression and repair")


def rehearse_billing_corrections(root, image):
    identity = root / "billing-fixture.agekey"
    subprocess.run(["age-keygen", "-o", identity], check=True, stderr=subprocess.DEVNULL)
    recipient = subprocess.check_output(["age-keygen", "-y", identity], text=True).strip()
    source, target = VENUE_BRANDING_SCHEMA, BILLING_CORRECTIONS_SCHEMA
    contract = strict_transition(source, target)
    cold, populated = root / "billing-v150", root / "billing-v151"
    media_key = f"venue-info/{UUID(int=91)}.jpg"

    with migrated_source(root, image, source) as cid:
        venue = sql(cid, "INSERT INTO venues(name,status) VALUES('Billing history','DRAFT') RETURNING id")
        asset = str(UUID(int=91))
        sql(cid, f"""INSERT INTO venue_branding_assets(id,venue_id,object_key,size_bytes,mime_type,checksum_sha256)
                    VALUES ('{asset}',{venue},'{media_key}',{len(media_key)},'image/jpeg','{sha(media_key.encode())}');
                    INSERT INTO venue_branding(venue_id,revision,accent,crop_x,crop_y,logo_id)
                    VALUES ({venue},1,'warm',50,50,'{asset}')""")
        def invoice(start, end, price, status):
            return sql(cid, "INSERT INTO billing_invoices(venue_id,period_start,period_end,due_at,"
                       "amount_minor,currency,description,provider,status) "
                       f"VALUES ({venue},'{start}','{end}','{start}',{price},'RUB','fixture','FAKE','{status}') RETURNING id")

        paid = invoice("2026-01-01", "2026-01-31", 12500, "PAID")
        original = invoice("2026-02-01", "2026-02-28", 9500, "OPEN")
        sql(cid, f"""INSERT INTO billing_payments(invoice_id,provider,provider_event_id,
                    amount_minor,currency,status,occurred_at) VALUES
                    ({paid},'FAKE','payment-history',12500,'RUB','SUCCEEDED','2026-01-02')""")
        def preserved():
            return sql(cid, f"\\set cutover_from {source}\n" + (PROFILE / contract.inventory_sql).read_text())

        inventory = preserved()
        media_rows = media_backup.inventory(sql(cid, media_backup.inventory_sql(source)), source)
        cold_pin = capture(cold, cid, recipient, image, include_bytes=True, schema=source)

        migrate_source(root, cid, target)
        require(preserved() == inventory, "V151 changed historical finance, media or Flyway records")
        require(sql(cid, (PROFILE / contract.pristine_sql).read_text()) == "t", "V151 operation ledger is not pristine")
        schema_sql = (PROFILE / BILLING_CORRECTIONS_CONTRACT).read_text()
        require(sql(cid, schema_sql) == "t", "V151 catalog proof failed")
        require(media_backup.inventory(sql(cid, media_backup.inventory_sql(target)), target) == media_rows
                and set(media_rows) == {media_key} and not media_rows[media_key][3],
                "V151 changed the V150 media inventory or private object policy")

        sql(cid, f"UPDATE billing_invoices SET status='VOID' WHERE id={original}")
        replacement = invoice("2026-02-01", "2026-02-28", 11000, "OPEN")
        key = str(UUID(int=151))
        sql(cid, f"""INSERT INTO billing_invoice_corrections(
                    operation_key,invoice_id,actor_user_id,request_fingerprint,replacement_invoice_id)
                    VALUES ('{key}',{original},42,'{'a' * 64}',{replacement})""")
        pin = capture(populated, cid, recipient, image, include_bytes=True, schema=target)
        sql(cid, "ALTER TABLE billing_invoices DROP CONSTRAINT uq_billing_invoices_active_period")
        require(sql(cid, schema_sql) == "f", "V151 schema proof accepted a missing active period constraint")

    assertions = root / "billing-restored.sql"
    assertions.write_text(f"""DO $$ BEGIN
        IF NOT EXISTS (SELECT FROM billing_invoices WHERE id={paid} AND status='PAID' AND amount_minor=12500)
           OR NOT EXISTS (SELECT FROM billing_payments WHERE invoice_id={paid} AND provider_event_id='payment-history'
                          AND amount_minor=12500 AND status='SUCCEEDED')
           OR NOT EXISTS (SELECT FROM billing_invoices WHERE id={original} AND status='VOID' AND amount_minor=9500)
           OR NOT EXISTS (SELECT FROM billing_invoices WHERE id={replacement} AND status='OPEN' AND amount_minor=11000)
           OR NOT EXISTS (SELECT FROM billing_invoice_corrections WHERE operation_key='{key}'
                          AND invoice_id={original} AND actor_user_id=42 AND request_fingerprint='{'a' * 64}'
                          AND replacement_invoice_id={replacement})
        THEN RAISE EXCEPTION 'restored billing history differs'; END IF;
    END $$;
    """)
    options = {"env": dict(os.environ, XDG_STATE_HOME=str(root)), "check": True}
    subprocess.run(["bash", PROFILE / "restore-test.sh", cold, identity, image,
                    "--point-sha256", cold_pin, "--release-json"], **options)
    subprocess.run(["bash", PROFILE / "restore-test.sh", populated, identity, image, assertions,
                    "--point-sha256", pin], **options)
    print("PASS V150→V151 preserved history, catalog proof, unchanged media and encrypted restore of populated ledger")


def browser_points(root, cid, recipient, image):
    # Continue on the populated V158 fixture. The cold snapshot is already retained by the caller.
    contract = strict_transition(158, 160)
    inventory = (PROFILE / contract.inventory_sql).read_text()
    pristine = (PROFILE / contract.pristine_sql).read_text()
    before = sql(cid, inventory)
    migrate_source(root, cid, 159)
    require(sql(cid, inventory) == before and sql(cid, "\\set browser_partial_159 1\n" + pristine) == "t"
            and sql(cid, (PROFILE / "user-identity-schema.sql").read_text()) == "t"
            and sql(cid, (PROFILE / "staff-sessions-schema.sql").read_text()) == "t",
            "unexpected intermediate identity or work session state")
    migrate_source(root, cid, 160)
    physical = (PROFILE / "browser-access-schema.sql").read_text()
    require(sql(cid, inventory) == before and sql(cid, pristine) == "t" and sql(cid, physical) == "t",
            "browser migration changed V158 data or granted access")
    closed, populated = root / "closed160", root / "populated160"
    closed_pin = capture(closed, cid, recipient, image, include_bytes=True, schema=160)
    # Opaque synthetic payloads exercise preservation, not credential validation.
    sql(cid, """
        INSERT INTO users(telegram_user_id) VALUES(4503599627370497);
        INSERT INTO browser_accounts VALUES(17001,'web1','fixture','hash','sealed',42),
            (4503599627370497,'web2',NULL,NULL,NULL,NULL);
        INSERT INTO browser_passkeys VALUES('passkey',4503599627370497,'public',7,false,1);
        INSERT INTO browser_recovery_codes VALUES ('fixture',17001);
        INSERT INTO browser_sessions VALUES ('device',17001,'token-hash',true,1,2,3,2,'verification');
        INSERT INTO browser_challenges VALUES ('challenge',3,'{}');
        UPDATE staff_work_sessions SET browser_device_id='device',browser_logged_out=true WHERE session_id='session';
    """)
    require(sql(cid, pristine) == "f", "populated browser state admitted as pristine")
    assertions = root / "browser-restored.sql"
    assertions.write_text((root / "staff-restored.sql").read_text() + """
        DO $$ BEGIN
          IF NOT EXISTS (SELECT FROM users WHERE telegram_user_id=17001 AND telegram_subject=17001)
            OR NOT EXISTS (SELECT FROM users WHERE telegram_user_id=4503599627370497 AND telegram_subject IS NULL)
            OR NOT EXISTS (SELECT FROM browser_accounts WHERE user_id=17001 AND login_name='fixture'
                AND password_hash='hash' AND totp_cipher='sealed' AND last_step=42)
            OR NOT EXISTS (SELECT FROM browser_passkeys WHERE user_id=4503599627370497
                AND public_key_cose='public' AND signature_count=7)
            OR NOT EXISTS (SELECT FROM staff_work_sessions WHERE browser_device_id='device' AND browser_logged_out)
            OR NOT EXISTS (SELECT FROM browser_recovery_codes WHERE code_hash='fixture')
            OR NOT EXISTS (SELECT FROM browser_challenges WHERE challenge_hash='challenge')
          THEN RAISE EXCEPTION 'restored browser access differs'; END IF;
        END $$;""")
    pin = capture(populated, cid, recipient, image, include_bytes=True, schema=160)
    negative = physical.replace("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;",
                                "BEGIN; DROP INDEX browser_sessions_expiry;").replace("COMMIT;", "ROLLBACK;")
    require(sql(cid, negative) == "f", "missing browser expiry index accepted")
    return ((closed, closed_pin, "--release-json"), (populated, pin, assertions),
            *unified_points(root, cid, recipient, image, populated, pin))


def unified_points(root, cid, recipient, image, cold, cold_pin):
    contract = strict_transition(160, 162)
    source = (PROFILE / contract.source_sql).read_text()
    pristine = (PROFILE / contract.pristine_sql).read_text()
    physical = (PROFILE / "unified-account-schema.sql").read_text()
    visits = (PROFILE / "table-browser-visits-schema.sql").read_text()
    partial = "\\set unified_partial_161 1\n" + pristine
    require(sql(cid, source) == "t", "V160 source is already modified")
    before = media_backup.database_inventory(cid, contract.inventory_sql, 160)
    migrate_source(root, cid, 161)
    require(sql(cid, source) == "f" and sql(cid, partial) == "t" and sql(cid, physical) == "t" and
            media_backup.database_inventory(cid, contract.inventory_sql, 160) == before,
            "V161 changed the V160 projection or granted new access")
    migrate_source(root, cid, 162)
    require(sql(cid, partial) == "f" and sql(cid, pristine) == "t" and sql(cid, physical) == "t" and
            sql(cid, visits) == "t" and media_backup.database_inventory(cid, contract.inventory_sql, 160) == before,
            "V162 changed the V160 projection or granted new access")
    closed, populated = root / "closed162", root / "populated162"
    closed_hash = media_backup.database_inventory(cid, contract.inventory_sql, 162)
    closed_pin = capture(closed, cid, recipient, image, include_bytes=True, schema=162)
    sql(cid, """
        INSERT INTO table_seatings(id, venue_id, table_id, visit_id, table_session_id, party_size, started_at, created_by_user_id)
          VALUES (17001,17001,17001,17001,17001,2,now(),17001);
        INSERT INTO table_browser_visits(key_digest,code_digest,table_token,table_session_id,seating_id,
                                         movement_id,requested_epoch)
          VALUES ('pending','pending-code','fixture',17001,17001,0,42);
    """)
    require(sql(cid, pristine) == "f", "pending browser visit accepted before opening")
    pending = media_backup.database_inventory(cid, contract.inventory_sql, 162)
    sql(cid, """
        INSERT INTO table_browser_visits(key_digest,code_digest,table_token,table_session_id,seating_id,
                                         movement_id,requested_epoch,actor_id,approved_by,approved_epoch,access_version)
          VALUES ('approved','approved-code','fixture',17001,17001,0,42,17002,17001,43,1);
    """)
    approved = media_backup.database_inventory(cid, contract.inventory_sql, 162)
    sql(cid, "UPDATE table_browser_visits SET owner_id=17001 WHERE actor_id=17002")
    claimed = media_backup.database_inventory(cid, contract.inventory_sql, 162)
    require(len({pending, approved, claimed}) == 3, "approval or owner missing from V162 inventory")
    sql(cid, """
        INSERT INTO browser_identities VALUES ('PHONE', repeat('a',64), repeat('b',43), 17001, 42);
        UPDATE users SET telegram_subject=90001 WHERE telegram_user_id=4503599627370497;
        INSERT INTO browser_sessions VALUES ('guest',17001,'synthetic-guest',false,1,2,3,2,'guest-proof',true);
    """)
    require(sql(cid, pristine) == "f" and sql(cid, physical) == "t" and sql(cid, visits) == "t",
            "populated V162 misclassified")
    full_hash = media_backup.database_inventory(cid, contract.inventory_sql, 162)
    require(full_hash not in (closed_hash, claimed), "populated account inventory not reflected")
    pin = capture(populated, cid, recipient, image, include_bytes=True, schema=162)
    for change in ("DROP INDEX idx_browser_visit_expiry", "DROP INDEX idx_browser_visit_owner",
                   "ALTER TABLE table_browser_visits DROP CONSTRAINT table_browser_visits_actor_id_key",
                   "ALTER TABLE table_browser_visits DROP CONSTRAINT table_browser_visits_owner_id_fkey",
                   "ALTER TABLE table_browser_visits DROP CONSTRAINT table_browser_visits_check1",
                   "ALTER TABLE table_browser_visits ALTER COLUMN access_version DROP DEFAULT"):
        negative = visits.replace("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;",
                                  f"BEGIN; {change};").replace("COMMIT;", "ROLLBACK;")
        require(sql(cid, negative) == "f", "browser visit catalog drift accepted")
    # A restored equivalent cast is valid. Changing the provider set must never be accepted.
    sql(cid, """ALTER TABLE browser_identities DROP CONSTRAINT browser_identities_provider_check,
        ADD CONSTRAINT browser_identities_provider_check CHECK (provider IN ('PHONE', 'EMAIL', 'YANDEX', 'OTHER'))""")
    require(sql(cid, physical) == "f", "expanded provider set accepted")
    sql(cid, """ALTER TABLE browser_identities DROP CONSTRAINT browser_identities_provider_check,
        ADD CONSTRAINT browser_identities_provider_check CHECK (provider IN ('PHONE', 'EMAIL', 'YANDEX'))""")
    require(sql(cid, physical) == "t", "restored provider constraint rejected")
    negative = physical.replace("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;",
                                "BEGIN; ALTER TABLE browser_identities DROP CONSTRAINT browser_identities_pkey;")
    require(sql(cid, negative.replace("COMMIT;", "ROLLBACK;")) == "f", "missing provider uniqueness accepted")
    # Keep the V160 domain-specific SQL assertions as well as both real release receipts.
    return ((cold, cold_pin, {"schema": "160", "inventory_sha256": before}),
            (closed, closed_pin, {"schema": "162", "inventory_sha256": closed_hash}),
            (populated, pin, {"schema": "162", "inventory_sha256": full_hash}),
            *duty_points(root, cid, recipient, image))


def duty_points(root, cid, recipient, image):
    contract = strict_transition(162, 163)
    source = (PROFILE / contract.source_sql).read_text()
    pristine = (PROFILE / contract.pristine_sql).read_text()
    physical = (PROFILE / "personal-duty-schema.sql").read_text()

    def digest(version):
        return media_backup.database_inventory(cid, contract.inventory_sql, version)

    sql(cid, """
        INSERT INTO venue_members(venue_id, user_id, role) VALUES (17001,17002,'STAFF');
        INSERT INTO staff_profiles(id, venue_id, linked_user_id, display_name, created_by_user_id)
            OVERRIDING SYSTEM VALUE VALUES (18001,17001,17002,'Staff',17001);
        INSERT INTO staff_shifts(id,venue_id,staff_profile_id,shift_date,starts_at,ends_at,
                                 created_by_user_id,manually_marked_active) OVERRIDING SYSTEM VALUE VALUES
            (18001,17001,18001,'2026-12-24','18:00','04:00',17001,false),
            (18002,17001,18001,'2026-12-25',NULL,NULL,17001,true);
        INSERT INTO staff_profiles(id,venue_id,display_name,created_by_user_id,is_guest_visible,published_at)
            OVERRIDING SYSTEM VALUE VALUES (18002,17001,'Public',17001,true,now());
        INSERT INTO staff_shifts(venue_id,staff_profile_id,shift_date,created_by_user_id,
                                 status,is_guest_visible,manually_marked_active) VALUES
            (17001,18002,'2026-12-24',17001,'active',true,true),
            (17001,18002,'2026-12-25',17001,'canceled',false,false);
    """)
    require(sql(cid, source) == "t", "V162 source already has duty objects")
    before = digest(162)
    require(before == media_backup.database_inventory(cid, "unified-account-inventory.sql", 162),
            "cold V162 inventory differs from the restore protocol")
    cold, closed, populated = (root / name for name in ("duty162", "closed163", "populated163"))
    cold_pin = capture(cold, cid, recipient, image, include_bytes=True, schema=162)
    migrate_source(root, cid, 163)
    require(sql(cid, source) == "f" and sql(cid, pristine) == "t" and sql(cid, physical) == "t"
            and digest(162) == before, "V163 changed V162 rows or initial access")
    require(sql(cid, "SELECT duty_subject_id FROM staff_shifts WHERE id=18001") == "17002" and
            sql(cid, "SELECT duty_subject_id IS NULL FROM staff_shifts WHERE id=18002") == "t",
            "duty backfill misclassified a planned or publicly displayed shift")
    for change, check in (
        ("UPDATE staff_shifts SET duty_subject_id=17001 WHERE id=18001", pristine),
        ("UPDATE venues SET duty_epoch='early' WHERE id=17001", pristine),
        ("UPDATE venues SET duty_unattended_key='early' WHERE id=17001", pristine),
        ("UPDATE venue_members SET duty_telegram_subject=17002 WHERE venue_id=17001 AND user_id=17002", pristine),
        ("UPDATE venue_members SET duty_telegram_since=now() WHERE venue_id=17001 AND user_id=17002", pristine),
        ("ALTER TABLE venues ALTER COLUMN duty_unattended_key TYPE varchar(35)", physical),
        ("ALTER TABLE venue_members DROP COLUMN duty_telegram_subject", physical),
        ("ALTER TABLE venue_members ALTER COLUMN duty_telegram_since SET DEFAULT now()", physical),
        ("ALTER TABLE staff_time_events DROP CONSTRAINT staff_time_events_actor_id_fkey", physical),
        ("ALTER TABLE venue_members DROP CONSTRAINT venue_members_duty_policy_check", physical),
        ("ALTER TABLE venues ALTER COLUMN duty_after_minutes SET DEFAULT 0", physical),
        ("DROP INDEX idx_duty_plan", physical),
        ("DROP INDEX idx_time_subject", physical),
    ):
        negative = check.replace("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;",
                                 f"BEGIN; {change};").replace("COMMIT;", "ROLLBACK;")
        require(sql(cid, negative) == "f", "duty drift accepted")
    closed_hash = digest(163)
    closed_pin = capture(closed, cid, recipient, image, include_bytes=True, schema=163)
    # The projection must ignore V163-only columns. The full receipt must cover each one.
    hashes = {closed_hash}
    for change in (
        "UPDATE venues SET duty_unattended_key='fixture' WHERE id=17001",
        "UPDATE venue_members SET duty_telegram_subject=17002 WHERE venue_id=17001 AND user_id=17002",
        "UPDATE venue_members SET duty_telegram_since='2026-12-24 16:00+03' WHERE venue_id=17001 AND user_id=17002",
    ):
        sql(cid, change)
        hashes.add(digest(163))
    require(len(hashes) == 4 and digest(162) == before, "duty notification state missing or altered V162 projection")
    sql(cid, """
        UPDATE venues SET duty_epoch='fixture', duty_before_minutes=15 WHERE id=17001;
        UPDATE staff_shifts SET duty_stopped_at='2026-12-25 03:00+03' WHERE id=18001;
        INSERT INTO staff_time_events(venue_id,shift_id,subject_id,actor_id,actor_name,subject_name,kind,reason,
                                      previous_start,previous_end,value_start,value_end)
        VALUES (17001,18001,17002,17001,'Manager','Staff','CORRECT','Early departure',
            '2026-12-24 18:00+03','2026-12-25 04:00+03','2026-12-24 18:00+03','2026-12-25 03:00+03'),
            (17001,18001,17002,17002,'Staff','Staff','REPORT','Disagreement',
            '2026-12-24 18:00+03','2026-12-25 03:00+03','2026-12-24 18:00+03','2026-12-25 04:30+03');
    """)
    full = digest(163)
    require(sql(cid, pristine) == "f" and sql(cid, physical) == "t" and digest(162) == before
            and full not in hashes, "populated V163 inventory missing or changed prior history")
    pin = capture(populated, cid, recipient, image, include_bytes=True, schema=163)
    return ((cold, cold_pin, {"schema": "162", "inventory_sha256": before}),
            (closed, closed_pin, {"schema": "163", "inventory_sha256": closed_hash}),
            (populated, pin, {"schema": "163", "inventory_sha256": full}),
            *visibility_points(root, cid, recipient, image, full))


def visibility_points(root, cid, recipient, image, before):
    contract = strict_transition(163, 164)
    source = (PROFILE / contract.source_sql).read_text()
    pristine = (PROFILE / contract.pristine_sql).read_text()
    physical = (PROFILE / "staff-today-schema.sql").read_text()

    def digest(version):
        return media_backup.database_inventory(cid, contract.inventory_sql, version)

    require(sql(cid, source) == "t" and digest(163) == before, "V163 visibility source or restore receipt differs")
    migrate_source(root, cid, 164)
    require(sql(cid, physical) == "t" and sql(cid, pristine) == "t" and digest(163) == before,
            "V164 visibility projection or historical inventory differs")
    require(sql(cid, """SELECT count(*) = 4 AND count(*) FILTER (WHERE is_visible) = 1
                       AND bool_and(NOT is_visible OR (staff_profile_id=18002 AND visibility_date='2026-12-24'))
                       FROM staff_today_visibility WHERE venue_id=17001 AND staff_profile_id IN (18001,18002)""") == "t",
            "hidden, scheduled or canceled staff appeared after migration")
    require(sql(cid, """SELECT count(*) FILTER (WHERE legacy_today_only) = 3
                              AND count(*) FILTER (WHERE NOT legacy_today_only AND id=18001) = 1
                       FROM staff_shifts WHERE staff_profile_id IN (18001,18002)""") == "t",
            "V164 misclassified a protected plan or legacy marker")
    for change, check in (
        ("UPDATE staff_shifts SET legacy_today_only=false WHERE id=18002", pristine),
        ("ALTER TABLE staff_shifts DROP CONSTRAINT staff_shifts_legacy_today_check", physical),
        ("ALTER TABLE staff_shifts ALTER COLUMN legacy_today_only SET DEFAULT TRUE", physical),
        ("ALTER TABLE staff_shifts DROP CONSTRAINT staff_shifts_one_per_profile_date", physical),
        ("UPDATE staff_today_visibility SET is_visible=NOT is_visible", pristine),
        ("DELETE FROM staff_today_visibility", pristine),
        ("ALTER TABLE staff_today_visibility ALTER COLUMN is_visible SET DEFAULT TRUE", physical),
        ("ALTER TABLE staff_today_visibility DROP CONSTRAINT staff_today_profile_fk", physical),
        ("ALTER TABLE staff_today_visibility DROP CONSTRAINT staff_today_one_per_date", physical),
    ):
        negative = check.replace("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;",
                                 f"BEGIN; {change};").replace("COMMIT;", "ROLLBACK;")
        require(sql(cid, negative) == "f", "visibility drift accepted")
    closed, populated = root / "closed164", root / "populated164"
    closed_hash = digest(164)
    closed_pin = capture(closed, cid, recipient, image, include_bytes=True, schema=164)
    sql(cid, "UPDATE staff_today_visibility SET is_visible=false WHERE staff_profile_id=18002")
    full = digest(164)
    require(sql(cid, pristine) == "f" and sql(cid, physical) == "t" and full != closed_hash
            and digest(163) == before, "current decisions missing or changes to staff and financial history")
    # Restore a genuine new shift and the historical marker sharing the same date.
    sql(cid, """INSERT INTO staff_shifts(venue_id,staff_profile_id,shift_date,starts_at,ends_at,
                created_by_user_id,manually_marked_active,is_guest_visible,duty_subject_id)
                VALUES (17001,18001,'2026-12-25','05:50','06:05',17001,false,false,17002)""")
    require(sql(cid, """SELECT count(*) = 2 AND count(*) FILTER (WHERE legacy_today_only AND id=18002) = 1
                       FROM staff_shifts WHERE staff_profile_id=18001 AND shift_date='2026-12-25'""") == "t"
            and sql(cid, physical) == "t" and digest(164) != full,
            "new plan displaced legacy visibility or escaped recovery inventory")
    full = digest(164)
    pin = capture(populated, cid, recipient, image, include_bytes=True, schema=164)
    return ((closed, closed_pin, {"schema": "164", "inventory_sha256": closed_hash}),
            (populated, pin, {"schema": "164", "inventory_sha256": full}))


def rehearse_staff_sessions(root, image):
    from test_participation_cutover import SEED

    contract = strict_transition(155, 158)
    identity = root / "staff-fixture.agekey"
    subprocess.run(["age-keygen", "-o", identity], check=True, stderr=subprocess.DEVNULL)
    recipient = subprocess.check_output(["age-keygen", "-y", identity], text=True).strip()
    cold, closed, populated = (root / name for name in ("cold155", "closed158", "populated158"))
    options = {"env": dict(os.environ, XDG_STATE_HOME=str(root)), "check": True}

    with migrated_source(root, image, 155) as cid:
        sql(cid, SEED + """
            INSERT INTO venue_accounting_shifts(id, venue_id, status, open_slot, timezone, opened_at)
              OVERRIDING SYSTEM VALUE VALUES(17001,17001,'OPEN',1,'UTC',now());
            INSERT INTO venue_accounting_sales VALUES('history',17001,'{"paid":170000}');
            INSERT INTO venue_accounting_events(shift_id,sale_id,actor_user_id,created_at,action,old_json,new_json)
              VALUES(17001,'history',17001,now(),'PAYMENT','{}','{"paid":170000}');
            INSERT INTO visits(id,venue_id,user_id,source,occurred_at,operational_arrived_at,operational_party_size)
              VALUES(17001,17001,17001,'ORDER_CLOSED',now(),now(),2);
            UPDATE orders SET operational_visit_id=17001 WHERE id=17001;
            INSERT INTO staff_order_submissions VALUES (17001,17001,'staff-history','fixture-hash',17001);
        """)
        def inventory(version):
            return sql(cid, f"\\set cutover_from {version}\n" + (PROFILE / contract.inventory_sql).read_text())

        before = inventory(155)
        cold_pin = capture(cold, cid, recipient, image, include_bytes=True, schema=155)
        migrate_source(root, cid, 158)
        pristine = (PROFILE / contract.pristine_sql).read_text()
        require(inventory(155) == before and sql(cid, pristine) == "t", "V158 changed history or created new state")
        for table, name in (("guest_tab_transfer_requests", "tab-transfer-schema.sql"),
                            ("staff_work_sessions", "staff-sessions-schema.sql")):
            proof = (PROFILE / name).read_text()
            require(sql(cid, proof) == "t", f"{name} rejected the migrated schema")
            sql(cid, f"ALTER TABLE {table} ADD COLUMN unexpected bigint NOT NULL")
            require(sql(cid, proof) == "f", f"{name} accepted an extra required column")
            sql(cid, f"ALTER TABLE {table} DROP COLUMN unexpected")
        full = inventory(158)
        closed_pin = capture(closed, cid, recipient, image, include_bytes=True, schema=158)
        require(inventory(158) == full, "closed inventory changed during target capture")

        sql(cid, """
            INSERT INTO users(telegram_user_id) VALUES(17002);
            INSERT INTO tab(id,venue_id,table_session_id,type,owner_user_id,status)
              VALUES(17002,17001,17001,'SHARED',17002,'ACTIVE');
            INSERT INTO order_tab_settlement_locks VALUES (17001,17001,true);
            INSERT INTO guest_tab_transfer_requests(table_session_id,order_id,personal_tab_id,shared_tab_id,
              requester_id,organizer_id,requester_generation,organizer_generation,request_id,source_version,
              rights_version,expires_at,status)
              VALUES(17001,17001,17001,17002,17001,17002,1,1,'transfer','fixture','fixture',now(),'DECLINED');
            INSERT INTO staff_work_sessions(session_id,user_id,launch_hash,membership_hash,proof_hash,
              created_epoch,last_contact_epoch,issued_epoch,jwt_id,revoked)
              VALUES('session',17001,'launch','membership','proof',1,2,2,'fixture',true);
        """)
        require(sql(cid, pristine) == "f", "populated state accepted as a fresh migration")
        assertions = root / "staff-restored.sql"
        assertions.write_text("""DO $$ BEGIN
            IF NOT EXISTS (SELECT FROM venue_accounting_sales WHERE id='history' AND snapshot_json='{"paid":170000}')
               OR NOT EXISTS (SELECT FROM venue_accounting_events WHERE sale_id='history' AND tab_id IS NULL)
               OR NOT EXISTS (SELECT FROM staff_order_submissions WHERE request_id='staff-history' AND batch_id=17001)
               OR NOT EXISTS (SELECT FROM order_tab_settlement_locks WHERE tab_id=17001 AND fully_paid)
               OR NOT EXISTS (SELECT FROM guest_tab_transfer_requests WHERE request_id='transfer' AND status='DECLINED')
               OR NOT EXISTS (SELECT FROM staff_work_sessions WHERE session_id='session' AND revoked)
            THEN RAISE EXCEPTION 'restored history or rights differ'; END IF;
        END $$;""")
        populated_pin = capture(populated, cid, recipient, image, include_bytes=True, schema=158)
        for name, change in (("tab-transfer-schema.sql", "DROP INDEX idx_guest_tab_transfer_source"),
                             ("staff-sessions-schema.sql", "ALTER TABLE staff_work_sessions DROP CONSTRAINT staff_work_sessions_launch_hash_key")):
            # Roll the mutation back in the same session so V158 remains a valid source for V160.
            proof = (PROFILE / name).read_text()
            require("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;" in proof and "COMMIT;" in proof,
                    "schema proof transaction changed")
            negative = proof.replace("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;", f"BEGIN; {change};").replace("COMMIT;", "ROLLBACK;")
            require(sql(cid, negative) == "f", f"{name} accepted catalog drift")
        browser = browser_points(root, cid, recipient, image)
    # The source container must be gone before the isolated restore admission.
    for point, pin, extra in ((cold, cold_pin, "--release-json"), (closed, closed_pin, "--release-json"),
                              (populated, populated_pin, assertions), *browser):
        command = ["bash", PROFILE / "restore-test.sh", point, identity, image]
        if isinstance(extra, dict):
            proof = subprocess.run([*command, "--point-sha256", pin, "--release-json", "--account-inventory"],
                                   stdout=subprocess.PIPE,
                                   **options)
            receipt = json.loads(proof.stdout)
            require(receipt["result"] == "PASS" and receipt["schema"] == extra["schema"] and receipt["pin"] == pin
                    and receipt["inventory_sha256"] == extra["inventory_sha256"],
                    "restored account or visit data differs from the captured point")
        else:
            subprocess.run([*command, extra, "--point-sha256", pin], **options)
    print("PASS V155→V158→V160→V161→V162→V163→V164 cold, closed and populated encrypted restore with account, finance, visit, duty and independent visibility history")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("postgres_image", help="locally cached official PostgreSQL 17 linux/amd64 digest")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--branding-only", action="store_true", help="run only the V149→V150 rehearsal")
    mode.add_argument("--billing-only", action="store_true", help="run only the V150→V151 rehearsal")
    args = parser.parse_args()
    image = args.postgres_image
    require(re.fullmatch(recovery.PG_REF, image), "immutable PostgreSQL fixture image required")
    with tempfile.TemporaryDirectory(prefix="ht-media-recovery-") as temp:
        if not args.branding_only and not args.billing_only:
            rehearse(Path(temp), image)
            rehearse_menu_photos(Path(temp), image)
            rehearse_staff_sessions(Path(temp), image)
        if not args.billing_only:
            rehearse_branding(Path(temp), image)
        if not args.branding_only:
            rehearse_billing_corrections(Path(temp), image)
