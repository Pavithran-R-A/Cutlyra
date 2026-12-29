# 16 KB page-size qualification (release candidate `00e07e3e`)

Android 15+ devices may use 16 KB memory pages, and Play requires apps to be
compatible. This records exactly what was verified, how, and what could not be.

## Static compliance — PASS

| Check | Command | Result |
| --- | --- | --- |
| Every native library in the shipped APK | `unzip -l` then `llvm-readelf -l` per lib | only two: `lib/arm64-v8a/libcutlyra_whisper.so`, `lib/x86_64/libcutlyra_whisper.so`. Both LOAD segments `0x4000` for every PT_LOAD |
| Same, from the shipped AAB | `unzip` `base/lib/*` then `llvm-readelf -l` | both ABIs `0x4000` (unchanged from the previous candidate) |
| APK ZIP alignment, 4-byte | `zipalign -c 4` | "Verification successful" |
| APK ZIP alignment, 16 KB pages | `zipalign -c -P 16 4` | "Verification successful" |
| AAB declares 16 KB alignment | `bundletool dump config --bundle=…` (bundletool 1.18.3) | `uncompressNativeLibraries: { enabled: true, alignment: "PAGE_ALIGNMENT_16K" }` |
| APKs generated from the production AAB | `bundletool build-apks --mode=universal` on the shipped AAB, then the same checks on the generated `universal.apk` | `zipalign -c -P 16 4` → "Verification successful"; both ABIs `0x4000`; model hash `921e4cf8…20b1f` unchanged |
| Native dependency compatibility | the only shipped native code is whisper.cpp built by this repo with NDK 27.2.12479018; no prebuilt third-party `.so` enters the APK | no unaligned vendor blob to worry about |

The AAB-derived APK is the important row: Play builds its APKs from the bundle,
so verifying the bundle's own configuration and a bundletool-generated APK is
verification of what ships, not of a local Gradle output.

## Runtime compliance — environment OBTAINED, journey PARTIAL

An earlier revision of this document claimed 16 KB testing needs an arm64 host.
That was incorrect: Google publishes **x86_64** 16 KB images, and `sdkmanager
--list` on this Windows host shows them available, including

```
system-images;android-35;google_apis_ps16k;x86_64          (available)
system-images;android-35;google_apis_playstore_ps16k;x86_64 (available)
system-images;android-37.0;google_apis_playstore_ps16k;x86_64 (already installed, 2.9 GB)
```

What was actually true, measured:

| Attempt | Result |
| --- | --- |
| Running `cutlyra_ci35` (ordinary API 35 `google_apis` image) | `getconf PAGE_SIZE` → **4096**, so it is not a 16 KB environment and booting it proves nothing |
| AVD from the already-installed `android-37.0;google_apis_playstore_ps16k;x86_64` on emulator 36.6.11.0, swiftshader, cold boot | never reached `device` state after ~7 minutes; the log ends mid-bluetooth-config with no fatal error. Abandoned rather than assumed to work |
| `system-images;android-35;google_apis_ps16k;x86_64` (3.8 GB from sdkmanager) | **BOOTED, `getconf PAGE_SIZE` → 16384**. Production APK installs (Success) and launches; FirstRun and projects screen render; zero page-size faults in logcat; the app never appears in the crash buffer. The only crash in the buffer is `com.google.android.gms.persistent` (Play Services `ReferenceQueueDaemon` NPE), a platform process |

So the original blocker was an environment/boot problem for one image, not an
architecture limitation, and it was solved by downloading the API 35 x86_64 ps16k
image. Runtime is now **PARTIAL**: the 16 KB environment exists and the artifact
installs, launches and renders on it, but the full journey (create, import, edit,
preview, transcription, export, reopen) has not been driven to completion there yet.
The remaining gap is test-execution, not environment availability.

Hard-coded 4096 assumptions were also checked: the app's own native code is
whisper.cpp plus Capacitor's stock bridge, and the only page-size-sensitive
surface would be mmap alignment inside whisper.cpp, which is built by this repo
against NDK 27.2.12479018 with the same `-Wl,-z,max-page-size=16384` alignment
already proven in the ELF headers.

