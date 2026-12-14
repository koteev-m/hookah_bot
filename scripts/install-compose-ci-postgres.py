#!/usr/bin/env python3
"""Install the PostgreSQL tools shared by the hosted Compose jobs."""

import argparse
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile


LIBPQ_PACKAGES = ("libpq5", "libpq-dev")
APT_DIR = "/run/hookah-compose-ci"
APT_CONFIG = f"{APT_DIR}/apt.conf"
APT_SOURCES = f"{APT_DIR}/compose.sources"
APT_FLAGS = ("-c", APT_CONFIG)
APT_GET = ("sudo", "-n", "env", "LC_ALL=C", "DEBIAN_FRONTEND=noninteractive", "apt-get", *APT_FLAGS)
APT_INSTALL = (*APT_GET, "--no-install-recommends", "--no-remove")
APT_UPDATE = (*APT_GET, "-o", "APT::Update::Error-Mode=any", "update")
INSTALL_LINE = re.compile(r"^Inst (\S+)(?: \[([^\]]+)\])? \((\S+)")
UBUNTU_KEYRING = Path("/usr/share/keyrings/ubuntu-archive-keyring.gpg")
PGDG_KEYRING = Path("/usr/share/postgresql-common/pgdg/apt.postgresql.org.gpg")
PGDG_ARCHIVE = "https://apt.postgresql.org/pub/repos/apt"
UBUNTU_ARCHIVE = {
    "amd64": "archive.ubuntu.com/ubuntu",
    "arm64": "ports.ubuntu.com/ubuntu-ports",
}
BOOTSTRAP_PACKAGES = ("postgresql-common", "ca-certificates", "curl")
PG_TOOLS = ("postgresql-17", "postgresql-client-17", "postgresql-client-18")


def run(*args, capture=False):
    return subprocess.run(args, check=True, text=True, stdout=subprocess.PIPE if capture else None).stdout


def ubuntu_codename(os_release):
    if not re.search(r'(?m)^ID=(?:ubuntu|"ubuntu")$', os_release):
        raise ValueError("Compose CI package preparation requires Ubuntu")
    match = re.search(r'(?m)^VERSION_CODENAME=(?:([a-z]+)|"([a-z]+)")$', os_release)
    if match is None:
        raise ValueError("Ubuntu VERSION_CODENAME is missing or invalid")
    return match.group(1) or match.group(2)


def apt_candidate(package):
    policy = run("apt-cache", *APT_FLAGS, "policy", package, capture=True)
    match = re.search(r"(?m)^ +Candidate: (\S+)$", policy)
    return match.group(1) if match and match.group(1) != "(none)" else None


def ubuntu_universe_indexes(codename, arch):
    suites = {codename, f"{codename}-updates", f"{codename}-security", f"{codename}-backports"}
    arches = {arch, "amd64v3"} if arch == "amd64" else {arch}
    # Use APT's index descriptions so mirror lists work like direct archive URLs.
    targets = run(
        "apt-get", *APT_FLAGS, "indextargets", "--format", "$(RELEASE)|$(ARCHITECTURE)|$(DESCRIPTION)",
        "Identifier: Packages", "Origin: Ubuntu", "Trusted: yes", f"Codename: {codename}", "Component: universe",
        capture=True,
    )
    return {
        description for suite, index_arch, description in (line.split("|", 2) for line in targets.splitlines())
        if suite in suites and index_arch in arches
    }


def ubuntu_universe_candidate(package, indexes):
    candidate = apt_candidate(package)
    if candidate is None or not indexes:
        return False
    return any(
        version == candidate and source in indexes
        for _, version, source in (
            (part.strip() for part in line.split("|", 2))
            for line in run("apt-cache", *APT_FLAGS, "madison", package, capture=True).splitlines()
        )
    )


def install_apt_file(destination, content):
    with tempfile.TemporaryDirectory(prefix="hookah-compose-apt-") as tmp:
        path = Path(tmp) / Path(destination).name
        path.write_text(content, encoding="utf-8")
        run("sudo", "-n", "install", "-m", "0644", str(path), destination)


def configure_apt(codename, arch, *, with_pgdg=False):
    if not UBUNTU_KEYRING.is_file():
        raise ValueError(f"missing Ubuntu archive signing keyring: {UBUNTU_KEYRING}")
    source = (
        f"Types: deb\nURIs: https://{UBUNTU_ARCHIVE[arch]}/\n"
        f"Suites: {codename} {codename}-updates {codename}-security\n"
        f"Components: main universe\nArchitectures: {arch}\nSigned-By: {UBUNTU_KEYRING}\n"
    )
    if with_pgdg:
        # Use the key shipped by the Ubuntu bootstrap. The PGDG setup script runs a global update.
        if not PGDG_KEYRING.is_file():
            raise ValueError(f"missing PGDG signing keyring: {PGDG_KEYRING}")
        source += (
            f"\nTypes: deb\nURIs: {PGDG_ARCHIVE}\nSuites: {codename}-pgdg\n"
            f"Components: main 18\nArchitectures: {arch}\nSigned-By: {PGDG_KEYRING}\n"
        )
    else:
        # Keep runner sources, cached third-party candidates and the system lists out of both phases.
        run("sudo", "-n", "install", "-d", "-m", "0755", f"{APT_DIR}/lists")
        install_apt_file(APT_CONFIG, (
            f'Dir::Etc::sourcelist "{APT_SOURCES}";\n'
            'Dir::Etc::sourceparts "-";\n'
            f'Dir::State::lists "{APT_DIR}/lists";\n'
            'Dir::Cache::pkgcache "";\n'
            'Dir::Cache::srcpkgcache "";\n'
        ))
    install_apt_file(APT_SOURCES, source)
    run(*APT_UPDATE)


