# Final release report (interim)

Status: **BLOCKED - NOT RELEASE READY.** Do not publish.

## 2026-12-25 late update: candidate `00e07e3e` / `b047b05b`

The physical qualification that earlier passes could not run has now happened. The POCO
(`CIUWEMJBPBDUWC7D`, 22031116AI, Android 13) came online, the owner enabled Developer
options -> "Install via USB", and the `rc3` equivalent QA variant of `aa096143` installed,
started, imported the 10-minute fixture, edited, exported at 720p/30/High and
1080p/30/Very High, rotated, survived background and process death, and completed a
backup/restore round trip - with an empty crash buffer throughout. The exports were pulled
back and decoded independently: 1280x720@30 and 1920x1080@30, 600.009 s each, clean full
decode, audio at -21.1 dB RMS, real motion between frames. 4K was refused by the encoder
capability check with no partial file. Evidence lives in
`qa-evidence/poco-aa096143-20261225/`.

The accessibility-tree audit run in the same session found D-033: an icon-only
`aria-pressed` toggle loses its accessible name inside Android's WebView, so TalkBack
announced the editor's fullscreen button as an unnamed button. It is fixed, tested and
shipped in the rebuilt candidate.

Rebuilt artifacts (source `00e07e3e`, clean tree; both CI workflows green on that commit):

| Artifact | Bytes | SHA-256 |
| --- | --- | --- |
| `cutlyra-0.1.1-00e07e3e.aab` | 92,465,187 | `b586430d109d8ad969110a5671de6c73f196f384b1517848605a754c236550be` |
| `cutlyra-0.1.1-00e07e3e.apk` | 106,252,971 | `d9d4875658ad48a193381f95663f2d909037607e792de24d08da9edca0e7c79a` |

Staged in `C:/Users/Pavithran R A/Documents/Cutlyra-Private/Release/cutlyra-0.1.1-rc-2026-12-25-00e07e3e/`
with `SHA256SUMS.txt` (verified) and `README-STATUS.txt`. Signer `CN=Cutlyra Play Upload`
(cert SHA-256 `9001715e...e6bcda`), 803 AAB entries, whisper model unchanged, 16 KB ELF
alignment on both ABIs, web-bundle identity matching the source.

What still blocks release, and nothing else is close:

1. The rebuilt `rc3` variant is **not installed**: both `adb install -r` and `pm install -r`
   return `INSTALL_FAILED_USER_RESTRICTED: Install canceled by user`. The phone's
   "Install via USB" permission needs re-enabling by the owner, then the D-033 a11y re-dump
   and a smoke on this exact build take minutes.
2. Low-storage admission refusal (D-010) is still not exercised on hardware; the 2.4-2.7 GB
   that stayed free fits the exports and filling the owner's phone is forbidden.
3. Runtime TalkBack session, D1-D5 performance remeasure, QA3 signing (keystore password is
   not on this machine), Play upload authorization and the D-014 Data Safety wording remain
   owner-side.


Status: **BLOCKED - NOT RELEASE READY.** Do not publish. No open P0/P1 source
defect remains; the outstanding requirements are physical-device gates, QA3
signing authorization and a release-artifact rebuild, all listed in
`NEXT_ACTION.md`.

Latest update 2026-12-25: PR #204 merged as `658db29f` keeps every per-defect
commit reachable. D-025 (archive-restore storage admission), D-026 (read-source
confinement), D-027 (export preflight audio-cache reserve), D-028 (Gallery
publish retry, no orphaned file), D-029 (audio released on editor exit), D-030
(notices regenerated) and D-031 (WebAudio constructor crash, found by CI) are
fixed. All seven required checks pass on the verified tip `64bc97de`
(Bun 51781110884; Mobile 51781110916: debug APK 4m52s, iOS 1m59s, API 35
instrumentation 16m44s, R8 instrumentation 20m31s). Every prior section below
describes the state before this batch and is kept as history; read
`RELEASE_STATE.json`, `DEFECT_LEDGER.md` and `NEXT_ACTION.md` for current truth.

## Current canonical state

