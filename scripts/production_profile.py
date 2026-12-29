"""Check a pilot configuration, or admit an immutable release to a private Compose file."""
import argparse
from dataclasses import dataclass
import hashlib
import io
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import tempfile
import time
import urllib.request
import zipfile

import production_host as host
from simple_staging import (WEB_KEYS, PROVIDER_KEYS, browser_image, check_web_auth, check_providers, verify_web_environment,
                            IMAGE_RE, PDF_FLAG, PDF_IPC, R2_CONNECTION_KEYS, REPO, SOURCE,
                            NoCiRedirect, REQUIRED_JOBS, PdfWorkerAdmission, Refused, public_ci_json, add_pdf_worker, digest, history_for, manifest, require)

ROOT = Path(__file__).resolve().parents[1]
PROFILE = ROOT / "deploy/production"
PRODUCTION_WEB_ORIGIN = "https://hookahtootah.club"
PRODUCTION_PROJECT = "hookah_production"
BROWSER_KEYS = WEB_KEYS | PROVIDER_KEYS
GATE = host.GATE
SECRET_KEYS = {
    "POSTGRES_ADMIN_PASSWORD", "DB_PASSWORD", "API_SESSION_JWT_SECRET", "BILLING_WEBHOOK_SECRET",
    "TELEGRAM_STAFF_CHAT_LINK_SECRET_PEPPER", "VENUE_STAFF_INVITE_SECRET_PEPPER",
}
KEYS = SECRET_KEYS | {
    "POSTGRES_IMAGE", "TELEGRAM_BOT_ENABLED", "TELEGRAM_BOT_TOKEN",
    "PLATFORM_OWNER_TELEGRAM_ID", "TELEGRAM_MAIN_MINI_APP_CONFIGURED",
}
MEDIA_FLAG = "PRODUCTION_MEDIA_ENABLED"
MEDIA_KEYS = {MEDIA_FLAG} | R2_CONNECTION_KEYS
PRODUCTION_BUCKET = "hookah-tootah-media-production-eu"
BRANDING_FLAG = "VENUE_BRANDING_ENABLED"
BRANDING_APPROVAL = "enable_venue_branding"
MEDIA_RUNTIME_FLAGS = ("STAFF_PHOTOS_R2_ENABLED", "VENUE_INFO_MEDIA_R2_ENABLED", PDF_FLAG)


def check_media(values):
    require(values.get(MEDIA_FLAG, "false") in ("true", "false"), "invalid production media flag")
    if values.get(MEDIA_FLAG) != "true":
        require(not any(values.get(key) for key in R2_CONNECTION_KEYS), "disabled media requires empty R2 settings")
        return
    require(values.get("STAFF_PHOTOS_R2_BUCKET") == PRODUCTION_BUCKET and
            values.get("STAFF_PHOTOS_R2_REGION") == "auto" and values.get("STAFF_PHOTOS_R2_JURISDICTION") == "eu",
            "production EU bucket and region required")
    require(re.fullmatch(r"https://[a-f0-9]{32}\.eu\.r2\.cloudflarestorage\.com", values.get("STAFF_PHOTOS_R2_ENDPOINT", "")),
            "invalid production EU R2 endpoint")
    require(re.fullmatch("[a-f0-9]{32}", values.get("STAFF_PHOTOS_R2_ACCESS_KEY", "")) and
            re.fullmatch("[a-f0-9]{64}", values.get("STAFF_PHOTOS_R2_SECRET_KEY", "")) and
            values["STAFF_PHOTOS_R2_SECRET_KEY"] not in (values.get(key) for key in SECRET_KEYS),
            "invalid or reused production R2 credentials")


def runtime(path):
    mode = path.lstat()
    require(stat.S_ISREG(mode.st_mode) and mode.st_uid == os.geteuid() and not mode.st_mode & 0o077,
            "runtime must be an owner-private regular file")
    values = {}
    for line in path.read_text().splitlines():
        if not line or line.startswith("#"):
            continue
        key, sep, value = line.partition("=")
        require(sep and key in KEYS | MEDIA_KEYS | BROWSER_KEYS and key not in values, "unknown, malformed or duplicate runtime setting")
        values[key] = value
    require(KEYS <= values.keys(), "incomplete runtime settings")
    check_media(values)
    check_web_auth(values, PRODUCTION_WEB_ORIGIN)
    check_providers(values)
    require(re.fullmatch(r"postgres@sha256:[a-f0-9]{64}", values["POSTGRES_IMAGE"]), "official PG digest required")
    for key in SECRET_KEYS:
        require(re.fullmatch("[a-f0-9]{64}", values[key]) and len(set(values[key])) >= 8,
                f"{key} requires an independently generated 32-byte hex secret")
    require(len({values[key] for key in SECRET_KEYS}) == len(SECRET_KEYS), "secret reuse across purposes")
    for key in ("TELEGRAM_BOT_ENABLED", "TELEGRAM_MAIN_MINI_APP_CONFIGURED"):
        require(values[key] in ("true", "false"), f"invalid {key}")
    if values["TELEGRAM_BOT_ENABLED"] == "true":
        require(re.fullmatch(r"[1-9][0-9]*:[A-Za-z0-9_-]{30,}", values["TELEGRAM_BOT_TOKEN"]),
                "enabled bot requires its production token")
        owner = values["PLATFORM_OWNER_TELEGRAM_ID"]
        require(re.fullmatch("[1-9][0-9]{0,18}", owner) and int(owner) < 2**63, "invalid platform owner")
    else:
        require(not values["TELEGRAM_BOT_TOKEN"] and not values["PLATFORM_OWNER_TELEGRAM_ID"]
                and values["TELEGRAM_MAIN_MINI_APP_CONFIGURED"] == "false", "disabled bot requires empty credentials")
    return values


def candidate(path):
    value = json.loads(path.read_bytes())
    require(isinstance(value, dict) and set(value) == {"image", "revision", "ci_run"}, "invalid CI candidate")
    require(isinstance(value["image"], str) and re.fullmatch(IMAGE_RE, value["image"]), "Hookah GHCR digest required")
    require(isinstance(value["revision"], str) and re.fullmatch("[a-f0-9]{40}", value["revision"]), "full SHA required")
    require(type(value["ci_run"]) is int and value["ci_run"] > 0, "CI run ID required")
    return value


