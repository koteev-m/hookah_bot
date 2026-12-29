"""Ordinary Hookah release. The Mac owns custody and Chromium. The VPS owns the existing operator lock."""
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import select
import shlex
import socket
import stat
import subprocess
import sys
import tempfile
import time
import zipfile
from types import SimpleNamespace

import production_profile as profile
import production_traffic as traffic
from simple_staging import STAGING_WEB_ORIGIN, Refused, atomic, private_json, require

ROOT = profile.ROOT
MAC_ROOT = Path("/Users/maksimmartynov/IdeaProjects/hookah_bot_ANT")
OPERATOR = Path("/var/lib/hookah-production/operator")
BACKUP_ENV = Path("/etc/hookah-production/backup.env")
SERVICE = "hookah-production-backup.service"
TIMER = "hookah-production-backup.timer"
SHA = r"[a-f0-9]{40}"
sys.path.insert(0, str(profile.PROFILE))
import backup_points as points
import media_backup


def output(*args):
    return subprocess.check_output(args, text=True).strip()


def project_identity(task):
    import tomllib  # Mac operator only; the production and restore helpers also support Python 3.9.
    def git(*args):
        return output("git", "--no-optional-locks", *args)
    require(re.fullmatch(r"HT-[A-Z0-9][A-Z0-9-]*", task) and Path.cwd().resolve() == ROOT == MAC_ROOT,
            "STOP_PROJECT_CONTEXT_CONTAMINATION: operator cwd/task")
    gd = ROOT / ".git"
    for args, expected in [(("--show-toplevel",), ROOT), (("--absolute-git-dir",), gd),
                           (("--git-common-dir",), gd), (("--git-path", "index"), gd / "index")]:
        require(Path(git("rev-parse", "--path-format=absolute", *args)).resolve() == expected,
                "STOP_PROJECT_CONTEXT_CONTAMINATION: Git paths")
    head = git("rev-parse", "--verify", "HEAD^{commit}")
    registered = git("worktree", "list", "--porcelain").split("\n\n")
    require(any(r.splitlines()[:2] == ["worktree " + str(ROOT), "HEAD " + head] for r in registered),
            "STOP_PROJECT_CONTEXT_CONTAMINATION: checkout")
    for flags in ([], ["--push"]):
        urls = git("remote", "get-url", *flags, "--all", "origin").splitlines()
        require(urls and all(re.fullmatch(r"(?:https://|ssh://git@|git@)github\.com[/:]koteev-m/hookah_bot(?:\.git)?", u)
                             for u in urls), "STOP_PROJECT_CONTEXT_CONTAMINATION: origin")
    keys = git("config", "--includes", "--name-only", "--list").lower().splitlines()
    require(not any(re.match(r"^(include|url\.|core\.(worktree|hookspath|alternaterefscommand))", k) for k in keys)
            and not any(os.path.lexists(gd / n) for n in ("commondir", "objects/info/alternates", "objects/info/http-alternates"))
            and all((gd / n).resolve() == gd / n for n in ("HEAD", "index", "refs", "config", "objects", "config.worktree")),
            "STOP_PROJECT_CONTEXT_CONTAMINATION: Git redirection")
    require(not any(k.startswith("GIT_") and k not in ("GIT_OPTIONAL_LOCKS", "GIT_PAGER", "GIT_CONFIG_COUNT")
                    and not re.fullmatch(r"GIT_CONFIG_(KEY|VALUE)_\d+", k) for k in os.environ),
            "STOP_PROJECT_CONTEXT_CONTAMINATION: Git environment")
    for i in range(int(os.getenv("GIT_CONFIG_COUNT", "0"))):
        require(re.fullmatch(r"(credential|http)\.https://chatgpt(?:-staging)?\.com/backend-api/codex/sites/git/"
                             r"\.(helper|useHttpPath|proactiveAuth|followRedirects)", os.getenv(f"GIT_CONFIG_KEY_{i}", "")),
                "STOP_PROJECT_CONTEXT_CONTAMINATION: injected Git setting")
    require((ROOT / "AGENTS.md").read_bytes() == subprocess.check_output(
        ["git", "--no-optional-locks", "show", "HEAD:AGENTS.md"]), "STOP_PROJECT_CONTEXT_CONTAMINATION: instructions")
    codex = Path(os.environ.get("CODEX_HOME", Path.home() / ".codex"))
    for config in (codex / "config.toml", ROOT / ".codex/config.toml"):
        if config.is_file():
            doc = tomllib.loads(config.read_text())
            require(not any(doc.get(k) for k in ("project_doc_fallback_filenames", "model_instructions_file",
                                                "developer_instructions", "instructions")),
                    "STOP_PROJECT_CONTEXT_CONTAMINATION: verify custom instruction origins")
    for directory in (codex, *ROOT.parents, ROOT, ROOT / "scripts", ROOT / "deploy", profile.PROFILE):
        for name in ("AGENTS.override.md", "AGENTS.md"):
            path = directory / name
            require(not os.path.lexists(path) or (path.resolve() == path and
                    (path == ROOT / "AGENTS.md" or not path.read_bytes().strip())),
                    "STOP_PROJECT_CONTEXT_CONTAMINATION: additional instruction authority")
    return head


RELEASE_TOOLING_PATHS = {
    media_backup.BRANDING_INVENTORY,
    ".github/workflows/ci.yml",
    "backend/app/build.gradle.kts",
    "settings.gradle.kts",
    "scripts/check_ci_route_security.py",
    "scripts/collect_accounting_live_diagnostics.py",
    "scripts/test-accounting-payment-live.py",
    "scripts/test-v126-cutover.sh",
    "scripts/test-v126-isolated-inventory.py",
    "scripts/test-v126-linux-runtime.py",
    "scripts/fixtures/v126-linux-runtime/V126RuntimeFixture.java",
    "scripts/test_analytics_billing_ci.py",
    "scripts/simple_staging.py",
    "scripts/test_simple_staging.py",
}

PRODUCTION_CONTROLLER_PATHS = {
    "scripts/production_profile.py", "scripts/production_update.py",
    "scripts/test_production_profile.py", "scripts/test_production_update.py",
}


BROWSER_INPUTS = {
    "backend/app/src/main/resources/application.conf", "miniapp/package.json", "miniapp/package-lock.json",
    "miniapp/vite.config.ts", "miniapp/web.html",
}
BROWSER_TRANSITIONS = {
    profile.BROWSER_ACCESS_TRANSITION: BROWSER_INPUTS,
    profile.UNIFIED_ACCOUNT_TRANSITION: BROWSER_INPUTS | {"miniapp/table.html"},
    profile.DUTY_TRANSITION: BROWSER_INPUTS | {"miniapp/table.html"},
    profile.VISIBILITY_TRANSITION: BROWSER_INPUTS | {"miniapp/table.html"},
}
BROWSER_CONTROLLER_PATHS = {
    "deploy/production/media_backup.py", "scripts/simple_staging.py", "scripts/test_simple_staging.py",
    "scripts/test_production_media_backup.py", "scripts/test-production-media-restore.py",
}

COMPOSE_CI_POSTGRES_PATHS = {
    "scripts/install-compose-ci-postgres.py",
    "scripts/test_install_compose_ci_postgres.py",
}
V155_RELEASE_PATHS = COMPOSE_CI_POSTGRES_PATHS | {"miniapp/vite.config.ts"}
SPLIT_RELEASES = (profile.SPLIT_BILLS_TRANSITION, profile.STAFF_SESSIONS_TRANSITION)


