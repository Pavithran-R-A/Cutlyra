# Next action

Main is at `122b34fd0f60a4728cde87abca610256aa78a43a` (PR #194 D-019
streaming backup import with resource caps on PR #193 `53e30eae` D-020,
PR #192 `df9009d0` D-018, PR #191 `850eb642` D-012). Main CI on
`122b34fd`: Bun 50976012204, Mobile 50976012233 (all four jobs green).
PR #194 CI green: Bun 50971637858, Mobile 50971637757. A docs-only ledger
PR follows and moves main HEAD without app code change.

## Engineering remaining

1. QA3 run 50980823043 on `122b34fd` succeeded (source `122b34fd`, SHA-256
   `65c2ab0d66f2e8914d3166fddebcf2bcd9832c526565232a04c93139c96da02d`,
   package `app.cutlyra.editor.qa3`, signer and web bundle identity
   verified, emulator smoke passed). Installation on the POCO still needs
   owner device approval.
2. QA3 install on the POCO from run 50769848276 (source `53e30eae`,
   SHA-256 `7e82c2c4dd86c96390bbd94f7f57d42a5b4ffb38833eaa2967e0c9f1bf2db368`)
   is PENDING OWNER DEVICE APPROVAL: device-scoped `adb install -r`
   returned `INSTALL_FAILED_USER_RESTRICTED: Install canceled by user`.
   Do not retry or change device security settings until the owner
   approves the device-side prompt. The POCO still runs `3ecb649e`.
3. After owner installation approval, repeat key physical retests on the
   new QA3 (waveform, emoji export, animated rocket; plus a low-storage
   refusal check if storage allows).
4. TalkBack/accessibility session (save and restore device settings);
   D-020 fixed in `53e30eae`.
5. Performance remeasure on the current candidate where safe; D6 stays
   NOT RUN until the owner decides on device storage.
6. Two independent final release audits (NOT STARTED as independent).

## Owner actions

- See `docs/qa/OWNER_PENDING_CHECKS_2026-12-19.md` (items 1-7, 11-12,
  14-15, 17-19). Do not infer any of them.
- Approve the QA3 installation prompt on the POCO (or decline and keep the
  older build recorded).
- D-014: update both privacy-policy copies, redeploy the hosted policy,
  and confirm Play Data Safety wording for local voiceover microphone use.
- Gate D6: approve `/data/local/tmp` cleanup (~512 MB) on the POCO or
  accept the emulator alternative.
- Production AAB dispatch and Play upload require explicit authorization.