def missing_universe_packages(codename, arch, packages):
    indexes = ubuntu_universe_indexes(codename, arch)
    return [package for package in packages if not ubuntu_universe_candidate(package, indexes)]


def prepare_ubuntu_packages(codename, arch, universe):
    configure_apt(codename, arch)
    unavailable = [package for package in (*BOOTSTRAP_PACKAGES, "openssh-server") if not apt_candidate(package)]
    unavailable.extend(missing_universe_packages(codename, arch, universe))
    if unavailable:
        raise ValueError(f"missing usable APT candidates on Ubuntu {codename} {arch}: {', '.join(unavailable)}")


def newer(left, right):
    returncode = subprocess.run(("dpkg", "--compare-versions", left, "gt", right), check=False).returncode
    if returncode not in (0, 1):
        raise ValueError(f"cannot compare Debian package versions {left!r} and {right!r}")
    return returncode == 0


def libpq18_version(codename, arch):
    source = f"{PGDG_ARCHIVE} {codename}-pgdg/18 {arch} Packages"
    version = None
    for line in run("apt-cache", *APT_FLAGS, "madison", "libpq5", capture=True).splitlines():
        _, candidate, index = (part.strip() for part in line.split("|", 2))
        if (index == source and re.fullmatch(r"18\.[0-9]+-\S+", candidate)
                and (version is None or newer(candidate, version))):
            version = candidate
    if version is None:
        raise ValueError(f"no libpq 18 package in the signed PGDG component: {source}")
    return version


def installed_packages(arch):
    listing = run("dpkg-query", "-W", "-f=${Package}\t${Architecture}\t${db:Status-Status}\t${Version}\n",
                  capture=True)
    return {package: version for package, package_arch, status, version in
            (line.split("\t") for line in listing.splitlines())
            if status == "installed" and (package_arch == arch or
                                         (package_arch == "all" and package in BOOTSTRAP_PACKAGES))}


def checked_downgrades(plan, arch, requested):
    downgrades = []
    for line in plan.splitlines():
        if line.startswith(("Remv ", "Purg ")):
            raise ValueError(f"APT plan removes a package: {line}")
        if not line.startswith("Inst "):
            continue
        match = INSTALL_LINE.match(line)
        if match is None:
            raise ValueError(f"unexpected APT plan line: {line}")
        package, old, target = match.groups()
        if old is None or not newer(old, target):
            continue
        name = package.removesuffix(f":{arch}")
        if name not in LIBPQ_PACKAGES or requested.get(name) != target:
            raise ValueError(f"APT plan downgrades an unrelated package or version: {line}")
        downgrades.append(line)
    return downgrades


def install_checked(arch, packages, *, libpq=None):
    requested = libpq or {}
    targets = [*packages, *(f"{package}={version}" for package, version in requested.items())]
    if not targets:
        return
    # Hosted images set Assume-Yes globally, which rejects even a simulated downgrade.
    plan = run(*APT_INSTALL, "-s", "-o", "APT::Get::Assume-Yes=false", "install", *targets, capture=True)
    downgrades = checked_downgrades(plan, arch, requested)
    if downgrades:
        print("Approved exact libpq downgrade plan:\n" + "\n".join(downgrades), flush=True)
    options = ["--allow-downgrades"] if downgrades else []
    run(*APT_INSTALL, "-y", *options, "install", *targets)


def install_tools(with_age):
    if (os.environ.get("GITHUB_ACTIONS"), os.environ.get("RUNNER_ENVIRONMENT"), os.environ.get("RUNNER_OS")) != (
        "true", "github-hosted", "Linux"
    ) or not sys.platform.startswith("linux"):
        raise ValueError("requires an isolated GitHub-hosted Linux runner")
    os.environ["LC_ALL"] = "C"
    codename = ubuntu_codename(Path("/etc/os-release").read_text())
    arch = run("dpkg", "--print-architecture", capture=True).strip()
    if arch not in UBUNTU_ARCHIVE:
        raise ValueError(f"unsupported Ubuntu runner architecture: {arch}")
    universe = ("age", "caddy") if with_age else ("caddy",)
    prepare_ubuntu_packages(codename, arch, universe)
    # Explicitly requesting a preinstalled package can select an older Ubuntu candidate.
    installed = installed_packages(arch)
    install_checked(arch, [package for package in BOOTSTRAP_PACKAGES if package not in installed])
    run("curl", "--disable", "--version", capture=True)
    configure_apt(codename, arch, with_pgdg=True)
    missing = [package for package in PG_TOOLS if not apt_candidate(package)]
    missing.extend(missing_universe_packages(codename, arch, universe))
    if missing:
        raise ValueError(f"missing APT candidates after PGDG setup on Ubuntu {codename} {arch}: {', '.join(missing)}")
    version = libpq18_version(codename, arch)
    installed = installed_packages(arch)
    requested = {"libpq5": version}
    if "libpq-dev" in installed:
        # libpq-dev depends on exactly the same libpq5 version.
        requested["libpq-dev"] = version
    packages = [*PG_TOOLS, "openssh-server"]
    if with_age:
        packages.append("age")
    missing = [package for package in packages if package not in installed]
    current = {package: installed.get(package) for package in requested}
    print(f"Installed libpq packages: {current}; requested: {requested}", flush=True)
    if missing or current != requested:
        install_checked(arch, missing, libpq=requested)
    installed = installed_packages(arch)
    actual = {package: installed.get(package) for package in requested}
    if actual != requested:
        raise ValueError(f"unexpected installed libpq packages: {actual}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--with-age", action="store_true")
    try:
        install_tools(parser.parse_args().with_age)
    except (ValueError, subprocess.CalledProcessError) as error:
        sys.exit(str(error))
