# Cutlyra - Google Play Data safety declaration

> **Historical 0.1.1 record (2026-12-26).** This describes the submitted 0.1.1 build,
> which declared `CAMERA` and had no billing. For the current 0.2.0 / versionCode 3 Pro
> candidate use `docs/release-ops/DATA_SAFETY_DECLARATION.md` (0.2.0 section) and
> `qa-evidence/final-vc3/`: `CAMERA` was removed in `091d20d1` and is absent from the
> merged release manifest and final APK/AAB; Play Billing is added.

Prepared 2026-12-26 for the `0.1.1` release candidate (source `00e07e3e`, artifact
`cutlyra-0.1.1-00e07e3e.apk`, sha256 `d9d4875658ad48a193381f95663f2d909037607e792de24d08da9edca0e7c79a`).
This is the technical investigation behind the Play Console answers. The owner still
submits the form; nothing here has been uploaded.

## Method

Every claim below was checked against the shipped artifact or the runtime source, not
against earlier paperwork.

| Check | Command / source | Result |
| --- | --- | --- |
| Declared permissions | `aapt2 dump permissions` on the shipped APK | `INTERNET`, `CAMERA`, `RECORD_AUDIO`, `ACCESS_NETWORK_STATE`, `WAKE_LOCK`, plus the app's own non-exported dynamic-receiver permission |
| Backup / debuggable / cleartext | `aapt2 dump xmltree --file AndroidManifest.xml` | `allowBackup=false`, no `android:debuggable`, no `usesCleartextTraffic` exemption |
| Exported components | same | `FirstRunActivity` (launcher UI) and `androidx.profileinstaller.ProfileInstallReceiver` (standard AndroidX, `DUMP`-guarded) only |
| Network endpoints in runtime code | grep for `fetch(`, `XMLHttpRequest`, `WebSocket`, `sendBeacon`, `http://`, `https://` across `apps/mobile/src`, `packages/editor-core/src`, `packages/mobile-ui/src` | 16 URL hits, **all** XML namespaces (`http://www.w3.org/2000/svg`), EDL schema identifiers (`https://cutlyra.dev/schema/edl-v1.json`), or code comments. Zero remote endpoints |
| Runtime `fetch` targets | same grep for `fetch(` | Local only: `./legal/<file>`, the bundled font atlas, and media resolved from `file://` / Capacitor local URIs |
| Third-party SDKs | `apps/mobile/package.json`, `packages/editor-core/package.json`, `app/build.gradle` | `@capacitor/*`, `react`, `react-dom`, `mediabunny`, `opencut-wasm`, `culori`, `eventemitter3`, `soundtouchjs`, AndroidX + `media3`. No analytics, crash-reporting, advertising or attribution SDK |
| Camera use | `NativeBridgePlugin.kt:446-449` requests `camera` **only** when the picker is called with `source: "camera"` | No caller passes `source: "camera"` (grep across `apps/mobile/src` and `packages`), so the manifest declaration is never requested at runtime and Android never shows a camera prompt |
| Microphone use | `NativeBridgePlugin.kt:269-304` | Requested only for a user-initiated voiceover recording; the recording stays in app-private storage |
| Captions | `docs/ANDROID-COMPATIBILITY.md`, bundled `ggml-tiny.en.bin` | whisper.cpp runs on-device; no audio leaves the device |
| Backup / restore | in-app Backup & restore screen | Writes/reads one `.cutlyra-backup` file through Android's Storage Access Framework at the user's chosen location; no cloud service |
| Android cloud backup | `allowBackup=false` in the shipped manifest | Cutlyra data is not uploaded to Google backup |
| Privacy policy shown in-app | `PrivacyScreen` in `apps/mobile/src/app/app-root.tsx` | States offline-first processing, no transmission, no ad/analytics/telemetry SDK, no accounts, on-device captions, local retention/deletion |

## Proposed Play Console answers

