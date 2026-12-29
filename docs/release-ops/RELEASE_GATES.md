# Mandatory release gates

Status as of 2026-12-25 (main `de97d50d` = PR #202 merge; code canonical `b3808ba0`, whose tree is
identical to main's). PR #202 CI: Bun 51758274719 (ubuntu/macos/windows) and Mobile 51758274799
(debug APK, iOS simulator, API35 instrumentation 21m11s, R8 20m29s), all green; local canonical
gate 1397 pass / 0 fail. Two independent adversarial audits now exist (gate 20) and produced the two
P1s fixed in PR #202 (D-023, D-024) plus one still-open P1, D-025. The POCO has been off USB since
mid-session, so nothing on the candidate could be exercised on hardware. A gate is PASS only
with the evidence named. Nothing here overrides the owner-authorization
rules.

| # | Gate | Status | Evidence / gap |
| --- | --- | --- | --- |
| 1 | Complete relevant source audit with recorded coverage | PARTIAL | `AUDIT_COVERAGE.md`: security, persistence/backup/storage and accessibility sources inspected; several feature areas still only carry prior-cycle evidence |
| 2 | All confirmed actionable defects resolved | PARTIAL | D-001..D-007, D-013, D-015, D-016, D-017, D-018, D-019, D-020, D-021, D-022, D-023, D-024, D-025, D-026, D-027, D-028, D-029, D-030 and D-031 are fixed; PR #204 (D-025..D-031) merged as `658db29f` with all seven CI checks green on `64bc97de`. D-008 monitor, D-010/D-011 external physical gates, D-014 owner wording. No open P0/P1 source defect remains 
| 3 | Zero unresolved critical/high defects | PARTIAL (external gate open) | D-025, the last open P1 source defect found by the 2026-12-25 audits, is FIXED in `d5e55d02` (merged `658db29f`) with 21 JVM cases plus emulator instrumentation. D-023 and D-024 were fixed in PR #202. What still blocks this gate is D-010, an OPEN Blocker that is a PHYSICAL-DEVICE gate (Gate D6 not executed), not a source defect - the POCO was offline for the whole session. D-014 Play Data Safety wording remains an owner compliance action 
| 4 | No release-blocking functional/security/data-loss defect | PARTIAL | D-012 and D-018 hardening merged; D-014 policy fixed+deployed (Play Data Safety wording owner action remains) |
| 5 | No hidden/unjustified skipped tests | PASS | No test weakened or skipped in this cycle; all PR #191/#192 checks pass unmodified |
| 6 | Mandatory unit/integration/regression suites passing | PASS on `64bc97de` (candidate code tip) | Bun CI `51781110884` green on ubuntu/macos/windows (canonical `scripts/invariants.sh`). Local on the same tree: editor-core 1001/1001, mobile-ui 258/258, apps/mobile 41/41, Kotlin/JVM harness 45/45, `tsc --noEmit` clean, `audit-wasm-licenses.mjs` exit 0. History: `122b34fd` Bun 50976012204 / Mobile 50976012233 
| 7 | Mandatory Android instrumentation passing | PASS on `64bc97de` (candidate code tip) | Mobile CI `51781110916`: Android instrumentation (API 35 emulator) 16m44s and the R8 test variant 20m31s, both green, plus debug APK 4m52s and iOS simulator 1m59s. These execute the changed native code for D-025/D-026/D-027/D-028 work. They are EMULATOR runs, not the physical device 
| 8 | All shipped features covered by acceptance evidence | PARTIAL | `FEATURE_TEST_MATRIX.md`; owner-only items outstanding; physical evidence is from QA3 `3ecb649e`, not the current candidate |
| 9 | All supported export paths qualified | PARTIAL | Export matrix, templates, still hardening pass earlier QA3; D6 not run; 4K unqualified (safe refusal) |
| 10 | Physical-device requirements satisfied | NOT RUN on the candidate | No build with the current fixes has been on hardware: the POCO `CIUWEMJBPBDUWC7D` reported `offline` for the entire session (no ADB transport; PnP node present). The most recent physical evidence is QA3 `65c2ab0d` (`122b34fd`, installed 2026-12-22, data preserved) plus the 2026-12-23 new-build retests on that build (emoji/rocket export, 8-min waveform, animated two-keyframe rocket, D-018/D-019 archive rejections, accessibility UI-tree audit) - all of which predate PR #199/#200/#202/#204, so none of it qualifies this candidate. SUPPLEMENTARY, NOT A SUBSTITUTE: the release variant was installed on an API 35 emulator on 2026-12-25 (see gate 17/18) and first-run -> home -> editor journalled without a crash 
| 11 | Gate D6 passed where mandatory | NOT RUN (physical) | D6 needs free storage on the POCO (last measured 93% used, ~3.6 GB free) and the device has been offline all session, so the 10-minute 1280x720@30 export has not been run. The fixture is prepared at `C:/Users/Pavithran R A/tmp/cutlyra-d6/d6-motion.mp4` (12,475,084 B, 600.0 s, 18000 frames, h264+aac). A controlled emulator low-storage exercise passed earlier for still materialisation, and the global export preflight is covered by JVM + instrumentation tests - neither is D6 
| 12 | TalkBack and accessibility acceptance completed | PARTIAL | Source review + ADB UI-tree audit on QA3 `65c2ab0d` (148 nodes, 90 clickable, 0 unlabeled; visible delete buttons ~30 dp flagged); D-020 (dialog accessible name) fixed in `53e30eae`; settings unchanged/restored exactly. Runtime TalkBack session NOT RUN (owner/agent; POCO locked) |
| 13 | Audio quality and interaction acceptance completed | PENDING OWNER | Objective audio evidence exists; subjective listening pending |
| 14 | Performance and memory budgets satisfied | PARTIAL | D1-D5 measured on a76dae0c; D6 not run. On QA3 `65c2ab0d` 2026-12-23 partial remeasure: Project 17 720p export PSS 259,931 idle -> 610,915 peak -> 287,746 after; waveform scroll 260,798-263,800 KB; no crash/ANR. Full D1-D5 not rerun |
| 15 | Security and privacy audit passed | PARTIAL | Manifest/FileProvider/WebView re-read; D-013/D-016/D-017 fixed (28e31f45); D-018 fixed (df9009d0); D-019 fixed (122b34fd streaming import + resource caps); D-014 policy source + production hosted policy updated and deployed 2026-12-22 (live SHA-256 b8d3dd08...edb91 matches source); Play Data Safety wording confirmation remains owner action |
| 16 | Dependency and licensing review completed | PASS (source level) | Notices regenerated 2026-12-25 from the current `bun.lock` (D-030): 1286 lockfile entries, 1171 distinct packages, 17 licence declarations, 182 platform-optional binaries, 0 unresolved - the regenerated block differs from the 2026-12-20 one only in its date. `audit-wasm-licenses.mjs` exit 0; `offline-audit.mjs --skip-build-check` exit 0 
| 17 | Clean release-equivalent build validated | PASS (build only) | 2026-12-25: `play-bundle.yml` replicated locally from `aa096143` (tracked tree clean, `www/build-info.json` commit `aa096143...`, dirty=false). Signed AAB `421264e9...7856de` (92,464,759 B) and release APK `96128723...4e1258` (106,252,543 B), both verified: container intact, JAR-signed `CN=Cutlyra Play Upload, O=Cutlyra` (cert SHA-256 `9001715e...e6bcda`, never the debug key), 10/10 required AAB entries, whisper model `921e4cf8...20b1f`, 16 KB ELF alignment `0x4000` on arm64-v8a and x86_64, no spike/autotest leakage, embedded web bundle identity matches `www`, APK `app.cutlyra.editor` 0.1.1/versionCode 2, minSdk 29, targetSdk 36, apksigner-verified. Release variant installed on an API 35 emulator: cold start 1.9 s, first-run -> projects -> new project -> editor with no crash-buffer entry. Staged at `Cutlyra-Private/Release/cutlyra-0.1.1-rc-2026-12-25-aa096143/`; the `973b7223` folder is marked SUPERSEDED. This validates the BUILD, not device behaviour 
| 18 | Production artifact preparation completed | PASS (artifacts) / owner authorization outstanding | A signed AAB and release APK for the current code exist and are verified (see gate 17), with `SHA256SUMS.txt` and `README-STATUS.txt` in `Cutlyra-Private/Release/cutlyra-0.1.1-rc-2026-12-25-aa096143/`. **Nothing was uploaded.** `play-bundle.yml` dispatch and any Play upload still need explicit owner authorization, and Play Data Safety wording (D-014) is still an owner confirmation. QA3 signing remains blocked because the QA3 keystore password is not on this machine 
| 19 | QA documentation synchronized | PARTIAL | Ledgers updated to `aa096143` / merge `658db29f`: `DEFECT_LEDGER.md` (D-001..D-031, each with commit and the level of verification actually achieved), `RELEASE_STATE.json`, `NEXT_ACTION.md`, `BLOCKERS.md` and this file. `FINAL_RELEASE_REPORT.md` now leads with BLOCKED rather than IN PROGRESS. D6/NOT RUN and the no-publish rule are retained 
| 20 | Two independent final release audits completed | PASS (independent contexts) | 2026-12-25: two independent auditors with full repository access ran adversarial read-only reviews of `973b7223` in separate contexts - one security/privacy/data-integrity, one functional/export correctness and gate honesty. Both concluded NOT RELEASE READY and produced code-traced P1 findings (D-023 and D-024 fixed in PR #202; D-025 open). They also caught two misstated gate rows (gate 3 and gate 10), corrected above. Still not a third-party human audit. SUPERSEDED HISTORY: Two separate audit passes by the release agent 2026-12-21 (security/ledger; functional/qual Two separate audit passes by the release agent 2026-12-21 (security/ledger; functional/quality); both confirm NOT RELEASE READY. 2026-12-23: local researcher subagents have no repo access, so no new independent pass was possible. Not an independent third-party audit |

Verdict: **BLOCKED - NOT RELEASE READY.**

Blocking requirements, none of which are documentation:

1. D-025, an OPEN P1: native backup/archive import has no free-space preflight.
2. No candidate build (main `de97d50d`) has run on hardware. The POCO has been
   off USB since mid-session; Gate D6, TalkBack, the low-storage physical retest
   and the D1-D5 performance remeasure are NOT RUN.
3. The candidate release artifact has not been rebuilt from `de97d50d` (host
   disk headroom), so no production artifact currently corresponds to the
   qualified source.
4. Play Data Safety wording (D-014) still needs owner confirmation, and Play
   upload / `play-bundle.yml` dispatch still need explicit owner authorization.
5. D-026, D-027 and D-028 are open P2s recorded in `DEFECT_LEDGER.md`.

## 2026-12-25 candidate update

Read this section instead of the historical rows where they disagree. PR #204 (D-025..D-031) is merged as `658db29f`; the verified code tip is `64bc97de` with all seven required checks green (Bun `51781110884`, Mobile `51781110916`). A signed AAB and release APK were built from `aa096143` on 2026-12-25 and verified as described in gates 17 and 18. The release variant was installed on an API 35 emulator and completed first-run -> projects -> new project -> editor without a crash; that is supplementary evidence and satisfies no physical-device gate.

The remaining blockers are all external: the POCO is offline (gates 10, 11, 12 and 14), the QA3 keystore password is not on this machine, Play upload needs owner authorization, and the D-014 Data Safety wording needs owner confirmation. Verdict: **BLOCKED - NOT RELEASE READY**.

## 2026-12-25 physical qualification (POCO, rc3 candidate)

The device came online and the owner enabled Developer options -> "Install via USB", which
cleared D-032. The pre-existing `app.cutlyra.editor` 0.1.0 is signed with a different key and
cannot be uninstalled (its projects would be destroyed), so qualification ran on the `rc3`
build type: `initWith release`, same `release` build type (`minifyEnabled false`, i.e. the
shipped APK is unminified - R8 rules are proven by the separate `r8test` CI variant), same
`CN=Cutlyra Play Upload` key,
`applicationIdSuffix ".rc3"`. That is the documented equivalent QA variant; the only delta from
the shipped artifact is the application id.

| Gate | Result | Evidence |
| --- | --- | --- |
| 10 (physical startup / editing) | PASS on rc3 | cold start, first-run, projects, new project, editor, no crash-buffer entry |
| 11 (physical media / D6 export) | PASS on rc3 | 720p/30/High 301,112,111 B sha256 `32c92433...f0b8`, 1080p/30/Very High 655,887,909 B; both 600.009 s, decode clean, audio RMS -21.1 dB, frames at 1/300/599 s |
| 11b (4K refusal) | PASS (safe refusal) | "4K export isn't supported on this device with these settings. Try 1080p." Gallery count 175 -> 175, so nothing partial was written |
| 12 (lifecycle) | PASS on rc3 | background/return kept state, rotation 1 -> 0, `am force-stop` + relaunch restored the project at 00:00 / 10:00 |
| 12b (backup / restore) | PASS on rc3 | archive 171,955,917 B via SAF; restore created a fresh-ID project, left the original untouched, media reopened in the editor |
| 14 (accessibility) | PARTIAL | static a11y-tree audit done, D-033 fixed in source; runtime TalkBack session NOT RUN |
| 9 (low-storage refusal) | NOT RUN on hardware | the remaining 2.4-2.7 GB is enough for the exports and filling the owner's phone is forbidden; covered by JVM + instrumentation only |

Artifacts in `qa-evidence/poco-aa096143-20261225/` (screenshots 01-31, UI dumps, export MP4s,
frames, storage snapshots, `32-a11y-static-audit.txt`).

Verdict unchanged: **BLOCKED - NOT RELEASE READY**. What is left is owner-only (TalkBack
settings, a deliberately full device, the QA3 keystore password, Play upload authorization,
D-014 wording) plus a D-033 rebuild of the candidate.
