# Next action

PR #184 (`bce72793`, build hygiene + bundle identity) and PR #185
(`f2fdd204`, regenerated notices + audit ledger) are merged on `main`.
Main CI on the code canonical `bce72793` is green (Bun 50613966312,
Mobile 50613966315). CI for the docs-only commit `f2fdd204` is listed in
`RELEASE_STATE.json`.

## Engineering remaining

1. TalkBack/accessibility session (save and restore device settings).
2. Accessibility source review (`contentDescription`, focus order, touch
   targets) if not covered by the session.
3. Performance remeasure on the current candidate where safe; D6 stays
   NOT RUN until the owner decides on device storage.
4. Re-run the focused JVM unit suite and one instrumentation class on the
   emulator after the bundle-verifier change if a fresh local build is
   needed for evidence.
5. Two independent final release audits (NOT STARTED).
6. Optional hardening: D-016 (confine `fileFromNativeUri` to custody
   root), D-017 (sanitize `assetId` in `saveGeneratedAudio`), D-013
   (register `SpikeDiagnosticsPlugin` only for non-release builds).

## Owner actions

- See `docs/qa/OWNER_PENDING_CHECKS_2026-12-19.md` (items 1-7, 11-12,
  14-15, 17-19). Do not infer any of them.
- D-014: update both privacy-policy copies, redeploy the hosted policy,
  and confirm Play Data Safety wording for local voiceover microphone use.
- Gate D6: approve `/data/local/tmp` cleanup (~512 MB) on the POCO or
  accept the emulator alternative.
- Production AAB dispatch and Play upload require explicit authorization.
