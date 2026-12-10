"""Contracts for the shared Compose runner package installation."""

import importlib.util
import os
from pathlib import Path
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


class InstallerTests(unittest.TestCase):
    def test_prepared_runner_keeps_existing_ubuntu_sources(self):
        with patch.object(installer, "run") as run, patch.object(
            installer, "apt_candidate", return_value="available"
        ), patch.object(installer, "ubuntu_universe_indexes", return_value={"index"}), patch.object(
            installer, "ubuntu_universe_candidate", return_value=True
        ) as available, patch.object(
            installer, "add_ubuntu_archive"
        ) as add:
            installer.prepare_ubuntu_packages("resolute", ARCH, ("caddy",))
        run.assert_called_once_with(*installer.APT_UPDATE)
        available.assert_called_once_with("caddy", {"index"})
        add.assert_not_called()

    def test_missing_ubuntu_candidates_trigger_one_strict_refresh(self):
        with patch.object(installer, "run") as run, patch.object(
            installer, "apt_candidate", return_value="available"
        ), patch.object(installer, "ubuntu_universe_indexes", side_effect=[set(), {"index"}]), patch.object(
            installer, "ubuntu_universe_candidate", side_effect=lambda _, indexes: bool(indexes)
        ) as available, patch.object(installer, "add_ubuntu_archive") as add:
            installer.prepare_ubuntu_packages("resolute", ARCH, ("age", "caddy"))
        add.assert_called_once_with("resolute", ARCH)
        self.assertEqual([call.args for call in run.call_args_list], [installer.APT_UPDATE] * 2)
        self.assertEqual([call.args[0] for call in available.call_args_list], ["age", "caddy"] * 2)

    def test_missing_caddy_after_refresh_fails_before_install(self):
        with patch.object(installer, "run"), patch.object(
            installer, "apt_candidate", return_value="available"
        ), patch.object(installer, "ubuntu_universe_indexes", return_value={"index"}), patch.object(
            installer, "ubuntu_universe_candidate", side_effect=lambda package, *_: package != "caddy"
        ), patch.object(installer, "add_ubuntu_archive"), self.assertRaisesRegex(ValueError, "resolute amd64: caddy"):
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
                "apt-get", "indextargets", "--format", "$(RELEASE)|$(ARCHITECTURE)|$(DESCRIPTION)",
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

    def test_ubuntu_archive_uses_native_signed_deb822_source(self):
        for arch, host in (("amd64", "archive.ubuntu.com/ubuntu"), ("arm64", "ports.ubuntu.com/ubuntu-ports")):
            with self.subTest(arch=arch), patch.object(installer.Path, "is_file", return_value=True):
                def install(*args):
                    prefix = ("sudo", "-n", "install", "-m", "0644")
                    self.assertEqual(args[:5], prefix)
                    self.assertEqual(args[6], installer.UBUNTU_SOURCE)
                    self.assertEqual(Path(args[5]).read_text(),
                                     f"Types: deb\nURIs: https://{host}/\n"
                                     "Suites: resolute resolute-updates resolute-security\n"
                                     f"Components: main universe\nArchitectures: {arch}\n"
                                     "Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg\n")

                with patch.object(installer, "run", side_effect=install) as run:
                    installer.add_ubuntu_archive("resolute", arch)
                run.assert_called_once()
        with patch.object(installer.Path, "is_file", return_value=False), patch.object(installer, "run") as run:
            with self.assertRaisesRegex(ValueError, "signing keyring"):
                installer.add_ubuntu_archive("resolute", ARCH)
            run.assert_not_called()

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

    def test_install_flag_depends_on_the_checked_plan(self):
        env = {"GITHUB_ACTIONS": "true", "RUNNER_ENVIRONMENT": "github-hosted", "RUNNER_OS": "Linux"}
        for installed_version in (TARGET, NEWER):
            is_downgrade = installed_version == NEWER
            initial = {"libpq5": installed_version, "libpq-dev": installed_version}
            expected = {"libpq5": TARGET, "libpq-dev": TARGET}
            plan = "\n".join(f"Inst {p} [{NEWER}] ({TARGET} PGDG [{ARCH}])" for p in expected) if is_downgrade else ""
            with self.subTest(installed=installed_version), patch.dict(os.environ, env), patch.object(
                installer.sys, "platform", "linux"
            ), patch.object(installer.Path, "read_text", return_value="ID=ubuntu\nVERSION_CODENAME=resolute\n"), patch.object(
                installer, "libpq18_version", return_value=TARGET
            ), patch.object(installer, "installed_libpq", side_effect=[initial, expected]), patch.object(
                installer, "newer", return_value=is_downgrade
            ), patch.object(installer, "prepare_ubuntu_packages"), patch.object(
                installer, "missing_universe_packages", return_value=[]
            ), patch.object(
                installer, "apt_candidate", return_value="available"
            ), patch.object(installer, "run", side_effect=[ARCH, None, None, plan, None]) as run:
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
