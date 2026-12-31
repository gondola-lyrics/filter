"""
Installs a model from the release pinned in model/manifest.json.

Usage:
    python script/download-model.py bin_fp_16 node/dist/model_fp_16.bin
"""

import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
from collections.abc import Iterator
from contextlib import contextmanager
from tempfile import TemporaryDirectory

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MANIFEST = os.path.join(ROOT, "model", "manifest.json")
CACHE = os.path.join(ROOT, ".cache", "model")


def read_model(name: str) -> tuple[str, str, str]:
    with open(MANIFEST, encoding="utf-8") as source:
        manifest = json.load(source)
    if not isinstance(manifest, dict):
        raise ValueError("expected an object in model/manifest.json")

    version = manifest.get("version")
    models = manifest.get("models")
    hashes = manifest.get("sha256")
    if not isinstance(version, str) or not version.strip():
        raise ValueError("missing model version")
    if not isinstance(models, dict) or not isinstance(hashes, dict):
        raise ValueError("expected models and sha256 objects in model/manifest.json")
    if name not in models:
        raise ValueError(f"unknown model {name!r}, choose from {', '.join(models)}")

    url = models[name]
    digest = hashes.get(name)
    if not isinstance(url, str) or not url.startswith("https://"):
        raise ValueError(f"expected an HTTPS URL for {name}")
    if not isinstance(digest, str) or not re.fullmatch(r"[0-9a-fA-F]{64}", digest):
        raise ValueError(f"invalid SHA-256 for {name}")
    return version, url, digest.lower()


def sha256(path: str) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as source:
        while chunk := source.read(1024 * 1024):
            digest.update(chunk)
    return digest.hexdigest()


@contextmanager
def atomic_output(path: str) -> Iterator[str]:
    # Keep the temporary file on the same filesystem for atomic replacement.
    parent = os.path.dirname(path) or "."
    os.makedirs(parent, exist_ok=True)
    with TemporaryDirectory(dir=parent) as directory:
        staged = os.path.join(directory, "model")
        yield staged
        os.replace(staged, path)


def download(url: str, output: str) -> None:
    subprocess.run(
        [
            "curl",
            "--disable",
            "--fail",
            "--silent",
            "--show-error",
            "--location",
            "--globoff",
            "--proto",
            "=https",
            "--retry",
            "2",
            "--connect-timeout",
            "15",
            "--max-time",
            "120",
            "--output",
            output,
            "--url",
            url,
        ],
        check=True,
    )


def install_model(name: str, output: str) -> None:
    version, url, expected = read_model(name)
    cached = os.path.join(CACHE, expected)
    with atomic_output(output) as staged:
        if os.path.isfile(cached):
            shutil.copyfile(cached, staged)
            if sha256(staged) == expected:
                print(f"Using cached {name} v{version}")
                return
            print(f"Cached {name} failed SHA-256 verification, downloading again")

        print(f"Downloading {name} v{version}")
        download(url, staged)
        actual = sha256(staged)
        if actual != expected:
            raise ValueError(
                f"SHA-256 mismatch for {name}, expected {expected}, got {actual}"
            )

        with atomic_output(cached) as entry:
            shutil.copyfile(staged, entry)


def main() -> None:
    parser = argparse.ArgumentParser(description="Download and verify a release model.")
    parser.add_argument("model", help="model key in model/manifest.json")
    parser.add_argument("output", help="destination file")
    args = parser.parse_args()

    try:
        install_model(args.model, args.output)
    except subprocess.CalledProcessError as error:
        raise SystemExit(
            f"download-model: curl failed with exit code {error.returncode}"
        )
    except (OSError, ValueError) as error:
        raise SystemExit(f"download-model: {error}")


if __name__ == "__main__":
    main()
