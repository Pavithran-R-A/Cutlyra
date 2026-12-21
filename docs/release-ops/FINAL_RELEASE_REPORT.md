# Final release report (interim)

Status: **IN PROGRESS** - not yet release ready. Do not publish.

## Current canonical state

- Branch `main`, code canonical `df9009d0e3f99c08e157a3a345098da481bb8e6d`
  (PR #192: D-018 backup manifest extension validation on top of PR #191:
  D-012 global video-export low-storage preflight `850eb642`).
- CI on `df9009d0`: Bun CI 50725012742, Mobile CI 50725012777 (status in
  `RELEASE_STATE.json`). PR heads fully green:
  PR #191 Bun 50721757889 / Mobile 50721757903 (API35 21m17s, R8 16m11s);
  PR #192 Bun 50722376838 / Mobile 50722376821 (API35 17m16s, R8 15m18s).
- Previous: main `ef5611ba` Bun 50713325662 / Mobile 50713325679 SUCCESS;
  `d171db06` docs-only on code canonical `28e31f45` (Bun 50647225581,
  Mobile 50647225564).
- QA3 on record (run 50476650267, built on `3ecb649e`): SHA-256
  `240af725d844916c04740c89c0c255e568b2ea484eac290995b4eeccae93f601`,
  package `app.cutlyra.editor.qa3` 0.1.1 / 2, installed on POCO and
  retested physically for PR #182/#183/rocket. It predates
  D-013/D-016/D-017, D-012 and D-018. QA3 rebuild from final main pending.

## Verified in this cycle

- D-012 global video-export low-storage preflight (PR #191 -> `850eb642`):
  `ExportStoragePreflight.kt` runs in `Media3Exporter.start` before
  render/encode. Required bytes = ceil((video bitrate + 192 kbps audio) x
  compressed duration) x 2 peak copies (temp output + Gallery copy on
  `/data`) + shared 16 MiB reserve, saturating math. JVM
  `ExportStoragePreflightTest` + instrumentation
  `ExportStoragePreflightInstrumentedTest` (fake low-space refusal, no
  output residue, retry succeeds) green on CI API35 and R8.
- D-018 backup manifest extension validation (PR #192 -> `df9009d0`):
  `isSafeExtension` in `archive-format.ts` and `BackupArchive.kt` rejects
  extensions that are not a leading dot plus 1-15 safe chars (no `/`, `\`,
  NUL). Native restore rejects as `CORRUPT_ARCHIVE` before writing any
  file. `verifyArchiveIntegrity` now uses `parseManifest`, so malformed
  manifest JSON is `CORRUPT_ARCHIVE`. Local backup suite 23 pass;
  `tsc --noEmit` exit 0; JVM `BackupArchiveExtensionTest`; instrumentation
  `BackupArchiveSecurityInstrumentedTest` green on CI API35 and R8.
- Persistence/backup/storage source audit 2026-12-21 recorded in
  `AUDIT_COVERAGE.md`; residual D-019 (import buffers all entries in
  memory, no cap) and D-020 (PanelSheet dialog accessible name) recorded.
- D-014 behavior verified: `RECORD_AUDIO` requested only when voiceover
  recording starts; takes in app-private `noBackupFilesDir/generated`; no
  network.
- Earlier cycle: PR #188 `28e31f45` (D-013/D-016/D-017), PR #189
  `d171db06`, PR #190 `ef5611ba`; build hygiene PR #184 `bce72793`;
  notices PR #185 `f2fdd204`; physical QA3 retests on `3ecb649e`; 44/44
  emulator debug instrumentation classes; emulator low-storage exercise
  partial PASS; accessibility source review of buttons.

## Not yet satisfied

- Gate D6 (NOT RUN; physical storage 93% used; emulator alternative
  partial only).
- TalkBack/accessibility acceptance (NOT RUN); D-020 low a11y item open.
- Owner subjective listening and interaction checks (PENDING OWNER).
- Performance re-measure on the current candidate (NOT REMEASURED).
- D-014 privacy-policy disclosure and hosted policy redeploy (OWNER).
- QA3 rebuild from final main and physical retests on the new build.
- Production AAB preparation and Play upload (NOT AUTHORIZED).
- Two independent final release audits (NOT STARTED as independent).

## Evidence paths

- Physical retests: `audit/qa3-3ecb649e-physical-retests/` (local evidence
  directory; screenshots, extracted frames, `rocket-centroid.txt`,
  `emulator-remaining-results.txt`).
- QA checklists: `docs/qa/CONSOLIDATED_ACCEPTANCE_CHECKLIST.md`,
  `docs/qa/OWNER_PENDING_CHECKS_2026-12-19.md`.
- Test/CI details: `docs/release-ops/RELEASE_STATE.json`,
  `DEFECT_LEDGER.md`, `RELEASE_GATES.md`.

## Rollback

No production artifact was published. Rollback for QA3 device testing is an
in-place `adb -s CIUWEMJBPBDUWC7D install -r` of the previous signed QA3 APK;
never uninstall or clear data. Repository changes are isolated in the
fix PRs and can be reverted with normal revert commits.
