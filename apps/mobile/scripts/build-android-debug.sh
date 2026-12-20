#!/usr/bin/env bash
# Cutlyra M3 — builds the Android debug APK via gradle.
#
# Same commands the M3 session ran locally, kept here so a future
# session/CI doesn't have to re-derive them (see
# ../../.github/workflows/mobile-ci.yml, which runs this exact sequence).
set -euo pipefail

MOBILE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$MOBILE_DIR"

echo "==> bun run build (Vite -> www/)"
bun run build

echo "==> cap sync android"
bunx cap sync android

REPO_ROOT="$(cd "$MOBILE_DIR/../.." && pwd)"
PYTHON_BIN="$(command -v python3 || command -v python)"

# Fail fast if the synced Capacitor assets are stale or built from another
# revision (the stale-bundle failure mode behind the NoiseReductionPanel
# test failure on 2026-12-20).
echo "==> verify web bundle freshness (source + sync)"
"$PYTHON_BIN" "$REPO_ROOT/scripts/ci/verify_web_bundle.py" sync --mobile-dir "$MOBILE_DIR" --repo-root "$REPO_ROOT"

echo "==> gradlew assembleDebug"
cd android
./gradlew assembleDebug --console=plain

APK="app/build/outputs/apk/debug/app-debug.apk"
echo "==> verify web bundle identity in debug APK"
"$PYTHON_BIN" "$REPO_ROOT/scripts/ci/verify_web_bundle.py" apk "$APK" --mobile-dir "$MOBILE_DIR" --repo-root "$REPO_ROOT"

echo "==> APK at: apps/mobile/android/app/build/outputs/apk/debug/app-debug.apk"
