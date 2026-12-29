# Play submission handoff

Generated 2026-12-29 from source `f750b60b`. Nothing here has been uploaded.

## Artifact

| Field | Value |
| --- | --- |
| Path | `apps/mobile/android/app/build/outputs/bundle/release/app-release.aab` |
| Size | 92,470,380 bytes |
| SHA-256 | `eb87a0b15a93e0e0d5c77b411b35e38379761c099c5270f5d17f28f5f18dd20c` |
| Source commit | `f750b60b62447affd149aa9573e0a5304d4eebf1` (`source_dirty: false`) |
| Application ID | `app.cutlyra.editor` |
| versionCode / versionName | **2** / **0.1.1** |
| minSdk / targetSdk / compileSdk | 29 / 36 / 36 |
| Upload certificate | `CN=Cutlyra Play Upload, O=Cutlyra` |
| Cert SHA-256 | `90:01:71:5E:20:CF:33:03:F1:4A:4A:50:F2:B3:AB:11:55:0B:65:43:F2:BE:E3:15:87:13:B8:8B:F5:E6:BC:DA` |
| Signature | `jarsigner -verify` → jar verified; SHA256withRSA |
| Bundle structure | `BundleConfig.pb`, `base/manifest/AndroidManifest.xml`, `base/resources.pb`, 2 dex files, `BUNDLE-METADATA` (baseline profile, dependency graph, debug symbols) |

The identity fields above were read from the release APK built in the same Gradle run
(`aapt2 dump badging`) because the cached `bundletool` in `~/.gradle` is a library jar
without a CLI entry point; `aapt2` cannot read an AAB directly. The AAB itself was
verified as a signed, structurally complete bundle, and its `base` manifest is the same
merged manifest the APK carries.

## Play Console check that could not be done here

There are **no Play credentials on this machine** (no `gcloud` config, no
`PLAY_*`/`GOOGLE_APPLICATION_CREDENTIALS`, no service-account JSON, no fastlane metadata),
so "has versionCode 2 already been uploaded?" is unanswered.

Owner check, one minute: Play Console → Cutlyra → **Release → Testing/Production →
Release dashboard**. If an existing release already lists versionCode 2, either bump
`versionCode` to 3 before uploading this bundle (Play rejects a duplicate versionCode) or
promote the existing build. This is the single check flagged for you.

## Data Safety answers (draft, from the app's actual behaviour)

Cutlyra is fully offline: no account, no analytics, no ads, no network calls.

| Question | Answer |
| --- | --- |
| Does your app collect or share any of the required user data types? | **No** |
| Is all of the user data collected by your app encrypted in transit? | N/A — no data leaves the device |
| Do you provide a way for users to request that their data be deleted? | N/A — nothing is collected; users delete projects in-app |
| Data types collected | none (no location, contacts, personal info, photos metadata upload, files, app activity, diagnostics) |
| Photos/videos | Read **on device only**, from the user's picker selection, to edit and export; never transmitted |
| Microphone | Not requested in this build |
| Approximate location / IP | Not collected |
| Third-party SDKs that collect data | none; Koreader-free stack (Capacitor, WebView, FFmpeg-class native code) |

Required declarations to keep accurate: "No" to data collection, the privacy policy URL
already published by the repo's hosted policy workflow, and the content rating
questionnaire (video editor, no user-generated content sharing surface).

## Listing assets

Draft copy (safe to reuse, adjust tone as you like):

- **Title (30)**: `Cutlyra — video editor`
- **Short description (80)**: `Offline video editor. Trim, split, add audio and text, export in 4K-ready presets.`
- **Full description (4000)**: local editing on your phone, no account, no upload, no ads;
  timeline with split/trim/duplicate/crossfades, text and stickers, audio beds with
  waveform, reverse and freeze frame, export presets from 480p to 4K with honest
  warnings where a preset is not yet verified on a device class, and a backup/restore
  format you can keep outside the app.
- **Category**: Video Players & Editors. **Content rating**: Everyone.
- **Contact email / privacy URL**: already in the repo's Play declaration files.

Still needed from you (Play rejects the listing without them):

1. **Feature graphic** 1024×500 PNG/JPG.
2. **App icon** 512×512 PNG (a 512 export of the adaptive icon exists in the app; needs a
   flat 512 for the listing).
3. **At least 2 phone screenshots** (Play requires 2–8). The QA runs produced suitable
   frames in `qa-evidence/poco-f750b60b/*.png` and `qa-evidence/ps16k-cand-74bbfc8f/`.
4. **Data Safety form** submitted with the answers above.
5. **Content rating questionnaire** completed.

## Submission checklist

- [x] Signed AAB built from a clean commit, checksum recorded
- [x] Signature verified, upload certificate fingerprint recorded
- [x] Application ID / versionCode / targetSdk confirmed
- [x] Privacy policy published by the repo workflow and reachable
- [x] Data Safety answers drafted from actual behaviour
- [ ] **Confirm versionCode 2 is not already in the console** (see above)
- [ ] Feature graphic, icon, screenshots uploaded
- [ ] Data Safety + content rating submitted
- [ ] Owner authorises the upload (not done, not to be done by the agent)
- [ ] Upload bundle, run Play's pre-launch report, review, roll out
