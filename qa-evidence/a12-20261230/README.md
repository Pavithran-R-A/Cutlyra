# A12 — WebView SIGTRAP, bounded retest (2026-12-30)

Defect: D-058 (A12) — process dies with signal 5 (SIGTRAP) while an accessibility
service is active.

| Item | Value |
| --- | --- |
| Device | `emulator-5554`, `cutlyra_ps16k` AVD |
| Image | `google/sdk_gphone16k_x86_64/emu64xa16k:15/AE3A.240806.043/12960925:userdebug/dev-keys` |
| Page size | 16384 (`getconf PAGE_SIZE`) |
| WebView | `com.google.android.webview` 124.0.6367.219 |
| TrichromeLibrary | `636771938`, `libmonochrome_64.so` BuildId `2fdf3a989203643cc036b36c2d7975dfe53e8ca3` |
| App | `app.cutlyra.editor.rc3`, 0.1.1, versionCode 2, minSdk 29, targetSdk 36 |
| Accessibility service | `com.google.android.marvin.talkback/.TalkBackService` |

## Reproduction (3 crashes in about 12 app launches)

Three separate crashes were captured in this session, all with an **identical** fault
signature: same 15 `libmonochrome_64.so` PCs, same two bionic frames, same thread.

| pid | when | state at the time |
| --- | --- | --- |
| 5025 | `13:38:02` | app already running; TalkBack enabled while the WebView was live, then swipe / tap / swipe |
| 6898 | after a scripted 5× launch loop | TalkBack still enabled |
| 3954 | `14:06:43` | **cold start with TalkBack already enabled** (auto-started at boot) |

The third one matters: it breaks the earlier assumption that attaching TalkBack *before*
launch is a safe mitigation. A second, reachable detail: at `14:06:25`, 18 seconds before
the app died, **TalkBack itself SIGSEGV'd**
(`Fatal signal 11 (SIGSEGV), code 1, tid FinalizerDaemon, pid marvin.talkback`), so the
accessibility host process is not stable on this image either.

```
F libc : Fatal signal 5 (SIGTRAP), code 128 (SI_KERNEL), fault addr 0x0
         in tid 5101 (MemoryInfra), pid 5025 (lyra.editor.rc3)
F DEBUG: pid: 5025, tid: 5101, name: MemoryInfra  >>> app.cutlyra.editor.rc3 <<<
         #00..#14  .../TrichromeLibrary.apk!libmonochrome_64.so (offset 0x8cc000)
         #15 __pthread_start(void*)+58      libc.so
         #16 __start_thread+56              libc.so
```

Evidence files: `tombstone-reproduced.txt` (pid 5025),
`tombstone-coldstart-with-talkback.txt` (pid 3954), `crash-buffer.txt`.

## What the tombstone proves

- **17 frames, 0 in application code.** 15 are `libmonochrome_64.so` (WebView), 2 are
  bionic thread startup. No `libcutlyra*`, no Capacitor, no app frame anywhere.
- **No `Abort message:` line.** Chromium emits an abort string for a `LOG(FATAL)` /
  `CHECK` with a streamed message; its absence means `IMMEDIATE_CRASH()`
  (`__builtin_trap()`), i.e. a message-less `CHECK`/`NOTREACHED` in release.
- **`rax = 746e756f63666572`** = ASCII `refcount`, the same value recorded in the original
  A12 capture, consistent with Chromium's own memory instrumentation on the
  `MemoryInfra` thread rather than with app data.
- **The fault instruction is identical every time** (`#00 pc 0x3edc194`), so this is one
  deterministic fault site with an intermittent trigger, not a family of unrelated bugs.

## Controls

| # | Sequence | Result |
| --- | --- | --- |
| A | TalkBack bound **before** cold launch, wait 25 s | survived *that* launch |
| B | detach TalkBack, then re-attach to an already-live WebView | survived |
| C | 5× force-stop + cold launch + swipe/tap/swipe under TalkBack | 0 crashes *during the loop* |
| D | 3 rounds of swipe/tap with TalkBack attached | 0 crashes |

Interpretation: the crash is an intermittent race inside WebView's accessibility /
memory-infra startup, not a deterministic consequence of an app call sequence. Control A
surviving once was **not** a mitigation — pid 3954 later died on a cold start with
TalkBack already enabled, so "attach before launch" is withdrawn as a mitigation claim.
The controls do show that no app-level call sequence reliably triggers it, and that every
crash lands on the same instruction inside WebView.

## Deliberately not run

Reproduction on the physical POCO (`CIUWEMJBPBDUWC7D`, Android 13, 4 KB pages) was
**not** attempted: the only known trigger is enabling TalkBack, and changing accessibility
settings on the owner's personal phone is a device-side change that was not authorized.
(The POCO was also back to `adb` state `offline` for most of this session; it recovered
once and dropped again.)

## Uncertainty, stated plainly

- The exact Chromium CHECK that fires is **unknown**: `IMMEDIATE_CRASH` carries no
  message, and decoding `libmonochrome` offsets to functions needs Chromium symbols for
  build `2fdf3a98…` that are not available offline.
- Whether it affects any shipping 16 KB-page **device** is **unknown**. It was never
  observed on 4 KB hardware. 16 KB page support only becomes mandatory for new Play
  uploads when targeting Android 15+ on 16 KB devices, so this is a risk to track, not a
  demonstrated customer-facing crash.
- No mitigation is claimed: attaching the service before launch did not prevent the
  cold-start crash (pid 3954).

Status: **OPEN, external (Chromium/WebView).** No product-code fix is available. Nothing
is lost to the user: autosave runs before the trap, and relaunch is clean (5/5 runs
above).
