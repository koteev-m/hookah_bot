"""Run with python3 -IB scripts/test_project_identity.py. Local temporary Git fixtures only."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest


CHECKER = Path(__file__).resolve().with_name("check_project_identity.py")
STOP = "STOP_PROJECT_CONTEXT_CONTAMINATION"
TASK = "HT-CODEX-001"
# The fixture replaces the bootstrap path in memory. The real CLI has no test mode.
HARNESS = """
import importlib.util, pathlib, sys
spec = importlib.util.spec_from_file_location("gate", sys.argv[1])
gate = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gate)
gate.PRIMARY = pathlib.Path(sys.argv[2])
sys.exit(gate.main(sys.argv[3:]))
"""


def snapshot(root):
    return {str(p.relative_to(root)): (os.readlink(p) if p.is_symlink()
            else (p.stat().st_mode, p.stat().st_mtime_ns, hashlib.sha256(p.read_bytes()).digest())
            if p.is_file() else p.stat().st_mode) for p in root.rglob("*")}


class IdentityCases(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix="hookah-identity-")
        self.addCleanup(tmp.cleanup)
        self.lab = Path(tmp.name).resolve()
        self.home = self.lab / "home"
        self.root = self.home / "projects/HT space/hookah_bot_ANT"
        self.root.mkdir(parents=True)
        self.global_dir = self.home / ".codex"
        self.global_dir.mkdir()
        self.env = {"HOME": str(self.home), "PATH": os.environ["PATH"], "LC_ALL": "C",
                    "TMPDIR": str(self.lab)}
        self.g = self.root / ".git"
        self.git("init", "--quiet", "--initial-branch=main", "--template=")
        self.url = "https://github.com/koteev-m/hookah_bot.git"
        self.cfg = self.g / "config"
        self.original = self.cfg.read_text()
        self.origin()
        self.policy = (
            "## Mandatory project identity gate\n"
            "| PROJECT_ID | \x60Hookah_Tootah\x60 |\n"
            "| REPO | \x60hookah_bot_ANT\x60 |\n"
            "| Ordinary TASK_ID prefix | \x60HT-\x60 |\n"
            f"| Primary repository root | \x60{self.root}\x60 |\n"
            f"| Git common dir | \x60{self.g}\x60 |\n"
            "| Remote repository identity | \x60github.com/koteev-m/hookah_bot\x60 |\n"
        )
        (self.root / "AGENTS.md").write_text(self.policy)
        self.sub = self.root / "code"
        self.sub.mkdir()
        for name in ("AGENTS.md", "AGENTS.override.md", "FIRST.md", "SECOND.md"):
            (self.sub / name).write_text("Hookah fixture " + name)
        (self.root / "app.txt").write_text("Tracked example")
        self.nested = self.tree(self.sub)
        self.tree_id = self.tree(self.root, f"040000 tree {self.nested}\tcode\n")
        self.base = self.node()
        self.head = self.node(self.base)
        (self.g / "refs/heads/main").write_text(self.head + "\n")
        self.git("read-tree", self.head)

    def git(self, *args, data=None):
        return subprocess.check_output(["git", *args], cwd=self.root, input=data, env=self.env,
                                       stderr=subprocess.PIPE).decode().strip()

    def origin(self, url=None, extra=""):
        self.cfg.write_text(self.original + '[remote "origin"]\n\turl = ' + (url or self.url)
                            + '\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n' + extra)

    def tree(self, path, entries=""):
        for f in sorted(path.iterdir()):
            if f.is_file():
                oid = self.git("hash-object", "-w", "--stdin", data=f.read_bytes())
                entries += f"100644 blob {oid}\t{f.name}\n"
        return self.git("mktree", data=entries.encode())

    def node(self, *parents):
        # Synthetic objects do not use a real identity, hooks, git commit or the caller's index.
        actor = "Fixture <fixture@example.invalid> 1700000000 +0000"
        body = f"tree {self.tree_id}\n" + "".join(f"parent {p}\n" for p in parents)
        data = f"{body}author {actor}\ncommitter {actor}\n\nExample\n"
        return self.git("hash-object", "-w", "-t", "commit", "--stdin", data=data.encode())

    def linked(self):
        other = self.lab / "parallel fixture"
        self.git("worktree", "add", "--quiet", "--detach", str(other), self.base)
        return other

    def control(self, name="control"):
        path = self.lab / "work" / name
        path.mkdir(parents=True)
        (path / "AGENTS.md").write_text(self.policy)
        return path

    def invoke(self, *args, cwd=None, env=None, task=TASK, reason=None, checker=CHECKER):
        opts = ["--task", task] if task is not None else []
        r = subprocess.run([sys.executable, "-IB", "-c", HARNESS, checker, self.root, *opts, *args],
                           capture_output=True, cwd=cwd or self.root, env={**self.env, **(env or {})}, timeout=20)
        self.assertNotIn(b"DO_NOT_ECHO", r.stdout + r.stderr)
        self.assertEqual(r.stderr, b"")
        v = json.loads(r.stdout)
        self.assertEqual((r.returncode, v["result"]), (1, STOP) if reason else (0, "REVIEW_REQUIRED"), v)
        if reason:
            self.assertEqual(v["reason"], reason, v)
        else:
            self.assertEqual(v["task"], task)
            self.assertEqual(v["common"], str(self.g))
            self.assertIn("Codex", v["review"])
        return v

    def test_installation_matches_trusted_instruction_and_examples(self):
        repo = CHECKER.parents[1]
        policy = (repo / "AGENTS.md").read_text()
        guide = (repo / "docs/PROJECT_IDENTITY.md").read_text()
        sha = hashlib.sha256(CHECKER.read_bytes()).hexdigest()
        command = 'python3 -IB "$ROOT/scripts/check_project_identity.py" --task "$TASK_ID"'
        self.assertIn(sha, policy)
        self.assertIn(command, policy)
        self.assertIn("docs/PROJECT_IDENTITY.md", policy)
        self.assertIn("REVIEW_REQUIRED", policy)
        self.assertIn(command + "\n", guide)
        self.assertIn(command + ' --worktree "$ROOT"\n', guide)
        self.assertIn("STOP_PROJECT_CONTEXT_CONTAMINATION", guide)

    def installation_revision(self):
        # Replace only the machine-specific primary path in the synthetic policy.
        source = self.lab / "installation"
        source.mkdir()
        policy = (CHECKER.parents[1] / "AGENTS.md").read_text()
        self.authorized_policy = policy.replace("/Users/maksimmartynov/IdeaProjects/hookah_bot_ANT", str(self.root))
        (source / "AGENTS.md").write_text(self.authorized_policy)
        shutil.copyfile(self.root / "app.txt", source / "app.txt")
        entries = f"040000 tree {self.nested}\tcode\n"
        for relative in ("docs/PROJECT_IDENTITY.md", "scripts/check_project_identity.py"):
            folder = (source / relative).parent
            folder.mkdir()
            shutil.copyfile(CHECKER.parents[1] / relative, source / relative)
            entries += f"040000 tree {self.tree(folder)}\t{folder.name}\n"
        self.tree_id = self.tree(source, entries)
        return self.node(self.head)

    def installed_checker(self, directory):
        # Exercise the documented metadata checks before importing any fixture code.
        names = ("AGENTS.md", "docs/PROJECT_IDENTITY.md", "scripts/check_project_identity.py")
        paths = [directory / n for n in names]
        for folder in (directory, directory / "docs", directory / "scripts"):
            self.assertTrue(folder.is_dir() and folder.resolve() == folder)
            self.assertEqual(folder.stat().st_uid, os.getuid())
            self.assertFalse(folder.stat().st_mode & 0o022)
        for p in paths:
            self.assertTrue(p.is_file() and p.resolve() == p, f"path {p.name}")
            self.assertEqual(p.stat().st_uid, os.getuid())
            self.assertEqual(p.stat().st_nlink, 1)
            self.assertFalse(p.stat().st_mode & 0o022)
        self.assertEqual(paths[0].read_text(), self.authorized_policy)
        tree = self.git("-C", directory, "ls-tree", "--full-tree", "HEAD", "--", *names)
        oids = self.git("-C", directory, "hash-object", "--no-filters", "--", *paths).splitlines()
        self.assertEqual(len(oids), len(names))
        expected = [f"100644 blob {oid}\t{name}" for oid, name in zip(oids, names)]
        self.assertEqual(tree.splitlines(), expected, "checkout bytes differ from HEAD")
        digest = hashlib.sha256(paths[-1].read_bytes()).hexdigest()
        self.assertIn(digest, self.authorized_policy)
        self.assertEqual(digest, hashlib.sha256(CHECKER.read_bytes()).hexdigest())
        return paths[-1]

    def test_installed_primary_with_new_instructions(self):
        new = self.installation_revision()
        self.git("checkout", "--quiet", "--detach", new)
        (self.root / "app.txt").write_text("uncommitted change")
        before = snapshot(self.lab)
        d = self.invoke(checker=self.installed_checker(self.root))
        self.assertEqual(d["head"], new)
        self.assertEqual(d["branch"], "detached")
        self.assertEqual(before, snapshot(self.lab))

    def test_incomplete_or_replaced_installation_stops_before_import(self):
        new = self.installation_revision()
        self.git("checkout", "--quiet", "--detach", new)
        guide = self.root / "docs/PROJECT_IDENTITY.md"
        guide.unlink()
        with self.assertRaisesRegex(AssertionError, "path PROJECT_IDENTITY.md"):
            self.installed_checker(self.root)
        shutil.copyfile(CHECKER.parents[1] / "docs/PROJECT_IDENTITY.md", guide)
        helper = self.installed_checker(self.root)
        helper.write_text("raise RuntimeError('must never be run')\n")
        with self.assertRaisesRegex(AssertionError, "checkout bytes differ from HEAD"):
            self.installed_checker(self.root)
        helper.unlink()
        helper.symlink_to(CHECKER)
        with self.assertRaisesRegex(AssertionError, "path check_project_identity.py"):
            self.installed_checker(self.root)

    def test_linked_upgrade_with_older_dirty_primary_and_archived_instructions(self):
        new = self.installation_revision()
        (self.root / "app.txt").write_text("private changes")
        (self.g / "HEAD").write_text(self.head + "\n")
        (self.root / ".codex").mkdir()
        (self.root / ".codex/config.toml").write_text('unrelated = "local"')
        tree = self.lab / "review checkout"
        self.git("worktree", "add", "--quiet", "--detach", str(tree), new)
        self.control("another archive")
        control = self.control()
        before = snapshot(self.lab)
        # An approved external copy can check the old primary during this bootstrap task.
        primary = self.invoke("--release", new)
        self.assertEqual(primary["head"], self.head)
        self.assertEqual(primary["branch"], "detached")
        args = ("--worktree", tree, "--control", control, self.base, "--expected-parent", self.head)
        linked = self.invoke(*args, cwd=tree, checker=self.installed_checker(tree))
        self.assertEqual(linked["primary_head"], self.head)
        self.assertEqual(linked["head"], new)
        self.assertEqual({i["source"] for i in linked["instructions"]}, {self.base, self.head, new})
        self.assertEqual(linked, self.invoke(*args, cwd=tree, checker=self.installed_checker(tree)))
        self.assertEqual(before, snapshot(self.lab))

    def test_primary_dirty_repeated_no_write(self):
        (self.root / "app.txt").write_text("user change")
        (self.root / "local").write_text("untracked")
        before = snapshot(self.lab)
        a = self.invoke()
        self.assertEqual(a, self.invoke())
        self.assertEqual(snapshot(self.lab), before)
        self.assertEqual(a["head"], self.head)
        self.assertEqual(a["branch"], "refs/heads/main")
        self.assertEqual(a["index"], str(self.g / "index"))
        self.assertEqual(set(a["expected"].values()), {"NOT_SUPPLIED"})

    def test_staged_file_also_preserved(self):
        self.git("read-tree", "--empty")
        before = snapshot(self.lab)
        self.invoke()
        self.assertEqual(before, snapshot(self.lab))

    def test_detached(self):
        (self.g / "HEAD").write_text(self.head + "\n")
        self.assertEqual(self.invoke("--detached")["branch"], "detached")
        self.invoke("--expected-branch", "main", reason="BRANCH_MISMATCH")

    def test_linked_checkout_and_own_index(self):
        tree = self.linked()
        before = snapshot(self.lab)
        d = self.invoke("--worktree", tree, "--expected-head", self.base, cwd=tree / "code")
        self.assertEqual(d["root"], str(tree))
        self.assertEqual(d["index"], str(Path(d["git_dir"]) / "index"))
        self.assertNotEqual(d["index"], str(self.g / "index"))
        self.assertEqual(d["worktrees"], 2)
        self.assertEqual(before, snapshot(self.lab))

    def test_unnamed_or_incorrect_worktree(self):
        tree = self.linked()
        self.invoke(cwd=tree, reason="UNEXPECTED_ROOT")
        self.invoke("--worktree", tree, reason="UNEXPECTED_ROOT")
        self.invoke("--worktree", "relative", reason="EXACT_PHYSICAL_ROOT_REQUIRED")

    def test_other_checkout_or_alias_not_accepted(self):
        other = self.control()
        self.invoke("--worktree", other, cwd=other, reason="MISSING_OR_UNREADABLE")
        alias = self.lab / "alias"
        alias.symlink_to(self.linked())
        self.invoke("--worktree", alias, cwd=alias, reason="PATH_REDIRECT")

    def test_linked_backlink_and_commondir(self):
        tree = self.linked()
        gd = Path((tree / ".git").read_text().split(": ", 1)[1].strip())
        (gd / "gitdir").write_text(str(self.root / ".git"))
        self.invoke("--worktree", tree, cwd=tree, reason="WRONG_OWNER")
        (gd / "gitdir").write_text(str(tree / ".git"))
        (gd / "commondir").write_text(str(self.lab))
        self.invoke("--worktree", tree, cwd=tree, reason="WRONG_OWNER")

    def test_stale_nonactive_registration(self):
        shutil.rmtree(self.linked())
        self.assertEqual(self.invoke()["worktrees"], 2)

    def test_archive_and_reenter_as_control(self):
        active = self.control()
        for name in ("apply-publication", "apply-rc0", "apply-rc1", "apply-rc2", "apply-rc3", "future"):
            self.control(name)
        path = self.root / "new archive/AGENTS.override.md"
        path.parent.mkdir()
        path.write_text("DO_NOT_ECHO")
        before = snapshot(self.lab)
        self.assertEqual(len(self.invoke()["instructions"]), 1)
        self.assertEqual(len(self.invoke("--control", active, self.head)["instructions"]), 2)
        self.assertEqual(len(self.invoke()["instructions"]), 1)
        self.invoke("--scope", path.parent, reason="UNVERIFIED_SOURCE")
        self.assertEqual(before, snapshot(self.lab))

    def test_active_copy_checks_provenance_not_just_hash(self):
        tree = self.control("apply-publication")
        self.invoke("--control", tree, self.base)
        f = tree / "AGENTS.md"
        f.write_text("unapproved")
        self.invoke("--control", tree, self.base, reason="UNVERIFIED_SOURCE")
        f.unlink()
        f.symlink_to(self.root / "AGENTS.md")
        self.invoke("--control", tree, self.base, reason="PATH_REDIRECT")
        f.unlink()
        os.link(self.root / "AGENTS.md", f)
        self.invoke("--control", tree, self.base, reason="SHARED_FILE")

    def test_copy_cannot_become_checkout(self):
        tree = self.control("new")
        self.invoke(cwd=tree, reason="UNEXPECTED_ROOT")
        self.invoke("--scope", tree, reason="OUTSIDE_ACTIVE_TREE")
        (tree / ".git").mkdir()
        self.invoke("--control", tree, self.base, reason="OTHER_REPOSITORY")

    def test_narrower_instruction_by_cwd_or_scope(self):
        scope = self.invoke("--scope", "code")["instructions"]
        self.assertEqual(scope, self.invoke(cwd=self.sub)["instructions"])
        self.assertEqual([Path(x["path"]).name for x in scope], ["AGENTS.md", "AGENTS.override.md"])
        (self.sub / "AGENTS.override.md").unlink()
        self.assertIn(str(self.sub / "AGENTS.md"), [i["path"] for i in self.invoke(cwd=self.sub)["instructions"]])
        (self.sub / "AGENTS.md").write_text("unverified")
        self.invoke("--scope", "code", reason="UNVERIFIED_SOURCE")
        self.invoke()

    def test_fallback_order_and_global(self):
        for f in ("AGENTS.override.md", "AGENTS.md"):
            (self.sub / f).unlink()
        (self.global_dir / "AGENTS.md").write_text("DO_NOT_ECHO")
        (self.global_dir / "config.toml").write_text(
            'project_doc_fallback_filenames = ["SECOND.md", "FIRST.md"]\n'
            'developer_instructions = "DO_NOT_ECHO"\n')
        a = self.invoke("--scope", "code")
        self.assertEqual({Path(t["path"]).name for t in a["instructions"]}, {"AGENTS.md", "SECOND.md"})
        self.assertEqual(len(a["instructions"]), 3)
        self.assertEqual(a["settings"][0]["inline"], ["developer_instructions"])

    def test_session_fallback_order_with_two_existing_files(self):
        for f in ("AGENTS.override.md", "AGENTS.md"):
            (self.sub / f).unlink()
        (self.global_dir / "config.toml").write_text('project_doc_fallback_filenames = ["FIRST.md"]')
        override = ("--fallback", "SECOND.md", "--fallback", "FIRST.md")
        normal = self.invoke("--scope", "code")["instructions"]
        active = self.invoke("--scope", "code", *override)["instructions"]
        self.assertIn(str(self.sub / "FIRST.md"), [s["path"] for s in normal])
        self.assertIn(str(self.sub / "SECOND.md"), [s["path"] for s in active])
        (self.sub / "SECOND.md").write_text("DO_NOT_ECHO")
        self.invoke("--scope", "code", *override, reason="UNVERIFIED_SOURCE")
        self.invoke("--scope", "code")

    def test_explicit_source_and_config(self):
        extra = self.sub / "FIRST.md"
        a = self.invoke("--instruction", extra)
        self.assertIn(str(extra), [i["path"] for i in a["instructions"]])
        cfg = self.global_dir / "extra.toml"
        cfg.write_text(f'model_instructions_file = "{extra}"\n')
        self.assertIn(str(extra), [i["path"] for i in self.invoke("--config", cfg)["instructions"]])
        cfg.write_text('invalid = "DO_NOT_ECHO')
        self.invoke("--config", cfg, reason="INVALID_TOML")
        self.invoke("--fallback", "../AGENTS.md", reason="BASENAME_REQUIRED")

    def test_history_patch_and_release_not_constraints(self):
        d = self.invoke("--historical-base", self.base, "--release", "f" * 40, "--patch-sha256", "0" * 64)
        self.assertEqual(d["head"], self.head)
        self.assertEqual(d["references_only"]["historical_base"], self.base)
        self.assertEqual(set(d["expected"].values()), {"NOT_SUPPLIED"})

    def test_missing_required_commit(self):
        marker = "f" * 40
        for name in ("head", "parent", "base"):
            self.invoke("--release", marker, "--expected-" + name, marker, reason="MISSING_OR_AMBIGUOUS_COMMIT")
        self.invoke("--control", self.control(), marker, reason="MISSING_OR_AMBIGUOUS_COMMIT")

    def test_explicit_constraints(self):
        self.invoke("--expected-head", self.head, "--expected-base", self.head, "--expected-branch", "main",
                    "--expected-parent", self.base)
        self.invoke("--expected-base", self.base, "--base-relation", "ancestor")
        self.invoke("--expected-base", self.base, reason="HEAD_MISMATCH")
        self.invoke("--expected-head", self.base, reason="HEAD_MISMATCH")
        self.invoke("--expected-parent", self.head, reason="PARENT_MISMATCH")
        self.invoke("--expected-branch", "another", reason="BRANCH_MISMATCH")
        self.invoke("--expected-base", self.node(self.head), "--base-relation", "ancestor", reason="NOT_ANCESTOR")

    def test_explicit_merge_parent(self):
        sibling = self.node(self.base, self.head)
        merge = self.node(self.head, sibling)
        (self.g / "HEAD").write_text(merge + "\n")
        self.invoke("--expected-parent", sibling, reason="SPECIFY_PARENT_NUMBER")
        self.invoke("--expected-parent", sibling, "--parent-number", "2")
        self.invoke("--expected-parent", sibling, "--parent-number", "1", reason="PARENT_MISMATCH")

    def test_contradictory_or_missing_arguments(self):
        self.invoke(task=None, reason="INVALID_OR_AMBIGUOUS")
        self.invoke(task="OTHER-001", reason="WRONG_TASK")
        self.invoke("--task", TASK, reason="REPEATED_OPTION")
        self.invoke("--base-relation", "exact", reason="INCOMPLETE_OR_CONFLICTING")
        self.invoke("--expected-head", self.head, "--expected-head", self.base, reason="REPEATED_OPTION")
        self.invoke("--expected-head", "HEAD", reason="LOCAL_COMMIT_OID_REQUIRED")
        self.invoke("--expected-base", "--unknown", reason="INVALID_OR_AMBIGUOUS")

    def test_https_ssh_and_remote_redaction(self):
        for url in ("https://github.com/koteev-m/hookah_bot", "git@github.com:koteev-m/hookah_bot.git",
                    "ssh://git@github.com/koteev-m/hookah_bot.git"):
            self.origin(url)
            self.invoke()
        self.origin("https://DO_NOT_ECHO@other.invalid/wrong.git")
        self.invoke(reason="FOREIGN_REMOTE")
        self.origin(extra="\tpushurl = https://DO_NOT_ECHO@github.com/example/else.git\n")
        self.invoke(reason="FOREIGN_REMOTE")

    def test_remote_authority_and_delimiters(self):
        self.origin("https://DO_NOT_ECHO:abc%401@github.com:443/koteev-m/hookah_bot.git")
        self.invoke()
        for delim in ("?", "#", "\\", "@"):
            url = json.dumps(f"https://example.invalid{delim}@github.com/koteev-m/hookah_bot")
            self.origin(url)
            self.invoke(reason="FOREIGN_REMOTE")
            self.origin(extra=f"\tpushurl = {url}\n")
            self.invoke(reason="FOREIGN_REMOTE")

    def test_git_overrides_and_namespace(self):
        for name in ("GIT_DIR", "GIT_WORK_TREE", "GIT_NAMESPACE", "GIT_COMMON_DIR", "GIT_INDEX_FILE",
                     "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_OBJECT_DIRECTORY", "GIT_CONFIG_PARAMETERS"):
            self.invoke(env={name: "DO_NOT_ECHO"}, reason="ENV_OVERRIDE")
        self.invoke(env={"GIT_CONFIG_COUNT": "1", "GIT_CONFIG_KEY_0": "core.worktree",
                         "GIT_CONFIG_VALUE_0": "DO_NOT_ECHO"}, reason="UNRESOLVED_INJECTED_CONFIG")

    def test_active_redirects(self):
        self.origin(extra="[core]\n hooksPath = ..\n")
        self.invoke(reason="HOOK_REDIRECT")
        self.origin(extra='[url "https://other.invalid/"]\n insteadOf = https://github.com/\n')
        self.invoke(reason="FOREIGN_REMOTE")
        self.origin()
        (self.g / "objects/info/alternates").write_text(str(self.lab))
        self.invoke(reason="OBJECT_OR_PATH_REDIRECT")

    def test_config_include(self):
        (self.g / "included").write_text("[core]\n filemode = true\n")
        self.origin(extra='[include]\n path = included\n')
        self.invoke()
        external = self.lab / "unrelated.example"
        external.write_text("[core]\n filemode = false\n")
        self.origin(extra=f"[include]\n path = {external}\n")
        self.invoke(reason="FOREIGN_INCLUDE")

    def test_symlinked_index(self):
        other = self.lab / "index-copy"
        (self.g / "index").rename(other)
        (self.g / "index").symlink_to(other)
        self.invoke(reason="PATH_REDIRECT")

    def test_no_shell_substitution(self):
        # The literal characters are part of a real name, not an interpolation.
        name = "proof-$$-$(id)"
        copy = self.control(name)
        self.assertEqual(self.invoke("--control", copy, self.base)["control_sources"], {str(copy): self.base})

    def test_checker_error_cannot_pass(self):
        self.invoke(env={"PATH": str(self.lab)}, reason="FileNotFoundError")
        self.cfg.write_text("bad [DO_NOT_ECHO")
        self.invoke(reason="COMMAND_FAILED")

    def test_literal_references_do_not_grant_authority(self):
        # A reference in evidence is data. Only active task/roots have authority.
        f = self.root / "archive.txt"
        f.write_text("Example OTHER-001, 0123456")
        self.invoke("--expected-head", self.head[:12], "--expected-branch", "refs/heads/main")
        bad = self.invoke("--expected-base", self.base, reason="HEAD_MISMATCH")
        self.assertEqual(bad["expected"]["base"], self.base)
        self.assertEqual(bad["base_relation"], "exact")
        self.invoke("--expected-parent", self.base, "--parent-number", "0", reason="PARENT_MISMATCH")
        self.invoke("--expected-branch", "main", "--detached", reason="INCOMPLETE_OR_CONFLICTING")
        self.invoke("--detached", reason="NOT_DETACHED")

    def test_contract_drift_is_not_an_override(self):
        p = self.root / "AGENTS.md"
        p.write_text(self.policy.replace("github.com", "other.invalid"))
        self.invoke(reason="REVIEW_CONTRACT")
        p.write_text(self.policy + "\nExtra local instructions\n")
        self.invoke(reason="UNVERIFIED_SOURCE")
        p.write_text(self.policy)
        self.invoke("--root", self.root, reason="INVALID_OR_AMBIGUOUS")

    def test_checkout_namespace_and_alternate_index(self):
        self.cfg.write_text(self.cfg.read_text().replace("refs/remotes/origin/", "refs/heads/"))
        self.invoke(reason="FETCH_NAMESPACE")
        self.origin()
        (self.g / "refs/replace").mkdir()
        (self.g / "refs/replace" / self.head).write_text(self.base + "\n")
        self.invoke(reason="OBJECT_REPLACEMENT")
        (self.g / "refs/replace" / self.head).unlink()
        second = self.lab / "other"
        os.link(self.g / "index", second)
        self.invoke(reason="SHARED_FILE")

    def test_aliases_and_nested_checkout(self):
        d = self.sub / "another"
        d.mkdir()
        (d / ".git").mkdir()
        (d / "AGENTS.md").write_text("DO_NOT_ECHO")
        (d / ".codex").mkdir()
        (d / ".codex/config.toml").write_text("DO_NOT_ECHO!")
        self.invoke()
        self.invoke("--scope", d, reason="OTHER_REPOSITORY")
        self.invoke("--instruction", d / "AGENTS.md", reason="OTHER_REPOSITORY")
        self.invoke(cwd=d, reason="OTHER_REPOSITORY")
        (self.root / "alias").symlink_to(d)
        self.invoke("--scope", "alias", reason="PATH_REDIRECT")

    def test_control_nested_in_primary(self):
        d = self.root / "test-archive" / "local"
        d.mkdir(parents=True)
        (d / "AGENTS.md").write_text(self.policy)
        self.invoke("--scope", "code")
        self.invoke("--scope", d, reason="UNVERIFIED_SOURCE")
        self.assertEqual(self.invoke("--control", d, self.head)["control_sources"][str(d)], self.head)
        self.invoke("--control", d, self.head, "--control", d, self.base, reason="OVERLAPPING_TREES")
        self.invoke("--area", d, reason="USE_SCOPE_OR_CONTROL")

    def test_materials_only_check_named_chains(self):
        d = self.lab / "evidence"
        d.mkdir()
        area = d / "screens"
        area.mkdir()
        copy = d / "a-new-folder"
        copy.mkdir()
        (copy / "AGENTS.md").write_text(self.policy)
        self.invoke("--area", area)
        self.invoke("--area", copy, reason="UNVERIFIED_SOURCE")
        self.invoke("--control", copy, self.head, "--area", area)
        (d / "AGENTS.override.md").write_text("DO_NOT_ECHO")
        self.invoke("--area", area, reason="UNVERIFIED_SOURCE")

    def test_registered_tree_is_required_even_for_an_identical_copy(self):
        other = self.lab / "independent"
        shutil.copytree(self.root, other)
        self.invoke("--worktree", other, cwd=other, reason="PATH_REDIRECT")
        self.invoke("--worktree", self.root, cwd=other, reason="UNEXPECTED_ROOT")
        other = self.linked()
        (other / ".git").write_text("gitdir: " + str(self.g) + "\n")
        self.invoke("--worktree", other, cwd=other, reason="FOREIGN_GIT_DIR")

    def test_inactive_include_versus_active(self):
        include = self.home / "outside"
        include.write_text("[core]\n filemode = true\n")
        self.origin(extra=f'[includeIf "onbranch:unrelated"]\n path = {include}\n')
        self.invoke()
        self.origin(extra=f'[includeIf "onbranch:main"]\n path = {include}\n')
        self.invoke(reason="FOREIGN_INCLUDE")
        self.origin()
        (self.home / ".gitconfig").write_text(f'[include]\n path = {include}\n')
        self.invoke()
        include.write_text('[url "https://other.invalid/"]\n insteadOf = https://github.com/\n')
        self.invoke(reason="FOREIGN_REMOTE")

    def test_core_worktree_redirect(self):
        self.origin(extra="[core]\n worktree = ..\n hooksPath = .git/hooks\n")
        self.invoke()
        self.origin(extra=f"[core]\n worktree = {self.lab}\n")
        self.invoke(reason="GIT_PATH_MISMATCH")

    def test_selected_config_only_and_active_origins(self):
        f = self.global_dir / "config.toml"
        f.write_text('[profiles.extra]\nmodel_instructions_file = "unknown"\n')
        self.invoke()
        self.invoke("--profile", "extra", reason="AMBIGUOUS_PATH")
        f.write_text('profile = "extra"\n[profiles.extra]\nmodel_instructions_file = "unknown"\n')
        self.invoke(reason="AMBIGUOUS_PATH")
        f.unlink()
        self.invoke(env={"AGENTS_MD": "DO_NOT_ECHO"}, reason="UNRESOLVED_ENV_SOURCE")
        self.invoke("--config", self.lab / "missing", reason="MISSING")
        self.invoke("--instruction", self.lab / "missing", reason="MISSING_OR_UNREADABLE")
        (self.sub / ".codex").mkdir()
        (self.sub / ".codex/config.toml").write_text('instructions = "DO_NOT_ECHO"')
        self.invoke("--scope", "code", reason="UNVERIFIED_SOURCE")
        self.invoke()

    def test_global_priority_and_unowned_explicit_file(self):
        (self.global_dir / "AGENTS.md").write_text("DO_NOT_ECHO")
        (self.global_dir / "AGENTS.override.md").write_text("active")
        sources = self.invoke()["instructions"]
        self.assertIn(str(self.global_dir / "AGENTS.override.md"), [s["path"] for s in sources])
        self.assertNotIn(str(self.global_dir / "AGENTS.md"), [s["path"] for s in sources])
        outside = self.lab / "unrelated"
        outside.mkdir()
        f = outside / "external.md"
        f.write_text(self.policy)
        self.invoke("--instruction", f, reason="UNKNOWN_ORIGIN")

    def test_desktop_environment_and_missing_value(self):
        env = {"GIT_CONFIG_COUNT": "1",
               "GIT_CONFIG_KEY_0": "credential.https://example.invalid/a/.helper",
               "GIT_CONFIG_VALUE_0": "DO_NOT_ECHO", "GIT_AUTHOR_NAME": "DO_NOT_ECHO"}
        self.invoke(env=env)
        del env["GIT_CONFIG_VALUE_0"]
        self.invoke(env=env, reason="UNRESOLVED_INJECTED_CONFIG")
        self.invoke(env={"GIT_CONFIG_COUNT": "NaN"}, reason="INVALID")

    def test_explicit_directories_are_not_expanded(self):
        bad = self.root / "any-random-name"
        bad.mkdir()
        (bad / "AGENTS.md").symlink_to(self.root / "AGENTS.md")
        before = snapshot(self.lab)
        self.invoke()
        self.invoke("--scope", bad, reason="PATH_REDIRECT")
        self.invoke("--scope", "", reason="EMPTY_PATH")
        self.assertEqual(snapshot(self.lab), before)

    def test_fallback_filenames_are_local_to_each_chain(self):
        entries = f"040000 tree {self.nested}\tcode\n"
        for name, selected in (("A", "FIRST.md"), ("B", "SECOND.md")):
            d = self.root / name
            config = d / ".codex"
            config.mkdir(parents=True)
            (config / "config.toml").write_text(f'project_doc_fallback_filenames = ["{selected}"]')
            for file in ("FIRST.md", "SECOND.md"):
                (d / file).write_text("local instruction " + name + file)
            oid = self.tree(d, f"040000 tree {self.tree(config)}\t.codex\n")
            entries += f"040000 tree {oid}\t{name}\n"
        self.tree_id = self.tree(self.root, entries)
        (self.g / "refs/heads/main").write_text(self.node(self.head) + "\n")
        args = ("--scope", "A", "--scope", "B")
        scopes = self.invoke(*args)["instructions"]
        self.assertEqual({str(Path(i["path"]).relative_to(self.root)) for i in scopes},
                         {"AGENTS.md", "A/FIRST.md", "B/SECOND.md"})
        (self.root / "B/FIRST.md").write_text("DO_NOT_ECHO")
        self.invoke(*args)
        (self.root / "B/SECOND.md").write_text("DO_NOT_ECHO")
        self.invoke(*args, reason="UNVERIFIED_SOURCE")

    def test_automatic_config_inside_another_repository(self):
        d = self.root / ".codex"
        d.mkdir()
        (d / "config.toml").write_text('instructions = "DO_NOT_ECHO"')
        entries = f"040000 tree {self.nested}\tcode\n040000 tree {self.tree(d)}\t.codex\n"
        self.tree_id = self.tree(self.root, entries)
        (self.g / "refs/heads/main").write_text(self.node(self.head) + "\n")
        self.invoke()
        (d / ".git").mkdir()
        self.invoke(reason="OTHER_REPOSITORY")
        self.invoke("--config", d / "config.toml", reason="OTHER_REPOSITORY")

    def test_primary_overrides_are_not_inherited_by_a_sibling(self):
        tree = self.linked()
        override = self.root / "AGENTS.override.md"
        override.write_text("DO_NOT_ECHO")
        config = self.root / ".codex/config.toml"
        config.parent.mkdir()
        config.write_text('instructions = "DO_NOT_ECHO"')
        d = self.invoke("--worktree", tree, cwd=tree)
        self.assertNotIn(str(config), [s["config"] for s in d["settings"]])
        self.assertNotIn(str(override), [s["path"] for s in d["instructions"]])
        self.invoke("--worktree", tree, "--instruction", override, cwd=tree, reason="UNVERIFIED_SOURCE")
        self.invoke(reason="UNVERIFIED_SOURCE")

    def test_task_prefix_and_unambiguous_identifier(self):
        self.invoke(task="HT-СВЕРКА-001")
        for bad in ("HT-", "HT- ", "HT-1\nHT-2"):
            self.invoke(task=bad, reason="WRONG_TASK")

    def test_linked_root_contract_cannot_be_swapped(self):
        tree = self.linked()
        (tree / "AGENTS.md").write_text(self.policy.replace("HT-", "WRONG-"))
        self.invoke("--worktree", tree, cwd=tree, reason="REVIEW_CONTRACT")
        (tree / "AGENTS.md").write_text(self.policy + "\nA change\n")
        self.invoke("--worktree", tree, cwd=tree, reason="UNVERIFIED_SOURCE")

    def test_branch_worktree_repeated_without_touching_primary(self):
        tree = self.lab / "branch"
        self.git("worktree", "add", "--quiet", "-b", "fixture", str(tree), self.base)
        (tree / "app.txt").write_text("a change in the fixture")
        before = snapshot(self.lab)
        first = self.invoke("--worktree", tree, "--expected-branch", "fixture", cwd=tree)
        self.assertEqual(first, self.invoke("--worktree", tree, "--expected-branch", "fixture", cwd=tree))
        self.assertEqual(first["primary_head"], self.head)
        self.assertEqual(first["head"], self.base)
        self.assertEqual(snapshot(self.lab), before)

    def test_optimized_interpreter_does_not_disable_checks(self):
        r = subprocess.run([sys.executable, "-IBO", "-c", HARNESS, CHECKER, self.root,
                            "--task", TASK, "--expected-head", self.base],
                           capture_output=True, cwd=self.root, env=self.env, timeout=20)
        self.assertEqual(r.returncode, 1)
        self.assertEqual(json.loads(r.stdout)["reason"], "HEAD_MISMATCH")

    def test_broken_source_has_no_success_record(self):
        broken = self.lab / "broken.py"
        broken.write_bytes(CHECKER.read_bytes() + b"\ndef interrupted(\n")
        p = subprocess.run([sys.executable, "-IB", broken], capture_output=True, cwd=self.root, env=self.env)
        self.assertNotEqual(p.returncode, 0)
        self.assertIn(b"SyntaxError", p.stderr)
        self.assertFalse(p.stdout)


if __name__ == "__main__":
    unittest.main(verbosity=2)