def compatible_diff(old, new, operator_sha=None, *, migrating=False, strict_pair=None):
    # The operator reviews data semantics for this exact pair. Route infrastructure changes to the strict procedure.
    subprocess.run(["git", "--no-optional-locks", "merge-base", "--is-ancestor", old, new], cwd=ROOT, check=True)
    paths = subprocess.check_output(["git", "--no-optional-locks", "diff", "--no-ext-diff", "--no-renames",
                                     "--name-only", "-z", old, new], cwd=ROOT).decode().split("\0")
    allowed = ("miniapp/src/", "miniapp/e2e/", "backend/app/src/main/kotlin/", "backend/app/src/test/",
               "docs/", "miniapp/public/")
    migration_dir = "backend/app/src/main/resources/db/migration/"
    tooling = []
    permitted_tooling = RELEASE_TOOLING_PATHS
    inputs = BROWSER_TRANSITIONS.get(strict_pair) if migrating else None
    if inputs:
        require(operator_sha, "browser release requires a reviewed operator checkout")
        permitted_tooling = permitted_tooling | inputs
    elif migrating and strict_pair == profile.OPERATIONAL_ORDERS_TRANSITION:
        permitted_tooling = permitted_tooling | V155_RELEASE_PATHS
    elif migrating and strict_pair in SPLIT_RELEASES:
        permitted_tooling = permitted_tooling | COMPOSE_CI_POSTGRES_PATHS
    for path in paths:
        if path.startswith(allowed) or path in ("", "PROJECT_STATUS.md"):
            continue
        if migrating and path.startswith(migration_dir) and re.fullmatch(
                r"(?:postgresql|h2)/V[0-9]+__[^/]+\.sql", path[len(migration_dir):]):
            continue
        if operator_sha and (path in permitted_tooling or path.startswith("deploy/production/") or
                             re.fullmatch(r"scripts/(?:production_[a-z_]+|test[-_]production[-_a-z]+)\.py", path)):
            tooling.append(path)
            continue
        raise Refused("strict procedure required: changes outside ordinary application scope")
    controller_paths = PRODUCTION_CONTROLLER_PATHS
    if inputs:
        controller_paths = controller_paths | BROWSER_CONTROLLER_PATHS
        tooling = sorted(set(tooling) | inputs)
    if strict_pair in SPLIT_RELEASES:
        # V155 images preceding #345 also pick up its media registry. Only the
        # separately enrolled, restore-qualified operator supplies the reviewed schema extensions.
        controller_paths = controller_paths | {"deploy/production/media_backup.py", "scripts/test_production_media_backup.py"}
    if migrating and controller_paths.intersection(tooling):
        # A separately qualified strict controller may follow the already approved application image.
        # Only these files (outside the application's build) may differ in a descendant operator checkout.
        relation = subprocess.run(["git", "--no-optional-locks", "merge-base", "--is-ancestor", new, operator_sha],
                                  cwd=ROOT)
        require(relation.returncode in (0, 1), "cannot establish candidate/operator ancestry")
        if relation.returncode == 0:
            tooling = [path for path in tooling if path not in controller_paths]
    if tooling:
        result = subprocess.run(["git", "--no-optional-locks", "diff", "--no-ext-diff", "--quiet",
                                 operator_sha, new, "--", *[":(literal)" + path for path in tooling]], cwd=ROOT)
        require(result.returncode == 0, "release tooling differs from the enrolled operator revision")


def operator_digest():
    checksum = hashlib.sha256(media_backup.recovery_tools(ROOT).encode())
    for path in (Path(__file__), *(profile.PROFILE / name for name in
                 ("compose.yaml", "init-app.sql", "traffic-gate.sh", "participation-inventory.sql", "smoke.py", "browser-smoke.cjs", SERVICE, TIMER))):
        checksum.update(hashlib.sha256(path.read_bytes()).digest())
    return checksum.hexdigest()


def flags(args):
    require(re.fullmatch(SHA, args.approved_sha) and re.fullmatch(SHA, args.compatible_from)
            and args.approved_sha != args.compatible_from and re.fullmatch(r"sha256:[a-f0-9]{64}", args.digest)
            and args.run > 0 and args.attempt > 0, "exact approved staging candidate and compatible predecessor required")
    release = dict(revision=args.approved_sha, image="ghcr.io/koteev-m/hookah_bot/backend@" + args.digest, ci_run=args.run)
    if getattr(args, "cumulative_cutover", False):
        require(release == dict(profile.CUMULATIVE_TARGET, ci_run=profile.CUMULATIVE_RUN)
                and args.attempt == profile.CUMULATIVE_ATTEMPT
                and args.compatible_from == profile.CUMULATIVE_SOURCE["revision"]
                and re.fullmatch(SHA, args.operator_sha or ""), "exact V147 to V149 release and operator SHA required")
    elif getattr(args, "operator_sha", None):
        require(re.fullmatch(SHA, args.operator_sha) and not getattr(args, "participation_cutover", False),
                "invalid operator revision")
    point = getattr(args, "on_demand_point", None)
    require(point is None or points.NAME.fullmatch(point), "invalid on-demand point")
    if getattr(args, "enable_venue_branding", False):
        require(getattr(args, "strict_transition", None) == "149:150",
                "branding approval is valid only for strict V149 to V150")
    if getattr(args, "strict_transition", None):
        require(args.operator_sha and re.fullmatch(r"[1-9][0-9]{0,3}:[1-9][0-9]{0,3}", args.strict_transition),
                "strict migration requires the enrolled operator revision and source:target schemas")
        source, target = map(int, args.strict_transition.split(":"))
        profile.strict_transition(source, target)
        media_backup.inventory_sql(source)
        media_backup.inventory_sql(target)
        profile.recovery_admission_sql(target)
    return release


def unit_properties(unit, *keys):
    lines = output("systemctl", "show", "--all", unit, *["--property=" + k for k in keys]).splitlines()
    return dict(line.split("=", 1) for line in lines)


def require_empty_unit_arrays(unit, shown, names):
    for name in names:
        if name in shown:
            require(not shown[name], f"unexpected loaded {name} on {unit}")
    missing = [k for k in names if k not in shown]
    if not missing:
        return
    # systemctl show --all can omit empty arrays. Read those properties from the loaded unit.
    interface, empty = {SERVICE: ("Service", "a(sasbttttuii) 0"), TIMER: ("Timer", "a(stt) 0")}[unit]
    path = "/org/freedesktop/systemd1/unit/" + unit.replace("-", "_2d").replace(".", "_2e")
    reply = output("busctl", "--system", "get-property", "org.freedesktop.systemd1", path,
                   "org.freedesktop.systemd1." + interface, *missing)
    require(reply.splitlines() == [empty] * len(missing),
            f"cannot confirm empty loaded properties on {unit}: {', '.join(missing)}")


def schedule(expect_active, *, allow_catchup=False, expect_stopped=False):
    for unit in (TIMER, SERVICE):
        props = unit_properties(unit, "FragmentPath", "DropInPaths", "NeedDaemonReload")
        path = Path("/etc/systemd/system") / unit
        require(props["FragmentPath"] == str(path) and not props["DropInPaths"]
                and path.read_bytes() == (profile.PROFILE / unit).read_bytes(), "backup unit drift; resolve before deployment")
        if props["NeedDaemonReload"] == "yes":
            print("Backup unit reports NeedDaemonReload=yes; verifying loaded settings:", unit, file=sys.stderr)
    timer = unit_properties(TIMER, "UnitFileState", "Unit", "TimersMonotonic", "TimersCalendar", "Persistent",
                            "ActiveState", "NextElapseUSecRealtime")
    hooks = ("ExecCondition", "ExecStartPre", "ExecStartPost", "ExecStop", "ExecStopPost")
    service = unit_properties(SERVICE, "EnvironmentFiles", "Environment", "ExecStart", "Type", *hooks,
                              "ActiveState", "Result", "User")
    require_empty_unit_arrays(SERVICE, service, hooks)
    require_empty_unit_arrays(TIMER, timer, ("TimersMonotonic",))
    command = "/usr/bin/python3 -B ${BACKUP_TOOL} create ${ADMITTED_PLAN} ${AGE_RECIPIENT_FILE} ${BACKUP_SPOOL} ${QUALIFIED_POINTS}"
    require(service["User"] in ("", "root") and service["EnvironmentFiles"] == str(BACKUP_ENV) + " (ignore_errors=no)"
            and service["ExecStart"].count("argv[]=") == 1 and "argv[]=" + command + " ;" in service["ExecStart"]
            and "path=/usr/bin/python3 ;" in service["ExecStart"] and service["Type"] == "oneshot"
            and service["Environment"] == "DOCKER_HOST=unix:///var/run/docker.sock"
            and timer["Unit"] == SERVICE
            and timer["UnitFileState"] == "enabled" and timer["Persistent"] == "yes"
            and timer["TimersCalendar"].count("OnCalendar=") == 1
            and "OnCalendar=*-*-* 00,06,12,18:00:00 UTC ;" in timer["TimersCalendar"],
            "loaded backup schedule/service differs; inspect NeedDaemonReload before release")
    require(service["ActiveState"] in (("inactive", "activating", "active") if allow_catchup else ("inactive",))
            and service["Result"] == "success", "backup busy or unresolved backup error")
    if expect_stopped:
        require(timer["ActiveState"] == "inactive", "backup timer did not stop")
    if expect_active:
        catching_up = allow_catchup and service["ActiveState"] in ("activating", "active")
        require(timer["ActiveState"] == "active" and (timer["NextElapseUSecRealtime"] not in ("", "n/a") or catching_up),
                "backup timer not scheduled")


def settings():
    points.private_file(BACKUP_ENV)
    rows = [s.split("=", 1) for s in BACKUP_ENV.read_text().splitlines() if s and not s.startswith("#")]
    data = dict(rows)
    require(len(data) == len(rows) and set(data) == {"ADMITTED_PLAN", "BACKUP_TOOL", "BACKUP_SPOOL", "AGE_RECIPIENT_FILE",
                                                     "QUALIFIED_POINTS"}, "ambiguous backup environment")
    paths = {k: Path(v) for k, v in data.items()}
    require(all(p.is_absolute() and p == p.resolve() for p in paths.values())
            and paths["ADMITTED_PLAN"].parent == OPERATOR and paths["AGE_RECIPIENT_FILE"] == OPERATOR / "recipient.txt"
            and paths["BACKUP_SPOOL"] == OPERATOR.parent / "scheduled"
            and paths["QUALIFIED_POINTS"].parent == OPERATOR
            and paths["BACKUP_TOOL"].name == "backup_points.py", "unexpected production backup settings")
    return paths


