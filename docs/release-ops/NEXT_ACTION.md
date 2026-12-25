# Next action

`main` is `658db29f6dc7c2728efdfb78d895d751da0b258e` — the merge of PR #204, whose
verified tip is `64bc97de`. All seven required checks are green on that exact
tip (Bun 51781110884; Mobile 51781110916: debug APK 4m52s, iOS 1m59s, API 35
instrumentation 16m44s, R8 instrumentation 20m31s).

## Ledger

`DEFECT_LEDGER.md` carries D-001..D-031. Merged in this batch:

| Defect | Severity | Commit | Verification |
| --- | --- | --- | --- |
| D-025 archive-import storage admission | P1 | `d5e55d02` | 21 JVM cases + CI instrumentation |
| D-026 read-source confinement + policy | P2 | `ba8579ba`, `62449da4` | 7 JVM cases + CI instrumentation |
| D-027 export preflight audio-cache reserve | P2 | `f3a7b7ad` | tests tightened + 1 case, CI green |
| D-028 Gallery publish retry + no orphan | P2 | `8370c104` | 7 JVM cases + real MediaStore on emulator |
| D-029 release audio resources on exit | P3 | `946fd54c` | 6 headless cases, CI green |
| D-030 notices regenerated | P3 | `faf41cb3` | inventory provably unchanged |
| D-031 AudioManager crashed without WebAudio | P3 | `50a7fc9b` | found by CI, pinned by test |

Open and untouched by this batch: **D-010 (Blocker, external: Gate D6 not
executed)**, D-011 (TalkBack not executed), D-014 (owner wording), D-008 (R8
instrumentation flake — did not recur on this PR).

No open P0/P1 source defect remains. The release is still NOT READY because the
gates below are external to the source tree, not because of a known defect.

## Floor state verified 2026-12-25

- Kotlin/JVM harness 45/45; `bun test packages/editor-core/src` 1001/1001
  (115 files); `bun test packages/mobile-ui/src` 258/258; `bun test apps/mobile/src`
  41/41; `tsc --noEmit` clean for `apps/mobile` and `packages/editor-core`;
  `bun scripts/audit-wasm-licenses.mjs` exit 0.
- CI on `64bc97de`: all seven checks pass. Two earlier branch runs failed for one
  real reason each; the WebAudio defect they exposed became D-031 and was fixed
  before the merge. No assertion was weakened and no test was disabled.

## Candidate artifacts exist (2026-12-25)

`Cutlyra-Private/Release/cutlyra-0.1.1-rc-2026-12-25-aa096143/` — built from
`aa096143` (origin/main), signed with the owner's Play upload key, verified end
to end, **not uploaded**:

- `cutlyra-0.1.1-aa096143.aab` 92,464,759 B, sha256 `421264e9...7856de`
- `cutlyra-0.1.1-aa096143.apk` 106,252,543 B, sha256 `96128723...4e1258`
- `SHA256SUMS.txt`, `README-STATUS.txt` (what was and was not verified)

The release variant was installed on an API 35 emulator: cold start 1.9 s,
first-run -> projects -> new project -> editor, no crash-buffer entry. That is
supplementary only — it satisfies no physical-device gate. The older
`cutlyra-0.1.1-rc-2026-12-25-973b7223/` folder now carries `SUPERSEDED.txt`.

## Next executable actions, in order

1. **Owner: replug the POCO.** `adb devices` shows
   `CIUWEMJBPBDUWC7D  offline`; the Windows PnP node is present and OK but no ADB
   interface enumerates. Unlock the phone, set USB mode to File transfer,
   re-accept the debugging prompt.
2. **Install the verified candidate APK on the POCO** device-scoped
   (`adb install -r`, never uninstall, preserve data) and confirm package
   `app.cutlyra.editor`, versionCode 2, signer `CN=Cutlyra Play Upload`.
3. **`qa3-apk.yml`** only if a separate QA3 identity is wanted (it is not needed to
   test the candidate above). Approving the `qa3-signing` environment is a human
   step, and the QA3 keystore password is not on this machine.
4. **Run Gate D6** with `C:/Users/Pavithran R A/tmp/cutlyra-d6/d6-motion.mp4`
   (1280x720@30, 600.0 s, 18000 frames, h264+aac, 12,475,084 B; push to
   `/sdcard/Movies/CutlyraFixtures/`), then validate with
   `python scripts/qa/validate-export.py <file> --width 1280 --height 720 --duration 600 --fps 30 --expect-streams 2`.
5. **TalkBack session** (save and restore every changed setting exactly), then the
   **low-storage refusal retest** (which now exercises D-025 as well), then
   **D1-D5 performance** on the candidate — including whether D-029's release
   actually returns memory.
6. **D-014** Play Data Safety wording confirmation (draft in
   `docs/PLAY_STORE_RELEASE.md`).
7. **`play-bundle.yml` dispatch and Play upload** — explicit owner authorization
   only.

## Environment notes for the next session

- Local Kotlin/JVM harness (no Gradle, no device):
  `python "C:/Users/Pavithran R A/AppData/Local/Temp/opencode/kotlinc/kt.py" {compile-main|compile-tests|test <Classes>}`.
  Extend its source list when adding Kotlin files or tests.
- `adb` is not on PATH; use
  `C:/Users/Pavithran R A/AppData/Local/Android/Sdk/platform-tools/adb.exe`.
- ffmpeg/ffprobe 9.1 with shims in `C:/Users/Pavithran R A/bin`;
  `scripts/qa/test-validate-export.py` passes 15/15.
- JDK 21 for Android builds: `C:/Users/Pavithran R A/Downloads/.tools/jdk-21.0.12.1+1`.
  Play upload keystore + passwords: `C:/Users/Pavithran R A/Documents/Cutlyra-Private/Signing/`
  (never commit, never print).
- `~/.gradle/caches` was cleared earlier, so the next Android build re-downloads.
- `bun test packages/editor-core/src/services/storage` (subdirectory form) reports a
  pre-existing `withStoreKey` export-resolution error; the canonical root
  invocation is green. Not a product defect.
- The Windows host cannot reproduce CI's Linux `bun` shape (a `window` with no
  `AudioContext`); tests depending on it must simulate it explicitly, as
  `audio-release-resources.test.ts` does.
- Pushing a docs commit to this branch cancels the in-flight CI runs on the
  previous head — land documentation changes after checking the run you rely on,
  and prefer one docs commit over several.

Verdict: **BLOCKED - NOT RELEASE READY** (all remaining requirements are
physical-device, signing-authorization or artifact-rebuild steps).
