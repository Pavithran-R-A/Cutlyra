# Blockers

## External / owner-authorization blockers

1. **Gate D6 physical storage safety** - POCO `CIUWEMJBPBDUWC7D` reports
   `/data` 48 G, 45,953,028 KB used, 3,764,740 KB free, 93% used. D6 stays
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
5. **Hosted privacy policy + Data Safety wording** - the live/source policy
   and Play readiness permissions predated the voiceover recorder and say no
   microphone permission is requested, while the shipped app declares
   `RECORD_AUDIO` for local voiceover (verified: only requested when
   recording starts; audio stored in app-private `noBackupFilesDir/generated`;
   never transmitted). Bun CI enforces hosted == committed source, so the
   owner must update both policy copies (wording in `DEFECT_LEDGER.md`
   D-014), redeploy the hosted policy, and confirm the Play Data Safety
   questionnaire wording.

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
12. QA3 installation on the POCO is PENDING OWNER DEVICE APPROVAL. The
    earlier QA3 run 50769848276 (source `53e30eae`, SHA-256
    `7e82c2c4dd86c96390bbd94f7f57d42a5b4ffb38833eaa2967e0c9f1bf2db368`,
    package `app.cutlyra.editor.qa3`, signer and web bundle verified) could
    not install: device-scoped `adb install -r` returned
    `INSTALL_FAILED_USER_RESTRICTED: Install canceled by user`. Do not retry
    or change device security settings until the owner approves the prompt.
    The POCO still runs the older `3ecb649e` build. A fresh QA3 run
    50980823043 on new main `122b34fd` (including D-019) succeeded (SHA-256
    `65c2ab0d66f2e8914d3166fddebcf2bcd9832c526565232a04c93139c96da02d`,
    package `app.cutlyra.editor.qa3`, signer and web bundle verified);
    physical retests wait for owner installation approval. D-019
    and D-020 are fixed in code; TalkBack acceptance remains pending.