def switch_backup(old, final):
    current = settings()["ADMITTED_PLAN"]
    require(current in (old, final), "backup plan changed independently")
    if current == final:
        return
    raw = BACKUP_ENV.read_bytes()
    before = b"ADMITTED_PLAN=" + os.fsencode(old)
    rows = raw.splitlines(keepends=True)
    require(sum(line.rstrip(b"\r\n") == before for line in rows) == 1, "backup plan compare-and-swap failed")
    st = BACKUP_ENV.stat()
    with tempfile.NamedTemporaryFile(dir=BACKUP_ENV.parent, delete=False) as f:
        tmp = Path(f.name)
        try:
            f.write(b"".join(line.replace(before, b"ADMITTED_PLAN=" + os.fsencode(final), 1)
                             if line.rstrip(b"\r\n") == before else line for line in rows))
            f.flush()
            os.fchown(f.fileno(), st.st_uid, st.st_gid)
            os.fchmod(f.fileno(), stat.S_IMODE(st.st_mode))
            os.fsync(f.fileno())
            require(BACKUP_ENV.read_bytes() == raw, "backup configuration changed")
            os.replace(tmp, BACKUP_ENV)
            profile.sync_directory(BACKUP_ENV.parent)
        finally:
            tmp.unlink(missing_ok=True)


def ask(kind, **fields):
    # stdout is also used by the existing operators; prefix only our structured replies.
    print("HT-UPDATE " + json.dumps(dict(kind=kind, **fields)), flush=True)
    require(select.select([sys.stdin], [], [], 7200 if kind in ("backup", "cold-restore", "target-restore") else 180)[0], "Mac operator response timed out")
    line = sys.stdin.buffer.readline(6 * 1024**2)
    require(line.endswith(b"\n"), "Mac operator disconnected")
    response = json.loads(line)
    if isinstance(response, dict) and "refused" in response:
        raise Refused("Mac operator: " + str(response["refused"]))
    return response


def staging(release, *, venue_branding=False, browser=False):
    record = private_json(Path("/opt/hookah-bot/result.json"))
    require(record["status"] == "SUCCESS" and all(record["target"].get(k) == v for k, v in release.items()),
            "approved candidate differs from successful Hookah staging")
    ids = output("docker", "ps", "-q", "--filter", "label=com.docker.compose.project=hookah-bot",
                 "--filter", "label=com.docker.compose.service=backend").splitlines()
    require(len(ids) == 1 and output("docker", "inspect", "--format", "{{.Config.Image}}", ids[0]) == release["image"],
            "running staging image differs")
    version = json.loads(output("curl", "-fsS", "--max-time", "8", "--noproxy", "*", "http://127.0.0.1:8080/version"))
    require(version["env"] == "staging" and version["version"] == release["revision"], "staging version mismatch")
    if browser or venue_branding:
        env = json.loads(output("docker", "inspect", "--format", "{{json .Config.Env}}", ids[0]))
    if browser:
        # Both containers are local to the VPS. Never forward the inspected environment to the Mac.
        observed = dict(row.split("=", 1) for row in env)
        profile.verify_web_environment(env, observed)
        profile.check_web_auth(observed, STAGING_WEB_ORIGIN)
        profile.check_providers(observed)
        production = profile.runtime(OPERATOR / "runtime.env")
        credentials = profile.BROWSER_KEYS - {"WEB_AUTH_ORIGIN", "WEB_POSTMARK_FROM"}
        require({observed[k] for k in credentials & observed.keys()}.isdisjoint(
                    production[k] for k in credentials & production.keys()),
                "browser release needs independent HT70 and production credentials")
        require(observed.get("CORS_ALLOWED_HOSTS") == STAGING_WEB_ORIGIN
                and profile.WEB_KEYS <= observed.keys() and profile.WEB_KEYS <= production.keys(),
                "browser release needs independent HT70 and production credentials")
    if venue_branding:
        expected = {profile.BRANDING_FLAG: "true", "VENUE_INFO_MEDIA_R2_ENABLED": "true",
                    "STAFF_PHOTOS_R2_BUCKET": "hookah-tootah-media-staging-eu"}
        require(all([line for line in env if line.startswith(key + "=")] == [key + "=" + value]
                    for key, value in expected.items()),
                "running staging has not enabled venue branding on its private R2")


def native(action, plan, previous=None):
    traffic.dispatch_locked(SimpleNamespace(action=action, plan=plan, previous=previous or plan))


def existing_binds(plan):
    # A newer operator checkout must preserve the existing PostgreSQL and traffic-gate mounts.
    services = json.loads(plan.read_bytes())["services"]
    parents = set()
    for svc, name, dest in (("postgres", "init-app.sql", "/docker-entrypoint-initdb.d/10-hookah.sql"),
                            ("backend", "traffic-gate.sh", "/opt/hookah/traffic-gate.sh")):
        binds = [m for m in services[svc]["volumes"] if m["type"] == "bind" and m["target"] == dest]
        require(len(binds) == 1 and binds[0].get("read_only") is True, "unexpected production mount")
        path = Path(binds[0]["source"])
        require(path == path.resolve() and path.is_absolute() and path.name == name
                and path.read_bytes() == (profile.PROFILE / name).read_bytes(), "production mount changed: strict procedure")
        parents.add(path.parent)
    require(len(parents) == 1, "inconsistent production mount roots")
    return parents.pop()


def check_open(plan, *, accepted_instance=None):
    profile.verify_running(plan)
    sha = traffic.backend(plan)["environment"]["APP_VERSION"]
    tokens = profile.GATE.read_text().split()
    require(len(tokens) == 2 and tokens[0] == sha and profile.GATE.with_name("activate").read_text().split() == tokens,
            "live traffic decision does not match plan")
    polling = "running" if traffic.backend(plan)["environment"]["TELEGRAM_BOT_ENABLED"] == "true" else "disabled"
    if accepted_instance is not None:
        require(tokens[1] == accepted_instance and not os.path.lexists(profile.GATE.with_name("recovery-hold")),
                "open decision differs from the accepted JVM or recovery is in progress")
        profile.verified_database(plan)
        traffic.check_edge_open(sha, accepted_instance, polling, allow_degraded=True)
    else:
        traffic.check_edge_open(sha, tokens[1], polling)


def closed_smoke(plan):
    traffic.check_edge_closed()
    profile.verify_running(plan)
    sha = traffic.backend(plan)["environment"]["APP_VERSION"]
    instance = traffic.await_readiness(sha, traffic.image_assets(plan))
    require(ask("browser", sha=sha, instance=instance) is True, "Chromium smoke failed")
    traffic.await_readiness(sha, traffic.image_assets(plan), instance)
    traffic.check_edge_closed()