def render(values, release, *, bind_directory=None, venue_branding=False):
    # Compose interpolates the invoking shell before an env file. Pass only reviewed inputs.
    env = {k: os.environ[k] for k in ("PATH", "HOME", "DOCKER_CONFIG", "DOCKER_HOST") if k in os.environ}
    env.update(values, RELEASE_SHA=release["revision"], BACKEND_IMAGE=release["image"])
    args = ["docker", "compose", "--env-file", "/dev/null", "-p", PRODUCTION_PROJECT, "-f", str(PROFILE / "compose.yaml")]
    if bind_directory is not None:
        args.extend(["--project-directory", str(bind_directory)])
    overlay = None
    if venue_branding:
        check_media(values)
        require(values.get(MEDIA_FLAG) == "true", "venue branding requires the admitted private production R2")
    if values.get(MEDIA_FLAG) == "true":
        media = {k: values[k] for k in R2_CONNECTION_KEYS}
        media.update(dict.fromkeys(MEDIA_RUNTIME_FLAGS, "true"))
        if venue_branding:
            media[BRANDING_FLAG] = "true"
        doc = {"services": {"backend": {"environment": media}}, "volumes": {}}
        add_pdf_worker(doc, release["image"], "linux/amd64")
        doc["services"]["pdf-worker"]["cgroup_parent"] = host.SLICE
        overlay = json.dumps(doc).encode()
        args.extend(["-f", "-"])
    raw = subprocess.check_output(args + ["config", "--format", "json"], input=overlay, env=env)
    if overlay is None and BROWSER_KEYS.isdisjoint(values):
        return raw
    doc = json.loads(raw)
    if not BROWSER_KEYS.isdisjoint(values):
        check_web_auth(values, PRODUCTION_WEB_ORIGIN)
        check_providers(values)
        doc["services"]["backend"]["environment"].update({k: values[k] for k in sorted(BROWSER_KEYS & values.keys())})
    if overlay is not None:
        limits = doc["services"]["pdf-worker"]["ulimits"]
        # Compose omits both zero fields in its JSON output. Persist an executable plan.
        require(limits.get("core") in ({}, {"soft": 0, "hard": 0}, 0), "unexpected core dump limit")
        limits["core"] = {"soft": 0, "hard": 0}
    return json.dumps(doc).encode()


PILOT_MANIFEST = "d1474a3b83ce086761a058edf124cecb3ca6d5687462a2bc868c2118e1f87b39"
PARTICIPATION_MANIFEST = "111a982031d430f7528f0c87c1b8d150680b5e307188430a630d4439271ec97a"
# Archive verification does not admit a schema for a serving production plan.
MENU_ITEM_PHOTO_SCHEMA = 149
VENUE_BRANDING_SCHEMA = 150
BILLING_CORRECTIONS_SCHEMA = 151
BILLING_CORRECTIONS_CONTRACT = "billing-corrections-schema.sql"
OPERATIONAL_ORDERS_SCHEMA = 155
OPERATIONAL_ORDERS_CONTRACT = "operational-orders-schema.sql"
OPERATIONAL_ORDERS_TRANSITION = (BILLING_CORRECTIONS_SCHEMA, OPERATIONAL_ORDERS_SCHEMA)
SPLIT_BILLS_SCHEMA = 156
SPLIT_BILLS_CONTRACT = "split-bills-schema.sql"
SPLIT_BILLS_TRANSITION = (OPERATIONAL_ORDERS_SCHEMA, SPLIT_BILLS_SCHEMA)
TAB_TRANSFER_SCHEMA = 157  # Interrupted migration only, never a serving plan.
STAFF_SESSIONS_SCHEMA = 158
USER_IDENTITY_SCHEMA = 159
BROWSER_ACCESS_SCHEMA = 160
UNIFIED_ACCOUNT_SCHEMA = 161  # Interrupted migration or isolated archive only.
TABLE_BROWSER_VISITS_SCHEMA = 162
UNIFIED_ACCOUNT_TRANSITION = (BROWSER_ACCESS_SCHEMA, TABLE_BROWSER_VISITS_SCHEMA)
DUTY_SCHEMA = 163
DUTY_TRANSITION = (TABLE_BROWSER_VISITS_SCHEMA, DUTY_SCHEMA)
VISIBILITY_SCHEMA = 164
VISIBILITY_TRANSITION = (DUTY_SCHEMA, VISIBILITY_SCHEMA)
INVENTORY_TRANSITIONS = (UNIFIED_ACCOUNT_TRANSITION, DUTY_TRANSITION, VISIBILITY_TRANSITION)
BROWSER_SCHEMAS = (BROWSER_ACCESS_SCHEMA, TABLE_BROWSER_VISITS_SCHEMA, DUTY_SCHEMA, VISIBILITY_SCHEMA)
BROWSER_ACCESS_TRANSITION = (STAFF_SESSIONS_SCHEMA, BROWSER_ACCESS_SCHEMA)
STAFF_SESSIONS_TRANSITION = (OPERATIONAL_ORDERS_SCHEMA, STAFF_SESSIONS_SCHEMA)
BRANDING_TRANSITION = (MENU_ITEM_PHOTO_SCHEMA, VENUE_BRANDING_SCHEMA)
RESTORE_MANIFESTS = {
    VISIBILITY_SCHEMA: "bc0b77ec5066d5b77f898122b64d44c3341bc712e05027cf5b4613fa7b1882db",
    DUTY_SCHEMA: "88edf98127c3385d21071046321708cb9c55c26be8a600ec08e3dbfb9edf704d",
    TABLE_BROWSER_VISITS_SCHEMA: "f7bab30023fe203dbf2f12dc5da9381c408311b18503c02b9d17ddda64d9ab73",
    UNIFIED_ACCOUNT_SCHEMA: "49391b44d58064ce1e1821849cd1c19e15a244a957471b25de6b8ea0fa1a562c",
    BROWSER_ACCESS_SCHEMA: "722d1be30b6fed33cb181c09eb910f866f4bd04601baa764f501ada175ca9b00",
    USER_IDENTITY_SCHEMA: "7c7eefe764063274e67fd373f2f6488c615f8342171df25343b5fedf9c8926e2",
    STAFF_SESSIONS_SCHEMA: "78b9188b054152bcbd1ac77767b86184a8262f74e8319b76ecd941d8e6b8ffee",
    148: "7882faeef2425d232f8dba0e543cacac22c3e52a513d75f2e52dc83cf383e915",
    MENU_ITEM_PHOTO_SCHEMA: "9ed6dee1ac62ff7731a7f1ebeb2a72c203eb24749e7ea9ee32b8c725ca9486df",
    VENUE_BRANDING_SCHEMA: "8ff21a3406525783f8b71064b9f6208fce6c4eb960bed0a1d2595b3fd2694164",
    SPLIT_BILLS_SCHEMA: "d6dfa29ff74976893f0e96fdefb9a05bbaee53a00175fccd6d07658d94019f88",
    OPERATIONAL_ORDERS_SCHEMA: "5f45795f0b5923e2e6e641d31d697494c34d9fc69cea01aaab6195698e6bc9d1",
    BILLING_CORRECTIONS_SCHEMA: "a1840ac18269916ffe7c06d81552bed4f3a3a65524777db7f485bc8ed20cb45e",
}
RESTORABLE_SCHEMAS = (142, 143, 147, *RESTORE_MANIFESTS)
# New schema versions require a reviewed SQL manifest, media/recovery coverage and
# an explicit transition profile before production can execute them.
ORDINARY_SCHEMAS = (
    143, 147, MENU_ITEM_PHOTO_SCHEMA, VENUE_BRANDING_SCHEMA, BILLING_CORRECTIONS_SCHEMA,
    OPERATIONAL_ORDERS_SCHEMA, SPLIT_BILLS_SCHEMA, STAFF_SESSIONS_SCHEMA, *BROWSER_SCHEMAS,
)


@dataclass(frozen=True)
class StrictTransition:
    inventory_sql: str
    pristine_sql: str
    opening_clearance: bool = False
    source_sql: str = ""


