# Mandatory release gates

Status as of 2026-12-23 (main `60e0e270` PR #197 docs-only on code canonical `122b34fd`; main CI
Bun 51103565162 / Mobile 51103564853 on `60e0e270`; PR #198 records 2026-12-23 new-build physical retests). A gate is PASS only
with the evidence named. Nothing here overrides the owner-authorization
rules.

| # | Gate | Status | Evidence / gap |
| --- | --- | --- | --- |
| 1 | Complete relevant source audit with recorded coverage | PARTIAL | `AUDIT_COVERAGE.md`: security, persistence/backup/storage and accessibility sources inspected; several feature areas still only carry prior-cycle evidence |
| 2 | All confirmed actionable defects resolved | PARTIAL | D-001..D-007, D-013, D-015, D-016, D-017, D-018, D-019, D-020 fixed and CI-verified; D-012 fixed in code+CI (physical D6 still NOT RUN); D-008 monitor; D-014 policy fixed+deployed (Play Data Safety wording owner action remains) |
| 3 | Zero unresolved critical/high defects | PASS (known) | No open critical/high code defects; D-014 is an owner compliance action |
| 4 | No release-blocking functional/security/data-loss defect | PARTIAL | D-012 and D-018 hardening merged; D-014 policy fixed+deployed (Play Data Safety wording owner action remains) |
| 5 | No hidden/unjustified skipped tests | PASS | No test weakened or skipped in this cycle; all PR #191/#192 checks pass unmodified |
| 6 | Mandatory unit/integration/regression suites passing | PASS on 122b34fd | Bun CI 50976012204, Mobile CI 50976012233 on `122b34fd`; PR #194 head Bun 50971637858 / Mobile 50971637757; earlier `53e30eae` and `df9009d0` runs green |
| 7 | Mandatory Android instrumentation passing | PASS on 122b34fd | CI API35 + R8 jobs green on PR #194 head and main run 50976012233 (incl. new BackupArchiveImportLimitsTest); earlier PR #191/#192/#193 heads green |
| 8 | All shipped features covered by acceptance evidence | PARTIAL | `FEATURE_TEST_MATRIX.md`; owner-only items outstanding; physical evidence is from QA3 `3ecb649e`, not the current candidate |
| 9 | All supported export paths qualified | PARTIAL | Export matrix, templates, still hardening pass earlier QA3; D6 not run; 4K unqualified (safe refusal) |
| 10 | Physical-device requirements satisfied | PASS (key retests) | QA3 run 50980823043 on `122b34fd` installed on POCO 2026-12-22 (SHA-256 65c2ab0d...6da02d, data preserved). New-build retests 2026-12-23: emoji/rocket export PASS; long-audio 8-min waveform PASS; animated two-keyframe rocket export PASS (measured centroid motion, decode exit 0); D-019 path-traversal archive rejected; D-018 unsafe-extension archive rejected; accessibility UI-tree audit 0 unlabeled clickable nodes (delete buttons ~30 dp flagged). Evidence `audit/qa3-122b34fd-physical-retests/`. Not run on new build: low-storage refusal (storage 93% used), TalkBack runtime |
| 11 | Gate D6 passed where mandatory | NOT RUN (physical) | POCO storage 93% used (3,764,740 KB free). Controlled emulator low-storage exercise partial PASS (still materialization); global video-export preflight now covered by JVM + instrumentation tests; 10-min project export not run |
| 12 | TalkBack and accessibility acceptance completed | PARTIAL | Source review + ADB UI-tree audit on QA3 `65c2ab0d` (148 nodes, 90 clickable, 0 unlabeled; visible delete buttons ~30 dp flagged); D-020 (dialog accessible name) fixed in `53e30eae`; settings unchanged/restored exactly. Runtime TalkBack session NOT RUN (owner/agent; POCO locked) |
| 13 | Audio quality and interaction acceptance completed | PENDING OWNER | Objective audio evidence exists; subjective listening pending |
| 14 | Performance and memory budgets satisfied | PARTIAL | D1-D5 measured on a76dae0c; D6 not run. On QA3 `65c2ab0d` 2026-12-23 partial remeasure: Project 17 720p export PSS 259,931 idle -> 610,915 peak -> 287,746 after; waveform scroll 260,798-263,800 KB; no crash/ANR. Full D1-D5 not rerun |
| 15 | Security and privacy audit passed | PARTIAL | Manifest/FileProvider/WebView re-read; D-013/D-016/D-017 fixed (28e31f45); D-018 fixed (df9009d0); D-019 fixed (122b34fd streaming import + resource caps); D-014 policy source + production hosted policy updated and deployed 2026-12-22 (live SHA-256 b8d3dd08...edb91 matches source); Play Data Safety wording confirmation remains owner action |
| 16 | Dependency and licensing review completed | PASS (source level) | Notices regenerated 2026-12-20; `audit-wasm-licenses.mjs` exit 0; `offline-audit.mjs --skip-build-check` exit 0 |
| 17 | Clean release-equivalent build validated | PARTIAL | QA3 on 3ecb649e built+retested; QA3 run 50769848276 on `53e30eae` built and identity-verified (install pending owner approval at the time); QA3 run 50980823043 on `122b34fd` built+identity-verified and INSTALLED on POCO 2026-12-22 (SHA-256 `65c2ab0d...6da02d`, version 0.1.1/versionCode 2, data preserved, launch smoke passed); production AAB not built (owner authorization) |
| 18 | Production artifact preparation completed | NOT STARTED | Requires owner authorization for `play-bundle.yml` |
| 19 | QA documentation synchronized | PARTIAL | Release-ops ledger updated to `60e0e270` (PR #197 docs-only) and PR #198 records the 2026-12-23 new-build physical retests; D-014 policy deployed; D6/NOT RUN and GO blocked retained; older hashes kept as history |
| 20 | Two independent final release audits completed | PARTIAL | Two separate audit passes by the release agent 2026-12-21 (security/ledger; functional/quality); both confirm NOT RELEASE READY. 2026-12-23: local researcher subagents have no repo access, so no new independent pass was possible. Not an independent third-party audit |

Verdict: **IN PROGRESS** (not release ready; owner/external requirements
remain open).
