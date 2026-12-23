# Blockers

## External / owner-authorization blockers

0. **POCO on lock screen (2026-12-23)** - UI tree and screenshot show the
   MIUI lock screen (Face unlock / pattern prompt; "Couldn't recognise you").
   `dumpsys trust` reported `deviceLocked=0` and `isKeyguardShowing=false`
   while the lock screen was visible, so trust flags alone are unreliable.
   The app UI is not reachable by automation. The owner must unlock
   `CIUWEMJBPBDUWC7D` before the remaining physical retests (waveform, animated
   rocket, D-019 import rejection, low-storage refusal), TalkBack runtime and
   performance remeasure.
1. **Gate D6 physical storage safety** - POCO `CIUWEMJBPBDUWC7D` reports
   `/data` 48 G, 46,063,684 KB used, 3,654,084 KB free, 93% used. D6 stays
   NOT RUN. Safe options: owner approves deletion of ~512 M disposable agent
   artifacts in `/data/local/tmp` (not owner media), or D6 is run on an
   emulator/disposable device and recorded as such. Never delete owner files.
   Partial emulator alternative completed 2026-12-20 on isolated
   `cutlyra_ci35`: controlled low-storage run refused still preparation with
   a clear storage error, left no workspace residue, and passed after
   cleanup. The global video-export low-storage preflight (D-012, PR #191)
   is now covered by JVM + instrumentation tests. The 10-minute D6 project
   export on a physical device remains NOT RUN.
2. **Production AAB dispatch** - `play-bundle.yml` needs explicit owner
   authorization; no dispatch performed.
3. **Play upload** - not authorized; no upload performed.
4. **Signing identities** - must not change; existing QA3/Play upload
   configurations preserved.
5. **Hosted privacy policy + Data Safety wording** - the policy source and
   both copies were updated and the production hosted policy was redeployed
   2026-12-22 (live SHA-256 `b8d3dd08...edb91` matches source; preview
   serves the same revision). The shipped app declares `RECORD_AUDIO` for
   local voiceover (verified: only requested when recording starts; audio
   stored in app-private `noBackupFilesDir/generated`; never transmitted).
   The remaining owner action is to confirm the Play Data Safety
   questionnaire wording for `RECORD_AUDIO` (D-014).

## Owner-only acceptance blockers

6. Subjective listening checks: bundled sounds preview, voiceover playback,
   noise-reduction A/B, ducking audibility.
7. Interaction feel: pinch zoom + lift-one-finger pan, trim handles,
   filmstrip visual feel.
8. Export cancel + retry UI journey on device.
9. Speed-ramp + volume-keyframe UI journey.
10. TalkBack pass (accessibility acceptance) with system settings restored.

## Residual engineering monitoring

11. R8 instrumentation flakiness (D-008) is not root-caused; no recurrence
    on PR #191/#192 API35 or R8 runs. If it recurs, capture full logcat /
    exit-info before diagnosis.
12. QA3 installation on the POCO COMPLETED 2026-12-22. The earlier QA3 run
    50769848276 (source `53e30eae`) could not install at the time
    (`INSTALL_FAILED_USER_RESTRICTED: Install canceled by user`); it was not
    retried until the owner approved. QA3 run 50980823043 on `122b34fd`
    (SHA-256 `65c2ab0d66f2e8914d3166fddebcf2bcd9832c526565232a04c93139c96da02d`,
    package `app.cutlyra.editor.qa3`, signer and web bundle verified) was
    installed via device-scoped `adb install -r` on 2026-12-22 (Success);
    version 0.1.1 (versionCode 2); app data preserved (firstInstallTime
    2026-11-18 20:03:45 unchanged); lastUpdateTime 2026-12-22 20:26:22;
    launch smoke passed (MainActivity resumed, no crash/ANR in logcat).
    Physical retests on the new build are now possible. D-019 and D-020 are
    fixed in code; TalkBack acceptance remains pending.