STRICT_TRANSITIONS = {
    DUTY_TRANSITION: StrictTransition(
        "personal-duty-inventory.sql", "personal-duty-pristine.sql", opening_clearance=True,
        source_sql="personal-duty-source.sql"),
    VISIBILITY_TRANSITION: StrictTransition(
        "staff-today-inventory.sql", "staff-today-pristine.sql", opening_clearance=True,
        source_sql="staff-today-source.sql"),
    UNIFIED_ACCOUNT_TRANSITION: StrictTransition(
        "unified-account-inventory.sql", "unified-account-pristine.sql", opening_clearance=True,
        source_sql="unified-account-source.sql"),
    BROWSER_ACCESS_TRANSITION: StrictTransition(
        "browser-access-inventory.sql", "browser-access-pristine.sql", opening_clearance=True),
    STAFF_SESSIONS_TRANSITION: StrictTransition(
        "staff-sessions-inventory.sql", "staff-sessions-pristine.sql", opening_clearance=True),
    BRANDING_TRANSITION: StrictTransition(
        "participation-inventory.sql", "branding-pristine.sql"),
    (VENUE_BRANDING_SCHEMA, BILLING_CORRECTIONS_SCHEMA): StrictTransition(
        "participation-inventory.sql", "billing-corrections-pristine.sql"),
    OPERATIONAL_ORDERS_TRANSITION: StrictTransition(
        "operational-orders-inventory.sql", "operational-orders-pristine.sql", opening_clearance=True),
    SPLIT_BILLS_TRANSITION: StrictTransition(
        "split-bills-inventory.sql", "split-bills-pristine.sql", opening_clearance=True),
}
RECOVERY_PRISTINE = {
    147: ("bot_prepared_checkouts", "guest_visit_generations"),
    149: ("menu_item_photos", "menu_item_photo_cleanup"),
    VENUE_BRANDING_SCHEMA: ("venue_branding", "venue_branding_assets"),
    # Financial history is reconciled on recovery. Only a fresh cutover requires an empty ledger.
    BILLING_CORRECTIONS_SCHEMA: (),
    # The order submission journal must survive an incident recovery.
    OPERATIONAL_ORDERS_SCHEMA: (),
    # Paid tabs and their idempotency and freeze records belong to the restored state.
    SPLIT_BILLS_SCHEMA: (),
    # A replacement must never import staff access from a quarantined archive.
    STAFF_SESSIONS_SCHEMA: ("staff_work_sessions",),
    USER_IDENTITY_SCHEMA: (),
    # Recovery-point credentials may already have been used or revoked after capture.
    BROWSER_ACCESS_SCHEMA: ("browser_sessions", "browser_challenges", "browser_recovery_codes"),
    # Preserve permanent identities. Reconcile their current ownership before releasing a replacement.
    UNIFIED_ACCOUNT_SCHEMA: (),
    # As with tab membership, an archive cannot grant access to a table on a replacement.
    TABLE_BROWSER_VISITS_SCHEMA: ("table_browser_visits",),
    DUTY_SCHEMA: (),  # Preserve schedules, access stops and append-only correction history.
    VISIBILITY_SCHEMA: (),  # Restore current decisions, never rederive them from historical plans.
}
PARTICIPATION_SOURCE = {
    "revision": "59bde4074cbb190582e783ea9c1879cc74bb14c7",
    "image": "ghcr.io/koteev-m/hookah_bot/backend@sha256:842c7d4d0d7ab0af9ae162146c2da7083b748c0520491d098db949bded3c696f",
}

CUMULATIVE_SOURCE = {
    "revision": "a4f3081eea93eb7b8655973209eb41debda4da1b",
    "image": "ghcr.io/koteev-m/hookah_bot/backend@sha256:24463f9611481d88ed02020d8aaee933a4ebe9ff71f601a61055d203848f724c",
}
CUMULATIVE_TARGET = {
    "revision": "b29c5f40aedd6c02ecb01372bb7598f9254808e3",
    "image": "ghcr.io/koteev-m/hookah_bot/backend@sha256:28c71d731afa8cd1db02639fa5b022ef80b9aec67c092d9c722b190fe212cb3b",
}
CUMULATIVE_RUN = 47101782295
CUMULATIVE_ATTEMPT = 2


def source_manifest(*, historical=False, restore_schema=None):
    files = ROOT / "backend/app/src/main/resources/db/migration/postgresql"
    archive = io.BytesIO()
    with zipfile.ZipFile(archive, "w") as jar:
        for sql in files.glob("V*__*.sql"):
            jar.write(sql, "db/migration/postgresql/" + sql.name)
    rows = manifest(archive.getvalue())
    require(len(rows) >= 143 and digest(rows[:143]) == PILOT_MANIFEST, "historical pilot migrations changed")
    if historical:
        return rows[:143]
    require(len(rows) >= 147 and digest(rows[:147]) == PARTICIPATION_MANIFEST, "expected reviewed V1–V147 manifest")
    if restore_schema is None:
        return rows[:147]
    require(restore_schema in RESTORE_MANIFESTS and len(rows) >= restore_schema
            and digest(rows[:restore_schema]) == RESTORE_MANIFESTS[restore_schema],
            "expected reviewed restore migration manifest")
    return rows[:restore_schema]


def github_get(path):
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoCiRedirect())
    return public_ci_json(opener, f"https://api.github.com/repos/{REPO}/{path}", time.monotonic() + 15)


def github_pages(path, field):
    rows = []
    total = None
    for page in range(1, 11):
        result = github_get(f"{path}?per_page=100&page={page}")
        if total is None:
            total = result["total_count"]
        batch = result[field]
        require(type(total) is int and 0 <= total <= 1000 and result["total_count"] == total
                and isinstance(batch, list) and len(batch) == min(100, total - len(rows)), "incomplete GitHub listing")
        rows.extend(batch)
        if len(rows) == total:
            require(len({r["id"] for r in rows}) == total, "duplicate GitHub result")
            return rows
    raise Refused("GitHub listing exceeds limit")


def candidate_artifact(release, attempt):
    run = release["ci_run"]
    name = f"ghcr-candidate-{release['revision']}-{attempt}"
    found = [a for a in github_pages(f"actions/runs/{run}/artifacts", "artifacts") if a["name"] == name]
    require(len(found) == 1, "unique candidate artifact required")
    artifact = found[0]
    require(artifact.get("expired") is False and artifact["workflow_run"]["id"] == run
            and artifact["workflow_run"]["head_sha"] == release["revision"]
            and type(artifact["id"]) is int and artifact["id"] > 0
            and 0 < artifact["size_in_bytes"] <= 4 * 1024**2
            and re.fullmatch(r"sha256:[0-9a-f]{64}", artifact.get("digest") or ""), "unusable candidate artifact")
    return artifact


def check_archive(raw, artifact, release):
    require(len(raw) == artifact["size_in_bytes"] and
            "sha256:" + hashlib.sha256(raw).hexdigest() == artifact["digest"], "GitHub ZIP digest mismatch")
    with zipfile.ZipFile(io.BytesIO(raw)) as archive:
        entries = [m for m in archive.infolist() if m.filename == "candidate.json"]
        require(len(entries) == 1 and 0 < entries[0].file_size <= 4096
                and json.loads(archive.read(entries[0])) == release, "published candidate differs")


