#!/usr/bin/env python3
"""Assert that a distributable Cutlyra artifact contains no internal QA payload.

The release and rc3 build types run `pruneSpikeAssetsForRelease`, but that is a
Gradle task: a future refactor could stop wiring it and the task log would still
look healthy. This reads the *artifact* instead — an APK's `assets/...` entries
or an AAB's `base/assets/...` entries — and fails when any internal harness
payload is present.

Usage:
    python3 scripts/ci/verify_release_packaging.py <artifact> [--variant release|rc3]

Exit codes: 0 clean, 1 prohibited entry found or required entry missing,
2 usage/IO error.
"""
from __future__ import annotations

import argparse
import sys
import zipfile

# Internal harness payloads that must never ship. Matched against the file name
# part of the archive entry so a directory rename cannot hide them.
PROHIBITED_SUBSTRINGS = (
    "spike",
    "autotest",
    "legacy-harness",
    "legacy_harness",
)

# Entries every distributable artifact must carry.
REQUIRED_SUFFIXES = (
    "assets/public/index.html",
    "assets/models/ggml-tiny.en.bin",
)

# The rc3 device variant differs from release ONLY by application id suffix, so
# its asset tree must be identical in shape. These are the entries a QA variant
# is allowed to lose relative to production.
ALLOWED_VARIANT_DIFFERENCES = ("applicationId", "fileprovider authority")


def classify(name: str) -> str:
    if name.endswith(".aab") or "/base/" not in name and name.endswith("Bundle.aab"):
        return "aab"
    return "apk"


def entries(artifact: str) -> list[str]:
    with zipfile.ZipFile(artifact) as zf:
        return zf.namelist()


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("artifact")
    parser.add_argument("--variant", default=None, help="release or rc3 (informational)")
    args = parser.parse_args(argv)

    try:
        names = entries(args.artifact)
    except (OSError, zipfile.BadZipFile) as exc:
        print(f"::error::cannot read {args.artifact}: {exc}", file=sys.stderr)
        return 2

    label = args.variant or ("aab" if args.artifact.endswith(".aab") else "apk")

    # 1. Prohibited payloads.
    offenders = []
    for name in names:
        leaf = name.rsplit("/", 1)[-1].lower()
        if any(token in leaf for token in PROHIBITED_SUBSTRINGS):
            offenders.append(name)
    if offenders:
        for name in offenders[:20]:
            print(f"::error::internal QA payload in {label} artifact: {name}", file=sys.stderr)
        print(
            f"::error::{len(offenders)} prohibited entr{'y' if len(offenders) == 1 else 'ies'} "
            f"found; the packaging step no longer prunes for this variant",
            file=sys.stderr,
        )
        return 1

    # 2. Required payloads.
    missing = [suffix for suffix in REQUIRED_SUFFIXES if not any(n.endswith(suffix) for n in names)]
    if missing:
        for suffix in missing:
            print(f"::error::required entry missing from {label} artifact: {suffix}", file=sys.stderr)
        return 1

    print(
        f"verify_release_packaging: OK [{label}] {args.artifact} - "
        f"{len(names)} entries, 0 prohibited, {len(REQUIRED_SUFFIXES)} required present"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
