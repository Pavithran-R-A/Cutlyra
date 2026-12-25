# Next action

Branch `fix/d-025-archive-import-storage`, PR #204, head `50a7fc9b`, on top of
`main` `c39410a60e9bc430fee141b77282d884c11de5de`. Nothing in this batch is
merged.

## Ledger

`DEFECT_LEDGER.md` carries D-001..D-031. This cycle fixed, in one PR:

| Defect | Severity | Commit | Verification |
| --- | --- | --- | --- |
| D-025 archive-import storage admission | P1 | `d5e55d02` | 21 JVM cases, LOCAL PASS |
| D-026 read-source confinement + policy | P2 | `ba8579ba`, `62449da4` | 7 JVM cases, LOCAL PASS |
| D-027 export preflight audio-cache reserve | P2 | `f3a7b7ad` | tests tightened + 1 case, LOCAL PASS |
| D-028 Gallery publish retry + no orphan | P2 | `8370c104` | 7 JVM cases, LOCAL PASS |
| D-029 release audio resources on exit | P3 | `946fd54c` | 6 headless cases, LOCAL PASS |
| D-030 notices regenerated | P3 | `faf41cb3` | inventory provably unchanged |
| D-031 AudioManager crashed without WebAudio | P3 | `50a7fc9b` | found by CI, now pinned |

Still open and NOT fixed by any code change: **D-010 (Blocker, external:
Gate D6 not executed)**, D-011 (TalkBack not executed), D-014 (owner wording),
D-008 (R8 instrumentation flake, monitor).

## Floor state verified 2026-12-25 (this cycle)

- Local Kotlin/JVM harness: 45 pass / 0 fail
  (`ReadSourcePolicyTest`, `BackupArchiveStorageJvmTest`,
  `BackupArchiveLimitsJvmTest`, `BackupArchiveExtensionTest`,
  `ExportStoragePreflightTest`, `GalleryPublishPolicyTest`).
- `bun test packages/editor-core/src`: 1001 pass / 0 fail, 115 files.
- `bun test packages/mobile-ui/src`: 258 pass / 0 fail, 33 files.
- `tsc --noEmit` clean for `apps/mobile` and `packages/editor-core`.
- `bun scripts/audit-wasm-licenses.mjs`: exit 0.
- CI on `946fd54c` FAILED (Bun run 51779141979) on the WebAudio defect; that is
  fixed in `50a7fc9b` and CI for that head was still running when this file was
  written. Do not treat PR #204 as CI PASS until the checks on the final head
  are green.

## Next executable actions, in order

1. **PR #204:** wait for the CI runs on `50a7fc9b` (Bun CI + Mobile CI). Fix
   anything red, then merge. Do not merge on a red or in-flight run.
2. **Owner: replug the POCO.** `adb devices` shows
   `CIUWEMJBPBDUWC7D  offline`; the Windows PnP node is present and OK but no
   ADB interface enumerates. Unlock the phone, set USB mode to File transfer,
   re-accept the debugging prompt.
3. **Instrumented execution of this batch.** The D-025..D-029 fixes ship with
   JVM/headless coverage only. Run the Android instrumentation jobs (API 35
   emulator + R8 test variant) on the merged main so
   `BackupArchiveSecurityInstrumentedTest`, `ExportStoragePreflightInstrumentedTest`
   and the export suites actually execute the changed native code.
4. **Rebuild the release artifact** from the merged main on a host with at
   least ~7 GB free (this host has 5.9 GB and previously dropped to 36 MB during
   the same build, so the build was deliberately not repeated). Replicate
   `.github/workflows/play-bundle.yml`; verify with `unzip -t`,
   `jarsigner -verify`, the ten required entries,
   `verify_web_bundle.py apk --allow-pruned-qa` and the 16 KB ELF checks;
   record new SHA-256s. The existing
   `Cutlyra-Private/Release/cutlyra-0.1.1-rc-2026-12-25-973b7223/` is SUPERSEDED.
5. **Dispatch `qa3-apk.yml`** on the merged main and install device-scoped
   (`adb install -r`, never uninstall, preserve data). Approving the
   `qa3-signing` environment is a human step.
6. **Run Gate D6** with `C:/Users/Pavithran R A/tmp/cutlyra-d6/d6-motion.mp4`
   (1280x720@30, 600.0 s, 18000 frames, h264+aac, 12,475,084 B; push to
   `/sdcard/Movies/CutlyraFixtures/`), then validate with
   `python scripts/qa/validate-export.py <file> --width 1280 --height 720 --duration 600 --fps 30 --expect-streams 2`.
7. **TalkBack session** (save and restore every changed setting exactly), then
   the **low-storage refusal retest**, then **D1-D5 performance** on the
   candidate — including whether D-029's release actually returns memory.
8. **D-014** Play Data Safety wording confirmation (draft in
   `docs/PLAY_STORE_RELEASE.md`).
9. **`play-bundle.yml` dispatch and Play upload** — explicit owner
   authorization only.

## Environment notes for the next session

- Local Kotlin/JVM harness (no Gradle, no device):
  `python "C:/Users/Pavithran R A/AppData/Local/Temp/opencode/kotlinc/kt.py" {compile-main|compile-tests|test <Classes>}`.
  Its source list must be extended when a new Kotlin file or test is added.
- ffmpeg/ffprobe 9.1 are installed (winget `Gyan.FFmpeg`) with shims in
  `C:/Users/Pavithran R A/bin`; `scripts/qa/test-validate-export.py` passes 15/15.
- JDK 21 for Android builds: `C:/Users/Pavithran R A/Downloads/.tools/jdk-21.0.12.1+1`.
  Play upload keystore + passwords: `C:/Users/Pavithran R A/Documents/Cutlyra-Private/Signing/`
  (never commit, never print).
- `adb` is not on PATH; use
  `C:/Users/Pavithran R A/AppData/Local/Android/Sdk/platform-tools/adb.exe`.
- `~/.gradle/caches` was cleared earlier, so the next Android build re-downloads.
- `bun test packages/editor-core/src/services/storage` (subdirectory form)
  reports a pre-existing `withStoreKey` export-resolution error; the canonical
  root invocation is green. Not a product defect.
- The Windows host cannot reproduce CI's Linux `bun` shape (a `window` with no
  `AudioContext`); tests that depend on it must simulate it explicitly, as
  `audio-release-resources.test.ts` now does.

Verdict: **BLOCKED - NOT RELEASE READY.**
