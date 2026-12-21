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

- Branch: `main`, code canonical `df9009d0e3f99c08e157a3a345098da481bb8e6d`
  (PR #192 D-018 backup extension validation on PR #191 `850eb642`
  D-012 export storage preflight).
- Main CI on `df9009d0`: Bun 50725012742, Mobile 50725012777. PR heads
  green: #191 Bun 50721757889 / Mobile 50721757903; #192 Bun 50722376838
  / Mobile 50722376821.
- QA3 APK on record `240af725d844916c04740c89c0c255e568b2ea484eac290995b4eeccae93f601`
  (run 50476650267, built on `3ecb649e`) is installed on the POCO and
  physically retested for PR #182/#183; it predates later code changes and
  must be rebuilt from final main.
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
