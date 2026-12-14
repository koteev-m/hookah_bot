"""Contracts for the shared Compose runner package installation."""

import importlib.util
import os
from pathlib import Path
import subprocess
import unittest
from unittest.mock import patch


spec = importlib.util.spec_from_file_location(
    "install_compose_ci_postgres", Path(__file__).with_name("install-compose-ci-postgres.py")
)
installer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(installer)

ARCH = "amd64"
TARGET = "18.7-1.pgdg26.04+5"
NEWER = "19.0-2.pgdg26.04+1"
PGDG = "https://apt.postgresql.org/pub/repos/apt"
HOSTED = {"GITHUB_ACTIONS": "true", "RUNNER_ENVIRONMENT": "github-hosted", "RUNNER_OS": "Linux"}


class InstallerTests(unittest.TestCase):
    def test_prepared_runner_still_uses_private_ubuntu_indexes(self):
        with patch.object(installer, "configure_apt") as configure, patch.object(
            installer, "apt_candidate", return_value="available"
        ), patch.object(installer, "ubuntu_universe_indexes", return_value={"index"}), patch.object(
            installer, "ubuntu_universe_candidate", return_value=True
        ) as available:
            installer.prepare_ubuntu_packages("resolute", ARCH, ("caddy",))
        configure.assert_called_once_with("resolute", ARCH)
        available.assert_called_once_with("caddy", {"index"})

    def test_missing_ubuntu_candidates_cannot_fall_back_to_runner_sources(self):
        with patch.object(installer, "configure_apt") as configure, patch.object(
            installer, "apt_candidate", return_value="available"
        ), patch.object(installer, "ubuntu_universe_indexes", return_value=set()), self.assertRaisesRegex(
            ValueError, "resolute amd64: age, caddy"
        ):
            installer.prepare_ubuntu_packages("resolute", ARCH, ("age", "caddy"))
        configure.assert_called_once_with("resolute", ARCH)

    def test_missing_caddy_after_refresh_fails_before_install(self):
        with patch.object(installer, "configure_apt"), patch.object(
            installer, "apt_candidate", return_value="available"
        ), patch.object(installer, "ubuntu_universe_indexes", return_value={"index"}), patch.object(
            installer, "ubuntu_universe_candidate", side_effect=lambda package, *_: package != "caddy"
        ), self.assertRaisesRegex(ValueError, "resolute amd64: caddy"):
            installer.prepare_ubuntu_packages("resolute", ARCH, ("age", "caddy"))

    def test_apt_policy_without_candidate_does_not_satisfy_preflight(self):
        for policy in ("", "caddy:\n  Installed: (none)\n  Candidate: (none)\n"):
            with self.subTest(policy=policy), patch.object(installer, "run", return_value=policy):
                self.assertIsNone(installer.apt_candidate("caddy"))
        with patch.object(installer, "run", return_value="caddy:\n  Candidate: 2.6.2-14\n"):
            self.assertEqual(installer.apt_candidate("caddy"), "2.6.2-14")

    def test_universe_indexes_use_trusted_release_metadata_and_keep_mirror_lists(self):
        mirror = "mirror+file:/etc/apt/apt-mirrors.txt resolute/universe amd64v3 Packages"
        security = "https://archive.ubuntu.com/ubuntu resolute-security/universe amd64 Packages"
        arm = "https://ports.ubuntu.com/ubuntu-ports resolute-updates/universe arm64 Packages"
        targets = (
            f"resolute|amd64v3|{mirror}\n"
            f"resolute-security|amd64|{security}\n"
            f"resolute-updates|arm64|{arm}\n"
            "noble|amd64|other release\n"
        )
        with patch.object(installer, "run", return_value=targets) as run:
            self.assertEqual(installer.ubuntu_universe_indexes("resolute", ARCH), {mirror, security})
            run.assert_called_once_with(
                "apt-get", *installer.APT_FLAGS, "indextargets", "--format", "$(RELEASE)|$(ARCHITECTURE)|$(DESCRIPTION)",
                "Identifier: Packages", "Origin: Ubuntu", "Trusted: yes", "Codename: resolute", "Component: universe",
                capture=True,
            )
            self.assertEqual(installer.ubuntu_universe_indexes("resolute", "arm64"), {arm})

    def test_universe_candidate_must_match_apt_candidate_and_trusted_index(self):
        mirror = "mirror+file:/etc/apt/apt-mirrors.txt resolute/universe amd64v3 Packages"
        for version, source, expected in (
            ("1.2", mirror, True),
            ("1.1", mirror, False),
            ("1.2", "https://other.example resolute/universe amd64 Packages", False),
        ):
            with self.subTest(version=version, source=source), patch.object(
                installer, "apt_candidate", return_value="1.2"
            ), patch.object(installer, "run", return_value=f"age | {version} | {source}\n"):
                self.assertEqual(installer.ubuntu_universe_candidate("age", {mirror}), expected)

    def test_only_native_signed_ubuntu_then_ubuntu_and_pgdg_are_visible(self):
        for arch, host in (("amd64", "archive.ubuntu.com/ubuntu"), ("arm64", "ports.ubuntu.com/ubuntu-ports")):
            with self.subTest(arch=arch), patch.object(installer.Path, "is_file", return_value=True):
                ubuntu = (
                    f"Types: deb\nURIs: https://{host}/\n"
                    "Suites: resolute resolute-updates resolute-security\n"
                    f"Components: main universe\nArchitectures: {arch}\n"
                    "Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg\n"
                )
                pgdg = (
                    f"Types: deb\nURIs: {PGDG}\nSuites: resolute-pgdg\n"
                    f"Components: main 18\nArchitectures: {arch}\n"
                    "Signed-By: /usr/share/postgresql-common/pgdg/apt.postgresql.org.gpg\n"
                )
                files = {}
                refreshed = []

                def run(*args):
                    if args == installer.APT_UPDATE:
                        refreshed.append(files[installer.APT_SOURCES])
                    elif args[:4] == ("sudo", "-n", "install", "-d"):
                        self.assertEqual(args[4:], ("-m", "0755", "/run/hookah-compose-ci/lists"))
                    else:
                        self.assertEqual(args[:5], ("sudo", "-n", "install", "-m", "0644"))
                        files[args[6]] = Path(args[5]).read_text()

                with patch.object(installer, "run", side_effect=run):
                    installer.configure_apt("resolute", arch)
                    installer.configure_apt("resolute", arch, with_pgdg=True)
                self.assertEqual(refreshed, [ubuntu, ubuntu + "\n" + pgdg])
                self.assertEqual(set(files), {installer.APT_CONFIG, installer.APT_SOURCES})
                self.assertEqual(files[installer.APT_CONFIG].splitlines(), [
                    'Dir::Etc::sourcelist "/run/hookah-compose-ci/compose.sources";',
                    'Dir::Etc::sourceparts "-";',
                    'Dir::State::lists "/run/hookah-compose-ci/lists";',
                    'Dir::Cache::pkgcache "";',
                    'Dir::Cache::srcpkgcache "";',
                ])

    def test_missing_keyring_aborts_before_refresh(self):
        for pgdg in (False, True):
            with self.subTest(pgdg=pgdg), patch.object(
                installer.Path, "is_file", side_effect=[True, False] if pgdg else [False]
            ), patch.object(installer, "run") as run, self.assertRaisesRegex(ValueError, "signing keyring"):
                installer.configure_apt("resolute", ARCH, with_pgdg=pgdg)
            run.assert_not_called()

    def test_scoped_apt_through_install_and_strict_failure_of_either_update(self):
        index = f"https://archive.ubuntu.com/ubuntu resolute/universe {ARCH} Packages"
        for fail_at in (1, 2, None):
            updates = []
            installs = []

            def execute(args, *, check, **kwargs):
                self.assertTrue(check)
                output = ""
                if args == ("dpkg", "--print-architecture"):
                    output = ARCH
                elif args == ("curl", "--disable", "--version"):
                    output = "curl 8.18.0"
                elif args[0] == "dpkg-query":
                    output = f"libpq5\t{ARCH}\tinstalled\t{TARGET}\n"
                elif args[:4] != ("sudo", "-n", "install", "-d"):
                    tool = "apt-cache" if args[0] == "apt-cache" else "apt-get"
                    self.assertIn(tool, args)
                    options = args[args.index(tool) + 1:]
                    self.assertEqual(options[:2], ("-c", "/run/hookah-compose-ci/apt.conf"))
                    if options[-1] == "update":
                        self.assertEqual(options[2:], ("-o", "APT::Update::Error-Mode=any", "update"))
                        updates.append(args)
                        if len(updates) == fail_at:
                            raise subprocess.CalledProcessError(100, args, stderr="403 Forbidden")
                    elif "install" in options:
                        self.assertIn("--no-remove", options)
                        installs.append(args)
                    elif options[2] == "policy":
                        output = "  Candidate: 1.0\n"
                    elif options[2] == "indextargets":
                        output = f"resolute|{ARCH}|{index}\n"
                    elif options[2:] == ("madison", "libpq5"):
                        output = f"libpq5 | {TARGET} | {PGDG} resolute-pgdg/18 {ARCH} Packages\n"
                    else:
                        self.assertEqual(options[2:], ("madison", "caddy"))
                        output = f"caddy | 1.0 | {index}\n"
                return subprocess.CompletedProcess(args, 0, stdout=output)

            with self.subTest(fail_at=fail_at), patch.dict(os.environ, HOSTED), patch.object(
                installer.sys, "platform", "linux"
            ), patch.object(installer.Path, "read_text", return_value="ID=ubuntu\nVERSION_CODENAME=resolute\n"), patch.object(
                installer.Path, "is_file", return_value=True
            ), patch.object(installer, "install_apt_file"), patch.object(subprocess, "run", side_effect=execute):
                if fail_at:
                    with self.assertRaises(subprocess.CalledProcessError) as error:
                        installer.install_tools(with_age=False)
                    self.assertEqual(error.exception.returncode, 100)
                    self.assertEqual(len(installs), 2 * (fail_at - 1))
                else:
                    installer.install_tools(with_age=False)
                    self.assertEqual(len(installs), 4)
                    for simulate, apply in (installs[:2], installs[2:]):
                        self.assertIn("-s", simulate)
                        self.assertIn("APT::Get::Assume-Yes=false", simulate)
                        self.assertIn("-y", apply)
                        self.assertNotIn("--allow-downgrades", apply)
                        self.assertEqual(simulate[simulate.index("install"):], apply[apply.index("install"):])
                    self.assertEqual(installs[1][-3:], ("postgresql-common", "ca-certificates", "curl"))
                    self.assertNotIn("age", installs[-1])
                self.assertEqual(len(updates), fail_at or 2)

    def test_compose_jobs_download_caddy_with_the_same_private_indexes(self):
        workflow = Path(__file__).resolve().parents[1] / ".github/workflows/ci.yml"
        downloads = [line.strip() for line in workflow.read_text().splitlines() if "download caddy" in line]
        self.assertEqual(downloads, [f"apt-get -c {installer.APT_CONFIG} download caddy"] * 3)

    def test_runner_guard_precedes_any_apt_command(self):
        with patch.dict(os.environ, {"RUNNER_ENVIRONMENT": "self-hosted"}), patch.object(installer, "run") as run:
            with self.assertRaisesRegex(ValueError, "isolated GitHub-hosted Linux runner"):
                installer.install_tools(with_age=True)
            run.assert_not_called()

    def test_only_an_ubuntu_codename_can_be_used_for_apt(self):
        self.assertEqual(installer.ubuntu_codename('ID=ubuntu\nVERSION_CODENAME="resolute"\n'), "resolute")
        for os_release in ("ID=debian\nVERSION_CODENAME=trixie", "ID=ubuntu\nVERSION_CODENAME=resolute/../noble"):
            with self.subTest(os_release=os_release), self.assertRaises(ValueError):
                installer.ubuntu_codename(os_release)

    def test_selects_libpq18_from_the_native_versioned_pgdg_component(self):
        listing = f"""+libpq5 | {NEWER} | {PGDG} resolute-pgdg/main {ARCH} Packages
libpq5 | 18.9-1 | https://example.com/apt resolute-pgdg/18 {ARCH} Packages
libpq5 | 18.8-1 | {PGDG} resolute-pgdg/18 arm64 Packages
libpq5 | 18.7-1.pgdg26.04+2 | {PGDG} resolute-pgdg/18 {ARCH} Packages
libpq5 | {TARGET} | {PGDG} resolute-pgdg/18 {ARCH} Packages
"""
        with patch.object(installer, "run", return_value=listing), patch.object(
            installer, "newer", side_effect=lambda left, right: left > right
        ):
            self.assertEqual(installer.libpq18_version("resolute", ARCH), TARGET)
            with patch.object(installer, "run", return_value=listing.splitlines()[0]), self.assertRaisesRegex(
                ValueError, "no libpq 18 package"
            ):
                installer.libpq18_version("resolute", ARCH)

    def test_only_exact_native_libpq_downgrades_are_allowed(self):
        targets = {"libpq5": TARGET, "libpq-dev": TARGET}
        lines = [f"Inst {package}:{ARCH} [{NEWER}] ({TARGET} PGDG [{ARCH}])" for package in targets]
        with patch.object(installer, "newer", return_value=True):
            self.assertEqual(installer.checked_downgrades("\n".join(lines), ARCH, targets), lines)
            for rejected in (lines[0].replace("libpq5", "postgresql-17"),
                             lines[0].replace(TARGET, "18.6-1"), lines[0].replace(ARCH, "arm64")):
                with self.subTest(line=rejected), self.assertRaisesRegex(ValueError, "downgrades an unrelated"):
                    installer.checked_downgrades("\n".join([*lines, rejected]), ARCH, targets)
            with self.assertRaisesRegex(ValueError, "removes a package"):
                installer.checked_downgrades("Remv libpq-dev", ARCH, targets)

    def test_runner_reuses_installed_packages_even_when_curl_candidate_is_older(self):
        listing = (
            "ca-certificates\tall\tinstalled\t20260101\n"
            f"curl\t{ARCH}\tinstalled\t8.18.0-1ubuntu2.8\n"
            f"openssh-server\t{ARCH}\tinstalled\t10.2\n"
            f"libpq5\t{ARCH}\tinstalled\t{TARGET}\n"
            "libpq-dev\tarm64\tinstalled\t19.0\n"
            f"postgresql-17\t{ARCH}\tinstalled\t17.12\n"
            f"postgresql-client-17\t{ARCH}\tinstalled\t17.12\n"
            f"postgresql-client-18\t{ARCH}\tinstalled\t18.7\n"
        )
        for common_status, age_status, expected in (
            ("installed", "installed", []),
            ("unpacked", "installed", [("postgresql-common",)] * 2),
            ("installed", "unpacked", [("age", f"libpq5={TARGET}")] * 2),
        ):
            installs = []

            def run(*args, capture=False):
                if args[0] == "dpkg":
                    return ARCH
                if args[0] == "dpkg-query":
                    common = f"postgresql-common\tall\t{common_status}\t297.pgdg26.04+1\n"
                    return listing + common + f"age\t{ARCH}\t{age_status}\t1.2\n"
                if args == ("curl", "--disable", "--version"):
                    return "curl 8.18.0"
                self.assertIn("install", args)
                installs.append(args)
                return ""

            with self.subTest(common=common_status, age=age_status), patch.dict(os.environ, HOSTED), patch.object(
                installer.sys, "platform", "linux"
            ), patch.object(
                installer.Path, "read_text", return_value="ID=ubuntu\nVERSION_CODENAME=resolute\n"
            ), patch.object(
                installer, "apt_candidate", side_effect=lambda p: "8.18.0-1ubuntu2" if p == "curl" else "available"
            ), patch.object(installer, "configure_apt"), patch.object(
                installer, "missing_universe_packages", return_value=[]
            ), patch.object(installer, "libpq18_version", return_value=TARGET), patch.object(
                installer, "run", side_effect=run
            ) as invoked:
                installer.install_tools(with_age=True)
            invoked.assert_any_call("curl", "--disable", "--version", capture=True)
            self.assertEqual([args[args.index("install") + 1:] for args in installs], expected)

    def test_bootstrap_and_final_plans_reject_removals_and_unrelated_downgrades_before_install(self):
        libpq_line = f"Inst libpq5 [{NEWER}] ({TARGET} PGDG [{ARCH}])"
        curl_line = f"Inst curl [8.18.0-1ubuntu2.8] (8.18.0-1ubuntu2 Ubuntu [{ARCH}])"
        for targets in ({}, {"libpq5": TARGET}):
            for bad in (curl_line, "Remv curl", "Purg curl", "Inst malformed"):
                plan = f"{libpq_line}\n{bad}" if targets else bad
                with self.subTest(targets=targets, bad=bad), patch.object(
                    installer, "run", return_value=plan
                ) as run, patch.object(installer, "newer", return_value=True), self.assertRaises(ValueError):
                    installer.install_checked(ARCH, ["postgresql-common"], libpq=targets)
                run.assert_called_once()
                self.assertIn("-s", run.call_args.args)
                self.assertNotIn("--allow-downgrades", run.call_args.args)
        with patch.object(installer, "run", return_value=libpq_line) as run, patch.object(
            installer, "newer", return_value=True
        ), self.assertRaisesRegex(ValueError, "downgrades an unrelated"):
            installer.install_checked(ARCH, ["postgresql-common"])
        run.assert_called_once()

    def test_install_flag_depends_on_the_checked_plan(self):
        bootstrap = dict.fromkeys(installer.BOOTSTRAP_PACKAGES, "installed-version")
        for installed_version in (TARGET, NEWER):
            is_downgrade = installed_version == NEWER
            initial = {"libpq5": installed_version, "libpq-dev": installed_version}
            expected = {"libpq5": TARGET, "libpq-dev": TARGET}
            plan = "\n".join(f"Inst {p} [{NEWER}] ({TARGET} PGDG [{ARCH}])" for p in expected) if is_downgrade else ""
            with self.subTest(installed=installed_version), patch.dict(os.environ, HOSTED), patch.object(
                installer.sys, "platform", "linux"
            ), patch.object(installer.Path, "read_text", return_value="ID=ubuntu\nVERSION_CODENAME=resolute\n"), patch.object(
                installer, "libpq18_version", return_value=TARGET
            ), patch.object(installer, "installed_packages", side_effect=[bootstrap, initial, expected]), patch.object(
                installer, "newer", return_value=is_downgrade
            ), patch.object(installer, "prepare_ubuntu_packages"), patch.object(installer, "configure_apt"), patch.object(
                installer, "missing_universe_packages", return_value=[]
            ), patch.object(
                installer, "apt_candidate", return_value="available"
            ), patch.object(installer, "run", side_effect=[ARCH, None, plan, None]) as run:
                installer.install_tools(with_age=True)
            simulate, install = (args.args for args in run.call_args_list[-2:])
            self.assertIn("-s", simulate)
            self.assertEqual(simulate[simulate.index("-o") + 1], "APT::Get::Assume-Yes=false")
            self.assertNotIn("--allow-downgrades", simulate)
            self.assertNotIn("APT::Get::Assume-Yes=false", install)
            self.assertIn("-y", install)
            self.assertIn("--no-remove", install)
            self.assertEqual("--allow-downgrades" in install, is_downgrade)
            self.assertEqual(simulate[simulate.index("install"):], install[install.index("install"):])
            for package in ("age", "postgresql-17", "postgresql-client-17", "postgresql-client-18",
                            f"libpq5={TARGET}", f"libpq-dev={TARGET}"):
                self.assertIn(package, install)


if __name__ == "__main__":
    unittest.main()