class Update:
    maintenance = None

    def __init__(self, args, release):
        self.args = args
        self.release = release
        self.config = settings()
        self.journal = OPERATOR / "ordinary-update.json"
        self.new = OPERATOR / ("plan-" + release["revision"] + ".json")
        self.key = dict(candidate=release, attempt=args.attempt, predecessor=args.compatible_from)
        self.offline = self.maintenance is not None or getattr(args, "participation_cutover", False)
        if self.offline:
            self.key["maintenance"] = self.maintenance or "participation-143-147"
        if getattr(args, "operator_sha", None):
            self.key["operator_sha"] = args.operator_sha
        self.on_demand = getattr(args, "on_demand_point", None)
        if self.on_demand:
            self.key["on_demand_point"] = self.on_demand
        self.enable_venue_branding = getattr(args, "enable_venue_branding", False)
        if self.enable_venue_branding:
            self.key[profile.BRANDING_APPROVAL] = True
        self.record = private_json(self.journal) if self.journal.exists() else {}
        # Only restart_backups grants a catch-up snapshot. Never carry the grant into a later phase.
        self.record.pop("backup_plan", None)
        if self.record.get("key") != self.key:
            require(not self.record or self.record["phase"] in ("done", "rolled-back"), "another update needs reconciliation")
            self.record = {}
        self.old = Path(self.record["old"]) if self.record else self.config["ADMITTED_PLAN"]
        require(self.old.parent == OPERATOR and self.old.resolve() == self.old and self.old != self.new,
                "invalid predecessor plan")
        profile.verify_plan_pin(self.old)
        require(traffic.backend(self.old)["environment"]["APP_VERSION"] == args.compatible_from, "wrong predecessor")
        if not self.offline:
            self.target_schema = profile.plan_schema(json.loads(self.old.read_bytes()))
            require(self.target_schema in profile.ORDINARY_SCHEMAS, "no ordinary update contract for current schema")

    def verify_backup(self):
        if self.on_demand:
            verify_backup(self.old, self.config, on_demand_point=self.on_demand)
        else:
            verify_backup(self.old, self.config)

    def phase(self, phase):
        atomic(self.journal, dict(self.record, phase=phase))
        self.record["phase"] = phase

    def verify_staging(self):
        if self.target_schema in profile.BROWSER_SCHEMAS:
            staging(self.release, browser=True)
        elif self.enable_venue_branding:
            staging(self.release, venue_branding=True)
        else:
            staging(self.release)

    def prepare(self):
        require(self.config["ADMITTED_PLAN"] == self.old, "unexpected backup target at admission")
        check_open(self.old)
        schedule(True)
        self.verify_staging()
        archive = base64.b64decode(ask("artifact"), validate=True)
        if not self.new.exists():
            with tempfile.NamedTemporaryFile(mode="w", dir=OPERATOR) as f:
                json.dump(self.release, f)
                f.flush()
                profile.execute(SimpleNamespace(action="admit", runtime=OPERATOR / "runtime.env", candidate=Path(f.name),
                    output=self.new, previous=self.old, bind_directory=existing_binds(self.old),
                    offline=self.offline, schema=self.target_schema, archive=archive, attempt=self.args.attempt, image_sizes=None,
                    evidence=None, evidence_sha256=None, enable_venue_branding=self.enable_venue_branding))
        else:
            profile.verify_published(self.release, archive=archive, expected_attempt=self.args.attempt)
        self.plans()
        self.verify_backup()
        self.record = dict(key=self.key, old=str(self.old), old_pin=profile.admission_pin(self.old).read_text(),
                           new_pin=profile.admission_pin(self.new).read_text())
        if self.offline:
            self.record["point"] = points.datetime.now(points.timezone.utc).strftime(points.STAMP)
            require(not os.path.lexists(self.point()), "maintenance point already exists")
            self.record["writers"] = self.old_writers()
            self.record["binding"] = hashlib.sha256((self.old.parent / "postgres-binding.json").read_bytes()).hexdigest()
        self.phase("closing")

    def plans(self):
        profile.verify_plan_pin(self.new)
        doc = json.loads(self.new.read_bytes())
        profile.confirm_transition(self.old, self.new.read_bytes(), offline=self.offline)
        if self.target_schema in profile.BROWSER_SCHEMAS or doc.get("x-hookah-schema") in profile.BROWSER_SCHEMAS:
            values = profile.runtime(OPERATOR / "runtime.env")
            require(self.target_schema == profile.plan_schema(doc) in profile.BROWSER_SCHEMAS
                    and all(values.get(k) == doc["services"]["backend"]["environment"].get(k)
                            for k in profile.BROWSER_KEYS),
                    "browser settings differ from the admitted plan")
        require(doc["x-hookah-transition"].get(profile.BRANDING_APPROVAL, False) is self.enable_venue_branding,
                "admitted branding approval differs from this operation")
        require((self.offline or profile.plan_schema(json.loads(self.old.read_bytes())) == profile.plan_schema(doc))
                and doc["x-hookah-release-evidence"]["candidate"] == self.release
                and doc["x-hookah-release-evidence"]["attempt"] == self.args.attempt,
                "strict update required: release or schema differs")
        if self.record:
            if self.offline:
                require(hashlib.sha256((self.old.parent / "postgres-binding.json").read_bytes()).hexdigest()
                        == self.record["binding"], "database binding changed during maintenance")
            require(profile.admission_pin(self.old).read_text() == self.record["old_pin"]
                    and profile.admission_pin(self.new).read_text() == self.record["new_pin"], "admitted plans changed")

    def restart_backups(self, plan):
        require(settings()["ADMITTED_PLAN"] == plan, "backup target changed before restarting timer")
        atomic(self.journal, dict(self.record, backup_plan=str(plan)))
        subprocess.run(["systemctl", "start", TIMER], check=True)
        schedule(True, allow_catchup=True)

    def finish(self, plan, outcome):
        check_open(plan)
        media_backup.backup_target(plan, self.config["AGE_RECIPIENT_FILE"].read_text().strip(), online=True)
        switch_backup(self.old if plan == self.new else self.new, plan)
        self.restart_backups(plan)
        self.phase(outcome)

    def rollback(self):
        self.phase("rollback")
        which = traffic.state(self.old, self.new)
        require(which in ("NEW running", "NEW stopped", "OLD running", "OLD stopped"),
                "unknown deployment state: inspect before recovery")
        if which == "OLD running" and profile.GATE.exists():
            self.finish(self.old, "rolled-back")
            return
        require(not profile.GATE.exists() and not profile.GATE.with_name("activate").exists(),
                "public writes or polling possible: inspect before rollback")
        if which.startswith("NEW"):
            native("close", self.new)
        elif which == "OLD running":
            native("close", self.old)
        native("rollback", self.new, self.old)
        closed_smoke(self.old)
        native("open", self.old)
        self.finish(self.old, "rolled-back")

    def run(self):
        fresh = not self.record
        if fresh:
            self.prepare()
        self.plans()
        phase = self.record["phase"]
        resuming_stage = phase == "staging"
        if phase in ("done", "rolled-back"):
            plan = self.new if phase == "done" else self.old
            check_open(plan)
            require(settings()["ADMITTED_PLAN"] == plan, "completed update no longer current")
            schedule(True, allow_catchup=True)
            return phase
        if phase == "rollback":
            self.rollback()
            return "rolled-back"
        if phase == "opening" and profile.GATE.exists():
            self.finish(self.new, "done")
            return "done"
        if phase == "closing":
            try:
                if profile.GATE.exists():
                    check_open(self.old)
                if not fresh:
                    self.verify_staging()
                    self.verify_backup()
                    require(settings()["ADMITTED_PLAN"] == self.old, "old backup binding changed")
                    self.phase("closing")
                schedule(False)
                subprocess.run(["systemctl", "stop", TIMER], check=True)
                schedule(False)
                native("close", self.old)
            except (Refused, OSError, ValueError, subprocess.SubprocessError):
                if profile.GATE.exists():
                    check_open(self.old)
                    self.restart_backups(self.old)
                    # No release was applied. The next attempt must repeat admission with new evidence.
                    self.journal.unlink()
                    profile.sync_directory(self.journal.parent)
                elif not profile.GATE.with_name("activate").exists() and traffic.state(self.old, self.new).startswith("OLD "):
                    self.rollback()
                    return "rolled-back"
                raise
            self.phase("staging")
            phase = "staging"
        if phase == "staging":
            try:
                if resuming_stage:
                    self.verify_backup()
                traffic.check_edge_closed()
                which = traffic.state(self.old, self.new)
                if which.startswith("OLD "):
                    if resuming_stage:
                        self.verify_staging()
                    native("stage", self.new, self.old)
                elif which == "NEW stopped":
                    native("resume", self.new, self.old)
                native("inspect", self.new, self.old)
                require(traffic.state(self.old, self.new) == "NEW running", "could not identify running replacement")
                closed_smoke(self.new)
            except (Refused, ValueError, OSError, subprocess.SubprocessError):
                self.rollback()
                return "rolled-back"
            self.phase("opening")
        require(self.record["phase"] == "opening", "unrecognized release journal")
        if phase == "opening":
            try:
                self.verify_backup()
            except (Refused, OSError, ValueError, subprocess.SubprocessError):
                require(not os.path.lexists(profile.GATE.with_name("activate")),
                        "backup evidence failed and polling activation must be reconciled before rollback")
                self.rollback()
                return "rolled-back"
            closed_smoke(self.new)  # A restart can replace the previously browser-tested JVM.
        native("open", self.new)
        self.finish(self.new, "done")
        return "done"



