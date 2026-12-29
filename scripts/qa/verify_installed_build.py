#!/usr/bin/env python3
"""Prove which build a device is actually running before qualifying it.

The D-034 mistake: a UI defect was filed against source when the device was
running an older installed APK. This script makes that class of error
impossible to repeat and is meant to run at the START of every device session.

It pulls the installed base APK off the device, hashes it, reads the embedded
`assets/public/build-info.json`, and prints the signer certificate. With
`--expect-commit` / `--expect-sha256` it exits non-zero on a mismatch.

Usage:
    python3 scripts/qa/verify_installed_build.py --serial <serial> \
        --package app.cutlyra.editor.rc3 [--expect-commit <sha>] [--expect-sha256 <sha>]

Exit codes: 0 match (or informational success), 1 mismatch, 2 usage/adb error.
Requires: adb on PATH or --adb, and (optionally) apksigner for the signer line.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path


def adb(adb_path: str, serial: str, *args: str, binary: bool = False):
    cmd = [adb_path, "-s", serial, *args]
    result = subprocess.run(cmd, capture_output=True)
    if result.returncode != 0:
        raise RuntimeError(
            f"adb {' '.join(args)} failed ({result.returncode}): "
            f"{result.stderr.decode('utf-8', 'replace').strip()}"
        )
    return result.stdout if binary else result.stdout.decode("utf-8", "replace")


def installed_paths(adb_path: str, serial: str, package: str) -> list[str]:
    out = adb(adb_path, serial, "shell", "pm", "path", package)
    paths = [line.strip().split(":", 1)[1] for line in out.splitlines() if line.startswith("package:")]
    if not paths:
        raise RuntimeError(f"{package} is not installed on {serial}")
    return paths


def sha256_of(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def build_info(apk: Path) -> dict:
    try:
        with zipfile.ZipFile(apk) as zf:
            with zf.open("assets/public/build-info.json") as handle:
                return json.load(handle)
    except (KeyError, zipfile.BadZipFile, json.JSONDecodeError) as exc:
        raise RuntimeError(f"no readable build-info.json in {apk.name}: {exc}") from exc


def find_adb() -> str | None:
    found = shutil.which("adb") or shutil.which("adb.exe")
    if found:
        return found
    # Same SDK fallback as apksigner: a shell whose PATH omits platform-tools
    # must not turn a provenance check into a traceback.
    for root in filter(None, (os.environ.get("ANDROID_HOME"), os.environ.get("ANDROID_SDK_ROOT"))):
        for name in ("adb.exe", "adb"):
            binary = Path(root) / "platform-tools" / name
            if binary.is_file():
                return str(binary)
    return None


def find_apksigner() -> str | None:
    found = shutil.which("apksigner") or shutil.which("apksigner.bat")
    if found:
        return found
    # Fall back to the SDK build-tools so the signing identity is always checked
    # on a developer machine, not just in CI where it is already on PATH.
    for root in filter(None, (os.environ.get("ANDROID_HOME"), os.environ.get("ANDROID_SDK_ROOT"))):
        build_tools = Path(root) / "build-tools"
        if not build_tools.is_dir():
            continue
        for candidate in sorted(build_tools.iterdir(), reverse=True):
            for name in ("apksigner.bat", "apksigner"):
                binary = candidate / name
                if binary.is_file():
                    return str(binary)
    return None


def signer(adb_path: str, apk: Path) -> str:
    apksigner = find_apksigner()
    if not apksigner:
        return "apksigner not found - signer not verified"
    result = subprocess.run(
        [apksigner, "verify", "--print-certs", str(apk)], capture_output=True, text=True
    )
    for line in (result.stdout or "").splitlines():
        if "SHA-256 digest" in line:
            return line.split(":", 1)[1].strip()
    return "signer certificate not reported"


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--package", required=True)
    parser.add_argument("--adb", help="adb binary (default: PATH, then the Android SDK)")
    parser.add_argument("--expect-commit")
    parser.add_argument("--expect-sha256")
    parser.add_argument("--keep", action="store_true", help="keep the pulled APK and print its path")
    args = parser.parse_args(argv)

    if not args.adb:
        args.adb = find_adb()
        if not args.adb:
            print(
                "adb not found: pass --adb, or set ANDROID_HOME/ANDROID_SDK_ROOT",
                file=sys.stderr,
            )
            return 2

    try:
        paths = installed_paths(args.adb, args.serial, args.package)
        base = next((p for p in paths if p.endswith("base.apk")), paths[0])
        with tempfile.TemporaryDirectory() as tmp:
            local = Path(tmp) / "base.apk"
            payload = adb(args.adb, args.serial, "pull", base, str(local), binary=True)
            if not local.exists():
                raise RuntimeError(f"adb pull produced nothing: {payload[:200]!r}")
            if local.stat().st_size == 0:
                raise RuntimeError("pulled APK is empty")
            digest = sha256_of(local)
            info = build_info(local)
            cert = signer(args.adb, local)
            if args.keep:
                kept = Path.cwd() / f"installed-{args.package.split('.')[-1]}-{digest[:8]}.apk"
                shutil.copy2(local, kept)
                print(f"kept: {kept}")

        commit = str(info.get("source_commit", ""))
        print(f"device          : {args.serial}")
        print(f"package         : {args.package}")
        print(f"split parts     : {len(paths)} ({', '.join(Path(p).name for p in paths)})")
        print(f"installed sha256: {digest}")
        print(f"source_commit   : {commit}")
        print(f"source_dirty    : {info.get('source_dirty')}")
        print(f"built_at_utc    : {info.get('built_at_utc')}")
        print(f"signer cert     : {cert}")

        failures = []
        if args.expect_commit and commit != args.expect_commit:
            failures.append(f"source_commit {commit or '<none>'} != expected {args.expect_commit}")
        if args.expect_sha256 and digest != args.expect_sha256:
            failures.append(f"sha256 {digest} != expected {args.expect_sha256}")
        if failures:
            for failure in failures:
                print(f"::error::PROVENANCE MISMATCH: {failure}", file=sys.stderr)
            print(
                "::error::do not qualify this device against the intended candidate - "
                "install the correct build first",
                file=sys.stderr,
            )
            return 1

        print("verify_installed_build: OK - installed artifact matches the intended candidate")
        return 0
    except RuntimeError as exc:
        print(f"::error::{exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