- Branch `main`, HEAD `60e0e270a1eb1659b03154c7d49718517e230c29`
  (PR #197: docs-only ledger merge on code canonical
  `122b34fd0f60a4728cde87abca610256aa78a43a` = PR #194:
  D-019 streaming backup import with resource caps on PR #193: D-020
  accessible dialog names `53e30eae` on PR #192: D-018 backup manifest
  extension validation `df9009d0` on PR #191: D-012 global video-export
  low-storage preflight `850eb642`).
- Main CI on `60e0e270`: Bun 51103565162, Mobile 51103564853 (green).
  Code canonical `122b34fd`: Bun CI 50976012204, Mobile CI 50976012233 (all
  four Mobile jobs green). PR #194 head green: Bun 50971637858 / Mobile
  50971637757 (API35 17m57s, R8 20m43s, debug APK, iOS). Earlier
  `53e30eae` green: Bun 50760698344 / Mobile 50760698611; `df9009d0`
  green: Bun 50725012742 / Mobile 50725012777.
- QA3 run 50769848276 on `53e30eae`: SHA-256
  `7e82c2c4dd86c96390bbd94f7f57d42a5b4ffb38833eaa2967e0c9f1bf2db368`,
  package `app.cutlyra.editor.qa3`, signer and web bundle identity
  verified. Installation on the POCO is PENDING OWNER DEVICE APPROVAL:
  device-scoped `adb install -r` returned
  `INSTALL_FAILED_USER_RESTRICTED: Install canceled by user`. Do not retry
  or change device security settings. The POCO still runs QA3 `3ecb649e`
  (run 50476650267, SHA-256
  `240af725d844916c04740c89c0c255e568b2ea484eac290995b4eeccae93f601`).
  QA3 run 50980823043 on `122b34fd` succeeded: SHA-256
  `65c2ab0d66f2e8914d3166fddebcf2bcd9832c526565232a04c93139c96da02d`,
  package `app.cutlyra.editor.qa3`, signer and web bundle identity
  verified, emulator smoke (install, launch, coexist) passed. Installed on
  the POCO 2026-12-22 via device-scoped `adb install -r` (Success);
  version 0.1.1 (versionCode 2); app data preserved (firstInstallTime
  2026-11-18 20:03:45 unchanged); lastUpdateTime 2026-12-22 20:26:22;
  launch smoke passed (MainActivity resumed, no crash/ANR in logcat).