def verify_published(release, evidence=None, pinned=None, *, archive=None, expected_attempt=None):
    run_id = str(release["ci_run"])
    endpoint = f"actions/runs/{run_id}"
    data = github_get(endpoint)
    require(data["id"] == release["ci_run"] and data["repository"]["full_name"] == REPO
            and data["head_repository"]["full_name"] == REPO and data["event"] == "push"
            and data["head_branch"] == "main" and data["head_sha"] == release["revision"]
            and data["path"] == ".github/workflows/ci.yml" and data["status"] == "completed"
            and data["conclusion"] == "success", "successful exact main CI required")
    attempt = data["run_attempt"]
    require(type(attempt) is int and attempt > 0, "invalid CI attempt")
    receipt = {"repository": REPO, "workflow": data["path"], "attempt": attempt, "candidate": release}
    # Match the verified publisher's retained step, independent of both the candidate and custodian file.
    require(expected_attempt is None or expected_attempt == attempt, "CI attempt changed")
    jobs = github_pages(f"{endpoint}/attempts/{attempt}/jobs", "jobs")
    if archive is not None:
        require(REQUIRED_JOBS <= {job["name"].split(" (")[0] for job in jobs}
                and all(job.get("head_sha") == release["revision"] and job.get("run_id") == release["ci_run"]
                        and job.get("run_attempt", attempt) == attempt and job.get("conclusion") == "success"
                        and job.get("status") == "completed" for job in jobs), "incomplete green CI attempt")
    publishers = [job for job in jobs if job["name"] == "publish-ghcr"]
    step = "Record verified image " + release["image"].split("@")[1]
    require(len(publishers) == 1 and publishers[0].get("conclusion") == "success" and
            publishers[0].get("head_sha") == release["revision"] and publishers[0].get("run_id") == release["ci_run"] and
            publishers[0].get("run_attempt", attempt) == attempt and
            sum(s.get("name") == step and s.get("conclusion") == "success" for s in publishers[0]["steps"]) == 1,
            "no independently verified image digest in this publisher attempt")
    if archive is not None:
        require(evidence is None and pinned is None and expected_attempt == attempt, "ambiguous archive admission")
        check_archive(archive, candidate_artifact(release, attempt), release)
        final = github_get(endpoint)
        require(all(final.get(k) == data.get(k) for k in ("id", "head_sha", "run_attempt", "status", "conclusion",
                                                          "head_branch", "event", "path")), "GitHub run changed during admission")
        return receipt
    if evidence is not None or pinned is not None:
        require(evidence is not None and isinstance(pinned, str) and re.fullmatch("[a-f0-9]{64}", pinned),
                "release evidence requires its independently held SHA-256")
        raw = evidence.read_bytes()
        require(hashlib.sha256(raw).hexdigest() == pinned and json.loads(raw) == receipt,
                "release evidence differs from custodian pin or successful CI attempt")
        return receipt
    raise Refused("supply the original GitHub candidate ZIP from the operator Mac and its attempt, or held custody evidence")


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def verify_bot(values):
    if values["TELEGRAM_BOT_ENABLED"] == "false":
        return
    token = values["TELEGRAM_BOT_TOKEN"]
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    try:
        with opener.open(f"https://api.telegram.org/bot{token}/getMe", timeout=15) as reply:
            result = json.load(reply)
    except (OSError, ValueError):
        # Telegram uses the secret in the URL. Never propagate a transport exception.
        raise Refused("Telegram identity check unavailable") from None
    bot = result.get("result") or {}
    require(result.get("ok") is True and bot.get("is_bot") is True and str(bot.get("id")) == token.split(":")[0]
            and bot.get("username", "").lower() == "hookah_tootah_bot", "token does not belong to production bot")


def verify_images(values, release, measurements=None, allocations=(), *, schema=147, venue_branding=False):
    host.verify_slice()
    refs = (values["POSTGRES_IMAGE"], release["image"])
    missing = host.image_space(refs, measurements, allocations, reserve_release=True)
    for ref in refs:
        inspect = ["docker", "image", "inspect", "--platform", "linux/amd64", ref]
        if ref in missing:
            subprocess.run(["docker", "pull", "--quiet", "--platform", "linux/amd64", ref], check=True, **host.lock_args())
            missing = host.image_space(refs, measurements, allocations, reserve_release=True)
            require(ref not in missing, "pulled image not fully cached/unpacked")
        info = json.loads(subprocess.check_output(inspect))[0]
        digests = [s.removeprefix("docker.io/library/") for s in info["RepoDigests"]]
        require(ref in digests and (info["Os"], info["Architecture"]) == ("linux", "amd64"), "image identity mismatch")
        if ref == release["image"]:
            labels = info["Config"]["Labels"]
            require(labels.get("org.opencontainers.image.source") == SOURCE
                    and labels.get("org.opencontainers.image.revision") == release["revision"]
                    and not info["Config"].get("Volumes"), "unexpected backend image")
    probe = ["docker", "run", "--rm", "--pull", "never", "--cgroup-parent", host.SLICE, "--network", "none", "--read-only", "--platform", "linux/amd64"]
    # Override the official image's data volume with disposable tmpfs.
    pg_version = subprocess.check_output(probe + ["--tmpfs", "/var/lib/postgresql/data", "--entrypoint", "postgres",
                                                   values["POSTGRES_IMAGE"], "--version"], text=True, **host.lock_args())
    require(re.fullmatch(r"postgres \(PostgreSQL\) 17\.\d+[^\n]*\n?", pg_version), "PostgreSQL 17 required")
    jar = subprocess.check_output(probe + ["--entrypoint", "cat", release["image"], "/app/app/lib/app-0.1.0.jar"], **host.lock_args())
    with zipfile.ZipFile(io.BytesIO(jar)) as package:
        require(b"telegramDispatchAllowed" in package.read("com/hookah/platform/backend/ProductionTrafficGate.class"),
                "backend does not support process-bound production admission")
        if values.get(MEDIA_FLAG) == "true":
            require(package.read("pdf-worker-protocol.txt") == b"HTPDF1\n" and
                    PRODUCTION_BUCKET.encode() in package.read(
                        "com/hookah/platform/backend/miniapp/venue/staff/StaffPhotoStorageKt.class"),
                    "image lacks the production R2 or PDF worker contract")
        if venue_branding:
            require(b"VENUE_BRANDING_ENABLED" in package.read("com/hookah/platform/backend/ApplicationKt.class")
                    and "com/hookah/platform/backend/miniapp/venue/media/VenueBrandingService.class" in package.namelist(),
                    "image lacks the venue branding runtime contract")
        if schema in BROWSER_SCHEMAS:
            require(browser_image(package, schema), "image lacks the reviewed browser settings or credentials contract")
    require(manifest(jar) == source_manifest(
        historical=schema == 143, restore_schema=schema if schema > 147 else None), "packaged migration manifest differs")


def check_history(raw, allowed=(143,)):
    rows = json.loads(raw)
    require(isinstance(rows, list) and all(r.get("success") is True for r in rows), "unsuccessful Flyway history")
    actual = [{k: row[k] for k in ("version", "script", "checksum")} for row in rows]
    latest = max(allowed)
    expected = history_for(source_manifest(historical=latest <= 143, restore_schema=latest if latest > 147 else None))
    require(len(actual) in allowed and actual == expected[:len(actual)], "Flyway versions, scripts or checksums differ")