**Does your app collect or share any of the required user data types?** → **No.**

That single answer is correct for every category the form lists, and here is why each one is
genuinely "not collected":

- **Personal info, financial info, health, messages, contacts, calendar, web browsing** — no
  account, sign-in, form or SDK asks for or receives them.
- **Location** — no location permission is declared and no location API is called.
- **Photos and videos, audio, files and docs** — the user's chosen media is copied into
  app-private storage for local editing only. It is never transmitted off the device, and it is
  never shared with any third party. On-device processing is explicitly out of scope for
  "collection" under Google's definition, which requires the data to leave the device.
- **App activity, in-app search history, installed apps, other user-generated content** — no
  analytics or event logging exists in the build.
- **App info and performance (crash logs, diagnostics)** — no crash-reporting library and no
  diagnostics upload. Crash data stays in Android's local `logcat`/tombstone buffers.
- **Device or other IDs** — nothing reads or transmits an advertising ID, Android ID, IMEI or
  serial; there is no advertising or attribution SDK.

**Is all of the user data encrypted in transit?** → Not applicable (nothing is transmitted).
If the form insists on an answer because the app declares `INTERNET`, the truthful note is
that no user data is sent anywhere, so there is no in-transit data to protect.

**Do you provide a way for users to request that their data be deleted?** → Not applicable; the
app holds no server-side data. The in-app privacy policy documents the local equivalent
(delete the project, or clear the app's data/uninstall).

**Data types shared with third parties** → none.

**Advertising or marketing** → no ads, no ad SDK.

**App access** → all functionality is available without login; no reviewer credentials needed.

**Target audience** → general creative/video-editing audience, not directed at children.

**Permission notes to include if the form asks** —

1. `RECORD_AUDIO` is requested only when the user starts a voiceover; recordings stay on the
   device.
2. `CAMERA` is declared in the manifest for a code path the interface does not expose; it is
   never requested at runtime, so no camera data is collected. (Stated exactly this way in the
   in-app privacy policy.)
3. `INTERNET` is declared because the app shell is a WebView, but no shipped feature opens a
   remote connection.
4. `ACCESS_NETWORK_STATE` and `WAKE_LOCK` come from platform libraries, not from Cutlyra code.

## Reconciliation with the deployed privacy policy

The in-app policy (`PrivacyScreen`) already makes the same claims this declaration rests on:
offline-first processing, no transmission, no analytics/advertising/telemetry SDK, no accounts,
`CAMERA` declared-but-never-requested, microphone only for voiceover, Android cloud backup
disabled, on-device captions, local retention and deletion. One cosmetic mismatch remains: the
policy text says "The v0.1.0 app offers no camera capture" while the shipped build is `0.1.1`.
The claim is still true of behaviour, but the wording should be made version-neutral in the next
rebuild (it is a web-asset string, so it must be rebuilt into the APK/AAB, not patched in the
console).

## Owner approval sheet

The technical work is done; these are the account-side items only the owner can settle.

| # | Item | Proposed answer | Why it needs the owner |
| --- | --- | --- | --- |
| 1 | "Collects or shares required user data types?" | **No** | Legal attestation in your Play Console account |
| 2 | Privacy policy URL | the URL already on the Play listing for Cutlyra | Must be a live public URL you control; the repository only carries the text |
| 3 | Support contact | the verified developer email on the listing | Account-held detail; not in the repository |
| 4 | Ads declaration | **No ads** | Attestation |
| 5 | Target audience | general audience, not child-directed | Attestation |
| 6 | Content rating questionnaire | answers follow from "no user-generated content is shared, no ads, no purchases" | Attestation, and Play computes the rating |
| 7 | Data deletion request path | "not applicable, no server-side data" | Attestation |

If you approve rows 1, 4, 5 and 7 as written, the Data Safety form is a direct transcription of
this document. Row 2 and 3 need the values only your account has.
