# Next action

Main is `973b7223` (PR #200 merge). Code canonical is `37c2e509` (the PR #200 tip;
the merge commit adds nothing to the tree). PR #200 CI: Bun 51748794660
(ubuntu 3m0s, macos 4m35s, windows 6m47s), Mobile 51748794637 (Android debug APK
4m26s, iOS simulator 3m3s, Android instrumentation API 35 21m14s, R8 test variant
18m20s) — all seven green.

## Closed 2026-12-25

- **D-021** — `bun install --frozen-lockfile` failed on `main`; five workspaces
  declared `"@types/bun": "latest"`, so the lockfile was not a lock. Pinned to the
  already-resolved versions (`37c2e509`). Frozen install now exits 0 and the lock
  diff is the five recorded specifiers only.
- **D-022** — the debounced autosave rejected with "No active project" and became
  an unhandled promise rejection whenever a project was closed inside the 800 ms
  window. `SaveManager.saveNow()` used the throwing `getActive()` behind a null
  guard. Fixed in `ae102143` with `getActiveOrNull()`, a cleared pending flag on
  the no-project path, and a logged (not escaped) timer failure. New
  `save-manager-no-project.test.ts` fails pre-fix.
- **Canonical gate is green locally**: `bash scripts/invariants.sh` -> 1395 pass /
  0 fail (it was 1393 / 1 before this session). `bun test packages/editor-core`
  993 pass / 0 fail (113 files); `bun test packages/mobile-ui` 258 pass / 0 fail
  (33 files).
- **Production artifacts built and verified locally** from `37c2e509` with the real
  Play upload key (see `RELEASE_GATES.md` gate 18 for the full verification list).
- **Export media re-validated independently** with ffmpeg/ffprobe 9.1: the
  validator's 15 self-test cases pass, and both 2026-12-23 physical rocket exports
  pass basic+integrity+semantic again. Keyframe motion confirmed numerically
  (overlay centroid `(504,249)` at 0.0 s -> `(891,321)` at 1.6 s, then hold).

## Blocked — needs the owner, cannot be done from this machine

1. **The POCO is off USB.** `adb devices` reports
   `CIUWEMJBPBDUWC7D  offline`. The Windows PnP node "POCO M4 Pro 5G" is present and
   OK, but no ADB interface enumerates. `adb kill-server` / `start-server` /
   `reconnect device` / `reconnect offline` (four attempts, 2026-12-25) did not
   restore a transport. This is almost always the phone's USB mode falling back to
   charge-only, a locked screen, or a revoked debugging authorization.
   **Action: unlock the phone, set USB mode to File transfer, and re-accept the
   debugging prompt.** Until then no device gate can run.
2. **Gate D6** (10-minute project export on the physical POCO) — NOT RUN. Still
   also constrained by storage (93% used, ~3.4 GB free). The 10-minute 1280x720@30
   fixture is already prepared at
   `C:/Users/Pavithran R A/tmp/cutlyra-d6/d6-motion.mp4` (12,475,084 B, 600.0 s,
   18000 frames, h264+aac) and is ready to push to
   `/sdcard/Movies/CutlyraFixtures/` once the device is back.
3. **QA3 build for the candidate** — needs `qa3-apk.yml` dispatched on `main` and
   approval of the `qa3-signing` environment. The QA3 keystore password is not on
   this machine (only `~/CutlyraPrivateKeys/cutlyra-qa3.jks`), so a local QA3 build
   would be unsigned and deliberately not installable.
4. **TalkBack runtime session** — NOT RUN (needs the device).
5. **Low-storage refusal physical retest** — not run on the POCO (needs the device
   plus a safe way to reduce free space).
6. **Production AAB dispatch and Play upload** — the AAB is built and verified
   locally; `.github/workflows/play-bundle.yml` dispatch and any Play upload still
   need explicit owner authorization. Nothing was uploaded.
7. **D-014 Play Data Safety wording** — owner confirmation of the draft in
   `docs/PLAY_STORE_RELEASE.md`.

## Next executable action

1. Replug the POCO and confirm `adb devices` shows it as `device`.
2. Rebuild + verify the production AAB from `973b7223` (same script as
   `play-bundle.yml`) and record the final SHA-256.
3. Dispatch `qa3-apk.yml` on `main`, install device-scoped (`adb install -r`,
   never uninstall), then run Gate D6 with the prepared 10-minute fixture and
   validate the output with `scripts/qa/validate-export.py --width 1280 --height 720
   --duration 600 --fps 30 --expect-streams 2`.
4. Run the TalkBack session (save and restore every changed setting exactly) and the
   low-storage refusal retest.
5. Full D1-D5 performance remeasure on the candidate.
6. Two independent final release audits with repository access.

Verdict remains **NOT RELEASE READY**.
