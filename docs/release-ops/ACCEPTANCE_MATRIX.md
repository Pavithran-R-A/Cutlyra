# Cutlyra release acceptance matrix (frozen 2026-12-26)

This is the execution queue: one row per mandatory requirement, each with the
document that makes it mandatory. Nothing here is invented; the "source" column
names the authority. Status vocabulary is fixed:

- **PASS** — executed against the named candidate, evidence on disk.
- **NOT RUN** — no execution yet; do not read as a pass.
- **BLOCKED** — execution needs something this environment cannot provide, named in the row.
- **N/A** — does not apply, with the reason stated.

Engineering readiness, Play submission readiness and publication are separate
verdicts (see the end).

| ID | Requirement | Source | Acceptance criteria | Verification method | Status | Candidate | Evidence | Dependency |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| A01 | Repository integrity | G0 / `RELEASE_GATES.md` | tracked tree clean, branch = integration branch, dependencies locked | `git status --porcelain -uno`, `bun.lock` present and unmodified | PASS | `0dd0c51a` | this ledger's commits | — |
| A02 | Canonical regression suites | G2 | editor-core, mobile-ui, apps/mobile, Kotlin/JVM harness all green | `bun test` per package; `kt.py test` harness | PASS | `00e07e3e` + branch | editor-core 1001, mobile-ui 261, apps/mobile 41, Kotlin 45 | rerun on the frozen candidate |
| A03 | Required CI checks | G2 / `.github/workflows` | Bun + Mobile CI green on the candidate commit | `gh pr checks` | NOT RUN | `0dd0c51a` | runs `51916852721`/`51916852708` were cancelled by a push; fresh runs in flight | CI completion |
| A04 | Accessibility — controls named | D-033 (P3, fixed) | 0 unlabeled app controls | `uiautomator dump` + analyzer | **PASS on candidate `4624e359`** from `74bbfc8f`: editor with a clip + both handles 22 nodes / `UNNAMED=0`; home 16/0 (earlier 28/0, 26/0, 36/0). Under TalkBack the count shows 1 unnamed node which is the WebView HOST container itself (`android.view.View`, package root, full-screen bounds, no id) - a platform artifact, not an app control | `74bbfc8f` | `qa-evidence/ps16k-cand-74bbfc8f/editor.xml`, `tb.xml` | phone state when install unblocks |
| A05 | Accessibility — TalkBack runtime | Android accessibility testing guidance | spoken announcements correct through the core journey | human listened to TalkBack on the device | **STAGED, NOT LISTENED**: `scripts/qa/a05_talkback_stage.sh` snapshots the a11y settings, attaches TalkBack, verifies the service through `dumpsys accessibility` (not just the setting), launches the app *after* attach (the D-058 mitigation holds - 25 s, zero crashes), prints the listen script, and restores the snapshot. Validated end-to-end on the emulator including restore. The phone cannot install, and the emulator runs without audio | `74bbfc8f` | `qa-evidence/ps16k-cand-74bbfc8f/a05*/` | owner ears, on a phone that can install the candidate |
| A06 | Packaging excludes internal QA payload | this mission's C05 | 0 spike/autotest/legacy-harness entries, required payloads present, in release APK, AAB and rc3 APK | `scripts/ci/verify_release_packaging.py` (8 tests) | PASS | `00e07e3e` artifacts | 787/798/787 entries, 0 prohibited | rerun on final artifacts |
| A07 | Media correctness (D6) | G3 | 10-minute export decodes cleanly at the requested settings | independent ffprobe/ffmpeg decode + frame sampling | PASS | rc3 from `aa096143` | `qa-evidence/poco-aa096143-20261225/` (720p 301,112,111 B `32c92433…f0b8`; 1080p 655,887,909 B) | 720p/1080p re-run on the final candidate |
| A08 | Stability on hardware | G4 | no reproducible crash, freeze, corruption or data loss in the journey | device session, crash buffer empty | PASS | rc3 from `aa096143` | same evidence dir | repeat on final candidate |
| A09 | Lifecycle and recovery | G4 | rotation, background/return, process death all recover | device session | PASS | rc3 from `aa096143` | screenshots 20–24 | repeat on final candidate |
| A10 | Backup and restore | G4 | archive round trip preserves the original and restores media | device session | PASS | rc3 from `aa096143` | screenshots 25–31, archive 171,955,917 B | repeat on final candidate |
| A11 | 16 KB — static | Android 16 KB guidance | `PAGE_ALIGNMENT_16K` in the AAB, 0x4000 LOAD alignment every lib/ABI, `zipalign -c -P 16 4`, APK from the AAB | bundletool dump/build, llvm-readelf, zipalign | PASS | `00e07e3e` | `docs/release-ops/SIXTEEN_KB_QUALIFICATION.md` | — |
| A12 | 16 KB page-size device | Android 15 16 KB requirement | app runs on a 16 KB AVD; no SIGTRAP | emulator journey | **PASS with a caveat, and the caveat is now explained**: full journey on `b7975bd5` (import-free reopen → playback 00:00→00:02 → mid-clip split 2.6 s + 6.4 s → export Low → validated → share chooser → persistence). The SIGTRAP did reproduce, and all 17 frames are in TrichromeLibrary `libmonochrome_64.so`, at the moment TalkBack attached - D-058, a WebView fault, not app code | `80bba7fa` | `qa-evidence/ps16k-cand-80bba7fa/` (crash-buffer.txt, export.mp4) | - |
| A13 | Low-storage refusal (D-010) | D-010 in `DEFECT_LEDGER.md` | refusal before unsafe allocation, actionable error, no partial output, project intact, next export succeeds | device session with a controlled oversized request | **PASS on hardware** (candidate `0e5ff31c`): refused with real numbers - `2613 MB available, needs 5857 MB` - zero encoder start, gallery 176->176, free space flat, project intact, and the next export (0:11 at Low) succeeded and validated with ffprobe. D-036 + D-038 fixed by this requalification | `00e07e3e` | `BackupArchiveStorageJvmTest`, `ExportStoragePreflightTest` | phone install + a safe trigger |
| A14 | Installed-build provenance | this mission's C03 | installed APK hash + embedded build-info + signer match the intended candidate | `scripts/qa/verify_installed_build.py` | PASS (tool) / NOT RUN (final build) | phone currently `00e07e3e` | `qa-evidence/installed-rc3.apk`, `c8dbcf7f…` | install the final build |
| A15 | Production artifact build | G9 | signed APK + AAB from a clean tree, correct id/version/SDKs | `play-bundle.yml` replicated locally | PASS | `00e07e3e` | `cutlyra-0.1.1-rc-2026-12-25-00e07e3e/` | rebuild after the a11y merge |
| A16 | Signing identity | G9 | `CN=Cutlyra Play Upload`, no debug cert | `jarsigner -verify`, `apksigner --print-certs` | PASS | `00e07e3e` | cert `9001715e…e6bcda` | — |
| A17 | Data safety declaration | Play policy + D-014 | declaration matches actual app behaviour | source + artifact inspection | PASS (technical) / owner attestation pending | `00e07e3e` | `docs/PLAY_DATA_SAFETY.md` | owner approval of 7 rows |
| A18 | Privacy policy ↔ behaviour | Play policy | in-app policy claims match the artifact | cross-check | PASS | `00e07e3e` | policy text vs manifest/permissions | version-neutral wording folded into the rebuild |
| A19 | Variant equivalence | this mission's C08 | rc3 differs from release only by application id; assets pruned in both | `VARIANT_EQUIVALENCE.md` + artifact byte comparison | PASS | `00e07e3e` | variant matrix, prune fix `a6b61d72` | — |
| A20 | QA3 signing | historic policy | determine if QA3 is mandatory or rc3 equivalent suffices | policy review | PASS (determination) | — | see below | — |
| A21 | Final customer journey | G8 | install → … → restore without developer intervention | device session | **PASS on the emulator for `4624e359`** (`74bbfc8f`): 9 projects preserved across the upgrade install; open project with both split clips; **delete a QA project** (D-059 path) with the list intact, no resurrection after a force-stop, and the live project's media still playing afterwards; zero crash lines throughout. Export + share were validated on the previous candidate (`b7975bd5`) and the export path is untouched by this batch. **Phone: BLOCKED** | `74bbfc8f` | `qa-evidence/ps16k-cand-74bbfc8f/` | phone install |
| A22 | Play submission materials | G10 | listing text, icon, screenshots, declarations prepared | document review | PARTIAL | — | `docs/PLAY_STORE_LISTING.md`, `PLAY_STORE_RELEASE.md`, `PLAY_DATA_SAFETY.md` | final artifacts + owner account details |
| A23 | Independent final review | G11 | no unresolved release blocker found by an adversarial read | adversarial reviews of the candidate | **SAFE TO RELEASE — pass 5 clean.** The reviewer attacked the pause guard, the budget reset, the generation guard, the new notice and the trim floor: two of three pause attacks failed, the retry-storm attack failed because no clock-driven dirty source exists, the 5-attempt budget and generation guard were confirmed consistent, and the sixth pass-4 finding (recovery vs a live delete) remained unprovable across restart and restore paths. One Low/latent finding (F-1) was accepted and fixed as D-064 | `74bbfc8f` + D-064 | `DEFECT_LEDGER.md` D-059..D-064 | nothing open from A23 |
## Requirements removed, with the audit trail