def compare_update(previous, desired, *, enable_branding=False, enable_browser=False, enable_providers=False):
    old = json.loads(previous.read_bytes())
    new = json.loads(desired)
    previous_sha = old["services"]["backend"]["environment"]["APP_VERSION"]
    require(isinstance(previous_sha, str) and re.fullmatch("[0-9a-f]{40}", previous_sha), "invalid previous revision")
    if enable_branding:
        old_value, new_value = (doc["services"]["backend"]["environment"].pop(BRANDING_FLAG, "false")
                                for doc in (old, new))
        require(old_value == "false" and new_value == "true", "branding approval needs exactly one off-to-on change")
    if enable_browser:
        # Only the reviewed closed transition may add the two settings. Never rotate on update.
        for key in WEB_KEYS:
            del new["services"]["backend"]["environment"][key]
    if enable_providers:
        # V160 had no provider settings. Preserve its key and origin byte-for-byte.
        env = new["services"]["backend"]["environment"]
        for key in PROVIDER_KEYS:
            env.pop(key, None)
    for doc in (old, new):
        doc.pop("x-hookah-transition", None)
        doc.pop("x-hookah-schema", None)
        doc.pop("x-hookah-sql-manifest", None)
        doc.pop("x-hookah-release-evidence", None)
        backend = doc["services"]["backend"]
        if "pdf-worker" in doc["services"]:
            worker = doc["services"]["pdf-worker"]
            require(worker.pop("image") == backend["image"], "worker must use the admitted backend digest")
        del backend["image"], backend["environment"]["APP_VERSION"]
    require(old == new, "update permits only the backend digest and revision to change")
    return previous_sha


def release_identity(doc):
    service = doc["services"]["backend"]
    sha, image = service["environment"]["APP_VERSION"], service["image"]
    require(re.fullmatch("[0-9a-f]{40}", sha) and re.fullmatch(IMAGE_RE, image), "invalid release identity")
    return {"revision": sha, "image": image}


def confirm_transition(previous, desired, *, offline=False):
    old, new = json.loads(previous.read_bytes()), json.loads(desired)
    versions = plan_schema(old), plan_schema(new)
    transition = new.get("x-hookah-transition", {})
    enable_branding = BRANDING_APPROVAL in transition
    if enable_branding:
        require(offline and versions == BRANDING_TRANSITION and transition[BRANDING_APPROVAL] is True,
                "branding approval is valid only for strict V149 to V150")
    compare_update(previous, desired, enable_branding=enable_branding,
                   enable_browser=offline and versions == BROWSER_ACCESS_TRANSITION,
                   enable_providers=offline and versions == UNIFIED_ACCOUNT_TRANSITION)
    if offline and versions == (147, 149):
        require(release_identity(old) == CUMULATIVE_SOURCE and release_identity(new) == CUMULATIVE_TARGET,
                "offline V147 to V149 requires the exact approved releases")
    elif offline and versions == (143, 147):
        require(release_identity(old) == PARTICIPATION_SOURCE,
                "offline cutover requires the approved V143 predecessor and V147 target")
    elif offline:
        strict_transition(*versions)
    else:
        require(versions == (142, 143) or versions[0] == versions[1] in ORDINARY_SCHEMAS,
                "production offline cutover required")
    predecessor, target = release_identity(old), release_identity(new)
    expected = {"from": predecessor, "to": target}
    if enable_branding:
        expected[BRANDING_APPROVAL] = True
    require(predecessor["revision"] != target["revision"] and predecessor["image"] != target["image"]
            and transition == expected, "update lacks this admitted forward transition")


def admission_pin(plan):
    return plan.with_name(plan.name + ".admitted-sha256")


def verify_plan_pin(plan):
    pin = admission_pin(plan)
    for path in (plan, pin):
        st = path.lstat()
        require(stat.S_ISREG(st.st_mode) and st.st_uid == os.geteuid() and not st.st_mode & 0o077,
                "owner-private admitted plan and receipt required")
    require(pin.read_text() == hashlib.sha256(plan.read_bytes()).hexdigest() + "\n",
            "plan differs from its independent admission receipt")


