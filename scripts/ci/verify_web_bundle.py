#!/usr/bin/env python3
"""Verify the mobile WebView bundle identity and freshness.

Prevents a stale or mismatched web bundle from entering a debug, QA or
production build (or an installed/instrumented package).

Modes:
  source      build-info.json commit matches the expected source revision,
              and the build source is clean when --require-clean is set.
  sync        apps/mobile/android/app/src/main/assets/public is an exact copy
              of apps/mobile/www (same file set, same bytes).
  apk FILE    the archive's assets/public tree is an exact copy of
              apps/mobile/www. --asset-prefix changes the archive prefix
              (e.g. base/assets/public/ for an AAB). --allow-pruned-qa ignores
              the internal QA payload the release build prunes on purpose.
  installed PACKAGE
              pulls the installed base APK from the device and verifies its
              assets/public tree like `apk`, so a test run cannot target a
              stale installed build.

Exit code 0 only when every check passes. Never prints secrets.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_MOBILE_DIR = REPO_ROOT / "apps" / "mobile"
DEFAULT_ASSET_PREFIX = "assets/public/"

# Internal QA payload pruned from release builds by pruneSpikeAssetsForRelease
# in apps/mobile/android/app/build.gradle. Keep the two lists in sync.
PRUNE_PATTERNS = (
    re.compile(r"^spike\.html$"),
    re.compile(r"^spike-assets/"),
    re.compile(r"^assets/spike-"),
    re.compile(r"^assets/autotest-"),
    re.compile(r"^assets/legacy-harness-"),
)

# Files Capacitor itself injects into assets/public during `cap sync android`
# (it does not copy them from www). They are the only extra files allowed in
# the sync copy and packaged APK; any other extra file is stale content.
CAPACITOR_INJECTED = frozenset({"cordova.js", "cordova_plugins.js"})


class VerifyError(Exception):
    pass


def is_pruned(rel: str) -> bool:
    return any(p.search(rel) for p in PRUNE_PATTERNS)


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def collect_tree(root: Path, prune: bool = False) -> dict[str, str]:
    """Return rel(path)->sha256 for every regular file under root."""
    if not root.is_dir():
        raise VerifyError(f"directory not found: {root}")
    tree: dict[str, str] = {}
    for path in sorted(root.rglob("*")):
        if not path.is_file():
            continue
        rel = path.relative_to(root).as_posix()
        if prune and is_pruned(rel):
            continue
        tree[rel] = sha256_file(path)
    return tree


def git_head(repo_root: Path) -> str | None:
    try:
        result = subprocess.run(
            ["git", "rev-parse", "HEAD"],
            cwd=repo_root,
            capture_output=True,
            text=True,
            check=False,
        )
    except OSError:
        return None
    value = result.stdout.strip()
    return value or None


def resolve_expected_sha(explicit: str | None, repo_root: Path) -> str | None:
    if explicit and explicit.strip():
        return explicit.strip()
    for env in ("CUTLYRA_EXPECT_SHA", "GITHUB_SHA"):
        value = os.environ.get(env, "").strip()
        if value:
            return value
    return git_head(repo_root)


def read_build_info(www: Path) -> dict:
    info_path = www / "build-info.json"
    if not info_path.is_file():
        raise VerifyError(
            f"missing {info_path}; rebuild the web bundle (bun run build)"
        )
    try:
        info = json.loads(info_path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise VerifyError(f"unreadable {info_path}: {exc}") from exc
    if not isinstance(info, dict) or info.get("schema") != 1:
        raise VerifyError(f"{info_path} has an unexpected schema")
    commit = info.get("source_commit")
    if not isinstance(commit, str) or not commit or commit == "unknown":
        raise VerifyError(f"{info_path} has no source_commit")
    return info


def verify_source(
    mobile_dir: Path,
    expected_sha: str | None,
    require_clean: bool,
) -> dict:
    www = mobile_dir / "www"
    index = www / "index.html"
    if not index.is_file() or index.stat().st_size == 0:
        raise VerifyError(f"missing or empty {index}; run bun run build")
    info = read_build_info(www)
    commit = info["source_commit"]
    dirty = bool(info.get("source_dirty"))
    if expected_sha and commit != expected_sha:
        raise VerifyError(
            f"stale web bundle: build-info source_commit={commit} "
            f"does not match expected source revision {expected_sha}"
        )
    if dirty:
        if require_clean:
            raise VerifyError(
                "web bundle was built from dirty product sources "
                "(build-info source_dirty=true); rebuild from a clean tree"
            )
        print(
            "verify_web_bundle: warning: web bundle was built from a dirty tree",
            file=sys.stderr,
        )
    return info


def compare_trees(
    label: str,
    expected: dict[str, str],
    actual: dict[str, str],
    allowed_extra: frozenset[str] = frozenset(),
) -> None:
    missing = sorted(set(expected) - set(actual))
    extra = sorted(set(actual) - set(expected) - allowed_extra)
    different = sorted(
        rel for rel in set(expected) & set(actual) if expected[rel] != actual[rel]
    )
    if not (missing or extra or different):
        return
    lines = [f"{label} does not match apps/mobile/www"]
    if missing:
        lines.append(f"  missing ({len(missing)}): {', '.join(missing[:10])}")
    if extra:
        lines.append(f"  stale/extra ({len(extra)}): {', '.join(extra[:10])}")
    if different:
        lines.append(f"  different content ({len(different)}): {', '.join(different[:10])}")
    raise VerifyError("\n".join(lines))


def verify_sync(mobile_dir: Path, expected_sha: str | None, require_clean: bool) -> dict:
    info = verify_source(mobile_dir, expected_sha, require_clean)
    www_tree = collect_tree(mobile_dir / "www")
    assets = mobile_dir / "android" / "app" / "src" / "main" / "assets" / "public"
    assets_tree = collect_tree(assets)
    compare_trees(
        "Capacitor sync copy (assets/public)",
        www_tree,
        assets_tree,
        allowed_extra=CAPACITOR_INJECTED,
    )
    return info


def archive_tree(archive: Path, prefix: str) -> dict[str, str]:
    prefix = prefix.lstrip("/")
    if not prefix.endswith("/"):
        prefix += "/"
    if not archive.is_file() or archive.stat().st_size == 0:
        raise VerifyError(f"archive not found or empty: {archive}")
    try:
        with zipfile.ZipFile(archive) as zf:
            tree: dict[str, str] = {}
            for name in zf.namelist():
                if not name.startswith(prefix) or name.endswith("/"):
                    continue
                rel = name[len(prefix):]
                tree[rel] = hashlib.sha256(zf.read(name)).hexdigest()
            return tree
    except zipfile.BadZipFile as exc:
        raise VerifyError(f"not a valid archive: {archive}: {exc}") from exc


def verify_archive(
    mobile_dir: Path,
    archive: Path,
    expected_sha: str | None,
    require_clean: bool,
    prefix: str = DEFAULT_ASSET_PREFIX,
    allow_pruned_qa: bool = False,
) -> dict:
    info = verify_source(mobile_dir, expected_sha, require_clean)
    if not archive.is_file():
        raise VerifyError(f"archive not found: {archive}")
    www_tree = collect_tree(mobile_dir / "www", prune=allow_pruned_qa)
    embedded = archive_tree(archive, prefix)
    if allow_pruned_qa:
        embedded = {rel: sha for rel, sha in embedded.items() if not is_pruned(rel)}
    compare_trees(
        f"{archive.name} {prefix}",
        www_tree,
        embedded,
        allowed_extra=CAPACITOR_INJECTED,
    )
    return info


def find_adb(explicit: str | None, repo_root: Path) -> str:
    candidates: list[str] = []
    if explicit:
        candidates.append(explicit)
    if os.environ.get("CUTLYRA_ADB"):
        candidates.append(os.environ["CUTLYRA_ADB"])
    for env in ("ANDROID_SDK_ROOT", "ANDROID_HOME"):
        sdk = os.environ.get(env)
        if sdk:
            exe = "adb.exe" if os.name == "nt" else "adb"
            candidates.append(str(Path(sdk) / "platform-tools" / exe))
    local_props = repo_root / "apps" / "mobile" / "android" / "local.properties"
    if local_props.is_file():
        for line in local_props.read_text(encoding="utf-8", errors="replace").splitlines():
            if line.strip().startswith("sdk.dir="):
                sdk = line.split("=", 1)[1].strip().replace("\\\\", "\\")
                exe = "adb.exe" if os.name == "nt" else "adb"
                candidates.append(str(Path(sdk) / "platform-tools" / exe))
    found = shutil.which("adb")
    if found:
        candidates.append(found)
    for candidate in candidates:
        if candidate and Path(candidate).is_file():
            return candidate
    raise VerifyError("adb not found (set CUTLYRA_ADB or ANDROID_SDK_ROOT)")


def run_capture(cmd: list[str]) -> subprocess.CompletedProcess:
    return subprocess.run(cmd, capture_output=True, text=True, check=False)


def verify_installed(
    mobile_dir: Path,
    package: str,
    expected_sha: str | None,
    require_clean: bool,
    serial: str | None,
    adb_path: str | None,
    repo_root: Path,
) -> dict:
    adb = find_adb(adb_path, repo_root)
    base = [adb]
    if serial:
        base += ["-s", serial]

    path_result = run_capture(base + ["shell", "pm", "path", package])
    if path_result.returncode != 0 or "package:" not in path_result.stdout:
        raise VerifyError(
            f"package {package} is not installed "
            f"(pm path returned: {path_result.stdout.strip() or path_result.stderr.strip()})"
        )
    apk_path = None
    for line in path_result.stdout.splitlines():
        line = line.strip()
        if line.startswith("package:") and line.endswith("base.apk"):
            apk_path = line[len("package:"):]
            break
    if apk_path is None:
        apk_path = path_result.stdout.strip().splitlines()[0][len("package:"):]

    with tempfile.TemporaryDirectory(prefix="cutlyra-installed-") as tmp:
        local = Path(tmp) / "base.apk"
        pull = run_capture(base + ["pull", apk_path, str(local)])
        if pull.returncode != 0 or not local.is_file():
            raise VerifyError(
                f"could not pull {apk_path} from device: "
                f"{pull.stdout.strip()} {pull.stderr.strip()}"
            )
        info = verify_archive(
            mobile_dir,
            local,
            expected_sha,
            require_clean,
            prefix=DEFAULT_ASSET_PREFIX,
            allow_pruned_qa=False,
        )

    dump = run_capture(base + ["shell", "dumpsys", "package", package])
    version_name = ""
    version_code = ""
    last_update = ""
    for line in dump.stdout.splitlines():
        line = line.strip()
        if line.startswith("versionName="):
            version_name = line.split("=", 1)[1].strip()
        elif line.startswith("versionCode=") and not version_code:
            version_code = line.split("=", 1)[1].split()[0].strip()
        elif line.startswith("lastUpdateTime="):
            last_update = line.split("=", 1)[1].strip()
    info = dict(info)
    info.update(
        {
            "package": package,
            "versionName": version_name,
            "versionCode": version_code,
            "lastUpdateTime": last_update,
        }
    )
    return info


def build_parser() -> argparse.ArgumentParser:
    # Single flat parser: flags may appear before or after the mode/target, so
    # every workflow/script invocation form works identically.
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=["source", "sync", "apk", "installed"])
    parser.add_argument("target", nargs="?", default=None,
                        help="archive path (apk) or package name (installed)")
    parser.add_argument("--mobile-dir", default=str(DEFAULT_MOBILE_DIR))
    parser.add_argument("--expect-sha", default=None)
    parser.add_argument("--require-clean", action="store_true")
    parser.add_argument("--repo-root", default=str(REPO_ROOT))
    parser.add_argument("--asset-prefix", default=DEFAULT_ASSET_PREFIX)
    parser.add_argument("--allow-pruned-qa", action="store_true")
    parser.add_argument("--serial", default=None)
    parser.add_argument("--adb", default=None)
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    if args.mode in ("apk", "installed") and not args.target:
        parser.error(f"{args.mode} requires a target argument")
    mobile_dir = Path(args.mobile_dir).resolve()
    repo_root = Path(args.repo_root).resolve()
    expected = resolve_expected_sha(args.expect_sha, repo_root)
    try:
        if args.mode == "source":
            info = verify_source(mobile_dir, expected, args.require_clean)
            detail = f"commit={info['source_commit']} dirty={info.get('source_dirty')}"
        elif args.mode == "sync":
            info = verify_sync(mobile_dir, expected, args.require_clean)
            detail = f"commit={info['source_commit']} assets/public matches www"
        elif args.mode == "apk":
            info = verify_archive(
                mobile_dir,
                Path(args.target).resolve(),
                expected,
                args.require_clean,
                prefix=args.asset_prefix,
                allow_pruned_qa=args.allow_pruned_qa,
            )
            detail = (
                f"commit={info['source_commit']} {args.target} "
                f"matches www ({args.asset_prefix})"
            )
        elif args.mode == "installed":
            info = verify_installed(
                mobile_dir,
                args.target,
                expected,
                args.require_clean,
                args.serial,
                args.adb,
                repo_root,
            )
            detail = (
                f"commit={info['source_commit']} installed {args.target} "
                f"{info.get('versionName')}/{info.get('versionCode')} "
                f"lastUpdateTime={info.get('lastUpdateTime')} matches www"
            )
        else:  # pragma: no cover - argparse enforces the choices
            raise VerifyError(f"unknown mode: {args.mode}")
    except VerifyError as exc:
        print(f"verify_web_bundle: FAIL [{args.mode}]: {exc}", file=sys.stderr)
        return 1
    print(f"verify_web_bundle: OK [{args.mode}]: {detail}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
