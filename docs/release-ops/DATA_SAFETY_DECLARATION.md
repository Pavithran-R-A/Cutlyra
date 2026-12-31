# Cutlyra — Google Play Data Safety declaration (0.1.1 submitted record and 0.2.0 candidate)

Status: **PREPARED — owner confirmation required before the Play Console form is submitted.**
Prepared 2026-12-26 from the source tree and the release artifacts; 0.2.0/versionCode 3
reconciliation added 2026-12-31. No form was submitted; nothing was uploaded to Play.

> **Current candidate: 0.2.0 / versionCode 3 (Cutlyra Pro).** The first part of this file
> (§1–§4) is the historical record for the **submitted 0.1.1 / versionCode 2** production
> build, which declared `CAMERA` and contained no billing library. Do not copy its
> permission rows into the 0.2.0 form. For the Pro candidate use "Data Safety answers for
> 0.2.0 / versionCode 3" below: `091d20d1` removed the unused `CAMERA` permission from
> `AndroidManifest.xml`, and the app adds Play Billing (`cutlyra_pro`). The shipping
> artifact's permission dumps, signer and checksum are in `qa-evidence/final-vc3/`.

Scope of the 0.1.1 record: Android app `app.cutlyra.editor`, versionName `0.1.1`, versionCode `2`
(minSdk 29, targetSdk/compileSdk 36). This declaration supersedes the v0.1.0 draft in
`docs/PLAY_STORE_RELEASE.md` § "Play Console declaration draft for v0.1.0" wherever the two
differ; the data practices themselves are unchanged between 0.1.0 and 0.1.1.

Google Play's definition (Data safety section): data is **collected** only when it is
transmitted off the device; processing that stays on the device is not collection. Data is
**shared** when it is transmitted to a third party. All answers below use that definition.

## 1. Play Console questionnaire — question by question