class ParticipationCutover(Update):
    """One pinned predecessor, one migration start, separate acceptance of the actual JVM."""

    maintenance = "participation-143-147"
    source_schema = 143
    target_schema = 147
    source_release = profile.PARTICIPATION_SOURCE
    inventory_file = "participation-inventory.sql"
    pristine_sql = ("SELECT NOT EXISTS (SELECT FROM guest_visit_generations) "
                    "AND NOT EXISTS (SELECT FROM bot_prepared_checkouts) "
                    "AND NOT EXISTS (SELECT FROM shift_extension_request_keys)")

    def prepare(self):
        old_doc = json.loads(self.old.read_bytes())
        require(profile.release_identity(old_doc) == self.source_release and
                profile.plan_schema(old_doc) == self.source_schema and "pdf-worker" in old_doc["services"], "wrong media predecessor")
        require(self.config["BACKUP_TOOL"] == profile.PROFILE / "backup_points.py",
                f"qualify and enroll this backup producer on V{self.source_schema} first")
        values = profile.runtime(OPERATOR / "runtime.env")
        profile.verify_images(values, self.source_release, schema=self.source_schema)
        if self.new.exists():
            branding_options = {"venue_branding": True} if self.enable_venue_branding else {}
            profile.verify_images(values, self.release, schema=self.target_schema, **branding_options)
        check = json.loads(self.old.read_bytes())["x-hookah-release-evidence"]["candidate"]
        require(all(check.get(k) == v for k, v in self.source_release.items()), "source receipt mismatch")
        super().prepare()

    def old_writers(self):
        backend = traffic.compose(self.old, "ps", "--no-trunc", "-aq", "backend")
        require(re.fullmatch("[a-f0-9]{64}", backend) and traffic.state(self.old, self.old, backend) == "OLD running",
                "cannot identify old backend")
        worker, _ = traffic.rollback_worker(self.old, self.old)
        project = "label=com.docker.compose.project=" + profile.PRODUCTION_PROJECT
        require(set(output("docker", "ps", "-aq", "--no-trunc", "--filter", project).splitlines()) ==
                {backend, worker, traffic.compose(self.old, "ps", "--no-trunc", "-q", "postgres")},
                "unexpected production container")
        return [backend, worker]

    def closed(self):
        require(not any(os.path.lexists(profile.GATE.with_name(n)) for n in ("open", "activate", "recovery-hold")),
                "closed ingress, inactive workers and authoritative database required")
        traffic.check_edge_closed()

    def quiet(self, *, migrating=False):
        self.closed()
        recipient = self.config["AGE_RECIPIENT_FILE"].read_text().strip()
        cid = (profile.verified_database(self.new, recipient, transition_from=self.old, before_start=True) if migrating
               else profile.verified_database(self.old, recipient))
        network = json.loads(output("docker", "network", "inspect", profile.PRODUCTION_PROJECT + "_database"))[0]
        require(set(network["Containers"]) == {cid}, "another database network attachment is active")
        sql = """SELECT NOT pg_is_in_recovery() AND NOT EXISTS (SELECT FROM pg_subscription
                 WHERE subdbid=(SELECT oid FROM pg_database WHERE datname=current_database()) AND subenabled)
                 AND NOT EXISTS (SELECT FROM pg_stat_activity WHERE datname=current_database()
                 AND backend_type='client backend' AND pid<>pg_backend_pid()) AND NOT EXISTS
                 (SELECT FROM pg_prepared_xacts WHERE database=current_database())"""
        require(profile.pg_query(cid, "postgres", sql) == "t", "database still has other clients or prepared transactions")
        contract = profile.STRICT_TRANSITIONS.get((self.source_schema, self.target_schema))
        if not migrating and contract and contract.source_sql:
            require(profile.pg_query(cid, "postgres", (profile.PROFILE / contract.source_sql).read_text()) == "t",
                    "unexpected strict migration objects on source database")
        return cid

    def inventory(self, cid, *, schema=None):
        return media_backup.database_inventory(
            cid, self.inventory_file, schema or self.source_schema, **profile.host.lock_args())

    def fence(self):
        schedule(False)
        subprocess.run(["systemctl", "stop", TIMER], check=True)
        schedule(False, expect_stopped=True)
        native("close", self.old)
        ids = self.record["writers"]
        require(traffic.stopped_backend(self.old, self.new) == ids[0] and
                traffic.rollback_worker(self.old, self.old)[0] == ids[1], "old writer identity changed")
        for cid in ids:
            subprocess.run(["docker", "update", "--restart=no", cid], check=True, **profile.host.lock_args())
            subprocess.run(["docker", "stop", cid], check=True, **profile.host.lock_args())
            require(output("docker", "inspect", "--format", "{{.State.Running}}/{{.HostConfig.RestartPolicy.Name}}",
                           cid) == "false/no", "old writer can restart")
        self.record["inventory"] = self.inventory(self.quiet())
        self.phase("cold-backup")

    def point(self, field="point"):
        name = self.record[field]
        require(points.NAME.fullmatch(name), "invalid cold point name")
        return self.config["BACKUP_SPOOL"] / "participation" / name

    def qualify_point(self, plan, cid, point, schema, *, online):
        point.parent.mkdir(mode=0o750, exist_ok=True)
        points.private_directory(point.parent)
        require(point.parent.stat().st_gid == self.config["BACKUP_SPOOL"].stat().st_gid, "maintenance spool group differs")
        point.parent.chmod(0o2750)
        if not point.exists():
            with tempfile.TemporaryDirectory(dir=point.parent) as tmp:
                partial = Path(tmp) / "point"
                recipient = self.config["AGE_RECIPIENT_FILE"].read_text().strip()
                media_backup.backup_locked(plan, partial, recipient, False, online=online)
                points.verified(partial)
                points.publish(partial, point, shared=True)
        pin = points.verified(point)
        source = profile.pg_query(cid, "postgres", "SELECT system_identifier, oid, timeline_id FROM pg_control_system(), "
                                  "pg_database, pg_control_checkpoint() WHERE datname=current_database()")
        expected = dict(point=point.name, pin=pin, source=source, schema=str(schema),
                        postgres=json.loads(plan.read_bytes())["services"]["postgres"]["image"],
                        tools=media_backup.recovery_tools(ROOT), result="PASS")
        request = "target-restore" if online else "cold-restore"
        if (self.source_schema, self.target_schema) in profile.INVENTORY_TRANSITIONS:
            expected["inventory_sha256"] = self.record["target_inventory" if online else "inventory"]
        require(ask(request, point=point.name, pin=pin) == expected, "off-site maintenance restore did not match")
        return expected

    def backup(self):
        cid = self.quiet()
        restored = self.qualify_point(self.old, cid, self.point(), self.source_schema, online=False)
        require(self.inventory(self.quiet()) == self.record["inventory"], "source changed during backup")
        self.record["restore"] = restored
        self.phase("replacement")

    def replace(self):
        require(self.inventory(self.quiet()) == self.record["inventory"], "source changed since backup")
        require(points.verified(self.point(), self.record["restore"]["pin"]), "cold point missing")
        profile.check_target_image(self.new)
        # Create without starting. Compose may already have replaced one of the stopped containers.
        traffic.compose(self.new, "up", "--no-start", "--no-deps", "--pull", "never", "pdf-worker", "backend")
        cid = traffic.stopped_backend(self.old, self.new)
        require(traffic.state(self.old, self.new, cid) == "NEW stopped" and
                traffic.rollback_worker(self.old, self.new)[1] == self.new and
                not set(self.record["writers"]).intersection(output("docker", "ps", "-aq", "--no-trunc").splitlines()),
                "replacement incomplete or old writer still installed")
        subprocess.run(["docker", "update", "--restart=no", cid], check=True, **profile.host.lock_args())
        self.record["target_id"] = cid
        self.phase("migration")

    def migrate(self):
        self.closed()
        cid = traffic.compose(self.new, "ps", "--no-trunc", "-aq", "backend")
        require(cid == self.record["target_id"], "replacement backend changed")
        which = traffic.state(self.old, self.new, cid)
        if which == "NEW stopped":
            subprocess.run(["docker", "update", "--restart=no", cid], check=True, **profile.host.lock_args())
            db = self.quiet(migrating=True)
            require(self.inventory(db) == self.record["inventory"], "data changed before starting the target")
            path, size, wal = profile.host.database_space(db)
            profile.host.image_space(profile.host.plan_images(json.loads(self.new.read_bytes())["services"]),
                                     allocations=[(path, size + wal)], reserve_release=True)
            points.verified(self.point(), self.record["restore"]["pin"])
            traffic.compose(self.new, "up", "-d", "--no-deps", "--pull", "never", "--wait", "pdf-worker")
            subprocess.run(["docker", "start", cid], check=True, **profile.host.lock_args())
        else:
            require(which == "NEW running", "unknown migration outcome")
        closed_smoke(self.new)
        bound = profile.verified_database(self.new)
        require(self.inventory(bound) == self.record["inventory"], "pre-cutover data or Flyway records changed")
        require(profile.pg_query(bound, "postgres", self.pristine_sql) == "t",
                "unexpected writes in new schema before acceptance")
        self.phase("acceptance")

    def qualify_target(self, instance):
        pass

    def arm_backups(self):
        self.backup_settings()
        schedule(False, allow_catchup=True)
        _, backend, _ = media_backup.backup_target(
            self.new, self.config["AGE_RECIPIENT_FILE"].read_text().strip(), online=True)
        require(backend == self.record["target_id"], "backup backend differs from the accepted container")
        switch_backup(self.old, self.new)
        self.restart_backups(self.new)

    def backup_settings(self):
        config = settings()
        require(config["BACKUP_TOOL"] == profile.PROFILE / "backup_points.py",
                f"restore the enrolled V{self.target_schema} backup producer before continuing")
        return config

    def scheduled(self):
        require(self.backup_settings()["ADMITTED_PLAN"] == self.new, "backup plan does not follow serving release")
        schedule(True, allow_catchup=True)

    def reconcile_backups(self):
        if private_json(self.journal).get("backup_plan") == str(self.new):
            try:
                self.scheduled()
                return
            except (Refused, OSError, ValueError, subprocess.SubprocessError) as exc:
                print(f"V{self.target_schema} backup schedule needs repair: {exc}", file=sys.stderr, flush=True)
        self.arm_backups()
        self.scheduled()

    def check_qualified_inventories(self):
        if (self.source_schema, self.target_schema) not in profile.INVENTORY_TRANSITIONS:
            return
        for receipt, field in (("restore", "inventory"), ("target_restore", "target_inventory")):
            if receipt in self.record:
                evidence = self.record[receipt]
                require(evidence.get("inventory_sha256") == self.record[field]
                        and evidence["tools"] == media_backup.recovery_tools(ROOT),
                        "qualified database inventory or recovery tools changed")

    def run(self):
        fresh = not self.record
        if fresh:
            require(not self.args.accept_jvm, "start maintenance before accepting it")
            self.prepare()
        self.plans()
        self.check_qualified_inventories()
        contract = profile.STRICT_TRANSITIONS.get((self.source_schema, self.target_schema))
        opening_clearance = contract is not None and contract.opening_clearance
        if opening_clearance and self.record["phase"] in ("closing", "cold-backup", "replacement", "migration"):
            require(not self.args.accept_jvm, "complete closed technical acceptance before accepting a JVM")
        if self.record["phase"] == "closing":
            if self.enable_venue_branding or opening_clearance:
                require(not self.args.accept_jvm, "complete closed technical acceptance before accepting a JVM")
                if not fresh and os.path.lexists(profile.GATE):
                    # A lost result may leave OLD serving, even if its timer was already stopped.
                    check_open(self.old)
                    require(self.config["ADMITTED_PLAN"] == self.old, "unexpected backup target while OLD is still open")
                    try:
                        self.verify_staging()
                        self.verify_backup()
                    except (Refused, OSError, ValueError, KeyError, subprocess.SubprocessError):
                        check_open(self.old)
                        require(self.old_writers() == self.record["writers"],
                                "predecessor writers changed; reconcile before restoring the schedule")
                        self.restart_backups(self.old)
                        self.journal.unlink()
                        profile.sync_directory(self.journal.parent)
                        raise
                    require(self.old_writers() == self.record["writers"],
                            "predecessor writers changed before fencing")
            self.fence()
        if self.record["phase"] == "cold-backup":
            self.backup()
        if self.record["phase"] == "replacement":
            self.replace()
        if self.record["phase"] == "migration":
            self.migrate()
        if self.record["phase"] == "opening" and not profile.GATE.exists():
            self.closed()
            require(not self.args.accept_jvm,
                    "ingress is closed; inspect without --accept-jvm and obtain a fresh manual acceptance")
            self.record.pop("target_restore", None)
            self.record.pop("target_point", None)
            self.phase("acceptance")
        if self.record["phase"] == "acceptance":
            self.closed()
            if traffic.state(self.old, self.new, self.record["target_id"]) == "NEW stopped":
                if "accepted_jvm" in self.record:
                    # The owner may have closed an already serving release. Preserve its later writes.
                    traffic.dispatch_locked(SimpleNamespace(action="start-closed", plan=self.new,
                                                            backend_id=self.record["target_id"]))
                else:
                    self.phase("migration")
                    self.migrate()
            closed_smoke(self.new)
            profile.verified_database(self.new)
            instance = traffic.await_readiness(self.release["revision"], traffic.image_assets(self.new))
            require(self.args.accept_jvm in (None, instance), "acceptance belongs to another JVM")
            self.qualify_target(instance)
            if not self.args.accept_jvm:
                print("Closed technical acceptance. Manually review this JVM:", instance, flush=True)
                return "acceptance"
            cid = self.record["target_id"]
            require(traffic.state(self.old, self.new, cid) == "NEW running", "accepted target changed")
            if opening_clearance:
                require(ask("allow-opening", instance=instance) is True, "Mac did not authorize opening")
            try:
                self.arm_backups()
            except (Refused, OSError, ValueError, subprocess.SubprocessError) as exc:
                raise Refused(f"V{self.target_schema} backup not ready; ingress remains closed. Repair the schedule and retry: {exc}") from exc
            # Persist the timer's permission across a process stop on either side of the public ticket.
            self.record["accepted_jvm"] = instance
            self.record["backup_plan"] = str(self.new)
            self.phase("opening")
            subprocess.run(["docker", "update", "--restart=unless-stopped", cid], check=True, **profile.host.lock_args())
            traffic.dispatch_locked(SimpleNamespace(action="open", plan=self.new, expected_instance=instance))
        if self.record["phase"] == "opening":
            instance = self.record["accepted_jvm"]
            require(self.args.accept_jvm in (None, instance), "owner decision differs from reviewed JVM")
            check_open(self.new, accepted_instance=instance)
            try:
                self.reconcile_backups()
            except (Refused, OSError, ValueError, subprocess.SubprocessError) as exc:
                try:
                    native("close", self.new)
                except (Refused, OSError, ValueError, subprocess.SubprocessError) as close_error:
                    raise Refused(f"V{self.target_schema} backup unavailable ({exc}); emergency close unverified ({close_error}). "
                                  "Close production and verify HTTPS 503 immediately.") from close_error
                raise Refused(f"V{self.target_schema} backup unavailable; ingress and writers closed. Repair the schedule, "
                              f"then repeat closed acceptance: {exc}") from exc
            self.record.pop("backup_plan", None)
            self.phase("done")
            return "done"
        require(self.record["phase"] == "done", "unknown maintenance phase")
        check_open(self.new, accepted_instance=self.record["accepted_jvm"])
        self.scheduled()
        return "done"

