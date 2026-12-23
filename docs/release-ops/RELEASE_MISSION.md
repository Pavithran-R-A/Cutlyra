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

- Branch: `main`, HEAD `60e0e270a1eb1659b03154c7d49718517e230c29` (PR #197 docs-only ledger merge on code canonical `122b34fd0f60a4728cde87abca610256aa78a43a`)
  (PR #194 D-019 streaming backup import with resource caps on PR #193
  `53e30eae` D-020 accessible dialog names, PR #192 `df9009d0` D-018
  backup extension validation and PR #191 `850eb642` D-012 export storage
  preflight).
- Main CI on `60e0e270`: Bun 51103565162, Mobile 51103564853 (green). Code
  canonical `122b34fd`: Bun 50976012204, Mobile 50976012233 (all four
  jobs green). Earlier `53e30eae` green (Bun 50760698344 / Mobile
  50760698611); `df9009d0` green (Bun 50725012742 / Mobile 50725012777).
  PR #194 head green: Bun 50971637858 / Mobile 50971637757.
- QA3 run 50980823043 on `122b34fd` (SHA-256
  `65c2ab0d66f2e8914d3166fddebcf2bcd9832c526565232a04c93139c96da02d`,
  package `app.cutlyra.editor.qa3`, signer and web bundle verified) is
  installed on the POCO (2026-12-22, device-scoped `adb install -r`
  Success, data preserved, launch smoke passed). On this build (2026-12-23)
  PASS: emoji/rocket export, long-audio 8-min waveform, animated
  two-keyframe rocket export (measured motion), D-019 path-traversal archive
  rejection and D-018 unsafe-extension archive rejection. Evidence in
  `audit/qa3-122b34fd-physical-retests/`. TalkBack runtime, full D1-D5
  remeasure and Gate D6 remain open.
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
