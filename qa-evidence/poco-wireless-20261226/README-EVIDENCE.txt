POCO wireless-debugging session — 2026-12-26
===========================================
Link      : Wireless debugging, paired via `adb pair 192.168.0.102:38793 926473`
            (mDNS _adb-tls-pairing), then `adb connect 192.168.0.102:41553`
            discovered as _adb-tls-connect._tcp. `adb shell echo ok` -> ok.
            USB on this cable is unusable (device re-enumerates as PID_0000).
Candidate : app.cutlyra.editor.rc3, installed 15:02:12
            sha256 3fd4e5bd87b0fe371d549bf233785c850669f1a7905d475c986183fb21152b43
            web bundle e34d9798, signer 9001715e...e6bcda (CN=Cutlyra Play Upload)

D-033 on hardware, NEW BUILD — PASS
  projects screen: 12 named nodes, all three preserved projects listed
                   (0:00 Project 2, 10:00 Project 1 x2)
  editor         : 27 clickable / 7 zero-area / **0 unlabeled**
                   `ToggleButton 'Fullscreen preview'` named
  crash buffer   : 0 entries for app.cutlyra

Compare with the SAME device on the stale build (00e07e3e, 2026-12-25): 27
clickable / 1 unlabeled, the unnamed node being the timeline clip. The clip now
carries a name, which is what commit 22815d72 fixed and what the emulator already
showed at 36/0.

Still NOT RUN on this link: TalkBack listening pass, D-010 refusal, final
customer journey, export validation. The link works; those need a longer session.