class QualifiedCutover(ParticipationCutover):

    def qualify_target(self, instance):
        if self.args.accept_jvm:
            require(self.record.get("restore_jvm") == instance and self.record.get("target_restore"),
                    f"qualify V{self.target_schema} in a closed run before accepting this JVM")
        self.closed()
        cid = profile.verified_database(self.new)
        before_open = "accepted_jvm" not in self.record
        if before_open:
            require(self.inventory(cid) == self.record["inventory"] and
                    profile.pg_query(cid, "postgres", self.pristine_sql) == "t", "migration data changed before acceptance")

        inventory = self.inventory(cid, schema=self.target_schema)
        if self.record.get("restore_jvm") != instance or "target_point" not in self.record:
            name = points.datetime.now(points.timezone.utc).strftime(points.STAMP)
            self.record["target_point"] = name
            require(name != self.record["point"] and not os.path.lexists(self.point("target_point")),
                    "target point conflicts with an existing maintenance point")
            self.record["restore_jvm"] = instance
            self.record["target_inventory"] = inventory
            self.record.pop("target_restore", None)
            self.phase("acceptance")
        require(self.record.get("target_inventory") == inventory, "data changed since the target point was reserved")
        point = self.point("target_point")
        restored = self.record.get("target_restore")
        if restored is None:
            restored = self.qualify_point(self.new, cid, point, self.target_schema, online=True)
        else:
            require(points.verified(point, restored["pin"]) == restored["pin"] and
                    restored["tools"] == media_backup.recovery_tools(ROOT), "target qualification no longer matches")
        self.closed()
        require(traffic.await_readiness(self.release["revision"], traffic.image_assets(self.new), instance) == instance
                and profile.verified_database(self.new) == cid, "target backend or database changed during qualification")
        require(self.inventory(cid, schema=self.target_schema) == inventory, "data changed during target qualification")
        self.record["target_restore"] = restored
        self.phase("acceptance")


class CumulativeCutover(QualifiedCutover):
    maintenance = "cumulative-147-149"
    source_schema = 147
    target_schema = 149
    source_release = profile.CUMULATIVE_SOURCE
    pristine_sql = ("SELECT NOT EXISTS (SELECT FROM venues WHERE location_region IS NOT NULL) "
                    "AND NOT EXISTS (SELECT FROM menu_item_photos) "
                    "AND NOT EXISTS (SELECT FROM menu_item_photo_cleanup)")


class StrictCutover(QualifiedCutover):
    def __init__(self, args, release):
        self.source_schema, self.target_schema = map(int, args.strict_transition.split(":"))
        contract = profile.strict_transition(self.source_schema, self.target_schema)
        self.maintenance = f"strict-{self.source_schema}-{self.target_schema}"
        self.inventory_file = contract.inventory_sql
        self.pristine_sql = (profile.PROFILE / contract.pristine_sql).read_text()
        super().__init__(args, release)
        self.source_release = profile.release_identity(json.loads(self.old.read_bytes()))


def verify_backup(plan, config, *, on_demand_point=None):
    latest_due = points.status(config["BACKUP_SPOOL"], points.datetime.now(points.timezone.utc))
    version = points.producer(config["AGE_RECIPIENT_FILE"], config["BACKUP_TOOL"].parents[2])
    state = config["QUALIFIED_POINTS"].parent
    spool = config["BACKUP_SPOOL"]
    if on_demand_point:
        marker = private_json(state / "on-demand-producer.json")
        require(marker["version"] == version and marker["point"] == on_demand_point,
                "requested point does not match the enrolled on-demand producer")
        require(len(latest_due) == 1, "expected one complete point in the latest due scheduled slot")
        scheduled = {"point": latest_due[0], "pin": points.verified(spool / latest_due[0])}
        spool = spool / points.ON_DEMAND
        evidence = ask("backup", tools=version["tools"], point=on_demand_point, scheduled=scheduled)
    else:
        marker = private_json(state / "scheduled-producer.json")
        require(marker["version"] == version and points.NAME.fullmatch(marker["first"]),
                "a new point from the enrolled backup implementation is required")
        evidence = ask("backup", tools=version["tools"])
    fresh = evidence["fresh"]
    # A newer local capture can still be in transit. Compare the named off-site point with its source.
    name = fresh["point"]
    require(points.NAME.fullmatch(name), "invalid external point name")
    if on_demand_point:
        require(name == evidence["tested"] == on_demand_point, "requested point needs its own restore PASS")
        pin = points.verified(spool / name, marker["pin"])
    else:
        pin = points.verified(spool / name)
        require(points.NAME.fullmatch(evidence["tested"]) and marker["first"] <= evidence["tested"] <= name,
                "rehearse a point from the current backup producer")
    cid = profile.verified_database(plan, config["AGE_RECIPIENT_FILE"].read_text().strip())
    source = profile.pg_query(cid, "postgres", "SELECT system_identifier, oid, timeline_id FROM pg_control_system(), "
                              "pg_database, pg_control_checkpoint() WHERE datname=current_database()")
    require(fresh == dict(point=name, pin=pin, source=source, schema=str(profile.plan_schema(json.loads(plan.read_bytes()))),
                          postgres=json.loads(plan.read_bytes())["services"]["postgres"]["image"])
            and 0 <= time.time() - points.timestamp(name) <= 8 * 3600, "external point differs from current production")