- Previous: main `ef5611ba` Bun 50713325662 / Mobile 50713325679 SUCCESS;
  `d171db06` docs-only on code canonical `28e31f45` (Bun 50647225581,
  Mobile 50647225564).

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
- D-019 streaming backup import with resource caps (PR #194 -> `122b34fd`):
  `BackupArchive.import` streams each entry to a staging file with a
  64 KiB buffer instead of buffering all entries in memory. Caps are
  enforced on ACTUAL decompressed bytes with overflow-safe arithmetic:
  100,000 entries, 4 GiB per entry, 16 GiB total, 16 MiB manifest,
  64 MiB project.json. Duplicate/unsafe paths and malformed metadata are
  rejected before extraction; manifest `appVersion`/`createdAt` are
  required (consistent with TS); staged files are hashed by streaming;
  staging is cleaned on rejection/cancellation/I/O. TS `archive-format.ts`
  enforces the same caps in `readZip`/`parseManifest`/`toArchived*`.
  Local backup suite 31 pass; `tsc --noEmit` no errors in touched files;
  JVM `BackupArchiveLimitsJvmTest`; instrumentation
  `BackupArchiveImportLimitsTest` (malformed manifest JSON, malformed
  metadata, oversized manifest, oversized project.json, oversized entry,
  too many entries, aggregate limit, path traversal, valid normal import,
  valid at limit) green on CI API35 and R8.
- D-020 accessible dialog names (PR #193 -> `53e30eae`): `PanelSheet`
  requires a `label` prop mapped to `aria-label`; all 25 call sites pass
  the sheet title. New `panel-sheet.test.tsx` 2 pass; `mobile-ui` suite
  258 pass locally; `tsc --noEmit` exit 0. First CI run failed because two
  `apps/web` demo-harness call sites were missed; fixed in the same PR
  (`538d2654`), then all checks green.
- Persistence/backup/storage source audit 2026-12-21 recorded in
  `AUDIT_COVERAGE.md`; residual D-019 (import buffers all entries in
  memory, no cap) recorded; D-020 fixed in `53e30eae`.
- New-build physical evidence 2026-12-22/23 on QA3 `65c2ab0d` (evidence in
  `audit/qa3-122b34fd-physical-retests/`): emoji/rocket export PASS
  (`Cutlyra-39fd9241...mp4`, 2,878,726 bytes, 720x720, 11.197 s, 336 frames,
  mono audio; rocket rendered from ~6.5 s; ffmpeg -xerror decode exit 0);
  long-audio 8-min waveform PASS (waveform at 00:04 and 07:47, scroll to
  08:00; PSS 260,798-263,800 KB); animated two-keyframe rocket export PASS
  (`Cutlyra-5bcd1797...mp4`, 5,482,387 bytes, SHA-256
  `5f8e0f6c...4d7a6`, 1280x720, 10.041 s, 241 frames, mono audio; centroid
  (310,146)@0s -> (494,181)@0.5s -> (662,212)@1.0s -> (862,258)@1.6s ->
  holds @3.0s -> absent @5.0s; decode exit 0); export memory PSS 259,931 KB
  idle -> 610,915 KB peak -> 287,746 KB after, no crash/ANR;
  D-019 path-traversal archive rejected on device; D-018 unsafe-extension
  archive rejected on device; no project created; test archives removed.
  `validate-export.py` was not run locally (ffprobe not installed; ffmpeg
  decode and container metadata were checked directly).
- Accessibility UI-tree audit 2026-12-22 on QA3 `65c2ab0d`: 148 nodes,
  90 clickable, 0 clickable elements without text/content-desc label;
  visible delete buttons ~90x91 px (~30 dp) flagged as below the 48 dp
  target (not changed). Settings unchanged.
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
- TalkBack/accessibility acceptance (NOT RUN); D-020 fixed in code.
- Owner subjective listening and interaction checks (PENDING OWNER).
- Performance re-measure on the current candidate: PARTIAL (export memory
  and waveform memory measured on QA3 `65c2ab0d` 2026-12-23; full D1-D5 and
  D6 not rerun).
- D-014: policy source + production hosted policy updated and deployed
  2026-12-22 (live SHA-256 `b8d3dd08...edb91` matches source); Play Data
  Safety wording confirmation remains (OWNER).
- QA3 installation on the POCO COMPLETED 2026-12-22 for run 50980823043
  (`122b34fd`, SHA-256 `65c2ab0d...6da02d`); device-scoped `adb install -r`
  returned Success; data preserved; launch smoke passed. Key physical
  retests on the new build PASS 2026-12-23 (emoji/rocket export, long-audio
  waveform, animated two-keyframe rocket export, D-018/D-019 archive
  rejection). Remaining: low-storage refusal (not run on POCO; storage 93%
  used), TalkBack runtime, full D1-D5 performance remeasure, Gate D6.
- Production AAB preparation and Play upload (NOT AUTHORIZED).
- Two independent final release audits (NOT DONE as independent; local
  researcher subagents have no repository access).

## Evidence paths

- Physical retests: `audit/qa3-3ecb649e-physical-retests/` (on the earlier
  build) and `audit/qa3-122b34fd-physical-retests/` (new build: RESULTS.txt,
  exported MP4s, extracted frames, screenshots, crafted test archives).
- QA checklists: `docs/qa/CONSOLIDATED_ACCEPTANCE_CHECKLIST.md`,
  `docs/qa/OWNER_PENDING_CHECKS_2026-12-19.md`.
- Test/CI details: `docs/release-ops/RELEASE_STATE.json`,
  `DEFECT_LEDGER.md`, `RELEASE_GATES.md`.

## Rollback

No production artifact was published. Rollback for QA3 device testing is an
in-place `adb -s CIUWEMJBPBDUWC7D install -r` of the previous signed QA3 APK;
never uninstall or clear data. Repository changes are isolated in the
fix PRs and can be reverted with normal revert commits.
