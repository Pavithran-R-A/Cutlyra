# Next action

Main is `de97d50d` (PR #202 merge). Code canonical is `b3808ba0`; main's tree is
identical to it (`git rev-parse de97d50d^{tree} b3808ba0^{tree}` -> both
`0f885139f11a85062e7d11762af56c8f57d8ce39`).

## Ledger

`DEFECT_LEDGER.md` carries D-001..D-030. Fixed in this cycle: D-021 (non-reproducible
lockfile), D-022 (autosave unhandled rejection that also made the canonical gate red),
D-023 (cross-project custody-prune data loss), D-024 (storage migration lockout).
Open: **D-025 (P1)**, D-026/D-027/D-028 (P2), D-029/D-030 (P3), and D-010/D-011 (external).

## Floor state verified 2026-12-25

- PR #200 merged `973b7223`: all seven CI checks green; local canonical gate went from
  1393 pass / 1 fail on main to 1395 pass / 0 fail.
- PR #202 merged `de97d50d`: all seven CI checks green (API35 instrumentation 21m11s,
  R8 20m29s); local canonical gate 1397 pass / 0 fail; `bun test packages/editor-core`
  995 pass / 0 fail across 114 files; `tsc --noEmit` clean for `editor-core` and `mobile-ui`;
  Android debug APK job confirms the Kotlin change compiles.
- Two independent adversarial audits with repository access completed (gate 20).

## Next executable actions, in order

1. **Owner: replug the POCO.** `adb devices` has shown `CIUWEMJBPBDUWC7D  offline` since
   mid-session. The Windows PnP node is present and OK but no ADB interface enumerates.
   Unlock the phone, set USB mode to File transfer, re-accept the debugging prompt.
2. **Fix D-025.** In `apps/mobile/android/app/src/main/java/app/cutlyra/editor/backup/BackupArchive.kt`,
   before extracting any entry, total the central directory's uncompressed sizes and refuse
   with a clear message when `StatFs(noBackupFilesDir).availableBytes` minus the shared
   16 MiB reserve cannot cover it. Add a JVM case to `BackupArchiveLimitsJvmTest`.
3. **Rebuild the release artifact from `de97d50d`** on a machine with disk headroom (needs
   ~6.3 GB; this host had 6.8 GB free and previously dropped to 36 MB during the same build).
   Replicate `.github/workflows/play-bundle.yml`; verify with `unzip -t`, `jarsigner -verify`,
   the ten required entries, `verify_web_bundle.py apk --allow-pruned-qa` and 16 KB ELF checks;
   record the new SHA-256s and replace
   `C:/Users/Pavithran R A/Documents/Cutlyra-Private/Release/cutlyra-0.1.1-rc-2026-12-25-973b7223/`.
4. **Dispatch `qa3-apk.yml` on main** and install device-scoped (`adb install -r`, never
   uninstall, preserve data). Approving the `qa3-signing` environment is a human step.
5. **Run Gate D6** with the prepared fixture `C:/Users/Pavithran R A/tmp/cutlyra-d6/d6-motion.mp4`
   (1280x720@30, 600.0 s, 18000 frames, h264+aac, 12,475,084 B; push to
   `/sdcard/Movies/CutlyraFixtures/`). Import, place on the timeline, export 720p30, pull the
   result and validate with
   `python scripts/qa/validate-export.py <file> --width 1280 --height 720 --duration 600 --fps 30 --expect-streams 2`.
6. **TalkBack session** (save and restore every changed setting exactly), then the
   **low-storage refusal retest**, then **D1-D5 performance** on the candidate.
7. **D-014** Play Data Safety wording confirmation (draft in `docs/PLAY_STORE_RELEASE.md`).
8. **`play-bundle.yml` dispatch and Play upload** - explicit owner authorization only.

## Environment notes for the next session

- ffmpeg/ffprobe 9.1 are installed (winget `Gyan.FFmpeg`) with shims in `C:/Users/Pavithran R A/bin`;
  `scripts/qa/test-validate-export.py` passes 15/15.
- JDK 21 for Android builds: `C:/Users/Pavithran R A/Downloads/.tools/jdk-21.0.12.1+1`.
  Play upload keystore + passwords: `C:/Users/Pavithran R A/Documents/Cutlyra-Private/Signing/`
  (never commit, never print).
- `~/.gradle/caches` was cleared to recover disk, so the next Android build re-downloads.
- `bun test packages/editor-core/src/services/storage` (subdirectory form) reports a pre-existing
  `withStoreKey` export-resolution error; the canonical root invocation is green and the file
  passes when run directly. Not a product defect.

Verdict: **BLOCKED - NOT RELEASE READY.**
