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
