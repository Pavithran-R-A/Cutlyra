# Cutlyra release mission (persistent ledger)

Single entry point for the autonomous commercial release qualification.

## Objective

Bring Cutlyra (`app.cutlyra.editor`) to a verified, Google Play release-ready
state without new features, without spend, and without touching owner data.

## Non-negotiable rules

- Feature freeze: repair incomplete or defective existing behaviour only.
- No purchases, no paid CI capacity, no paid services.
- Preserve application IDs, signing identities, project compatibility and
  user data. Never uninstall, clear data or downgrade installed packages.
- Never weaken, skip or delete tests to get green.
- Never rewrite history, force-push, or append AI/agent trailers to commits.
  Author identity is `Pavithran R A <pavithranra@users.noreply.github.com>`.
- Do not dispatch production AAB (`play-bundle.yml`) or upload to Play
  without explicit owner authorization.
- Gate D6 stays NOT RUN when device storage is unsafe. Never delete owner
  files to create space.
- Objective emulator/CI evidence is not physical-device acceptance, and
  neither is owner subjective listening/interaction acceptance.

## Current canonical state

See `RELEASE_STATE.json` for the machine-readable snapshot and
`NEXT_ACTION.md` for the exact next actionable step.

- Branch: `main`, HEAD `4d56c60e5135906ed19dc13b86fa1924259abf25` (docs-only D-014 policy PR #196 on code canonical `122b34fd0f60a4728cde87abca610256aa78a43a`)
  (PR #194 D-019 streaming backup import with resource caps on PR #193
  `53e30eae` D-020 accessible dialog names, PR #192 `df9009d0` D-018
  backup extension validation and PR #191 `850eb642` D-012 export storage
  preflight).
- Main CI on `122b34fd`: Bun 50976012204, Mobile 50976012233 (all four
  jobs green). Earlier `53e30eae` green (Bun 50760698344 / Mobile
  50760698611); `df9009d0` green (Bun 50725012742 / Mobile 50725012777).
  PR #194 head green: Bun 50971637858 / Mobile 50971637757.
- QA3 run 50769848276 on `53e30eae`: SHA-256
  `7e82c2c4dd86c96390bbd94f7f57d42a5b4ffb38833eaa2967e0c9f1bf2db368`,
  package `app.cutlyra.editor.qa3`, signer and web bundle identity
  verified. Installation on the POCO is PENDING OWNER DEVICE APPROVAL
  (`INSTALL_FAILED_USER_RESTRICTED: Install canceled by user`); the POCO
  still runs QA3 `3ecb649e` (run 50476650267, SHA-256
  `240af725d844916c04740c89c0c255e568b2ea484eac290995b4eeccae93f601`).
  QA3 run 50980823043 on `122b34fd` succeeded: SHA-256
  `65c2ab0d66f2e8914d3166fddebcf2bcd9832c526565232a04c93139c96da02d`,
  package `app.cutlyra.editor.qa3`, signer and web bundle identity
  verified, emulator smoke passed. Installation still needs owner device
  approval.
- Emulator `cutlyra_ci35` (API 35): all 44 debug instrumentation classes pass
  (debug build on `3ecb649e`).

## Ledger documents

| File | Purpose |
| --- | --- |
| `RELEASE_STATE.json` | Current commit, CI runs, gates, blockers, next action |
| `AUDIT_COVERAGE.md` | Inspected files/areas, findings, verification status |
| `DEFECT_LEDGER.md` | Defects, root cause, fix, tests, evidence, status |
| `FEATURE_TEST_MATRIX.md` | Feature acceptance matrix and evidence class |
| `RELEASE_GATES.md` | Mandatory release gates and current status |
| `BLOCKERS.md` | External and owner-only blockers |
| `NEXT_ACTION.md` | Exact next actionable task |
| `FINAL_RELEASE_REPORT.md` | Evidence-backed verdict (interim until gates close) |

## Working loop

Refresh state -> discover defect -> reproduce -> RED test -> root cause ->
minimal fix -> focused GREEN tests -> regression -> review -> PR -> merge ->
verify main CI -> update this ledger. When blocked on one task, continue all
independent work and keep the blocker recorded here.

## Build/QA guardrails added 2026-12-20

- `scripts/ci/verify_web_bundle.py` + `apps/mobile/scripts/write-build-info.mjs`
  verify source revision, Capacitor sync copy, APK/AAB embedded assets and
  installed-package assets against `apps/mobile/www`.
- `apps/mobile/android/build.gradle` aligns `kotlin-stdlib-jdk7/jdk8` so the
  root `assembleDebugAndroidTest` task works for every module.
