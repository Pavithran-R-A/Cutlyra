# Next action

## Current checkpoint (2026-12-29, after the fourth A23 pass)

The lint/typecheck gate fix is pushed as **`80bba7fa`** and a clean candidate was built from it:

- release APK 106,257,023 B `b7975bd500795c17f5d33fca14d07e2a540d1847c33e33ee73980479473926ef`
- rc3 APK same size `ddc0ae754e20e1ed4b176fd4c2a1855c4bd53937c9855e1bdfff4e736bbd81ac`
- both signed `CN=Cutlyra Play Upload` / `9001715e...bcda`; `source_dirty: false`

That candidate was installed **on the 16 KB emulator with data preserved** (device-side
verification: installed sha256 == `b7975bd5`, commit `80bba7fa`) and requalified:

| Row | Result |
| --- | --- |
| A04 | PASS - editor with a clip and both trim handles selected: 28 interactive nodes, `UNNAMED=0` |
| A12 | PASS with the caveat now explained - see D-058 |
| A21 | PASS on the emulator: reopen, playback, mid-clip split (2.6 s + 6.4 s), export validated, share chooser, persistence across force-stop |
| A23 | **NOT SAFE** - five real findings (D-059..D-063), all fixed locally in the batch after `80bba7fa` |

**The phone is still blocked** and that has not changed: `adb install -r` on
`CIUWEMJBPBDUWC7D` returns `INSTALL_FAILED_USER_RESTRICTED: Install canceled by user`
(retried this cycle against the new rc3). The phone still runs `0c9de27c...9734` from
`0e5ff31c`, which predates every fix in this cycle.

### The one owner action

Developer options -> **Install via USB** (HyperOS revokes it), and turn off
"Verify apps over USB" if it re-blocks. Nothing else is needed; after that, one device
session covers A04/A05/A21/A13 and the A23 hardware rows.

### D-058 - the SIGTRAP now has an explanation

It reproduced on the 16 KB emulator with candidate `b7975bd5` at the exact moment
TalkBack attached to a live WebView: `Fatal signal 5 (SIGTRAP), code 128 (SI_KERNEL)` in
`tid 6236 (MemoryInfra), pid 6206 (.cutlyra.editor)`. All 17 frames are in
TrichromeLibrary `libmonochrome_64.so`; there is no Cutlyra frame in the stack. The same
app then ran 30+ s and navigated Home -> project -> two clips with TalkBack already
attached, with zero further crashes.

So: attach TalkBack **before** launching the app (which is exactly what
`scripts/qa/a05_talkback_stage.sh stage` does), and treat a crash during the attach
itself as a WebView fault, not a Cutlyra one. Never clear the crash buffer before
collecting it - doing that once this cycle destroyed the second occurrence.

### Then, in this order

1. Run **A23 pass 5** against a candidate rebuilt from the D-059..D-063 batch.
2. Rebuild `assembleRelease assembleRc3` with `JAVA_HOME=C:/Users/Pavithran R A/.jdks/jdk-21.0.12.1+1`
   and re-install on the emulator; re-run the journey rows that the batch touches
   (delete path, autosave pause, project list load failure, trim at timeline 0).
3. Build the **AAB** (`bundleRelease`) - it was not built this cycle - and record its sha256.
4. Ask the owner for the Install-via-USB toggle, then: install rc3 with `-r`, verify
   provenance with `scripts/qa/verify_installed_build.py`, re-run A04, then
   `scripts/qa/a05_talkback_stage.sh stage` and hand over for the A05 listening session,
   then A21 and A13 on the phone.
5. Only after that: production signing/Play authorization (owner), store listing, and the
   final independent pass.

### Status

**BLOCKED - NOT RELEASE READY.** A23 is not clean (pass 5 owed), the phone refuses installs,
A05 has no listener yet and the AAB does not exist for the final source. Signing keys
untouched, owner projects intact, nothing published.

### Build recipe that actually works on this host

`JAVA_HOME=C:/Users/Pavithran R A/.jdks/jdk-21.0.12.1+1` is mandatory (JDK 17 on PATH fails
`:capacitor-android:compileReleaseJavaWithJavac` with `invalid source release: 21`).
Keystore env comes from `C:/Users/Pavithran R A/Documents/Cutlyra-Private/Signing/`
(alias `cutlyra-play-upload`). `bash scratch/build-cand.sh` does vite -> cap sync ->
`verify_web_bundle.py` -> `assembleRelease assembleRc3` and prints both sha256s.
