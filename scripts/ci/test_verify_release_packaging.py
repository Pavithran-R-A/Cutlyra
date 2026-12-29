#!/usr/bin/env python3
"""Tests for verify_release_packaging.py.

Covers the three cases that matter: a clean artifact passes, a deliberately
contaminated one fails, and a missing required payload fails. Fixtures are
synthetic zips built in a temp dir, so the tests never need a real APK and can
run in CI on any host.
"""
from __future__ import annotations

import io
import subprocess
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

SCRIPT = Path(__file__).with_name("verify_release_packaging.py")


def build_zip(path: Path, entries: dict[str, bytes]) -> None:
    with zipfile.ZipFile(path, "w") as zf:
        for name, data in entries.items():
            zf.writestr(name, data)


CLEAN_ENTRIES = {
    "AndroidManifest.xml": b"<manifest/>",
    "assets/public/index.html": b"<html></html>",
    "assets/public/assets/app-abc123.js": b"console.log(1)",
    "assets/models/ggml-tiny.en.bin": b"model",
    "lib/arm64-v8a/libcutlyra_whisper.so": b"\x7fELF",
}


def run(artifact: Path, variant: str | None = None) -> subprocess.CompletedProcess:
    cmd = [sys.executable, str(SCRIPT), str(artifact)]
    if variant:
        cmd += ["--variant", variant]
    return subprocess.run(cmd, capture_output=True, text=True)


class VerifyReleasePackagingTest(unittest.TestCase):
    def test_clean_apk_passes(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            apk = Path(tmp) / "app-release.apk"
            build_zip(apk, CLEAN_ENTRIES)
            result = run(apk, "release")
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn("0 prohibited", result.stdout)

    def test_clean_rc3_passes(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            apk = Path(tmp) / "app-rc3.apk"
            build_zip(apk, CLEAN_ENTRIES)
            result = run(apk, "rc3")
            self.assertEqual(result.returncode, 0, result.stderr)

    def test_clean_aab_passes(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            aab = Path(tmp) / "bundle.aab"
            prefixed = {f"base/{k}": v for k, v in CLEAN_ENTRIES.items()}
            build_zip(aab, prefixed)
            result = run(aab, "release")
            self.assertEqual(result.returncode, 0, result.stderr)

    def test_contaminated_apk_fails(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            apk = Path(tmp) / "app-release.apk"
            entries = dict(CLEAN_ENTRIES)
            entries["assets/public/spike.html"] = b"<html>internal</html>"
            build_zip(apk, entries)
            result = run(apk, "release")
            self.assertEqual(result.returncode, 1)
            self.assertIn("spike.html", result.stderr)

    def test_contaminated_aab_fails(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            aab = Path(tmp) / "bundle.aab"
            entries = {f"base/{k}": v for k, v in CLEAN_ENTRIES.items()}
            entries["base/assets/public/assets/autotest-abc.js"] = b"// harness"
            build_zip(aab, entries)
            result = run(aab, "release")
            self.assertEqual(result.returncode, 1)
            self.assertIn("autotest", result.stderr)

    def test_legacy_harness_variants_are_caught(self) -> None:
        for name in ("legacy-harness.js", "legacy_harness.js"):
            with tempfile.TemporaryDirectory() as tmp:
                apk = Path(tmp) / "app.apk"
                entries = dict(CLEAN_ENTRIES)
                entries[f"assets/public/assets/{name}"] = b"// harness"
                build_zip(apk, entries)
                result = run(apk)
                self.assertEqual(result.returncode, 1, name)

    def test_missing_required_payload_fails(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            apk = Path(tmp) / "app.apk"
            entries = dict(CLEAN_ENTRIES)
            del entries["assets/models/ggml-tiny.en.bin"]
            build_zip(apk, entries)
            result = run(apk)
            self.assertEqual(result.returncode, 1)
            self.assertIn("ggml-tiny.en.bin", result.stderr)

    def test_unreadable_artifact_is_usage_error(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            bogus = Path(tmp) / "not-a-zip.apk"
            bogus.write_bytes(b"not a zip")
            result = run(bogus)
            self.assertEqual(result.returncode, 2)


if __name__ == "__main__":
    unittest.main()
