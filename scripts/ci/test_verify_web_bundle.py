#!/usr/bin/env python3
"""Self-tests for scripts/ci/verify_web_bundle.py.

Run: python3 scripts/ci/test_verify_web_bundle.py
"""

from __future__ import annotations

import importlib.util
import json
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

MODULE_PATH = Path(__file__).resolve().with_name("verify_web_bundle.py")
spec = importlib.util.spec_from_file_location("verify_web_bundle", MODULE_PATH)
mod = importlib.util.module_from_spec(spec)
assert spec and spec.loader
spec.loader.exec_module(mod)

SHA = "a" * 40


def write(path: Path, data: bytes | str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    if isinstance(data, str):
        data = data.encode("utf-8")
    path.write_bytes(data)


def make_www(root: Path, *, commit: str = SHA, dirty: bool = False) -> Path:
    mobile = root / "mobile"
    www = mobile / "www"
    write(www / "index.html", "<html>current</html>")
    write(www / "spike.html", "<html>spike</html>")
    write(www / "assets/spike-abc.js", "spike-js")
    write(www / "spike-assets/proxy.mp4", b"spike-video")
    write(www / "assets/main-abc.js", "current-js")
    write(www / "legal/LICENSE.txt", "MIT")
    write(
        www / "build-info.json",
        json.dumps(
            {
                "schema": 1,
                "source_commit": commit,
                "source_dirty": dirty,
                "built_at_utc": "2026-12-20T00:00:00Z",
            }
        ),
    )
    return mobile


def make_apk(path: Path, mobile: Path, *, prefix: str = "assets/public/", pruned: bool = False, stale: bool = False) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(path, "w") as zf:
        for file in sorted((mobile / "www").rglob("*")):
            if not file.is_file():
                continue
            rel = file.relative_to(mobile / "www").as_posix()
            if pruned and mod.is_pruned(rel):
                continue
            data = file.read_bytes()
            if stale and rel == "assets/main-abc.js":
                data = b"old-js"
            zf.writestr(prefix + rel, data)


class VerifyWebBundleTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory(prefix="cutlyra-vwb-test-")
        self.root = Path(self._tmp.name)

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def test_source_ok(self) -> None:
        mobile = make_www(self.root)
        info = mod.verify_source(mobile, SHA, require_clean=True)
        self.assertEqual(info["source_commit"], SHA)

    def test_source_rejects_commit_mismatch(self) -> None:
        mobile = make_www(self.root, commit="b" * 40)
        with self.assertRaises(mod.VerifyError) as ctx:
            mod.verify_source(mobile, SHA, require_clean=True)
        self.assertIn("stale web bundle", str(ctx.exception))

    def test_source_rejects_dirty_when_required(self) -> None:
        mobile = make_www(self.root, dirty=True)
        with self.assertRaises(mod.VerifyError) as ctx:
            mod.verify_source(mobile, SHA, require_clean=True)
        self.assertIn("dirty", str(ctx.exception))

    def test_source_rejects_missing_build_info(self) -> None:
        mobile = make_www(self.root)
        (mobile / "www" / "build-info.json").unlink()
        with self.assertRaises(mod.VerifyError):
            mod.verify_source(mobile, SHA, require_clean=True)

    def test_sync_ok(self) -> None:
        mobile = make_www(self.root)
        assets = mobile / "android/app/src/main/assets/public"
        for file in (mobile / "www").rglob("*"):
            if file.is_file():
                rel = file.relative_to(mobile / "www")
                write(assets / rel, file.read_bytes())
        mod.verify_sync(mobile, SHA, require_clean=True)

    def test_sync_allows_capacitor_injected_runtime_files(self) -> None:
        mobile = make_www(self.root)
        assets = mobile / "android/app/src/main/assets/public"
        for file in (mobile / "www").rglob("*"):
            if file.is_file():
                rel = file.relative_to(mobile / "www")
                write(assets / rel, file.read_bytes())
        write(assets / "cordova.js", "// capacitor runtime")
        write(assets / "cordova_plugins.js", "// capacitor plugins")
        mod.verify_sync(mobile, SHA, require_clean=True)

    def test_sync_rejects_stale_assets_copy(self) -> None:
        mobile = make_www(self.root)
        assets = mobile / "android/app/src/main/assets/public"
        for file in (mobile / "www").rglob("*"):
            if file.is_file():
                rel = file.relative_to(mobile / "www")
                write(assets / rel, file.read_bytes())
        write(assets / "assets/main-old.js", "stale-js")
        with self.assertRaises(mod.VerifyError) as ctx:
            mod.verify_sync(mobile, SHA, require_clean=True)
        self.assertIn("stale/extra", str(ctx.exception))

    def test_apk_ok(self) -> None:
        mobile = make_www(self.root)
        apk = self.root / "app-debug.apk"
        make_apk(apk, mobile)
        with zipfile.ZipFile(apk, "a") as zf:
            zf.writestr("assets/public/cordova.js", "// capacitor runtime")
            zf.writestr("assets/public/cordova_plugins.js", "// capacitor plugins")
        mod.verify_archive(mobile, apk, SHA, require_clean=True)

    def test_apk_rejects_stale_extra_file(self) -> None:
        mobile = make_www(self.root)
        apk = self.root / "app-debug.apk"
        make_apk(apk, mobile)
        with zipfile.ZipFile(apk, "a") as zf:
            zf.writestr("assets/public/assets/main-old.js", "stale-js")
        with self.assertRaises(mod.VerifyError) as ctx:
            mod.verify_archive(mobile, apk, SHA, require_clean=True)
        self.assertIn("stale/extra", str(ctx.exception))

    def test_apk_rejects_stale_content(self) -> None:
        mobile = make_www(self.root)
        apk = self.root / "app-debug.apk"
        make_apk(apk, mobile, stale=True)
        with self.assertRaises(mod.VerifyError) as ctx:
            mod.verify_archive(mobile, apk, SHA, require_clean=True)
        self.assertIn("different content", str(ctx.exception))

    def test_apk_rejects_missing_file(self) -> None:
        mobile = make_www(self.root)
        apk = self.root / "app-debug.apk"
        with zipfile.ZipFile(apk, "w") as zf:
            zf.writestr("assets/public/index.html", "<html>current</html>")
        with self.assertRaises(mod.VerifyError) as ctx:
            mod.verify_archive(mobile, apk, SHA, require_clean=True)
        self.assertIn("missing", str(ctx.exception))

    def test_release_aab_allows_pruned_qa_payload(self) -> None:
        mobile = make_www(self.root)
        aab = self.root / "app-release.aab"
        make_apk(aab, mobile, prefix="base/assets/public/", pruned=True)
        mod.verify_archive(
            mobile,
            aab,
            SHA,
            require_clean=True,
            prefix="base/assets/public/",
            allow_pruned_qa=True,
        )

    def test_cli_accepts_flags_after_mode_and_target(self) -> None:
        mobile = make_www(self.root)
        assets = mobile / "android/app/src/main/assets/public"
        for file in (mobile / "www").rglob("*"):
            if file.is_file():
                rel = file.relative_to(mobile / "www")
                write(assets / rel, file.read_bytes())
        apk = self.root / "app-debug.apk"
        make_apk(apk, mobile)
        mobile_arg = str(mobile)
        root_arg = str(self.root)
        self.assertEqual(
            mod.main(["sync", "--require-clean", "--expect-sha", SHA,
                      "--mobile-dir", mobile_arg, "--repo-root", root_arg]),
            0,
        )
        self.assertEqual(
            mod.main(["apk", str(apk), "--require-clean", "--expect-sha", SHA,
                      "--mobile-dir", mobile_arg, "--repo-root", root_arg]),
            0,
        )
        self.assertEqual(
            mod.main(["--require-clean", "--expect-sha", SHA,
                      "--mobile-dir", mobile_arg, "--repo-root", root_arg,
                      "apk", str(apk)]),
            0,
        )

    def test_cli_rejects_apk_without_target(self) -> None:
        with self.assertRaises(SystemExit) as ctx:
            mod.main(["apk"])
        self.assertNotEqual(ctx.exception.code, 0)

    def test_release_still_rejects_stale_product_file(self) -> None:
        mobile = make_www(self.root)
        aab = self.root / "app-release.aab"
        make_apk(
            aab,
            mobile,
            prefix="base/assets/public/",
            pruned=True,
            stale=True,
        )
        with self.assertRaises(mod.VerifyError):
            mod.verify_archive(
                mobile,
                aab,
                SHA,
                require_clean=True,
                prefix="base/assets/public/",
                allow_pruned_qa=True,
            )


if __name__ == "__main__":
    sys.exit(0 if unittest.main(exit=False).result.wasSuccessful() else 1)
