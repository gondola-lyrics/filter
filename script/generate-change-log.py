"""
Builds or replaces the changelog section for a Node release.

Usage:
    python script/generate-change-log.py node <version> [--dry-run]
    python script/generate-change-log.py node <version> --extract
    python script/generate-change-log.py node <version> --check-bump
"""

import argparse
import os
import re
import sys
from datetime import date

sys.dont_write_bytecode = True

from release import (
    MANIFEST,
    NODE_CHANGELOG,
    REPOSITORY,
    ROOT,
    RULE,
    check_tag,
    fail,
    git,
    read_file,
    read_metadata,
    tag_ref,
    tag_versions,
    version_key,
)

HEADING = re.compile(r"^## v(\S+)", re.MULTILINE)
TITLES = {
    "feat": "Feature",
    "fix": "Fix",
    "perf": "Performance",
    "refactor": "Refactor",
    "revert": "Revert",
    "docs": "Document",
}


def section_span(text: str, version: str) -> tuple[int, int]:
    headings = list(HEADING.finditer(text))
    matches = [i for i, heading in enumerate(headings) if heading[1] == version]
    if not matches:
        # A missing historical release belongs before the next older section.
        current = version_key(version)
        for heading in headings:
            if version_key(heading[1]) < current:
                return heading.start(), heading.start()
        return len(text), len(text)
    if len(matches) != 1:
        fail(f"{NODE_CHANGELOG} has multiple sections for v{version}")
    index = matches[0]
    end = headings[index + 1].start() if index + 1 < len(headings) else len(text)
    return headings[index].start(), end


def release_range(
    version: str, existing: str, check_bump: bool
) -> tuple[str | None, str]:
    versions = tag_versions("node")
    recorded = HEADING.findall(existing)
    current = version_key(version)
    latest = max(recorded, key=version_key, default=None)
    if check_bump or (version not in versions and version not in recorded):
        if latest is not None:
            if current <= version_key(latest):
                fail(f"v{version} must be newer than v{latest} in {NODE_CHANGELOG}")
            if latest not in versions:
                fail(f"missing tag node/v{latest} for the latest changelog entry")
        return check_tag("node", version, versions), "HEAD"

    # A rebuild must stop at its own tag, even when newer releases exist.
    until = "HEAD"
    if version in versions:
        until = tag_ref("node", version)
    elif any(version_key(v) > current for v in versions + recorded):
        fail(f"cannot rebuild an older release without tag node/v{version}")

    earlier = [v for v in versions + recorded if version_key(v) < current]
    if not earlier:
        return None, until
    previous = max(earlier, key=version_key)
    return tag_ref("node", previous, until), until


def bundled_versions(until: str) -> list[str]:
    lines = []
    for scope, path in (("rule", RULE), ("model", MANIFEST)):
        version = read_metadata(path, git("show", f"{until}:{path}"))["version"]
        tag = f"{scope}/v{version}"
        ref = tag_ref(scope, version, until)
        sources = [path, "rule/*.json"] if scope == "rule" else [path]
        if git("diff", "--name-only", ref, until, "--", *sources):
            fail(f"bundled {scope} differs from {tag}, release its changes first")
        if scope == "rule":
            url = f"{REPOSITORY}/tree/{tag}/rule"
        else:
            url = f"{REPOSITORY}/releases/tag/{tag}"
        lines.append(f"> {scope.title()} Version: [{version}]({url})")
    return lines


def changes(previous: str | None, until: str) -> list[str]:
    revision = f"{previous}..{until}" if previous else until
    log = git(
        "log", "--no-show-signature", "-z", "--format=%H%n%h%n%s%n%b", revision, "--"
    )
    groups = {kind: [] for kind in TITLES}
    breaking = []
    for record in log.split("\0"):
        if not record:
            continue
        full, short, subject, body = record.split("\n", 3)
        match = re.fullmatch(r"([a-z]+)(?:\(([\w-]+)\))?: (.+)", subject)
        if not match:
            continue
        kind, target, message = match.groups()
        if target in ("rule", "model"):
            continue
        if kind in groups:
            groups[kind].append(f"- {message} ([{short}]({REPOSITORY}/commit/{full}))")
        for line in body.splitlines():
            if found := re.fullmatch(r"breaking:\s*(.+)", line.strip(), re.I):
                breaking.append(f"- {found[1]}")
    lines = []
    if breaking:
        lines.extend(["", "### Breaking", "", *breaking])
    for kind, title in TITLES.items():
        if groups[kind]:
            lines.extend(["", f"### {title}", "", *groups[kind]])
    if not breaking and not any(groups.values()):
        lines.extend(["", "No notable changes."])
    return lines


def build_section(
    version: str, previous: str | None, until: str, recorded: str
) -> str:
    if recorded:
        # Keep the original release date and resource links when regenerating notes.
        heading, *body = recorded.splitlines()
        versions = [
            line
            for line in body
            if line.startswith(("> Rule Version:", "> Model Version:"))
        ]
    else:
        day = date.today().isoformat()
        if until != "HEAD":
            day = git("log", "-1", "--format=%cs", until).strip()
        heading = f"## v{version} ({day})"
        versions = bundled_versions(until)
    lines = [heading]
    if versions:
        lines.extend(["", *versions])
    lines.extend(changes(previous, until))
    return "\n".join(lines) + "\n"


def main() -> None:
    sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description="Build a Node changelog section.")
    parser.add_argument("scope", choices=("node",))
    parser.add_argument("version", help="semantic version without the v prefix")
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--dry-run", action="store_true", help="preview the section")
    modes.add_argument("--extract", action="store_true", help="print the saved body")
    modes.add_argument("--check-bump", action="store_true", help="check release order")
    args = parser.parse_args()
    version = args.version
    version_key(version)
    if version == "0.0.0":
        fail("0.0.0 is reserved for an unreleased package")
    path = os.path.join(ROOT, NODE_CHANGELOG)
    exists = os.path.lexists(path)
    existing = read_file(NODE_CHANGELOG) if exists else ""
    start, end = section_span(existing, version)
    recorded = existing[start:end]
    if args.extract:
        if not recorded:
            fail(f"{NODE_CHANGELOG} has no section for v{version}")
        print(recorded.partition("\n")[2].strip())
        return

    previous, until = release_range(version, existing, args.check_bump)
    if args.check_bump:
        return
    section = build_section(version, previous, until, recorded)
    if args.dry_run:
        print(section, end="")
        return

    prefix = existing[:start]
    if prefix and not prefix.endswith("\n\n"):
        prefix = prefix.rstrip("\n") + "\n\n"
    suffix = existing[end:]
    updated = prefix + section + ("\n" if suffix else "") + suffix
    if updated == existing:
        print(f"{NODE_CHANGELOG} already matches v{version}")
        return
    if exists and read_file(NODE_CHANGELOG) != existing:
        fail(f"{NODE_CHANGELOG} changed during generation, try again")
    with open(path, "w" if exists else "x", encoding="utf-8", newline="\n") as file:
        file.write(updated)
    print(f"wrote {NODE_CHANGELOG} for v{version}")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError) as error:
        fail(str(error))