## Static compliance — PASS
| Check | Command | Result |
| --- | --- | --- |
| Every native library in the shipped APK | `unzip -l` then `llvm-readelf -l` per lib | only two: `lib/arm64-v8a/libcutlyra_whisper.so`, `lib/x86_64/libcutlyra_whisper.so`. Both LOAD segments `0x4000` for every PT_LOAD |
| Same, from the shipped AAB | `unzip` `base/lib/*` then `llvm-readelf -l` | both ABIs `0x4000` (unchanged from the previous candidate) |
| APK ZIP alignment, 4-byte | `zipalign -c 4` | "Verification successful" |
| APK ZIP alignment, 16 KB pages | `zipalign -c -P 16 4` | "Verification successful" |
| AAB declares 16 KB alignment | `bundletool dump config --bundle=…` (bundletool 1.18.3) | `uncompressNativeLibraries: { enabled: true, alignment: "PAGE_ALIGNMENT_16K" }` |
| APKs generated from the production AAB | `bundletool build-apks --mode=universal` on the shipped AAB, then the same checks on the generated `universal.apk` | `zipalign -c -P 16 4` → "Verification successful"; both ABIs `0x4000`; model hash `921e4cf8…20b1f` unchanged |
| Native dependency compatibility | the only shipped native code is whisper.cpp built by this repo with NDK 27.2.12479018; no prebuilt third-party `.so` enters the APK | no unaligned vendor blob to worry about |

The AAB-derived APK is the important row: Play builds its APKs from the bundle,
so verifying the bundle's own configuration and a bundletool-generated APK is
verification of what ships, not of a local Gradle output.

## Runtime compliance — NOT RUN, with the exact reason

A 16 KB environment requires an **arm64 host with a 16 KB system image**. This
host is Windows on x86_64, and the only installed images are:

```
system-images/android-35/x86_64
system-images/android-36/x86_64
system-images/android-37.0/x86_64
```

Google publishes the 16 KB emulator image as an arm64-only (`google_apis_playstore_ps16k`)
variant, so it cannot run here. Confirmed on the running API 35 emulator:

```
$ adb -s emulator-5554 shell getconf PAGE_SIZE
4096
```

That is the documented distinction the release gate asks for: **static alignment
verification is PASS, runtime 16 KB verification is NOT RUN** rather than being
silently upgraded to a pass because an Android 15 emulator booted. Boot happens
to succeed on a 4 KB image either way, so "the app started on API 35" says
nothing about 16 KB.

## What would close the runtime half

One of:

- an arm64 mac or Linux host with `system-images;android-35;google_apis_playstore_ps16k;arm64-v8a`;
- a physical 16 KB device (`getconf PAGE_SIZE` → 16384);
- an authorized remote 16 KB test environment.

Any of them runs the same representative workflow this candidate already
qualifies elsewhere (startup, import, edit, preview, transcription, export,
reopen) and records `getconf PAGE_SIZE = 16384` in the evidence.

## 2026-12-29 — first 16 KB runtime evidence, and where the SIGTRAP lives

The image the gap above asked for was already on this machine:
`sdk_gphone16k_x86_64` (API 35) reports `getconf PAGE_SIZE` -> **16384**. The
runtime half is therefore not blocked by hardware; the earlier note was wrong
about that and is corrected here.

Run on that image, candidate `3aa3a0508a93` (`app.cutlyra.editor.rc3`,
sha256 `8f949e2da4fd7311d322664f4c6a2c8da412d1a4907ccfd45a505d94f8e6dc4d`):

- install `Success`, cold start, first-run gate, home, and Pro screen navigation
  all worked; the app process was alive and responsive afterwards.
- the WebView bundle identity was verified inside the installed APK
  (`verify_web_bundle.py apk` -> OK for the exact commit).

**The SIGTRAP reproduces, and it is not in Cutlyra code.** The crash buffer
contains the same signature for two different builds (the `app.cutlyra.editor`
0.1.1 install and the rc3 candidate):

```
signal 5 (SIGTRAP), code 128 (SI_KERNEL)
page size: 16384 bytes
name: MemoryInfra  >>> app.cutlyra.editor.rc3 <<<
#00..#14  TrichromeLibrary.apk!libmonochrome_64.so
```

The faulting thread is **Chromium's `MemoryInfra`**, inside the emulator's
Trichrome/WebView library, on a 16 KB image. No Cutlyra frame appears in any
backtrace. So the current best explanation is a WebView/16 KB interaction in
this emulator image, not an app defect — but it is still *unproven*: one image
and two samples cannot distinguish "Chromium bug on x86_64 page-size 16 KB"
from "this app triggers it".

What would settle it: the same workflow on a 16 KB image with a different
WebView version (or a physical 16 KB device). Evidence:
`qa-evidence/pro-monetization-20261229/02-crash-buffer-16kb.txt`.
