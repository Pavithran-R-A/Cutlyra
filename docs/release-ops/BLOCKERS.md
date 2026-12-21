# Blockers

## External / owner-authorization blockers

1. **Gate D6 physical storage safety** - POCO `CIUWEMJBPBDUWC7D` reports
   `/data` 48 G, 44 G used, 3.7-3.8 G free, 93% used. D6 stays NOT RUN.
   Safe options: owner approves deletion of ~512 M disposable agent
   artifacts in `/data/local/tmp` (not owner media), or D6 is run on an
   emulator/disposable device and recorded as such. Never delete owner files.
   Partial emulator alternative completed 2026-12-20 on isolated
   `cutlyra_ci35`: controlled low-storage run refused still preparation with
   a clear storage error, left no workspace residue, and passed after
   cleanup. The 10-minute D6 project export on a physical device remains
   NOT RUN.
2. **Production AAB dispatch** - `play-bundle.yml` needs explicit owner
   authorization; no dispatch performed.
3. **Play upload** - not authorized; no upload performed.
4. **Signing identities** - must not change; existing QA3/Play upload
   configurations preserved.
5. **Hosted privacy policy + Data Safety wording** - the live/source policy
   and Play readiness permissions predated the voiceover recorder and say no
   microphone permission is requested, while the shipped app declares
   `RECORD_AUDIO` for local voiceover. Bun CI enforces that the hosted policy
   equals the committed source, so the owner must update both policy copies
   (prepared wording in `DEFECT_LEDGER.md` D-014), redeploy the hosted policy,
   and confirm the Play Data Safety questionnaire wording against the shipped
   permissions (`INTERNET` unused, `CAMERA` declared-unused, `RECORD_AUDIO`
   local voiceover).

## Owner-only acceptance blockers

6. Subjective listening checks: bundled sounds preview, voiceover playback,
   noise-reduction A/B, ducking audibility.
7. Interaction feel: pinch zoom + lift-one-finger pan, trim handles,
   filmstrip visual feel.
8. Export cancel + retry UI journey on device.
9. Speed-ramp + volume-keyframe UI journey.
10. TalkBack pass (accessibility acceptance) with system settings restored.

## Residual engineering monitoring

11. R8 instrumentation flakiness is not root-caused; if it recurs, capture
    full logcat / exit-info before further diagnosis.
12. Low-storage behaviour: per-feature reserves (still materializer,
    noise reduction, voiceover capture) are present; a global video-export
    low-storage preflight was not found. Emulator exercise partial PASS for
    still materialization; global video-export path pending.
13. Hardening items D-013 (debug-only `SpikeDiagnosticsPlugin` registration
    and deep link), D-016 (confined `fileFromNativeUri`) and D-017
    (`assetId` validation) are fixed in `28e31f45`. QA3 was built on
    `3ecb649e`, before this change: rebuild QA3 from `28e31f45` if physical
    verification of the hardened build is needed.
