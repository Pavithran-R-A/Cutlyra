# Blockers

## External / owner-authorization blockers

1. **Gate D6 physical storage safety** - POCO `CIUWEMJBPBDUWC7D` reports
   `/data` 48 G, 44 G used, 3.7-3.8 G free, 93% used. D6 stays NOT RUN.
   Safe options: owner approves deletion of ~512 M disposable agent
   artifacts in `/data/local/tmp` (not owner media), or D6 is run on an
   emulator/disposable device and recorded as such. Never delete owner files.
2. **Production AAB dispatch** - `play-bundle.yml` needs explicit owner
   authorization; no dispatch performed.
3. **Play upload** - not authorized; no upload performed.
4. **Signing identities** - must not change; existing QA3/Play upload
   configurations preserved.

## Owner-only acceptance blockers

5. Subjective listening checks: bundled sounds preview, voiceover playback,
   noise-reduction A/B, ducking audibility.
6. Interaction feel: pinch zoom + lift-one-finger pan, trim handles,
   filmstrip visual feel.
7. Export cancel + retry UI journey on device.
8. Speed-ramp + volume-keyframe UI journey.
9. TalkBack pass (accessibility acceptance) with system settings restored.

## Residual engineering monitoring

10. R8 instrumentation flakiness is not root-caused; if it recurs, capture
    full logcat / exit-info before further diagnosis.
11. Low-storage behaviour: only per-feature reserves (still materializer,
    noise reduction, voiceover capture) are present; a global video-export
    low-storage preflight was not found. Controlled emulator exercise is
    pending.