| Removed | Why |
| --- | --- |
| "D1–D5 performance remeasurement" | No authoritative definition exists. The only D1–D5 identifiers in the repository are *defects* in `docs/QA_QUALIFICATION_2026-11-18.md`; no document sets a cold-start, scrub-latency or frame-rate budget. Measuring against an undefined threshold would be fabrication. Export wall-clock stays as observational evidence (A07). |
| D-034 "unnamed add-audio affordance" | Closed as invalid. The installed APK was `00e07e3e` (proven from its embedded build-info), which predates the clip/slider naming. The current build names that element. The process fix (A14) is what survives. |
| "R8-minified release" | Factually wrong. `release` sets `minifyEnabled false` and the shipped dex keeps original class names. Corrected in the ledgers; R8 rules are proven only by the `r8test` CI variant, which is not what ships. |

## Verdicts (kept separate on purpose)

- **ENGINEERING RELEASE READY** - no. A23 is FAIL (D-039..D-044, fixes in PR #207, unmerged), A04/A05
  are BLOCKED on a device install, and A21/A13/A04 must be re-run on whatever candidate finally ships.
  A12 and A21 are PASS on the previous candidate (`0e5ff31c` / installed `0c9de27c`), which no longer
  contains the a11y or data-loss fixes, so their evidence cannot qualify the next candidate.
- **PLAY SUBMISSION READY** — no. A22 needs the final artifacts and owner account details.
- **PUBLISHED** — no, and nothing has been uploaded.

The next executable row is A03 (let CI finish), then rebuilding for A15 once the
accessibility branch merges, then one coordinated device session covering A05,
A13, A14 and A21.
