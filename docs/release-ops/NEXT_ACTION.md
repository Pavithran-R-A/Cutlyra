# Next action

Main is at `df9009d0` (code canonical: PR #191 D-012 export storage
preflight `850eb642`, PR #192 D-018 backup extension validation
`df9009d0`). Main CI on `df9009d0`: Bun 50725012742, Mobile 50725012777.
A docs-only ledger PR follows and moves main HEAD without app code change.

## Engineering remaining

1. Confirm main CI green on `df9009d0` (all four Mobile jobs).
2. Rebuild QA3 from final main (`gh workflow run qa3-apk.yml --ref main`),
   verify artifact SHA-256, source SHA, package, signer and web bundle
   identity, then install with device-scoped `adb install -r` only if
   storage/device safety allows (preserve `firstInstallTime`, all 7
   packages).
3. Repeat key physical retests on the new QA3 (waveform, emoji export,
   animated rocket; plus a low-storage refusal check if storage allows).
4. TalkBack/accessibility session (save and restore device settings); fix
   D-020 (dialog accessible name) when touching a11y code.
5. Performance remeasure on the current candidate where safe; D6 stays
   NOT RUN until the owner decides on device storage.
6. Two independent final release audits (NOT STARTED as independent).

## Owner actions

- See `docs/qa/OWNER_PENDING_CHECKS_2026-12-19.md` (items 1-7, 11-12,
  14-15, 17-19). Do not infer any of them.
- D-014: update both privacy-policy copies, redeploy the hosted policy,
  and confirm Play Data Safety wording for local voiceover microphone use.
- Gate D6: approve `/data/local/tmp` cleanup (~512 MB) on the POCO or
  accept the emulator alternative.
- Production AAB dispatch and Play upload require explicit authorization.
