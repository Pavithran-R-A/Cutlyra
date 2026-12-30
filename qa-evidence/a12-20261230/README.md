# A12 — WebView SIGTRAP, bounded retest (2026-12-30)

Defect: D-058 (A12) — process dies with signal 5 (SIGTRAP) when an accessibility
service attaches to a live WebView.

| Item | Value |
| --- | --- |
| Device | `emulator-5554`, `cutlyra_ps16k` AVD |
| Image | `google/sdk_gphone16k_x86_64/emu64xa16k:15/AE3A.240806.043/12960925:userdebug/dev-keys` |
| Page size | 16384 (`getconf PAGE_SIZE`) |
| WebView | `com.google.android.webview` 124.0.6367.219 |
| TrichromeLibrary | `636771938`, `libmonochrome_64.so` BuildId `2fdf3a989203643cc036b36c2d7975dfe53e8ca3` |
| App | `app.cutlyra.editor.rc3`, 0.1.1, versionCode 2, minSdk 29, targetSdk 36 |
| Accessibility service | `com.google.android.marvin.talkback/.TalkBackService` |

## Reproduction (1 crash in 10 attempts)

The one reproduction: app already running (pid 5025), TalkBack enabled while the
WebView was live, then swipe / tap / swipe. Crash at `13:38:02.597`.

```
F libc : Fatal signal 5 (SIGTRAP), code 128 (SI_KERNEL), fault addr 0x0
         in tid 5101 (MemoryInfra), pid 5025 (lyra.editor.rc3)
F DEBUG: pid: 5025, tid: 5101, name: MemoryInfra  >>> app.cutlyra.editor.rc3 <<<
         #00..#14  .../TrichromeLibrary.apk!libmonochrome_64.so (offset 0x8cc000)
         #15 __pthread_start(void*)+58      libc.so
         #16 __start_thread+56              libc.so
```

Full block: `tombstone-reproduced.txt`. Full crash buffer: `crash-buffer.txt`.

## What the tombstone proves

- **17 frames, 0 in application code.** 15 are `libmonochrome_64.so` (WebView), 2 are
  bionic thread startup. No `libcutlyra*`, no Capacitor, no app frame anywhere.
- **No `Abort message:` line.** Chromium emits an abort string for a `LOG(FATAL)` /
  `CHECK` with a streamed message; its absence means `IMMEDIATE_CRASH()`
  (`__builtin_trap()`), i.e. a message-less `CHECK`/`NOTREACHED`/`DCHECK` in release.
- **`rax = 746e756f63666572`** = ASCII `refcount`, the same value recorded in the
  original A12 capture. Consistent with Chromium's own memory-instrumentation state on
  the `MemoryInfra` thread, not with app data.

## Controls (all survived — no crash)

| # | Sequence | Result |
| --- | --- | --- |
| A | TalkBack bound **before** cold launch, wait 25 s | survived, pid unchanged |
| B | detach TalkBack, then re-attach to an already-live WebView | survived |
| C | 5× force-stop + cold launch + swipe/tap/swipe under TalkBack | 0 crashes |
| D | 3 rounds of swipe/tap with TalkBack attached | 0 crashes |

Interpretation: the crash is a low-frequency race inside WebView's accessibility /
memory-infra initialisation, not a deterministic consequence of any app call sequence.
It cannot be triggered on demand from the app, which is why the count is 1/10.

## Deliberately not run

Reproduction on the physical POCO (`CIUWEMJBPBDUWC7D`, Android 13, 4 KB pages) was
**not** attempted: the only known trigger is enabling TalkBack, and changing
accessibility settings on the owner's personal phone is a device-side change that was
not authorized. The POCO runs the same app normally with TalkBack off.

## Uncertainty, stated plainly

- The exact Chromium CHECK that fires is **unknown**: `IMMEDIATE_CRASH` carries no
  message, and decoding `libmonochrome` offsets to functions needs Chromium symbols for
  build `2fdf3a98…` that are not available offline.
- Whether it affects any shipping 16 KB-page **device** is **unknown**. It was never
  observed on 4 KB hardware. 16 KB page support only becomes mandatory for new Play
  uploads targeting Android 15+ on 16 KB devices, so this is a risk to track, not a
  demonstrated customer-facing crash.
- Mitigation is unchanged and unproven at scale: attach the accessibility service before
  launching the app rather than during a live editing session.

Status: **OPEN, external (Chromium/WebView).** No product-code fix is available; the app
recovers cleanly on relaunch (5/5 runs above) and no user data is lost because autosave
runs before the trap.