| # | Play Console question | Answer to enter | Basis |
| --- | --- | --- | --- |
| 1 | Does your app collect or share any of the required user data types? | **No** | No own-code or library code path transmits user data off the device; no ads, analytics, crash-reporting, account or cloud-sync SDK is present. Evidence §2. |
| 2 | Is all of the user data collected by your app encrypted in transit? | **Not applicable** (question is skipped when #1 is No) | Nothing is transmitted. |
| 3 | Do you provide a way for users to request that their data is deleted? | **Not applicable** (no account, no server-side data) | Local data is deleted by deleting the project, clearing app data or uninstalling; there is no Cutlyra server. Evidence §2.7. |
| 4 | Data types — Personal info (name, email, address, phone, user IDs, race/ethnicity, political or religious beliefs, sexual orientation, other personal info) | **Not collected, not shared** | No account, sign-in, profile or contact access. |
| 5 | Financial info (purchase history, credit score, card, bank, other) | **Not collected, not shared** | No billing library, no purchases, no subscriptions. |
| 6 | Health and fitness | **Not collected, not shared** | Not applicable to the product; no health APIs. |
| 7 | Messages (email, SMS/MMS, in-app messages, other) | **Not collected, not shared** | No messaging feature; no SMS/email permission. |
| 8 | Photos and videos | **Not collected, not shared** | User-selected photos/videos are read through the Android system Photo Picker and copied into app-private storage for local editing and export. Nothing is uploaded. Evidence §2.1, §2.2. |
| 9 | Audio files (voice or sound recordings, music or other audio) | **Not collected, not shared** | Imported audio and optional voiceover recordings stay in app-private storage and are used only for local editing/export. The microphone is requested only when the user starts a voiceover recording. Evidence §2.3, §2.4. |
| 10 | Files and docs (files or docs, other) | **Not collected, not shared** | Imported files, the user-initiated local backup archive (SAF) and exported videos stay on the device / in the location the user chooses. Evidence §2.2, §2.6. |
| 11 | Calendar, Contacts | **Not collected, not shared** | No permission, no API use. |
| 12 | App activity (page views, in-app search, installed apps, other user-generated content, other actions) | **Not collected, not shared** | No analytics, telemetry or crash SDK; no usage events leave the app. Evidence §2.5. |
| 13 | Web browsing history | **Not collected, not shared** | The WebView loads only the bundled local app bundle; it is not a browser. |
| 14 | App info and performance (crash logs, diagnostics, other app performance data) | **Not collected, not shared** | No crash-reporting SDK and no telemetry endpoint; Android's own system crash reporting is an OS feature outside the app. Evidence §2.5. |
| 15 | Device or other IDs | **Not collected, not shared** | No advertising ID, no device identifier read or transmitted; no push/analytics SDK. |
| 16 | Data usage and handling (optional purposes, ephemeral processing, required vs optional, deletion) | **Not applicable** (only asked for data types marked collected) | — |
| 17 | Data sharing with third parties | **No sharing** | No third-party SDK receives app data. The only third-party code is open-source libraries linked into the app (Capacitor, AndroidX Media3, React, mediabunny, opencut-wasm, whisper.cpp) that run locally. Evidence §2.5. |
| 18 | Security practices (encryption in transit, deletion request, independent security review, families policy) | Encryption in transit: **N/A**; deletion request: **N/A**; independent security review: **No** (two independent internal audits were done, not a third-party certification); Play Families programme: **not enrolled** | §2.7. |
| 19 | Does the app contain ads? | **No** | No ads SDK, no ad permission, no ad network call. |
| 20 | App access | **All functionality is available without special access (no login, no credentials)** | No accounts. |
| 21 | Accounts: does the app allow users to create accounts? | **No** | No account system. |
| 22 | Target audience | **General audience** (creative/video-editing tool; not designed for children) | Owner answers IARC/target-audience questions from the final listing. |
| 23 | Permissions declaration: `RECORD_AUDIO` | Optional feature; requested at runtime only when the user starts a voiceover recording; audio stays on-device | §2.3. |
| 24 | Permissions declaration: `CAMERA` | Declared in the manifest for a camera-capture code path the shipped UI never exposes; never requested at runtime, no camera data accessed | §2.8. |
| 25 | Permissions: `INTERNET` | Declared; shipped features make no external network request. The WebView serves the bundled bundle from the locally intercepted `https://appassets.androidplatform.net` origin | §2.9. |
| 26 | Data safety: "News" / "COVID-19" app status | **No** / **No** | Not a news or contact-tracing app. |

Resulting Play Console summary if the above is entered: **"No data collected" / "No data
shared"**, with the permission notes for `RECORD_AUDIO`, `CAMERA` and `INTERNET`.

## 2. Source evidence

### 2.1 Media import (Photo Picker / SAF only)

- No broad media/storage permission is declared: merged manifest of the 0.1.1 release APK
  contains only `INTERNET`, `CAMERA`, `RECORD_AUDIO`, `ACCESS_NETWORK_STATE`, `WAKE_LOCK`
  and the AndroidX-internal `app.cutlyra.editor.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION`.
  No `READ_MEDIA_*`, `READ_EXTERNAL_STORAGE`, `MANAGE_EXTERNAL_STORAGE`, location, contacts,
  SMS, call-log or phone permission (`aapt2 dump permissions` on the 0.1.1 release APK).
  (**Historical for 0.2.0:** the 0.2.0/vc3 merged release manifest no longer declares
  `CAMERA`; see the 0.2.0 section below and `qa-evidence/final-vc3/`.)
- Imports use the system Photo Picker (`MediaPickerIntents.buildLibraryPickIntent`,
  `NativeBridgePlugin.kt:456,461`) and SAF document pickers (`ACTION_OPEN_DOCUMENT`,
  `NativeBridgePlugin.kt:1032,1130`). Selected media is copied into app-private storage
  (`custodyRoot`). No upload path exists.

### 2.2 Local processing and storage

- Projects, working media and generated files live in app-private storage; `allowBackup="false"`
  and `extractNativeLibs="false"` in `apps/mobile/android/app/src/main/AndroidManifest.xml`
  / merged manifest; Android cloud backup is disabled for Cutlyra data.
- Export writes to app-private `noBackupFilesDir/exports` and then publishes to the user's
  `Movies/Cutlyra` MediaStore library (`GalleryExportPublisher.kt:13,82,121`) on-device.
- No external storage permission is needed on API 29+ (scoped MediaStore insert).

### 2.3 Microphone / voiceover

- `RECORD_AUDIO` is declared; requested at runtime only from the voiceover flow
  (`NativeBridgePlugin.kt:90,273,304`; alias `microphone`).
- Recordings are stored under the app-private custody root `generated/voiceover-<id>.wav`
  (`media/voiceover/VoiceoverRecorder.kt:74,78,123,179,187`) and are used only for local
  editing/export. Verified behaviourally on hardware 2026-12-21 (permission requested only
  when recording starts; no network).

### 2.4 On-device transcription

- Automatic captions run a bundled `whisper.cpp` runtime (`libcutlyra_whisper.so`, arm64-v8a
  and x86_64) with the bundled `assets/models/ggml-tiny.en.bin` model
  (SHA-256 `921e4cf8686fdd993dcd081a5da5b6c365bfde1162e72b08d75ac75289920b1f`).
  Audio is decoded and transcribed on-device; there is no remote speech-recognition call
  and no network permission use in that path.

### 2.5 No ads, analytics, telemetry or crash reporting; no outbound network in own code

- Android Gradle dependencies (`apps/mobile/android/app/build.gradle:347-380`):
  `androidx.appcompat`, `androidx.coordinatorlayout`, `androidx.core:core-splashscreen`,
  `androidx.activity`, Capacitor (`:capacitor-android`, `:capacitor-cordova-android-plugins`),
  and `androidx.media3:media3-transformer|common|effect`. No Firebase, Crashlytics, Sentry,
  Play Services, ads, analytics or OkHttp dependency.
- JS/TS dependencies (`apps/mobile/package.json`): Capacitor 8, React 19, mediabunny,
  opencut-wasm and workspace packages only. No analytics/ads/crash SDK.
- Own-source `fetch`/network calls are local only: `./legal/*` bundled text
  (`apps/mobile/src/app/app-root.tsx:291`), bundled fonts/audio/sticker assets, playback
  URIs and data URLs. No `XMLHttpRequest`, `WebSocket`, `sendBeacon` or `EventSource` use in
  shipped views; no `ACTION_VIEW`, Custom Tabs or external browser launch in app source.
- `scripts/offline-audit.mjs` reports 0 outbound-network violations for the web bundle (the
  only warnings are the known-gap ML runtime signatures that are not part of the Android
  app). The Android `INTERNET` permission is declared so the Capacitor WebView can serve the
  bundled app from the locally intercepted `https://appassets.androidplatform.net` origin
  (`apps/mobile/capacitor.config.ts`; `allowMixedContent: false`; no remote `server.url`).
- In 0.1.1, the `CAMERA` capture path existed in Java but was unreachable from the UI and
  no shipped screen requested it. In 0.2.0/vc3 the manifest declaration is removed too:
  `AndroidManifest.xml` no longer declares `CAMERA`, so the capability is neither declared
  nor requestable at runtime (`091d20d1`).

### 2.6 Backup / restore and export require user action

- Local backup: user-initiated SAF `ACTION_CREATE_DOCUMENT` (`NativeBridgePlugin.kt:1014`);
  the archive is written where the user chooses.
- Restore: user-initiated SAF `ACTION_OPEN_DOCUMENT` (`NativeBridgePlugin.kt:1032`); restore
  creates a new project and leaves the existing one untouched (device-verified 2026-12-25).
- Export: user-initiated; result goes to the device Gallery (`Movies/Cutlyra`). There is no
  automatic cloud upload or share-to-server.

### 2.7 Retention and deletion

- Projects and app-private working media remain on the device until the user deletes the
  project, clears app data or uninstalls. Exported videos stay where the user saved them.
  There is no Cutlyra server or account, so there is no server-side data to delete.

### 2.8 `CAMERA` permission (0.1.1 record; removed in 0.2.0)

- **0.1.1 (submitted):** declared in `AndroidManifest.xml` only because a camera-capture
  code path existed in the shell; the shipped UI exposed no camera capture, no runtime
  request was made and no camera data was accessed. Revealed in the 0.1.1 policy
  (paragraph 2 under "Data Cutlyra accesses").
- **0.2.0 / versionCode 3:** the declaration is removed (`091d20d1`). The merged release
  manifest and the final APK/AAB contain no `android.permission.CAMERA`. The Kotlin
  permission alias still exists in `NativeBridgePlugin.kt`, but no shipped screen calls it
  and, with the manifest declaration gone, Android would not grant it. The staged policy
  update removes the old "manifest declares CAMERA" sentence; it is not applied yet.

### 2.9 Policy convergence (D-014)

- Privacy policy source `apps/web/public/privacy-policy.html` (SHA-256
  `b8d3dd087e49fb13cb480514c6183fe443f10c679c62ff4f1ffc762fb36edb91`,
  "Last updated: December 22, 2026") discloses the optional voiceover microphone use and
  measures the same practices as this declaration.
- Live URL verified 2026-12-26: `https://site-dcfc842ddace4944a7faea3dcc59ff84.freebuff.page/privacy-policy`
  returned HTTP 200 and its bytes are identical to the committed source (same SHA-256).
  Bun CI carries the same equality check.
- The 0.1.1 policy text still referred to the "v0.1.0" app in its Summary / Data-accessed
  wording. Data practices did not change between 0.1.0 and 0.1.1 (no new data type,
  permission or transmission), so the 0.1.1 answers held.
- **0.2.0 / versionCode 3:** the committed and live policy is still the 0.1.1 text. It is
  accurate for the submitted 0.1.1 build but **not** for the Pro candidate: it omits
  purchases and says the manifest declares `CAMERA`. The owner-approval patch at
  `docs/release-ops/privacy-policy-purchases.patch` (documented in
  `PRIVACY_POLICY_UPDATE.md`) adds the Purchases section, removes the stale `CAMERA`
  sentence and makes the version wording neutral. It has **not** been applied or deployed;
  the live page still matches the committed 0.1.1 text (normalized SHA-256
  `486c9ebf7e9879ae1f7c5a2336c239778aa2f15aaf1ff499eb25cc8b09803dee` on 2026-12-31; raw live
  CRLF bytes hash to `b8d3dd08…edb91`).

## 3. Reconciliation with earlier documents

| Source | Earlier wording | Current truth |
| --- | --- | --- |
| `docs/PLAY_STORE_RELEASE.md` Data Safety draft (v0.1.0) | "No collection/sharing; `RECORD_AUDIO` local; `CAMERA` declared but unused; `INTERNET` unused" | Same answers, carried forward to 0.1.1 / versionCode 2 and backed by the evidence in §2. |
| Privacy policy before 2026-12-22 | Said Cutlyra never requests microphone permission | Corrected 2026-12-22; hosted copy live and hash-identical (D-014). |
| `docs/PLAY_STORE_RELEASE.md` § "Release gate" checkboxes | Several pre-2026-11 checkboxes describe the older v0.1.0 cycle (e.g. "unused microphone permission removed") | The microphone permission is now intentionally present for local voiceover; rely on this declaration, not those checkboxes. |
| `docs/release-ops/DATA_SAFETY_DECLARATION.md` §1–§2, `qa-evidence/data-safety-vc3/` | 0.1.1 / early-vc3 wording: `CAMERA` declared but never requested | Historical. `091d20d1` removed the `CAMERA` declaration; the final 0.2.0/vc3 merged manifest and APK/AAB contain no `CAMERA`. The old evidence directory is marked superseded; final dumps are in `qa-evidence/final-vc3/`. |

## 4. Owner approval sheet for 0.1.1 (historical; do not reuse for 0.2.0)

Owner: confirm each line; the Data Safety form is submitted only by the owner in Play Console.

- [ ] I have read §1 and confirm the answers describe the 0.1.1 build I am submitting:
      **No data collected, no data shared, no ads, no accounts, `RECORD_AUDIO` optional/local,
      `CAMERA` declared-but-never-requested, `INTERNET` declared but no external requests.**
- [ ] I confirm the privacy-policy URL in Play Console is
      `https://site-dcfc842ddace4944a7faea3dcc59ff84.freebuff.page/privacy-policy` (live,
      HTTP 200, matches committed source) — or replace it with an equivalent verbatim host.
- [ ] I confirm the developer/support email published on the Play listing is the real contact
      (the repository cannot know or verify it).
- [ ] I confirm the target-audience and IARC content-rating answers for this listing.
- [ ] I confirm the "independent security review" answer is **No** (two internal adversarial
      audits, no third-party certification).
- [ ] I confirm that whether the policy text should be re-dated / re-worded from "v0.1.0" to
      "v0.1.x" is a wording choice I accept as-is (data practices are unchanged).
- [ ] I authorise (separately) any Play Console upload / rollout; nothing in this repository
      authorises an upload.

Owner decision (date / initials): ____________________

## Data Safety answers for 0.2.0 / versionCode 3 (the Pro release)

The rows above are the record of the **submitted 0.1.1 production candidate**, which
contains no billing code, so its row 5 ("Financial info — no billing library, no
purchases") was accurate *for that build*. The Pro candidate links Google Play Billing,
so those rows must not be reused verbatim: row 5 in particular becomes misleading.

The truthful answers for 0.2.0 are:

| Question | Answer |
| --- | --- |
| Does the app collect or share Financial info? | **No — by the developer.** Purchases are processed entirely by Google Play. Cutlyra stores only the resulting entitlement (a boolean, a source label, a timestamp, the purchase token) in local app storage. No payment details, name, address or email reach the app. |
| Payments declaration (App content) | **Yes** — the app offers a one-time in-app digital purchase (`cutlyra_pro`), processed by Google Play Billing. |
| New network behaviour | The Play Billing client talks to Google Play services. Still no Cutlyra server, no analytics, no ads, no telemetry, no account. Editing remains fully offline. |
| Data deletion | Unchanged: uninstalling / clearing app data removes the local entitlement cache; the purchase itself is restored from Play. |

Privacy-policy text for a Pro-enabled release must include the "Purchases" paragraph
drafted in `PRO_MONETIZATION.md` §5 **and** stop claiming that the manifest declares
`CAMERA`, because the 0.2.0 candidate does not. Both changes are staged together in
`docs/release-ops/privacy-policy-purchases.patch` (see `PRIVACY_POLICY_UPDATE.md`); they
are not applied or deployed yet.

### Validated answer sheet — what to type into the Play Console form

Each answer was checked against the shipping code, not against intent. "Evidence" names
the thing that makes the answer true, so a reviewer can re-derive it.

| Play Console field | Answer for 0.2.0 | Evidence |
| --- | --- | --- |
| Does your app collect or share any required user data types? | **No** | No Cutlyra server exists; the offline audit (`scripts/offline-audit.mjs`, run by `scripts/invariants.sh`) finds no outbound-network references in source or the built bundle except known vendor ML runtime gaps. |
| Financial info — purchase history | **Not declared as collected by Cutlyra** | Google Play processes the transaction. The app reads only product id, purchase state, acknowledgement flag and purchase token (`CutlyraBillingPlugin.kt` `snapshotFrom`); no name, email, card or order id reaches the app. |
| Data types — all others | **None** | As in the 0.1.1 rows above; unchanged by billing. |
| Is all data encrypted in transit? | Not applicable / no data collected | The only network traffic is Play Billing's own, handled by Google. |
| Do you provide a way to request data deletion? | No account; local data is deleted by uninstall/clear app data | No server-side data exists to delete. |
| App content → Payments (in-app purchases) | **Yes** — the app sells one one-time digital item via Play Billing | `PRO_PRODUCT_ID = "cutlyra_pro"` in `packages/editor-core/src/pro/entitlements.ts`; product configured per `PLAY_CONSOLE_PRO_SETUP.md`. |
| App content → Ads | **No** | No ad SDK in the dependency tree; offline audit clean. |
| Target audience / Families | Unchanged from 0.1.1 (not enrolled in Families) | — |
| Sensitive permissions | **No `CAMERA` permission declared or requested** (`091d20d1` removed it); `RECORD_AUDIO` only for the optional voiceover, requested when recording starts; `INTERNET` for the local Capacitor WebView origin (and Play Billing's own Play-services traffic); `com.android.vending.BILLING` for Pro | Merged release manifest + `aapt2 dump permissions` on the final release APK + `bundletool dump manifest` on the final AAB in `qa-evidence/final-vc3/` (see the permission summary below). |

Two answers must move **together with a policy change** or the submission becomes
inaccurate: "no data collected" stays correct, but the public privacy policy must mention
purchases before a build that sells something is reviewed, and must drop the stale
"manifest declares CAMERA" sentence before a build that does not declare it is reviewed.
See `docs/release-ops/PRIVACY_POLICY_UPDATE.md` for the staged patch and why it is not yet
applied.



### Final artifact permission summary (0.2.0 / versionCode 3)

Verified 2026-12-31 from the final signed build at commit
`c4462861e0cafed0e535daf7b8079e2e7e97824a` (`source_dirty: false`). Raw dumps and parsed
assertions are in `qa-evidence/final-vc3/` (`permissions-summary.txt`,
`merged-manifest-release.xml`, `aab-manifest.xml`, `permissions-release-apk.txt`,
`permissions-rc3-apk.txt`, `badging-*.txt`, `xmltree-release-apk.txt`, `signer-*.txt`).

| Check | Result |
| --- | --- |
| Gradle merged release manifest | `INTERNET`, `RECORD_AUDIO`, `com.android.vending.BILLING`, `ACCESS_NETWORK_STATE`, `WAKE_LOCK`, `app.cutlyra.editor.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION`; **no `CAMERA`** |
| AAB (`bundletool dump manifest`, sha256 `fc9a0f04e038692e64d81004e356f8e5ca685d61c00f79aa26c550e9410e0d1b`) | the same six permissions; **no `CAMERA`** |
| Release APK (`aapt2 dump permissions` / `badging`, sha256 `adee86fb45bccf7bdd522a8202fdc27129f32509d2f3aeadb3b06d9ab8e36f7b`) | the same six permissions; **no `CAMERA`** |
| rc3 APK (device twin; never uploaded or used for billing) | the same five platform/Play permissions plus `app.cutlyra.editor.rc3.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION`; **no `CAMERA`** |
| Release APK manifest tree (`aapt2 dump xmltree`) | string `android.permission.CAMERA` absent |
| Uses-feature (merged manifest) | `android.hardware.camera required="false"`, `android.hardware.microphone required="false"` |
| Package / version / signer | `app.cutlyra.editor`, versionCode `3`, versionName `0.2.0`; upload cert SHA-256 `9001715e20cf3303f14a4a50f2b3ab11550b6543f2bee3158713b88bf5e6bcda` matches release APK, rc3 APK and AAB |

The only runtime dangerous permission requested by app code is `RECORD_AUDIO` for the
optional voiceover; no camera permission is declared, so Android cannot prompt for or
grant camera access. The final rc3 Privacy screen was also read on the 16 KB emulator
and states that Cutlyra does not declare or request `CAMERA`; see
`qa-evidence/final-vc3/device-rc3-check.txt`.

`qa-evidence/data-safety-vc3/` is **superseded**: it recorded the earlier `ff0d3f29`
build that still declared `CAMERA`. Do not cite its permission list for 0.2.0.

### Recheck for billing behaviour (2026-12-30)

Verified against the shipping code in this branch, not against intent:

| Claim | How it was checked | Result |
| --- | --- | --- |
| No payment data reaches Cutlyra | The only fields the native plugin reads from a `Purchase` are `productsList` (product ids), `purchaseState`, `isAcknowledged` and `purchaseToken`. No name, email, address, card or order id is read. | Holds |
| Nothing sensitive is logged | `grep -nE "Log\.|println|System\.out|printStackTrace"` over `CutlyraBillingPlugin.kt` returns nothing; no `console.*` in `apps/mobile/src/pro/` or `packages/native-bridge/src/billing.ts`. | Holds |
| Local footprint is minimal | `cutlyra.pro.entitlement.v1` holds exactly `{schema, pro, source, verifiedAt, purchaseToken}` (`entitlements.ts` `stateToCache`); `cutlyra.pro.brandkits.v1` holds the user's own kits. Both live in WebView localStorage and die with app data. | Holds |
| No new outbound network surface beyond Play | The repo's offline audit (`scripts/offline-audit.mjs`, run by `scripts/invariants.sh`) stays clean; the billing client is Play's own library talking to Play services. | Holds |
| Editing stays offline | `PRO_MONETIZATION.md` §4 + `pro-store` tests: offline/error outcomes never revoke and never gate the editor. | Holds |

**One thing is still open, and it is an owner action.** The public privacy policy
(`apps/web/public/privacy-policy.html`, mirrored in the hosting bundle) currently
describes the **submitted 0.1.1 build**, which declared `CAMERA` and has no billing code,
so it is accurate for that build only. A Pro-enabled submission needs the "Purchases"
paragraph from `PRO_MONETIZATION.md` §5 added **and** the stale camera sentence removed,
then the policy **redeployed**, because `.github/workflows/bun-ci.yml` compares the live
URL's bytes against the committed file and fails the build on any drift. Editing the file
without redeploying would therefore break CI and ship a policy that no longer matches the
app; deploying it changes a public web page. Both are out of scope for an autonomous code
branch, so: **privacy-policy update + redeploy = BLOCKED on owner authorization**, and it
must happen before a Pro build is submitted, not after.

## 5. Owner approval sheet for 0.2.0 / versionCode 3 (Pro candidate)

Owner: confirm each line in addition to reviewing the 0.2.0 answers above. Nothing here
authorizes an upload, rollout or policy deploy.

- [ ] I confirm the 0.2.0 answers: **No data collected or shared by Cutlyra; no ads, no
      accounts; `cutlyra_pro` is a one-time purchase processed by Google Play; the app
      stores only purchase status and purchase token locally for offline entitlement.**
- [ ] I confirm the sensitive-permission statement: **no `CAMERA` permission is declared or
      requested; `RECORD_AUDIO` is requested only for optional voiceover; `INTERNET` and
      `BILLING` serve the local WebView and Play Billing respectively.**
- [ ] I confirm the Payments declaration ("Yes - one one-time digital item") and have
      created `cutlyra_pro` in Play Console.
- [ ] I have reviewed the owner-approval policy patch
      (`docs/release-ops/privacy-policy-purchases.patch`) and authorize applying and
      redeploying it (separate action; not done by the autonomous branch).
- [ ] I confirm the developer/support email, target audience, IARC and independent-security
      answers as they apply to the 0.2.0 listing.
- [ ] I authorize (separately) any internal-testing upload or rollout; nothing in this
      repository authorizes an upload.

Owner decision (date / initials): ____________________