def run_locked_update(args):
    require(not os.path.lexists(profile.GATE.with_name("recovery-hold")), "production recovery in progress")
    intent = profile.GATE.with_name(".install-intent")
    cumulative = getattr(args, "cumulative_cutover", False)
    strict = getattr(args, "strict_transition", None)
    if os.path.lexists(intent):
        receipt = private_json(intent)
        require(receipt.get("mode") == "install-successor" and receipt.get("registered") is True,
                "installation in progress")
    if not args.participation_cutover and not cumulative and not strict:
        operation = Update(args, flags(args))
        # A registered successor receipt remains part of the original binding.
        # Both ordinary binaries use the same schema and PostgreSQL container.
        profile.verified_database(operation.old, operation.config["AGE_RECIPIENT_FILE"].read_text().strip())
        return operation.run()
    controller = StrictCutover if strict else (CumulativeCutover if cumulative else ParticipationCutover)
    operation = controller(args, flags(args))
    phase = operation.record.get("phase")
    target_started = phase in ("migration", "acceptance", "opening", "done")
    plan = operation.new if target_started else operation.old
    profile.verify_plan_pin(plan)
    # A registered successor retains its receipt for the lifetime of the binding.
    # Only the journalled migration phase can resume with intermediate Flyway history.
    profile.verified_database(plan, operation.config["AGE_RECIPIENT_FILE"].read_text().strip(),
                              transition_from=operation.old if phase == "migration" else None)
    return operation.run()


def server(args):
    require(os.geteuid() == 0 and re.fullmatch(r"HT-[A-Z0-9][A-Z0-9-]*", args.task_id)
            and Path.cwd().resolve() == ROOT and ROOT.parent == Path("/opt/hookah-production/releases")
            and re.fullmatch(SHA, ROOT.name) and hashlib.sha256(Path("/etc/machine-id").read_bytes()).hexdigest()
            == args.machine and not any(k.startswith(("DOCKER_", "COMPOSE_")) for k in os.environ if k != "DOCKER_HOST")
            and os.environ.get("DOCKER_HOST") == "unix:///var/run/docker.sock", "wrong production operator target")
    if args.operator_sha or args.participation_cutover:
        require(ROOT.name == (args.operator_sha or args.approved_sha), "wrong operator release")
    require(args.operator_digest == operator_digest(), "STOP_PROJECT_CONTEXT_CONTAMINATION: operator checkout differs")
    with profile.host.operator_lock():
        result = run_locked_update(args)
    print("HT-RESULT " + result, flush=True)
    return 0 if result in ("done", "acceptance") else 2


def check_custodian_holds(state, *, on_demand):
    # Called under the custodian's root lock. A pending restore outlives the choice of release point.
    for directory in (state, state / points.ON_DEMAND, state / "participation"):
        selected = directory == state or (on_demand and directory == state / points.ON_DEMAND)
        if not selected and not os.path.lexists(directory):
            continue
        points.private_directory(directory)
        require(not os.path.lexists(directory / "restore-pending")
                and not (selected and os.path.lexists(directory / "release-hold")),
                "unresolved backup or restore issue")


def mac_backup(config, requested_tools, *, name=None, scheduled=None):
    state = Path(config["receipts"])
    # Protect against unmount/remount and concurrent transfers throughout the read-back.
    disk = points.external_disk(config["toshiba_uuid"])
    directory = points.VOLUME / ("Hookah-Production-On-Demand" if name else "Hookah-Production-Scheduled")
    with points.exclusive(state), points.exclusive(directory):
        if name is None:
            launch = output("launchctl", "print", f"gui/{os.getuid()}/com.hookahtootah.production-db-backup")
            require(re.search(r"(?m)^\s*last exit code = 0\s*$", launch), "Mac backup transfer is unverified or failed")
        check_custodian_holds(state, on_demand=name is not None)
        if name is not None:
            require(isinstance(scheduled, dict) and scheduled.keys() == {"point", "pin"},
                    "missing scheduled transfer evidence")
            planned = points.VOLUME / "Hookah-Production-Scheduled"
            with points.exclusive(planned):
                require(planned.stat().st_dev == os.stat(disk["DeviceNode"]).st_rdev, "external disk changed")
                external = points.external_point(planned, state, scheduled["point"])
                require(external["pin"] == scheduled["pin"], "scheduled external point differs from production")
                rotation_cutoff = points.datetime.now(points.timezone.utc) - points.timedelta(
                    seconds=points.EXTERNAL_ROTATION_GRACE_SECONDS)
                old, pins = points.retention_candidates(planned, state / "qualified.sha256", rotation_cutoff)
                require(all(p.name in pins for p in old), "scheduled external rotation is overdue")
        result = points.release_backup(directory, state / points.ON_DEMAND if name else state, time.time(),
                                       requested_tools, name=name)
        require(directory.stat().st_dev == os.stat(disk["DeviceNode"]).st_rdev
                and points.external_disk(config["toshiba_uuid"])["DeviceNode"] == disk["DeviceNode"], "external disk changed")
        return result


def handle_request(message, config, args, port, release):
    if message["kind"] == "artifact":
        subprocess.run(["node", str(profile.PROFILE / "browser-smoke.cjs"), "--preflight"], cwd=ROOT, check=True, timeout=45)
        artifact = profile.candidate_artifact(release, args.attempt)
        raw = subprocess.check_output(["gh", "api", "--hostname", "github.com",
                                       f"repos/{profile.REPO}/actions/artifacts/{artifact['id']}/zip"],
                                      cwd=ROOT, timeout=60, stderr=subprocess.DEVNULL)
        profile.check_archive(raw, artifact, release)
        return base64.b64encode(raw).decode()
    if message["kind"] in ("cold-restore", "target-restore"):
        cumulative = getattr(args, "cumulative_cutover", False)
        strict = getattr(args, "strict_transition", None)
        target = message["kind"] == "target-restore"
        require(strict or cumulative or (args.participation_cutover and not target), "unexpected maintenance restore")
        source_schema, target_schema = strict.split(":") if strict else (("147", "149") if cumulative else ("143", "147"))
        schema = target_schema if target else source_schema
        name, pin = message["point"], message["pin"]
        require(points.NAME.fullmatch(name) and re.fullmatch(r"[0-9a-f]{64}", pin),
                "unexpected maintenance point")
        disk = points.external_disk(config["toshiba_uuid"])
        directory = points.VOLUME / "Hookah-Production-Participation"
        directory.mkdir(mode=0o700, exist_ok=True)
        state = Path(config["receipts"]) / "participation"
        state.mkdir(mode=0o700, exist_ok=True)
        with points.exclusive(state), points.exclusive(directory):
            require(directory.stat().st_dev == os.stat(disk["DeviceNode"]).st_rdev, "external mount changed")
            points.pull_point(points.SOURCE + "participation/", directory, state, name)
            proof = points.external_point(directory, state, name)
            require(proof["pin"] == pin and proof["schema"] == schema, "cold copy differs from source")
            inventory = strict and tuple(map(int, strict.split(":"))) in profile.INVENTORY_TRANSITIONS
            options = ["--account-inventory"] if inventory else []
            result = json.loads(subprocess.check_output([sys.executable, profile.PROFILE / "restore-scheduled.py",
                                directory / name, pin, proof["postgres"], *options], timeout=7000))
            if inventory:
                checksum = result.get("inventory_sha256")
                require(isinstance(checksum, str) and re.fullmatch("[0-9a-f]{64}", checksum),
                        "missing isolated account inventory")
                proof["inventory_sha256"] = checksum
            require(result == dict(proof, tools=media_backup.recovery_tools(ROOT), result="PASS") and
                    points.external_disk(config["toshiba_uuid"])["DeviceNode"] == disk["DeviceNode"],
                    "isolated cold restore proof mismatch")
            return result
    if message["kind"] == "allow-opening":
        guarded = {f"{source}:{target}" for (source, target), contract in profile.STRICT_TRANSITIONS.items()
                   if contract.opening_clearance}
        require(getattr(args, "strict_transition", None) in guarded
                and args.accept_jvm and args.accept_jvm == message["instance"], "unexpected opening request")
        state = Path(config["receipts"])
        with points.exclusive(state):
            check_custodian_holds(state, on_demand=bool(getattr(args, "on_demand_point", None)))
        return True
    if message["kind"] == "backup":
        name = message.get("point")
        require(name == getattr(args, "on_demand_point", None), "unexpected backup point request")
        return mac_backup(config, message["tools"], name=name, scheduled=message.get("scheduled"))
    require(message["kind"] == "browser" and message["sha"] in (args.approved_sha, args.compatible_from),
            "unexpected production operator message")
    try:
        smoke = subprocess.run(["node", str(profile.PROFILE / "browser-smoke.cjs"), str(port), message["sha"],
                                message["instance"]], cwd=ROOT, timeout=90)
        return smoke.returncode == 0
    except (OSError, subprocess.TimeoutExpired):
        return False


