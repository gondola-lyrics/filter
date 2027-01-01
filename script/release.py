"""
Prepares a local release commit and tag for one module.

Usage:
    python script/release.py <node|rule|model> <version> [--update-version] [--dry-run]
"""

import argparse
import json
import os
import re
import subprocess
import sys
from typing import NoReturn

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(SCRIPT_DIR)
CHANGE_LOG_GENERATOR = os.path.join(SCRIPT_DIR, "generate-change-log.py")
NODE_CHANGELOG = "node/CHANGELOG.md"
REPOSITORY = "https://github.com/gondola-lyrics/filter"
MODEL_RELEASES = f"{REPOSITORY}/releases/download/model"
PACKAGE = "node/package.json"
LOCK = "node/package-lock.json"
RULE = "rule/VERSION.txt"
MANIFEST = "model/manifest.json"
VERSION_FILES = {"node": (PACKAGE, LOCK), "rule": (RULE,), "model": (MANIFEST,)}

SEMVER = re.compile(
    r"(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)"
    r"(?:-([a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*))?"
    r"(?:\+[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*)?",
    re.ASCII,
)


def fail(message: str) -> NoReturn:
    raise SystemExit(f"release: {message}")


def command(*args: str) -> str:
    result = subprocess.run(
        args,
        cwd=ROOT,
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    if result.returncode:
        raise SystemExit(
            result.stderr.strip() or result.stdout.strip() or f"{args[0]} failed"
        )
    return result.stdout


def git(*args: str) -> str:
    return command("git", "--no-optional-locks", *args)


def read_file(path: str) -> str:
    full = os.path.join(ROOT, path)
    if os.path.islink(full) or not os.path.isfile(full):
        fail(f"{path} must be a regular file")
    with open(full, encoding="utf-8") as source:
        return source.read()


def version_key(version: str) -> tuple:
    match = SEMVER.fullmatch(version)
    if not match:
        fail(f"invalid semantic version {version!r}")
    core = tuple(int(part) for part in match.groups()[:3])
    # Build metadata has no precedence, and a final release follows its prereleases.
    if not match[4]:
        return core, 1, ()
    parts = []
    for part in match[4].split("."):
        if part.isdigit():
            if len(part) > 1 and part.startswith("0"):
                fail(f"invalid numeric prerelease identifier in {version!r}")
            parts.append((0, int(part)))
        else:
            parts.append((1, part))
    return core, 0, tuple(parts)


def check_manifest(data: dict) -> None:
    models = data.get("models")
    hashes = data.get("sha256")
    if not isinstance(models, dict) or not isinstance(hashes, dict):
        fail(f"{MANIFEST} must contain models and sha256 objects")
    if models.keys() != hashes.keys() or "bin_fp_16" not in models:
        fail(f"{MANIFEST} needs matching model and SHA-256 keys including bin_fp_16")

    base = f"{MODEL_RELEASES}/v{data['version']}/"
    for name, url in models.items():
        if not isinstance(url, str) or not url.startswith(base):
            fail(f"{name} must reference the model/v{data['version']} release")
        asset = url[len(base) :]
        if not re.fullmatch(r"[\w.-]+", asset) or asset in (".", ".."):
            fail(f"invalid release asset name for {name}")
        digest = hashes[name]
        if not isinstance(digest, str) or not re.fullmatch(r"[0-9a-fA-F]{64}", digest):
            fail(f"invalid SHA-256 for {name}")


def read_metadata(path: str, text: str) -> dict:
    if path == RULE:
        data = {"version": text.strip()}
    else:
        try:
            data = json.loads(text)
        except json.JSONDecodeError as error:
            fail(f"invalid JSON in {path}: {error}")
    if not isinstance(data, dict) or not isinstance(data.get("version"), str):
        fail(f"{path} must declare a version")
    version_key(data["version"])
    if path == LOCK:
        try:
            root = data["packages"][""]
        except (KeyError, TypeError):
            fail(f"{path} is missing the root package")
        if not isinstance(root, dict) or not isinstance(root.get("version"), str):
            fail(f"{path} must declare the root package version")
        version_key(root["version"])
    if path == MANIFEST:
        check_manifest(data)
    return data


def set_version(path: str, data: dict, version: str) -> None:
    if path == LOCK:
        data["packages"][""]["version"] = version
    if path == MANIFEST:
        for name, url in data["models"].items():
            asset = url.rsplit("/", 1)[1]
            data["models"][name] = f"{MODEL_RELEASES}/v{version}/{asset}"
    data["version"] = version


def prepare_version(path: str, text: str, version: str, update: bool) -> str:
    data = read_metadata(path, text)
    versions = [data["version"]]
    if path == LOCK:
        versions.append(data["packages"][""]["version"])
    needs_update = any(value != version for value in versions)
    if needs_update and not update:
        fail(f"set all version fields in {path} to {version} or pass --update-version")

    set_version(path, data, version)
    original = git("show", f"HEAD:{path}")
    if text != original:
        before = read_metadata(path, original)
        if any(value not in (before["version"], version) for value in versions):
            fail(f"pending version edits in {path} conflict with {version}")
        set_version(path, before, version)
        # Digests belong to the release, but a change to the asset list is separate.
        if path == MANIFEST:
            before["sha256"] = data["sha256"]
        if data != before:
            fail(f"{path} contains unrelated edits, commit those separately")

    if not needs_update:
        return text
    if path == RULE:
        return f"{version}\n"
    return json.dumps(data, ensure_ascii=False, indent=2) + "\n"


def check_worktree(scope: str) -> tuple[set[str], dict[str, str]]:
    status = git("status", "--porcelain=v1", "-z", "--no-renames", "-uall")
    pending = set()
    for entry in status.split("\0"):
        if not entry:
            continue
        state, path = entry[:2], entry[3:]
        if path not in VERSION_FILES[scope]:
            fail(f"commit unrelated changes first ({path})")
        # A partially staged file would lose one of the two versions on git add.
        if state not in (" M", "M "):
            fail(f"resolve pending changes in {path} first")
        if git("diff", "--summary", "HEAD", "--", path):
            fail(f"{path} must remain a regular file without mode changes")
        pending.add(path)
    files = {path: read_file(path) for path in VERSION_FILES[scope]}
    if scope == "node" and os.path.lexists(os.path.join(ROOT, NODE_CHANGELOG)):
        files[NODE_CHANGELOG] = read_file(NODE_CHANGELOG)
    return pending, files


def tag_versions(scope: str) -> list[str]:
    if git("rev-parse", "--is-shallow-repository").strip() == "true":
        fail("fetch the complete history before checking release tags")
    prefix = f"{scope}/v"
    tags = git("tag", "--list", f"{prefix}*").splitlines()
    versions = [tag.removeprefix(prefix) for tag in tags]
    return [value for value in versions if SEMVER.fullmatch(value)]


def tag_ref(scope: str, version: str, until: str = "HEAD") -> str:
    tag = f"{scope}/v{version}"
    if not git("tag", "--list", "--merged", until, tag).strip():
        fail(f"cannot find tag {tag} in the history of {until}")
    return f"refs/tags/{tag}"


def check_tag(scope: str, version: str, versions: list[str]) -> str | None:
    if version in versions:
        fail(f"tag {scope}/v{version} already exists")
    if not versions:
        return None
    latest = max(versions, key=version_key)
    if version_key(version) <= version_key(latest):
        fail(f"{scope} version {version} must be newer than {latest}")
    return tag_ref(scope, latest)


def commit_release(
    scope: str,
    version: str,
    files: dict[str, str],
    updates: dict[str, str],
    paths: list[str],
) -> str:
    for path, content in updates.items():
        with open(os.path.join(ROOT, path), "w", encoding="utf-8", newline="\n") as f:
            f.write(content)

    git("add", "--", *paths)
    staged = git("diff", "--cached", "--name-only", "--no-renames", "-z")
    if set(filter(None, staged.split("\0"))) != set(paths):
        fail("unexpected staged files, inspect the index before committing")
    expected = files | updates
    for path in paths:
        if git("show", f":{path}") != expected[path]:
            fail(f"staged content changed in {path}, inspect the index")
    git("diff", "--cached", "--check")
    print(git("log", "-5", "--format=%s"), end="")
    print(git("commit", "-m", f"release({scope}): v{version}"), end="")
    return git("rev-parse", "HEAD").strip()


def release(scope: str, version: str, update: bool, dry_run: bool) -> None:
    version_key(version)
    if version == "0.0.0":
        fail("0.0.0 is reserved for an unreleased package")
    branch = git("branch", "--show-current").strip()
    if not branch:
        fail("check out a branch before preparing a release")
    head = git("rev-parse", "HEAD").strip()
    tag = f"{scope}/v{version}"
    pending, files = check_worktree(scope)
    updates = {}
    for path in VERSION_FILES[scope]:
        content = prepare_version(path, files[path], version, update)
        if content != files[path]:
            updates[path] = content

    section = ""
    if scope == "node":
        generator = (sys.executable, CHANGE_LOG_GENERATOR, scope, version)
        command(*generator, "--check-bump")
        section = command(*generator, "--dry-run")
        existing = files.get(NODE_CHANGELOG, "")
        updates[NODE_CHANGELOG] = section + ("\n" + existing if existing else "")
    else:
        check_tag(scope, version, tag_versions(scope))

    paths = sorted(pending | updates.keys())
    if scope == "model":
        print("release: using manifest digests, verify them against the release assets")
    if dry_run:
        for path in updates:
            if path != NODE_CHANGELOG:
                print(f"release: would update {path} to {version}")
        print(section, end="")
        if paths:
            print(f"release: would commit {', '.join(paths)} and tag {tag}")
        else:
            print(f"release: would tag {tag} at {head[:7]}")
        return

    if (
        git("branch", "--show-current").strip() != branch
        or git("rev-parse", "HEAD").strip() != head
        or check_worktree(scope) != (pending, files)
    ):
        fail("the branch or release files changed during checks, try again")
    commit = commit_release(scope, version, files, updates, paths) if paths else head
    try:
        git("tag", tag, commit)
    except SystemExit as error:
        fail(f"commit {commit} exists but tag {tag} was not created\n{error}")
    print(f"release: tagged {tag} at {commit[:7]} locally")


def main() -> None:
    sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(
        description="Prepare a local release tag and a changelog for Node releases."
    )
    parser.add_argument("scope", choices=VERSION_FILES)
    parser.add_argument("version", help="semantic version without the v prefix")
    parser.add_argument(
        "--update-version",
        action="store_true",
        help="update version fields and model URLs, preserving supplied SHA-256 values",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="preview changes without writing files, committing or tagging",
    )
    args = parser.parse_args()
    try:
        release(args.scope, args.version, args.update_version, args.dry_run)
    except (OSError, ValueError) as error:
        fail(str(error))


if __name__ == "__main__":
    main()
