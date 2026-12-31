#!/usr/bin/env python3
"""Read-only evidence for the mandatory AGENTS.md check. Never grants PASS."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys

try:
    import tomllib
except ImportError:  # Report incompatible interpreters without using an external parser.
    tomllib = None


# Fixed bootstrap location, never obtained from the checkout under inspection.
PRIMARY = Path("/Users/maksimmartynov/IdeaProjects/hookah_bot_ANT")
STOP = "STOP_PROJECT_CONTEXT_CONTAMINATION"
MISSING = "NOT_SUPPLIED"


class Refusal(Exception):
    pass


def require(ok, source, reason):
    if not ok:
        raise Refusal(source, reason)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def physical(path, label, *, directory=False, private=False):
    try:
        info = path.lstat()
        correct_type = stat.S_ISDIR(info.st_mode) if directory else stat.S_ISREG(info.st_mode)
        require(correct_type and path.resolve(strict=True) == path, label, "PATH_REDIRECT")
        if private:
            require(info.st_uid == os.getuid() and not info.st_mode & 0o022, label, "OWNERSHIP")
            require(directory or info.st_nlink == 1, label, "SHARED_FILE")
    except (OSError, RuntimeError):
        raise Refusal(label, "MISSING_OR_UNREADABLE") from None
    return path


def exists(path):
    # A dangling link or a denied read must not be mistaken for absence.
    try:
        path.lstat()
        return True
    except FileNotFoundError:
        return False


def run(*args, allowed=(0,)):
    label = args[2] if args[0] == "git" else "pwd"
    try:
        p = subprocess.run(args, capture_output=True, timeout=15, env={
            **os.environ, "GIT_OPTIONAL_LOCKS": "0", "GIT_ALLOW_PROTOCOL": "",
            "GIT_NO_LAZY_FETCH": "1", "GIT_NO_REPLACE_OBJECTS": "1",
        })
    except (OSError, subprocess.TimeoutExpired) as e:
        raise Refusal(label, type(e).__name__) from None
    require(p.returncode in allowed, label, "COMMAND_FAILED")
    return p


def git(*args, allowed=(0,)):
    return run("git", "--no-optional-locks", *args, allowed=allowed)


def value(*args):
    return git(*args).stdout.decode().removesuffix("\n")


def environment():
    # Desktop can supply credential/http options. Never log values or invoke helpers.
    n = os.environ.get("GIT_CONFIG_COUNT", "0")
    require(re.fullmatch(r"[0-9]{1,5}", n), "GIT_CONFIG_COUNT", "INVALID")
    allowed = {"GIT_OPTIONAL_LOCKS", "GIT_PAGER", "GIT_TERMINAL_PROMPT", "GIT_EDITOR",
               "GIT_CONFIG_COUNT", "GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_AUTHOR_DATE",
               "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL", "GIT_COMMITTER_DATE"}
    for i in range(int(n)):
        key, val = f"GIT_CONFIG_KEY_{i}", f"GIT_CONFIG_VALUE_{i}"
        require(val in os.environ and re.fullmatch(
            r"(?:credential\.https://[^/]+/[^ ]*\.(?:helper|useHttpPath)|"
            r"http\.https://[^/]+/[^ ]*\.(?:proactiveAuth|followRedirects))",
            os.environ.get(key, ""), re.I), key, "UNRESOLVED_INJECTED_CONFIG")
        allowed.update([key, val])
    for name in os.environ:
        if name in ("AGENTS_MD", "PROJECT_DOC_FALLBACK_FILENAMES") or (
                name.startswith("CODEX_") and "INSTRUCTION" in name):
            raise Refusal("instructions", "UNRESOLVED_ENV_SOURCE")
        if name.startswith("GIT_") and name not in allowed:
            require(False, name if re.fullmatch("GIT_[A-Z_]+", name) else "GIT_*", "ENV_OVERRIDE")


def contract(location=None):
    primary = physical(PRIMARY, "primary", directory=True, private=True)
    path = physical((location or primary) / "AGENTS.md", "AGENTS.md", private=True)
    # Only the designated section is authority. Other tables can be examples.
    sections = re.split(r"(?m)^## Mandatory project identity gate[ \t]*$", path.read_text())
    require(len(sections) == 2, "primary/AGENTS.md", "REVIEW_CONTRACT")
    section = re.split(r"(?m)^(?:## |1\. )", sections[1], maxsplit=1)[0]
    rows = re.findall(r"(?m)^\| ([^|\n]+?) \| \x60([^\x60\n]+)\x60 \|$", section)
    table = dict(rows)
    require(len(rows) == len(table) and table.get("Primary repository root") == str(primary)
            and table.get("Git common dir") == str(primary / ".git")
            and table.get("REPO") == primary.name and table.get("PROJECT_ID") == "Hookah_Tootah"
            and table.get("Ordinary TASK_ID prefix") == "HT-"
            and table.get("Remote repository identity") == "github.com/koteev-m/hookah_bot",
            "AGENTS.md", "REVIEW_CONTRACT")
    return table


def configuration(root, gd, common, remote):
    data = git("config", "--includes", "--null", "--show-scope", "--show-origin", "--list").stdout
    fields = data.split(b"\0")
    require(fields.pop() == b"" and len(fields) % 3 == 0, "git config", "FORMAT")
    sources = set()
    for i in range(0, len(fields), 3):
        scope, origin, item = fields[i:i+3]
        key, _, val = item.partition(b"\n")
        k = key.decode().lower()
        if scope in (b"local", b"worktree"):
            require(origin.startswith(b"file:"), "config", "UNKNOWN_ORIGIN")
            # --show-origin reports .git/config relative to the checkout even in a subdirectory.
            path = Path(os.path.abspath(root / os.fsdecode(origin[5:])))
            physical(path, "config", private=True)
            require(path.is_relative_to(common), "config", "FOREIGN_INCLUDE")
            sources.add(str(path))
            # Conditional directives may belong to unrelated checkouts. Git resolves them;
            # every effective local source is independently checked above.
            if k == "include.path":
                target = Path(os.path.abspath(path.parent / os.fsdecode(val)))
                require(target.is_relative_to(common), "git config", "FOREIGN_INCLUDE")
                physical(target, "include.path", private=True)
        elif scope == b"global":
            require(origin.startswith(b"file:"), "global config", "UNKNOWN_ORIGIN")
            path = physical(Path(os.fsdecode(origin[5:])), "global config", private=True)
            require(path.is_relative_to(Path.home()) and not any(exists(d / ".git") for d in path.parents),
                    "global config", "FOREIGN_INCLUDE")
        elif scope in (b"system", b"unknown"):  # Apple Git can label its system file unknown.
            require(origin.startswith(b"file:"), "system config", "UNKNOWN_ORIGIN")
            path = physical(Path(os.fsdecode(origin[5:])), "system config")
            require(path.stat().st_uid == 0 and not path.stat().st_mode & 0o022, "system config", "OWNERSHIP")
        else:
            require(scope == b"command" and k.startswith(("credential.", "http.")), "config", "UNKNOWN_ORIGIN")
        if k in ("core.worktree", "core.hookspath"):
            base, target, error = ((gd, root, "WORKTREE_REDIRECT") if k == "core.worktree"
                                   else (root, common / "hooks", "HOOK_REDIRECT"))
            require(val and (base / os.fsdecode(val)).resolve() == target, k, error)
        if k == "core.fsmonitor" and val.lower() in (b"false", b"no", b"0", b"off"):
            continue
        if k in {"core.fsmonitor", "core.gitproxy", "core.sshcommand", "core.alternaterefscommand",
                 "remote.origin.mirror", "remote.origin.push", "remote.origin.receivepack",
                 "remote.origin.uploadpack", "remote.origin.vcs", "remote.origin.proxy",
                 "extensions.partialclone", "extensions.refstorage"}:
            raise Refusal(k, "REVIEW_REDIRECTION")
        if k == "remote.origin.fetch":
            require(re.fullmatch(rb"\+?refs/heads/([^:]+):refs/remotes/origin/\1", val),
                    k, "FETCH_NAMESPACE")
        if k in {"remote.origin.url", "remote.origin.pushurl"}:
            check_url(val.decode(), remote, k)
    require(str(common / "config") in sources, "config", "MISSING_LOCAL_CONFIG")
    for flags in ([], ["--push"]):
        which = "push" if flags else "fetch"
        urls = value("remote", "get-url", "--all", *flags, "origin").splitlines()
        require(urls, "origin." + which, "MISSING_URL")
        for url in urls:
            check_url(url, remote, "origin." + which)
    return {"fetch": remote, "push": remote, "local_config_sources": sorted(sources)}


def check_url(url, remote, source):
    host, repo = map(re.escape, remote.split("/", 1))
    # Only URI userinfo is permitted before @. A query or fragment is not part of the host.
    userinfo = r"(?:[a-z0-9._~!$&'()*+,;=:-]|%[0-9a-f]{2})+"
    prefix = rf"(?:https://(?:{userinfo}@)?{host}(?::443)?/|ssh://(?:git@)?{host}(?::22)?/|git@{host}:)"
    require(re.fullmatch(prefix + repo + r"(?:\.git)?/?", url, re.I | re.ASCII), source, "FOREIGN_REMOTE")


def layout(args, report, spec):
    primary = PRIMARY
    common = physical(primary / ".git", "common", directory=True, private=True)
    root = Path(args.worktree) if args.worktree else primary
    report.update(expected_root=str(root), expected_common=str(common))
    require(root.is_absolute(), "worktree", "EXACT_PHYSICAL_ROOT_REQUIRED")
    physical(root, "worktree", directory=True, private=True)
    cwd = Path.cwd()
    pwd = run("/bin/pwd", "-P").stdout.decode().removesuffix("\n")
    report.update(pwd_P=pwd, cwd=str(cwd))
    require(cwd.resolve(strict=True) == cwd and str(cwd) == pwd and cwd.is_relative_to(root),
            "cwd", "UNEXPECTED_ROOT")
    for parent in (cwd, *cwd.parents):
        if parent == root:
            break
        require(not exists(parent / ".git"), "cwd", "OTHER_REPOSITORY")
    gd = root / ".git"
    if root != primary:
        link = physical(gd, ".git", private=True).read_text().removesuffix("\n")
        require(link.startswith("gitdir: "), ".git", "NOT_A_LINKED_CHECKOUT")
        gd = Path(os.path.abspath(root / link[8:]))
        require(gd.parent == common / "worktrees", ".git", "FOREIGN_GIT_DIR")
        physical(gd, "git_dir", directory=True, private=True)
        for name, want in (("gitdir", root / ".git"), ("commondir", common)):
            pointer = physical(gd / name, name, private=True).read_text().removesuffix("\n")
            require((gd / pointer).resolve(strict=True) == want, name, "WRONG_OWNER")
    for path in (common / "commondir", common / "gitdir", common / "objects/info/alternates",
                 common / "objects/info/http-alternates", common / "info/grafts"):
        require(not exists(path), path.name, "OBJECT_OR_PATH_REDIRECT")
    for base, names in ((common, ["HEAD", "config", "objects", "objects/info", "objects/pack",
                                  "refs", "refs/replace", "refs/heads", "packed-refs", "hooks", "logs",
                                  "info", "config.worktree"]),
                        (gd, ["HEAD", "index", "config.worktree", "refs", "commondir"])):
        for name in names:
            f = base / name
            if exists(f):
                require(f.resolve(strict=True) == f, name, "PATH_REDIRECT")
    for p in (gd / "HEAD", gd / "index", common / "config"):
        physical(p, p.name, private=True)
    for name, want, flags in (
        ("root", root, ["--show-toplevel"]), ("git_dir", gd, ["--absolute-git-dir"]),
        ("common", common, ["--git-common-dir"]), ("index", gd / "index", ["--git-path", "index"]),
        ("objects", common / "objects", ["--git-path", "objects"]),
    ):
        path = Path(value("rev-parse", "--path-format=absolute", *flags))
        require(path == want and path.resolve(strict=True) == want, name, "GIT_PATH_MISMATCH")
        report[name] = str(path)
    report["origin"] = configuration(root, gd, common, spec["Remote repository identity"])
    require(not value("for-each-ref", "--format=%(refname)", "refs/replace"),
            "refs/replace", "OBJECT_REPLACEMENT")
    head = value("rev-parse", "--verify", "HEAD^{commit}")
    ref = git("symbolic-ref", "-q", "HEAD", allowed=(0, 1))
    branch = ref.stdout.decode().removesuffix("\n") if ref.returncode == 0 else None
    if branch:
        require(branch.startswith("refs/heads/") and (common / branch).resolve() == common / branch,
                "HEAD", "UNEXPECTED_REF")
    require((gd / "HEAD").read_text().strip() == ("ref: " + branch if branch else head),
            "HEAD", "SYMBOLIC_MISMATCH")
    raw = git("worktree", "list", "--porcelain", "-z").stdout
    trees = [part.split(b"\0") for part in raw.split(b"\0\0") if part]
    for directory in {primary, root}:
        entries = [t for t in trees if t[0] == b"worktree " + os.fsencode(directory)]
        require(len(entries) == 1, "worktree list", "UNREGISTERED_OR_AMBIGUOUS")
        entry = entries[0]
        if directory == primary:
            primary_head = entry[1].removeprefix(b"HEAD ").decode()
        if directory == root:
            state = ("branch " + branch).encode() if branch else b"detached"
            require(entry[1:3] == [b"HEAD " + head.encode(), state]
                    and not any(t.startswith(b"prunable") for t in entry), "worktree list", "STALE_CHECKOUT")
    report.update(head=head, branch=branch or "detached", worktrees=len(trees), porcelain_sha256=digest(raw),
                  primary_head=primary_head, registered_root=str(root))
    return root, primary_head


def commit(token, label):
    require(re.fullmatch(r"[0-9a-fA-F]{4,40}", token), label, "LOCAL_COMMIT_OID_REQUIRED")
    r = git("rev-parse", "--verify", "--quiet", "--end-of-options", token + "^{commit}", allowed=(0, 1))
    oid = r.stdout.decode().strip()
    require(r.returncode == 0 and oid.startswith(token.lower()), label, "MISSING_OR_AMBIGUOUS_COMMIT")
    if len(token) < len(oid):
        require(value("rev-parse", "--disambiguate=" + token) == oid, label, "AMBIGUOUS_OID")
    return oid


def constraints(args, report):
    head = report["head"]
    expect = report["expected"]
    if args.base:
        report["base_relation"] = args.base_relation or "exact"
    if args.parent_number is not None:
        report["parent_number"] = args.parent_number
    for key in expect:
        raw = getattr(args, key)
        if raw is None:
            continue
        label = "EXPECTED_" + key.upper()
        if key == "branch":
            require(report["branch"] == (raw if raw.startswith("refs/heads/") else "refs/heads/" + raw),
                    label, "BRANCH_MISMATCH")
            expect[key] = raw
            continue
        oid = commit(raw, label)
        expect[key] = oid
        if key == "base" and args.base_relation == "ancestor":
            require(git("merge-base", "--is-ancestor", oid, head, allowed=(0, 1)).returncode == 0,
                    label, "NOT_ANCESTOR")
        elif key == "parent":
            parents = value("rev-list", "-1", "--parents", head).split()[1:]
            require(args.parent_number is not None or len(parents) == 1, label, "SPECIFY_PARENT_NUMBER")
            n = 1 if args.parent_number is None else args.parent_number
            require(1 <= n <= len(parents) and parents[n - 1] == oid, label, "PARENT_MISMATCH")
        else:
            require(oid == head, label, "HEAD_MISMATCH")
    if args.detached:
        report["expected"]["branch"] = "detached"
        require(report["branch"] == "detached", "branch", "NOT_DETACHED")


def check_location(f, sources, folders, home):
    for parent in f.parents:
        if parent in sources:
            return
        require(not exists(parent / ".git"), "instruction", "OTHER_REPOSITORY")
    require(f.is_relative_to(home) or f.parent in folders, "instruction", "UNKNOWN_ORIGIN")


def check_git_source(f, sources, data):
    # The nearest *named* owner matters, including for an in-tree control copy.
    owner = next((p for p in f.parents if p in sources), None)
    if owner is None:
        return "review external authority"
    label = str(f.relative_to(owner))
    rev = sources[owner]
    blob = git("cat-file", "blob", rev + ":" + label, allowed=(0, 128))
    require(blob.returncode == 0 and blob.stdout == data, label, "UNVERIFIED_SOURCE")
    return rev


def instructions(args, root, primary_head, report):
    # Only ascend from an active location. A directory name never activates or excludes a copy.
    sources = {PRIMARY: primary_head, root: report["head"]}
    controls = set()
    for raw, rev in args.control:
        tree = physical(Path(raw), "control", directory=True, private=True)
        require(all(not d.is_relative_to(tree) for d in sources)
                and not any(tree.is_relative_to(c) for c in controls), "control", "OVERLAPPING_TREES")
        controls.add(tree)
        sources[tree] = commit(rev, "control")
    folders = set()
    # PRIMARY supplies the contract. Its local overrides do not follow a sibling worktree.
    for path in [root, *controls, Path.cwd(), *(Path.cwd() / d for d in args.scope)]:
        physical(path, "scope", directory=True)
        if path not in sources:
            require(any(path.is_relative_to(d) for d in {root, *controls}), "scope", "OUTSIDE_ACTIVE_TREE")
        folders.update((path, *path.parents))

    material_dirs = set()
    for arg in args.area:
        area = physical(Path(arg), "area", directory=True, private=True)
        require(not any(area.is_relative_to(d) for d in sources), "area", "USE_SCOPE_OR_CONTROL")
        material_dirs.update({area, *area.parents} - folders)
    folders.update(material_dirs)
    home = Path(os.environ.get("CODEX_HOME", Path.home() / ".codex"))
    require(home.is_absolute(), "CODEX_HOME", "ABSOLUTE_PATH_REQUIRED")
    if exists(home):
        physical(home, "Codex home", directory=True, private=True)
    # Check the chain before opening any local instruction or configuration.
    for d in folders | {home}:
        if d not in {root, PRIMARY} and exists(d / ".git"):
            raise Refusal("scope", "OTHER_REPOSITORY")
        if any(d.is_relative_to(t) for t in controls):
            physical(d, "control scope", directory=True, private=True)
    configs = {d / ".codex/config.toml" for d in folders} | {home / "config.toml"}
    supplied = [Path.cwd() / p for p in args.config]
    folders.add(home)
    config_dirs = folders | {d / ".codex" for d in folders}
    explicit = {Path.cwd() / file for file in args.instruction}
    fallback = {}
    extra_names = []
    settings = []
    for cfg in [*sorted(configs), *(p for p in supplied if p not in configs)]:
        if not exists(cfg):
            require(cfg not in supplied, "explicit config", "MISSING")
            continue
        physical(cfg, "Codex config", private=True)
        check_location(cfg, sources, config_dirs, home)
        try:
            raw = cfg.read_bytes()
            doc = tomllib.loads(raw.decode())
            profile = args.profile or doc.get("profile")
            if profile:
                doc.update(doc.get("profiles", {}).get(profile, {}))
        except (ValueError, UnicodeError):
            raise Refusal("Codex config", "INVALID_TOML") from None
        names = doc.get("project_doc_fallback_filenames", [])
        require(isinstance(names, list) and all(isinstance(n, str) for n in names),
                "Codex config", "INVALID_FALLBACKS")
        if "project_doc_fallback_filenames" in doc:
            if cfg in configs:
                fallback[None if cfg == home / "config.toml" else cfg.parent.parent] = names
            else:
                extra_names.extend(names)
        if doc.get("model_instructions_file"):
            path = Path(doc["model_instructions_file"])
            require(path.is_absolute(), "model_instructions_file", "AMBIGUOUS_PATH")
            explicit.add(path)
        embedded = [k for k in ("developer_instructions", "instructions") if doc.get(k)]
        if "project_doc_fallback_filenames" in doc or embedded or doc.get("model_instructions_file"):
            require(cfg == home / "config.toml" or cfg.parent.parent not in material_dirs,
                    "area config", "UNVERIFIED_SOURCE")
            check_git_source(cfg, sources, raw)
        settings.append({"config": str(cfg), "inline": embedded})
    require(all(n not in ("", ".", "..") and Path(n).name == n
                for group in [args.fallback, extra_names, *fallback.values()] for n in group), "fallback", "BASENAME_REQUIRED")
    report["settings"] = settings
    report["instructions"] = []
    report["scopes"] = [str(Path.cwd() / d) for d in args.scope]
    report["areas"] = args.area
    if root != PRIMARY:
        contract(root)
    report["control_sources"] = {str(d): sources[d] for d in controls}
    for d in sorted(folders):
        # A sibling's settings never participate in the lookup for d.
        local = next((fallback[p] for p in (d, *d.parents) if p in fallback), fallback.get(None, []))
        ordered = dict.fromkeys(args.fallback + local + extra_names)
        for name in ("AGENTS.override.md", "AGENTS.md", *ordered):
            file = d / name
            if not exists(file):
                require(d not in sources or name != "AGENTS.md", "AGENTS.md", "MISSING_AT_ROOT")
                continue
            physical(file, name, private=True)
            if file.read_bytes().strip():
                require(d == home or d not in material_dirs, "area", "UNVERIFIED_SOURCE")
                explicit.add(file)
                break
    explicit.update(d / "AGENTS.md" for d in sources)
    for f in sorted(explicit):
        physical(f, "instruction", private=True)
        check_location(f, sources, folders, home)
        data = f.read_bytes()
        require(data.strip(), "instruction", "EMPTY_INSTRUCTION")
        source = check_git_source(f, sources, data)
        report["instructions"].append({"path": str(f), "sha256": digest(data), "source": source})


class Parser(argparse.ArgumentParser):
    def error(self, message):
        raise Refusal("arguments", "INVALID_OR_AMBIGUOUS")


def arguments(argv):
    p = Parser(allow_abbrev=False, description=__doc__)
    p.add_argument("--task", required=True, metavar="HT-…")
    p.add_argument("--profile", metavar="ACTIVE_CODEX_PROFILE")
    p.add_argument("--worktree", metavar="EXACT_ROOT")
    p.add_argument("--scope", metavar="DIR", action="append", default=[])
    p.add_argument("--area", metavar="EXTERNAL_MATERIALS_DIR", action="append", default=[])
    p.add_argument("--control", nargs=2, metavar=("DIR", "SOURCE_OID"), action="append", default=[])
    for name in ("config", "instruction", "fallback"):
        p.add_argument("--" + name, action="append", default=[])
    for name in ("head", "base", "parent", "branch"):
        p.add_argument("--expected-" + name, dest=name)
    p.add_argument("--base-relation", choices=("exact", "ancestor"))
    p.add_argument("--parent-number", type=int)
    p.add_argument("--detached", action="store_true")
    for name in ("historical-base", "release", "patch-sha256"):
        p.add_argument("--" + name)
    args = p.parse_args(argv)
    options = [x.partition("=")[0] for x in argv if x.startswith("--")]
    for name in options:
        require(name in ("--scope", "--area", "--control", "--config", "--instruction", "--fallback")
                or options.count(name) == 1, "arguments", "REPEATED_OPTION")
    require((args.base_relation is None or args.base) and (args.parent_number is None or args.parent)
            and not (args.detached and args.branch is not None) and args.worktree != "",
            "arguments", "INCOMPLETE_OR_CONFLICTING")
    require(all(args.scope + args.area + args.config + args.instruction), "arguments", "EMPTY_PATH")
    return args


def main(argv):
    report = {"expected": dict.fromkeys(("head", "base", "branch", "parent"), MISSING)}
    try:
        args = arguments(argv)
        require(tomllib is not None, "python", "PYTHON_3_11_REQUIRED")
        for field in report["expected"]:
            if getattr(args, field) is not None or (field == "branch" and args.detached):
                report["expected"][field] = "SUPPLIED"
        environment()
        spec = contract()
        prefix = spec["Ordinary TASK_ID prefix"]
        require(args.task.startswith(prefix) and len(args.task) > len(prefix) and args.task.isprintable()
                and not any(c.isspace() for c in args.task), "TASK_ID", "WRONG_TASK")
        report.update(task=args.task, project=spec["PROJECT_ID"], repo=spec["REPO"],
                      expected_origin=spec["Remote repository identity"])
        report["references_only"] = {}
        for name, v in (("historical_base", args.historical_base), ("release", args.release),
                        ("patch_sha256", args.patch_sha256)):
            if v is not None:
                require(re.fullmatch(r"[\da-fA-F]{64}" if name == "patch_sha256" else r"[\da-fA-F]{4,40}", v),
                        name, "INVALID_REFERENCE")
                report["references_only"][name] = v
        root, primary_head = layout(args, report, spec)
        constraints(args, report)
        instructions(args, root, primary_head, report)
        ref = git("symbolic-ref", "-q", "HEAD", allowed=(0, 1))
        final_branch = ref.stdout.decode().strip() if ref.returncode == 0 else "detached"
        require(final_branch == report["branch"] and
                value("rev-parse", "--verify", "HEAD^{commit}") == report["head"], "HEAD", "DRIFT")
        report.update(result="REVIEW_REQUIRED",
                      review="Codex must verify task, inherited instructions, active scopes and input provenance.")
    except Refusal as e:
        report.update(result=STOP, source=e.args[0], reason=e.args[1])
    except Exception as e:
        report.update(result=STOP, source="checker", reason=type(e).__name__)
    print(json.dumps(report, indent=2, ensure_ascii=False))
    return 1 if report["result"] == STOP else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