def mac(args, release):
    project_identity(args.task_id)
    cumulative = getattr(args, "cumulative_cutover", False)
    strict = getattr(args, "strict_transition", None)
    maintenance = cumulative or getattr(args, "participation_cutover", False) or strict
    operator_sha = getattr(args, "operator_sha", None)
    if operator_sha:
        require(output("git", "--no-optional-locks", "rev-parse", "HEAD") == operator_sha,
                "run from the exact approved operator checkout")
        inputs = BROWSER_TRANSITIONS.get(tuple(map(int, strict.split(":"))), set()) if strict else set()
        if cumulative or strict == "155:158" or inputs:
            subprocess.run(["git", "--no-optional-locks", "merge-base", "--is-ancestor", args.approved_sha, operator_sha],
                           check=True)
        require(not output("git", "--no-optional-locks", "status", "--porcelain", "--",
                           "scripts", "deploy", "backend/app/src/main/resources/db/migration/postgresql",
                           *sorted(RELEASE_TOOLING_PATHS | V155_RELEASE_PATHS | inputs),
                           ":(exclude)scripts/dev"), "operator tools differ from their approved Git revision")
    elif maintenance:
        require(args.compatible_from == profile.PARTICIPATION_SOURCE["revision"] and
                output("git", "--no-optional-locks", "rev-parse", "HEAD") == args.approved_sha,
                "run maintenance from the exact approved production release")
    if not maintenance or strict:
        require(strict or not getattr(args, "accept_jvm", None), "acceptance requires strict maintenance")
        strict_pair = tuple(map(int, strict.split(":"))) if strict else None
        compatible_diff(args.compatible_from, args.approved_sha, operator_sha, migrating=bool(strict),
                        strict_pair=strict_pair)
    points.private_file(args.config)
    config = private_json(args.config)
    checkout = config["checkout"]
    require(re.fullmatch(r"/opt/hookah-production/releases/[0-9a-f]{40}", checkout)
            and re.fullmatch(r"[0-9a-f]{64}", config["machine_sha256"])
            and re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9.-]*", config["host"]), "invalid enrolled production target")
    known = Path(config["known_hosts"])
    identity = Path(config["ssh_identity"])
    require(all(p.is_absolute() and p.resolve() == p and p.is_file() for p in (known, identity))
            and not known.stat().st_mode & 0o022, "pinned operator SSH files required")
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    ssh = ["ssh", "-F", "/dev/null", "-T", "-o", "BatchMode=yes", "-o", "IdentitiesOnly=yes",
           "-o", "StrictHostKeyChecking=yes", "-o", "UpdateHostKeys=no", "-o", "HostKeyAlgorithms=ssh-ed25519",
           "-o", "ForwardAgent=no", "-o", "ControlMaster=no", "-o", "ControlPath=none", "-o", "ExitOnForwardFailure=yes",
           "-o", "ConnectTimeout=15", "-o", "GlobalKnownHostsFile=/dev/null", "-o", f"UserKnownHostsFile={known}",
           "-i", str(identity), "-L", f"127.0.0.1:{port}:127.0.0.1:18080", "root@" + config["host"]]
    remote = ["env", "-i", "PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin", "HOME=/root",
              "DOCKER_HOST=unix:///var/run/docker.sock", "/usr/bin/python3", "-EBs", "scripts/production_update.py",
              "--server", "--machine", config["machine_sha256"], "--operator-digest", operator_digest(),
              "--approved-sha", args.approved_sha,
              "--compatible-from", args.compatible_from, "--digest", args.digest, "--run", str(args.run),
              "--attempt", str(args.attempt), "--task-id", args.task_id]
    if operator_sha:
        require(Path(checkout).name == operator_sha, "install the exact operator checkout")
        remote.extend(["--operator-sha", operator_sha])
    if getattr(args, "on_demand_point", None):
        remote.extend(["--on-demand-point", args.on_demand_point])
    if maintenance:
        require(Path(checkout).name == (operator_sha or args.approved_sha), "install the exact maintenance operator checkout")
        if strict:
            remote.extend(["--strict-transition", strict])
            if getattr(args, "enable_venue_branding", False):
                remote.append("--enable-venue-branding")
        elif cumulative:
            remote.append("--cumulative-cutover")
        else:
            remote.append("--participation-cutover")
        if args.accept_jvm:
            remote.extend(["--accept-jvm", args.accept_jvm])
    # No GH_TOKEN, ssh-agent forwarding, remote installation or shell-interpolated secrets.
    project_identity(args.task_id)
    proc = subprocess.Popen(ssh + ["cd " + shlex.quote(checkout) + " && exec " + shlex.join(remote)], cwd=ROOT,
                            stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    result = None
    try:
        for line in proc.stdout:
            if line.startswith("HT-UPDATE "):
                try:
                    answer = handle_request(json.loads(line[len("HT-UPDATE "):]), config, args, port, release)
                except (Refused, OSError, ValueError, KeyError, zipfile.BadZipFile, subprocess.SubprocessError) as exc:
                    # Keep the operator channel available for a closed predecessor's rollback smoke.
                    answer = {"refused": str(exc) if isinstance(exc, Refused) else type(exc).__name__}
                proc.stdin.write(json.dumps(answer) + "\n")
                proc.stdin.flush()
            elif line.startswith("HT-RESULT "):
                result = line.strip().split()[-1]
            else:
                print(line.rstrip(), flush=True)
    finally:
        try:
            proc.stdin.close()
        except BrokenPipeError:
            pass
        proc.stdout.close()
        rc = proc.wait()
    if maintenance and (rc, result) == (0, "acceptance"):
        return 0
    if (rc, result) in ((0, "done"), (2, "rolled-back")):
        expected = args.approved_sha if result == "done" else args.compatible_from
        public_smoke(expected)
    require(rc == 0 and result == "done", "production update did not complete: " + str(result or "reconcile by repeating same command"))
    print("Production open on", args.approved_sha, "and backup schedule verified")
    return 0


def public_smoke(expected):
    base = ["curl", "--disable", "--silent", "--show-error", "--max-time", "10", "--noproxy", "*",
            "--write-out", "\\n%{http_code}"]
    raw, _, status = output(*base, "https://hookahtootah.club/version").rpartition("\n")
    version = json.loads(raw)
    require(status == "200" and version.get("version") == expected and version.get("env") == "prod",
            "external HTTPS version mismatch; inspect the current open release")
    page, _, status = output(*base, "https://hookahtootah.club/miniapp/").rpartition("\n")
    require(status == "200" and re.search(r"""id=["']app["']""", page), "external HTTPS Mini App unavailable")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--task-id", required=True)
    parser.add_argument("--approved-sha", required=True, help="exact owner-authorized release tested on staging")
    parser.add_argument("--compatible-from", required=True, help="reviewed predecessor with bidirectionally compatible data")
    parser.add_argument("--run", type=int, required=True)
    parser.add_argument("--attempt", type=int, required=True)
    parser.add_argument("--digest", required=True)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--participation-cutover", action="store_true", help="offline V143 to V147, stop for acceptance")
    modes.add_argument("--cumulative-cutover", action="store_true", help="offline V147 to V149, stop for acceptance")
    modes.add_argument("--strict-transition", help="reviewed offline source:target schema pair, stop for acceptance")
    parser.add_argument("--enable-venue-branding", action="store_true", help="explicitly enable venue branding during strict V149 to V150")
    parser.add_argument("--operator-sha", help="exact independently approved tooling revision")
    parser.add_argument("--on-demand-point", help="use this separately captured and restore-tested predecessor point")
    parser.add_argument("--accept-jvm", help="explicitly open this manually reviewed maintenance JVM")
    parser.add_argument("--config", type=Path, default=Path.home()/".config/hookah-tootah/private/production/update.json")
    parser.add_argument("--server", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--machine", help=argparse.SUPPRESS)
    parser.add_argument("--operator-digest", help=argparse.SUPPRESS)
    args = parser.parse_args()
    os.umask(0o077)
    if args.server:
        return server(args)
    return mac(args, flags(args))


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (Refused, OSError, ValueError, KeyError, zipfile.BadZipFile, subprocess.SubprocessError) as exc:
        # Subprocess exceptions can contain private arguments. Only controlled refusals are printable.
        sys.exit("Production update stopped: " + (str(exc) if isinstance(exc, Refused) else type(exc).__name__))