def sync_directory(directory):
    fd = os.open(directory, os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def publish_plan(plan, document):
    directory = plan.parent.stat()
    require(directory.st_uid == os.geteuid() and not directory.st_mode & 0o077, "private plan directory required")
    require(not os.path.lexists(plan), "refusing to replace an admitted plan")
    pin = admission_pin(plan)
    checksum = (hashlib.sha256(document).hexdigest() + "\n").encode()
    # An interruption after publishing the receipt may be retried with the same bytes.
    for path, content in ((pin, checksum), (plan, document)):
        with tempfile.NamedTemporaryFile(dir=plan.parent) as tmp:
            tmp.write(content)
            tmp.flush()
            os.fsync(tmp.fileno())
            try:
                os.link(tmp.name, path)
            except FileExistsError:
                require(path == pin and stat.S_ISREG(pin.lstat().st_mode) and pin.read_bytes() == checksum,
                        "conflicting admission receipt")
        sync_directory(plan.parent)
    verify_plan_pin(plan)


def check_postgres_image(ref):
    require(re.fullmatch(r"postgres@sha256:[0-9a-f]{64}", ref), "approved official PostgreSQL digest required")
    image, = json.loads(subprocess.check_output(["docker", "image", "inspect", "--platform", "linux/amd64", ref]))
    require(ref in [name.removeprefix("docker.io/library/") for name in image["RepoDigests"]] and
            (image["Os"], image["Architecture"]) == ("linux", "amd64"), "admitted PostgreSQL image identity changed")
    return image


def check_target_image(plan):
    identity = release_identity(json.loads(plan.read_bytes()))
    image = json.loads(subprocess.check_output(
        ["docker", "image", "inspect", "--platform", "linux/amd64", identity["image"]]))[0]
    labels = image["Config"].get("Labels") or {}
    require(identity["image"] in image["RepoDigests"] and (image["Os"], image["Architecture"]) == ("linux", "amd64")
            and labels.get("org.opencontainers.image.source") == SOURCE
            and labels.get("org.opencontainers.image.revision") == identity["revision"],
            "target image no longer matches the admitted revision and digest")
    return image


def verify_forward(previous, desired):
    compare = github_get(f"compare/{previous}...{desired}?per_page=1")
    require(compare["status"] == "ahead" and compare["merge_base_commit"]["sha"] == previous,
            "ordinary update requires a descendant of the current revision")


def matches_running_image(data, ref, image):
    if data["Config"]["Image"] != ref or image["Os"] != "linux" or image["Architecture"] != "amd64":
        return False
    # Containerd may record the index in Image and its selected child in ImageManifestDescriptor.
    if data["Image"] == image["Id"]:
        return True
    child = (image.get("Descriptor") or {}).get("digest")
    return (bool(child) and data["Image"] == ref.split("@")[1]
            and (data.get("ImageManifestDescriptor") or {}).get("digest") == child)


class ProductionWorker(PdfWorkerAdmission):
    run = staticmethod(subprocess.check_output)

    def __init__(self, plan):
        self.project = PRODUCTION_PROJECT
        self.compose_file = plan
        self.root = plan.resolve().parent

    def verify_backend_socket(self, data):
        self.pdf_mount([m for m in data["Mounts"] if m["Type"] == "volume"], writable=False)
        host = data["HostConfig"]
        self.pdf_host_mount({
            "Mounts": [m for m in host.get("Mounts") or [] if m.get("Target") == PDF_IPC],
            "Binds": [b for b in host.get("Binds") or [] if PDF_IPC in b.split(":")[1:2]],
        }, writable=False)


def verify_running(plan, *, database_only=False):
    doc = json.loads(plan.read_bytes())
    compose = ["docker", "compose", "-p", PRODUCTION_PROJECT, "--env-file", "/dev/null", "-f", str(plan)]
    hashes = dict(line.split() for line in subprocess.check_output(compose + ["config", "--hash", "*"],
                                                                 text=True).splitlines())
    media = doc["services"]["backend"].get("environment", {}).get(PDF_FLAG) == "true"
    services = {"postgres", "backend", "pdf-worker"} if media else {"postgres", "backend"}
    require(doc["name"] == PRODUCTION_PROJECT and set(hashes) == services, "wrong topology")
    if not database_only:
        host.verify_slice()
    postgres_id = None
    for service, config_hash in hashes.items():
        if database_only and service != "postgres":
            continue
        cid = subprocess.check_output(compose + ["ps", "-q", service], text=True).strip()
        require(re.fullmatch("[0-9a-f]{12,64}", cid), f"missing or duplicate {service}")
        data = json.loads(subprocess.check_output(["docker", "inspect", cid]))[0]
        ref = doc["services"][service]["image"]
        image = json.loads(subprocess.check_output(["docker", "image", "inspect", "--platform", "linux/amd64", ref]))[0]
        labels = data["Config"]["Labels"]
        require(data["State"]["Running"] and matches_running_image(data, ref, image)
                and labels.get("com.docker.compose.config-hash") == config_hash
                and labels.get("com.docker.compose.service") == service
                and labels.get("com.docker.compose.project") == doc["name"], f"{service} differs from release")
        if not database_only:
            host.verify_container(service, data)
        nets = set(data["NetworkSettings"]["Networks"])
        if service == "postgres":
            require(re.fullmatch(r"postgres@sha256:[0-9a-f]{64}", ref) and
                    data["State"].get("Health", {}).get("Status") == "healthy", "PostgreSQL is not healthy or pinned")
            postgres_id = data["Id"]
            volumes = [m for m in data["Mounts"] if m["Destination"] == "/var/lib/postgresql/data"]
            require(len(volumes) == 1 and volumes[0]["Type"] == "volume"
                    and volumes[0]["Name"] == f"{PRODUCTION_PROJECT}_pgdata" and volumes[0]["RW"]
                    and nets == {f"{PRODUCTION_PROJECT}_database"} and not data["HostConfig"]["PortBindings"],
                    "unexpected database binding")
        elif service == "pdf-worker":
            require(ref == doc["services"]["backend"]["image"], "unexpected PDF image")
            require(subprocess.check_output(["docker", "info", "--format", "{{.CgroupVersion}}"]).strip() == b"2",
                    "PDF worker requires cgroup v2")
            ProductionWorker(plan).observe_pdf_worker(data, {
                "id": data["Image"], "pdf_worker_env_hash": digest(sorted(image["Config"].get("Env", [])))})
        else:
            if media:
                ProductionWorker(plan).verify_backend_socket(data)
            verify_web_environment(data["Config"].get("Env", []), doc["services"]["backend"]["environment"])
            flags = [entry.split("=", 1)[1] for entry in data["Config"].get("Env", [])
                     if entry.startswith(BRANDING_FLAG + "=")]
            require(flags == ["true"] if branding_enabled(doc) else flags in ([], ["false"]),
                    "running venue branding differs from the admitted plan")
            require(data["State"].get("Health", {}).get("Status", "healthy") == "healthy"
                    and nets == {f"{PRODUCTION_PROJECT}_database", f"{PRODUCTION_PROJECT}_outbound"}
                    and data["HostConfig"]["PortBindings"] == {"8080/tcp": [{"HostIp": "127.0.0.1", "HostPort": "18080"}]},
                    "unexpected backend network binding")

    return postgres_id


def pg_query(cid, user, sql):
    return subprocess.check_output(
        ["docker", "exec", "-i", cid, "psql", "-XqAtw", "-v", "ON_ERROR_STOP=1", "-U", user, "-d", "hookah_prod"],
        input=sql, text=True).strip()


def branding_enabled(document):
    services = document.get("services", {})
    env = services.get("backend", {}).get("environment", {})
    flag = env.get(BRANDING_FLAG, "false")
    require(flag in ("true", "false"), "invalid admitted branding flag")
    if flag == "true":
        schema = document.get("x-hookah-schema")
        require(type(schema) is int and schema >= VENUE_BRANDING_SCHEMA and "pdf-worker" in services
                and all(env.get(key) == "true" for key in MEDIA_RUNTIME_FLAGS),
                "venue branding requires V150 and the admitted private production R2")
        check_media({**env, MEDIA_FLAG: "true"})
    return flag == "true"


def plan_schema(document):
    version = document.get("x-hookah-schema", 142)
    require(type(version) is int and (version in (142, 143, 147) or
            (version == 149 and document.get("x-hookah-transition") ==
             {"from": CUMULATIVE_SOURCE, "to": CUMULATIVE_TARGET} and "services" in document
             and release_identity(document) == CUMULATIVE_TARGET) or
            (version in RESTORE_MANIFESTS and
             (version in ORDINARY_SCHEMAS or any(end == version for _, end in STRICT_TRANSITIONS)) and
             document.get("x-hookah-sql-manifest") == RESTORE_MANIFESTS[version] and
             document.get("x-hookah-transition", {}).get("to") == release_identity(document))),
            "unapproved plan schema")
    branding_enabled(document)
    services = document.get("services", {})
    env = services.get("backend", {}).get("environment", {})
    if version in BROWSER_SCHEMAS:
        require(WEB_KEYS <= env.keys() and env.get("CORS_ALLOWED_HOSTS") == PRODUCTION_WEB_ORIGIN,
                "browser release requires its reviewed origin, key and CORS")
        check_web_auth(env, PRODUCTION_WEB_ORIGIN)
    else:
        require(WEB_KEYS.isdisjoint(env), "browser settings require V160")
    if version in (TABLE_BROWSER_VISITS_SCHEMA, DUTY_SCHEMA, VISIBILITY_SCHEMA):
        check_providers(env)
    else:
        require(PROVIDER_KEYS.isdisjoint(env), "optional providers require V162")
    require(all(BROWSER_KEYS.isdisjoint(config.get("environment", {})) for name, config in services.items()
                if name != "backend"), "browser settings are backend-only")
    return version


def strict_transition(source, target):
    contract = STRICT_TRANSITIONS.get((source, target))
    require(type(source) is int and type(target) is int and source < target and
            target in RESTORE_MANIFESTS and isinstance(contract, StrictTransition),
            "no reviewed strict migration contract for this schema pair")
    return contract


def cluster_identity(plan):
    cid = verify_running(plan, database_only=True)
    network = json.loads(subprocess.check_output(["docker", "network", "inspect", f"{PRODUCTION_PROJECT}_database"]))[0]
    volume = json.loads(subprocess.check_output(["docker", "volume", "inspect", f"{PRODUCTION_PROJECT}_pgdata"]))[0]
    require(network["Internal"] and cid in network["Containers"] and volume["Driver"] == "local" and not volume.get("Options")
            and all((r.get("Labels") or {}).get("com.docker.compose.project") == PRODUCTION_PROJECT
                    for r in (network, volume)), "database network or volume is not project-owned")
    identity = pg_query(cid, "postgres", "SELECT system_identifier, oid FROM pg_control_system(), pg_database "
                        "WHERE datname=current_database() AND current_database()='hookah_prod' "
                        "AND to_regnamespace('hookah_recovery') IS NULL "
                        "AND (SELECT rolcanlogin FROM pg_roles WHERE rolname='hookah_app') "
                        "AND pg_get_userbyid(datdba)='hookah_app' AND current_setting('server_version_num')::int/10000=17;")
    require(re.fullmatch(r"[1-9][0-9]*\|[1-9][0-9]*", identity), "unexpected PostgreSQL database identity")
    return {"container": cid, "cluster_and_db": identity, "network": network["Id"],
            "volume": volume["Name"], "volume_created": volume["CreatedAt"]}


def schema_contracts(schema):
    # Each admitted prefix retains all earlier physical contracts, including on restore.
    if schema == VISIBILITY_SCHEMA:
        return schema_contracts(DUTY_SCHEMA) + ("staff-today-schema.sql",)
    if schema == DUTY_SCHEMA:
        return schema_contracts(TABLE_BROWSER_VISITS_SCHEMA) + ("personal-duty-schema.sql",)
    if schema == TABLE_BROWSER_VISITS_SCHEMA:
        return schema_contracts(UNIFIED_ACCOUNT_SCHEMA) + ("table-browser-visits-schema.sql",)
    if schema == UNIFIED_ACCOUNT_SCHEMA:
        # Includes the replacement constraints for users, browser and staff sessions.
        return schema_contracts(TAB_TRANSFER_SCHEMA) + ("unified-account-schema.sql",)
    return tuple(contract for version, contract in (
        (BILLING_CORRECTIONS_SCHEMA, BILLING_CORRECTIONS_CONTRACT),
        (OPERATIONAL_ORDERS_SCHEMA, OPERATIONAL_ORDERS_CONTRACT),
        (SPLIT_BILLS_SCHEMA, SPLIT_BILLS_CONTRACT),
        (TAB_TRANSFER_SCHEMA, "tab-transfer-schema.sql"),
        (STAFF_SESSIONS_SCHEMA, "staff-sessions-schema.sql" if schema < BROWSER_ACCESS_SCHEMA
         else "browser-access-schema.sql"),
        (USER_IDENTITY_SCHEMA, "user-identity-schema.sql"),
    ) if version <= schema)


def database_identity(plan, transition_from=None, *, before_start=False):
    identity = cluster_identity(plan)
    allowed = [plan_schema(json.loads(plan.read_bytes()))]
    if transition_from is not None:
        predecessor = plan_schema(json.loads(transition_from.read_bytes()))
        pair = (predecessor, allowed[0])
        if pair in ((143, 147), (147, 149)) or pair in STRICT_TRANSITIONS:
            # Observe an interrupted Flyway run only for the exact admitted maintenance pair.
            # A single-plan check (including open, rollback and backup) still requires its final version.
            confirm_transition(transition_from, plan.read_bytes(), offline=True)
            allowed = range(predecessor, allowed[0] + 1)
        else:
            allowed.append(predecessor)
    raw = pg_query(identity["container"], "hookah_app", (PROFILE / "history.sql").read_text())
    check_history(raw, allowed)
    actual = len(json.loads(raw))
    for contract in schema_contracts(actual):
        require(pg_query(identity["container"], "hookah_app", (PROFILE / contract).read_text()) == "t",
                f"production schema differs from {contract}")
    if transition_from is not None and pair in INVENTORY_TRANSITIONS:
        contract = strict_transition(*pair)
        if actual in (predecessor, UNIFIED_ACCOUNT_SCHEMA) or before_start:
            check = contract.source_sql if actual == predecessor else contract.pristine_sql
            prefix = "\\set unified_partial_161 1\n" if actual == UNIFIED_ACCOUNT_SCHEMA else ""
            require(pg_query(identity["container"], "postgres", prefix + (PROFILE / check).read_text()) == "t",
                    f"V{pair[1]} migration has unexpected objects or early writes")
    # A two-plan observation also runs after public activation. Only a first migration
    # start needs pristine V160. V159 has no serving writer under any circumstances.
    if transition_from is not None and pair == BROWSER_ACCESS_TRANSITION and (
            actual == USER_IDENTITY_SCHEMA or (before_start and actual == BROWSER_ACCESS_SCHEMA)):
        prefix = "\\set browser_partial_159 1\n" if actual == USER_IDENTITY_SCHEMA else ""
        require(pg_query(identity["container"], "postgres", prefix + (PROFILE / "browser-access-pristine.sql").read_text())
                == "t", "browser migration contains unexpected writes or incomplete identity backfill")
    return identity


def verified_database(plan, recipient=None, transition_from=None, *, before_start=False):
    record = json.loads((plan.parent / "postgres-binding.json").read_bytes())
    expected_recipient = record.pop("recipient")
    pending = GATE.with_name(".install-intent")
    decision = record.pop("successor_review_sha256", None)
    require(decision is None or os.path.lexists(pending), "missing successor enrollment receipt")
    if os.path.lexists(pending):
        intent = json.loads(pending.read_bytes())
        if decision is not None or intent["mode"] == "install-successor":
            require(intent["mode"] == "install-successor" and intent.get("registered") is True and
                    isinstance(decision, str) and re.fullmatch("[0-9a-f]{64}", decision) and
                    intent["retirement_review_sha256"] == decision and intent["pristine"] == record and
                    intent["recipient"] == expected_recipient and Path(intent["target"]["path"]).parent == plan.resolve().parent,
                    "database binding differs from completed successor enrollment")
    require(recipient is None or recipient == expected_recipient, "backup recipient differs from enrolled recovery key")
    if before_start:
        require(transition_from is not None, "missing predecessor for migration start")
        observed = database_identity(plan, transition_from, before_start=True)
    else:
        observed = database_identity(plan, transition_from)
    require(observed == record, "PostgreSQL differs from installation binding")
    return observed["container"]


def recovery_admission_sql(schema):
    require(schema in RESTORABLE_SCHEMAS, "unknown recovery admission schema")
    require(schema <= MENU_ITEM_PHOTO_SCHEMA or schema in RECOVERY_PRISTINE,
            "this schema needs explicit successor recovery checks")
    sql = (PROFILE / "recovery-admission.sql").read_text().rstrip().removesuffix(";")
    for introduced, tables in sorted(RECOVERY_PRISTINE.items()):
        if introduced <= schema:
            sql += "".join(f" AND NOT EXISTS (SELECT FROM {table})" for table in tables)
    if schema >= STAFF_SESSIONS_SCHEMA:
        sql += " AND NOT EXISTS (SELECT FROM guest_tab_transfer_requests WHERE status = 'PENDING')"
    return sql + ";"


def require_empty_enrollment(cid, schema):
    # First enrollment is documented before customer data. An ordinary bind must never
    # legitimize a raw pg_restore that predates the recovery schema marker.
    require(pg_query(cid, "postgres", "SELECT NOT EXISTS (SELECT FROM users) "
                     "AND NOT EXISTS (SELECT FROM venues) AND NOT EXISTS (SELECT FROM orders) "
                     "AND NOT EXISTS (SELECT FROM bookings) AND NOT EXISTS (SELECT FROM invoices)") == "t" and
            pg_query(cid, "postgres", recovery_admission_sql(schema)),
            "first enrollment requires a clean installation before business data or grants")


def check_recipient(recipient):
    require(re.fullmatch(r"age1[ac-hj-np-z02-9]{58}", recipient), "a native public age recipient is required")
    subprocess.run(["age", "-r", recipient], input=b"", stdout=subprocess.DEVNULL, check=True)


def publish_binding(plan, record):
    with tempfile.NamedTemporaryFile(dir=plan.parent) as f:
        f.write(json.dumps(record).encode())
        f.flush()
        os.fsync(f.fileno())
        os.link(f.name, plan.parent / "postgres-binding.json")
    sync_directory(plan.parent)


def enroll_database(plan, recipient, *, first_install=False):
    check_recipient(recipient)
    target = database_identity(plan)
    hold = GATE.with_name("recovery-hold")
    if os.path.lexists(hold):
        incident = json.loads(hold.read_bytes())
        require(not first_install and incident.get("target") == target and
                incident.get("plan_sha256") == hashlib.sha256(plan.read_bytes()).hexdigest(),
                "first binding must match the enrolled recovery target")
    else:
        require(first_install and not os.path.lexists(GATE.with_name("recovery-accepted")),
                "confirm a genuine first installation or enroll the replacement through recovery-begin")
    pending = GATE.with_name(".install-intent")
    if os.path.lexists(pending):
        verify_plan_pin(plan)
        intent = json.loads(pending.read_bytes())
        require(intent.get("mode") != "install-successor", "clean successor requires its signed enrollment")
        installed = intent["target"]
        require(installed["path"] == str(plan.resolve()) and installed["sha256"] == hashlib.sha256(plan.read_bytes()).hexdigest(),
                "cannot enroll a different pending installation")
    require_empty_enrollment(target["container"], plan_schema(json.loads(plan.read_bytes())))
    publish_binding(plan, dict(target, recipient=recipient))
    if os.path.lexists(pending):
        pending.unlink()
        sync_directory(GATE.parent)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    actions = parser.add_subparsers(dest="action", required=True)
    actions.add_parser("history", help="verify ordered Flyway JSON on stdin").add_argument(
        "--schema", type=int, choices=RESTORABLE_SCHEMAS, default=143)
    actions.add_parser("running", help="check live image, configuration and bindings").add_argument("plan", type=Path)
    for name in ("bind-db", "backup-db"):
        cmd = actions.add_parser(name)
        cmd.add_argument("plan", type=Path)
        cmd.add_argument("recipient")
        if name == "bind-db":
            cmd.add_argument("--first-install", action="store_true", help="operator confirmed this is the first production installation")
    for name in ("check", "admit"):
        cmd = actions.add_parser(name)
        cmd.add_argument("runtime", type=Path)
        cmd.add_argument("candidate", type=Path)
        if name == "admit":
            cmd.add_argument("output", type=Path)
            cmd.add_argument("--schema", type=int, choices=(143, 147), default=147,
                             help="select 143 only for the pinned historical pilot image")
            cmd.add_argument("--image-sizes", type=Path, help="qualified packed and unpacked bounds per missing linux/amd64 digest and storage driver")
            cmd.add_argument("--evidence", type=Path, help="previously qualified release receipt from custody")
            cmd.add_argument("--evidence-sha256", help="independent pin recorded at live admission")
            cmd.add_argument("--candidate-zip", type=Path, help="original GitHub Actions ZIP obtained on the operator Mac")
            cmd.add_argument("--attempt", type=int, help="owner-approved CI run attempt")
            cmd.add_argument("--previous", type=Path, help="current admitted Compose file for an update")
    args = parser.parse_args()
    if args.action in ("admit", "bind-db"):
        with host.operator_lock():
            return execute(args)
    return execute(args)


def execute(args):
    if args.action == "history":
        check_history(sys.stdin.buffer.read(), [args.schema])
    elif args.action == "running":
        verify_running(args.plan)
    elif args.action == "bind-db":
        enroll_database(args.plan, args.recipient, first_install=args.first_install)
    elif args.action == "backup-db":
        print(verified_database(args.plan, args.recipient))
        return
    else:
        values = runtime(args.runtime)
        release = candidate(args.candidate)
        schema = getattr(args, "schema", 147)
        offline = getattr(args, "offline", False)
        previous = json.loads(args.previous.read_bytes()) if args.action == "admit" and args.previous else None
        old_schema = plan_schema(previous) if previous is not None else None
        enable_branding = getattr(args, "enable_venue_branding", False)
        require(not enable_branding or (args.action == "admit" and offline and (old_schema, schema) == BRANDING_TRANSITION),
                "branding approval is valid only for strict V149 to V150")
        # The serving plan owns this setting. Future ordinary releases inherit it without editing runtime.env.
        venue_branding = enable_branding or (previous is not None and branding_enabled(previous))
        branding_options = {"venue_branding": True} if venue_branding else {}
        document = render(values, release, bind_directory=getattr(args, "bind_directory", None), **branding_options)
        if args.action == "admit":
            plan = json.loads(document)
            historical = offline and (old_schema, schema) == (147, 149)
            if historical:
                require(release == dict(CUMULATIVE_TARGET, ci_run=CUMULATIVE_RUN) and args.attempt == CUMULATIVE_ATTEMPT,
                        "unapproved V149 admission")
            elif schema in RESTORE_MANIFESTS:
                require(args.previous and (offline or old_schema == schema in ORDINARY_SCHEMAS),
                        "unapproved production schema admission")
                if offline:
                    strict_transition(old_schema, schema)
                plan["x-hookah-sql-manifest"] = RESTORE_MANIFESTS[schema]
            else:
                require(schema in (143, 147), "unapproved admission schema")
            plan["x-hookah-schema"] = schema
            if args.previous:
                predecessor = release_identity(previous)
                plan["x-hookah-transition"] = {"from": predecessor, "to": release_identity(plan)}
                if enable_branding:
                    plan["x-hookah-transition"][BRANDING_APPROVAL] = True
                confirm_transition(args.previous, json.dumps(plan).encode(), offline=offline)
                verify_forward(predecessor["revision"], release["revision"])
            archive = getattr(args, "archive", None)
            if getattr(args, "candidate_zip", None):
                require(args.candidate_zip.stat().st_size <= 4 * 1024**2, "candidate ZIP exceeds limit")
                archive = args.candidate_zip.read_bytes()
            receipt = verify_published(release, args.evidence, args.evidence_sha256, archive=archive,
                                       expected_attempt=getattr(args, "attempt", None))
            allocations = []
            if args.previous:
                host.image_space(host.plan_images(json.loads(args.previous.read_bytes())["services"]))
                path, db, wal = host.database_space(verified_database(args.previous))
                allocations.append((path, db + wal))
            verify_images(values, release, args.image_sizes, allocations, schema=schema, **branding_options)
            if args.previous:
                host.image_space(host.plan_images(json.loads(args.previous.read_bytes())["services"]))
            verify_bot(values)
            # Bind provenance to the private plan without placing runtime secrets in custody evidence.
            plan["x-hookah-release-evidence"] = receipt
            document = json.dumps(plan).encode()
            # Publish a complete private plan once, after all checks; never overwrite a running plan.
            publish_plan(args.output, document)
    print("OK", args.action)


if __name__ == "__main__":
    try:
        main()
    except (Refused, ValueError, KeyError, OSError, subprocess.CalledProcessError) as exc:
        raise SystemExit(f"production profile refused: {exc}") from None
