#!/usr/bin/env python
"""Self-test for scripts/qa/validate-export.py.

Builds known-good and deliberately defective fixtures with ffmpeg, runs the
validator on each, and checks its verdict AND the class of the failure. A
validator that passes everything, or that fails everything, fails here.

Run it wherever ffmpeg and ffprobe exist (a developer machine with ffmpeg, or
any GitHub-hosted runner, which ships both):

  FFPROBE=/path/to/ffprobe FFMPEG=/path/to/ffmpeg \\
      python scripts/qa/test-validate-export.py

Exit status: 0 every case behaved as specified, 1 a case did not,
2 ffmpeg/ffprobe missing.
"""

import os
import shutil
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
VALIDATOR = os.path.join(HERE, "validate-export.py")

MAGENTA = "FF00FF"


def tool(name: str, env: str) -> str:
    override = os.environ.get(env)
    if override and os.path.isfile(override):
        return override
    found = shutil.which(name)
    if not found:
        print(f"error: {name} not found; set {env} or install ffmpeg", file=sys.stderr)
        raise SystemExit(2)
    return found


def build(ffmpeg: str, path: str, *, duration: float, width: int, height: int,
          fps: int = 30, lavfi: str = None, audio: str = "sine",
          extra_vf: str = "", audio_gain: float = 1.0):
    """Encode one fixture: H.264 + AAC MP4."""
    vf = f"scale={width}:{height}" + (f",{extra_vf}" if extra_vf else "")
    source = lavfi or (
        f"testsrc2=size={width}x{height}:rate={fps}:duration={duration}")
    args = [ffmpeg, "-hide_banner", "-v", "error", "-y",
            "-f", "lavfi", "-i", source]
    if audio == "sine":
        args += ["-f", "lavfi", "-i",
                 f"sine=frequency=440:sample_rate=48000:duration={duration}"]
    elif audio == "silent":
        args += ["-f", "lavfi", "-i",
                 f"anullsrc=channel_layout=stereo:sample_rate=48000",
                 "-t", f"{duration}"]
    args += ["-vf", vf, "-c:v", "libx264", "-preset", "ultrafast",
             "-pix_fmt", "yuv420p", "-r", str(fps)]
    if audio != "none":
        args += ["-c:a", "aac", "-b:a", "128k"]
        if audio_gain != 1.0:
            args += ["-af", f"volume={audio_gain}"]
    args += ["-t", f"{duration}", path]
    result = subprocess.run(args, capture_output=True, text=True)
    if result.returncode != 0:
        raise SystemExit(f"fixture build failed for {path}:\n{result.stderr}")


def run_validator(path: str, extra) -> tuple:
    args = [sys.executable, VALIDATOR, path] + extra
    result = subprocess.run(args, capture_output=True, text=True)
    return result.returncode, result.stdout + result.stderr


def main() -> int:
    ffmpeg = tool("ffmpeg", "FFMPEG")
    ffprobe = tool("ffprobe", "FFPROBE")
    os.environ.setdefault("FFMPEG", ffmpeg)
    os.environ.setdefault("FFPROBE", ffprobe)

    work = tempfile.mkdtemp(prefix="cutlyra-validator-")
    failures = []
    try:
        good = os.path.join(work, "good.mp4")
        build(ffmpeg, good, duration=3.0, width=640, height=360)

        overlay = os.path.join(work, "overlay.mp4")
        build(ffmpeg, overlay, duration=3.0, width=640, height=360,
              extra_vf=f"drawbox=x=280:y=140:w=80:h=80:color=magenta@1:t=fill")

        black = os.path.join(work, "black.mp4")
        build(ffmpeg, black, duration=3.0, width=640, height=360,
              lavfi="color=c=black:size=640x360:rate=30:duration=3.0")

        wrong_geometry = os.path.join(work, "wrong_geometry.mp4")
        build(ffmpeg, wrong_geometry, duration=3.0, width=320, height=240)

        wrong_fps = os.path.join(work, "wrong_fps.mp4")
        build(ffmpeg, wrong_fps, duration=3.0, width=640, height=360, fps=25)

        short = os.path.join(work, "short.mp4")
        build(ffmpeg, short, duration=2.0, width=640, height=360)

        silent = os.path.join(work, "silent.mp4")
        build(ffmpeg, silent, duration=3.0, width=640, height=360, audio="silent")

        clipped = os.path.join(work, "clipped.mp4")
        build(ffmpeg, clipped, duration=3.0, width=640, height=360,
              audio_gain=10.0)

        # Video ends halfway while audio runs on: the container duration
        # is the audio's, so a format-only check passes this file. This is
        # the POCO Gate B3 defect shape (video 20.46s / format 41.01s).
        torn_video = os.path.join(work, "torn_video.mp4")
        torn_args = [ffmpeg, "-hide_banner", "-v", "error", "-y",
                     "-f", "lavfi", "-i",
                     "testsrc2=size=640x360:rate=30:duration=1.5",
                     "-f", "lavfi", "-i",
                     "sine=frequency=440:sample_rate=48000:duration=3.0",
                     "-vf", "scale=640:360", "-c:v", "libx264",
                     "-preset", "ultrafast", "-pix_fmt", "yuv420p",
                     "-r", "30", "-c:a", "aac", "-b:a", "128k",
                     "-t", "3.0", torn_video]
        torn_result = subprocess.run(torn_args, capture_output=True, text=True)
        if torn_result.returncode != 0:
            raise SystemExit(
                f"fixture build failed for {torn_video}:\n{torn_result.stderr}")

        no_audio = os.path.join(work, "no_audio.mp4")
        build(ffmpeg, no_audio, duration=3.0, width=640, height=360, audio="none")

        truncated = os.path.join(work, "truncated.mp4")
        with open(good, "rb") as source:
            payload = source.read()
        with open(truncated, "wb") as target:
            target.write(payload[: len(payload) // 3])

        stereo = ["--width", "640", "--height", "360", "--duration", "3",
                  "--fps", "30", "--expect-streams", "2", "--frame-at", "1"]

        cases = [
            # (name, file, extra args, expected exit, expected marker)
            ("good file passes everything", good,
             stereo + ["--audio-start", "0"],
             0, "PASS (basic+integrity+semantic)"),
            ("composited overlay pixel is present", overlay,
             stereo + ["--pixel-at", f"1:320,180={MAGENTA}"],
             0, "pixels at 1.0s"),
            ("black frame fails the semantic class", black,
             stereo + ["--allow-no-audio"],
             1, "FAIL [SEMANTIC]"),
            ("wrong geometry fails the basic class", wrong_geometry,
             stereo,
             1, "FAIL [BASIC]: geometry"),
            ("wrong frame rate fails the basic class", wrong_fps,
             stereo,
             1, "FAIL [BASIC]: frame rate"),
            ("short file fails the basic duration class", short,
             stereo,
             1, "FAIL [BASIC]: duration"),
            ("silent audio fails the semantic class", silent,
             stereo,
             1, "FAIL [SEMANTIC]: audio is silent"),
            ("clipped mix fails the semantic class", clipped,
             stereo,
             1, "clipped"),
            ("video ending early fails the basic class", torn_video,
             stereo,
             1, "FAIL [BASIC]: video stream duration"),
            # The SAME torn file is a legitimate audio-longer project when
            # the intended visual length is stated explicitly: video 1.5s
            # judged against --video-duration 1.5, container 3s expected
            # via --duration. This is the audio-outlasts-visual case the
            # strict --duration-only form would wrongly fail.
            ("audio-longer project passes with explicit visual duration",
             torn_video,
             ["--width", "640", "--height", "360", "--duration", "3",
              "--video-duration", "1.5", "--fps", "30",
              "--expect-streams", "2", "--frame-at", "1"],
             0, "video stream duration: 1.500s OK"),
            # ...but stating the WRONG visual length still fails.
            ("wrong explicit visual duration fails the basic class", torn_video,
             ["--width", "640", "--height", "360", "--duration", "3",
              "--video-duration", "3", "--fps", "30",
              "--expect-streams", "2", "--frame-at", "1"],
             1, "FAIL [BASIC]: video stream duration"),
            ("missing audio stream is caught", no_audio,
             stereo,
             1, "no audio stream"),
            ("expected overlay colour missing", good,
             stereo + ["--pixel-at", f"1:320,180={MAGENTA}"],
             1, "FAIL [SEMANTIC]: at 1.0s expected"),
            ("truncated file is not a readable media file", truncated,
             ["--no-decode", "--width", "640", "--height", "360"],
             1, "not a readable media file"),
        ]

        for name, path, extra, expected_code, marker in cases:
            code, output = run_validator(path, extra)
            ok = code == expected_code and marker in output
            print(f"{'ok  ' if ok else 'FAIL'} {name} (exit {code})")
            if not ok:
                failures.append((name, expected_code, marker, output))

        # Missing tools must exit 2, not silently pass.
        env = dict(os.environ, FFPROBE=os.path.join(work, "missing-ffprobe"))
        result = subprocess.run([sys.executable, VALIDATOR, good],
                                capture_output=True, text=True, env=env)
        ok = result.returncode == 2
        print(f"{'ok  ' if ok else 'FAIL'} missing ffprobe exits 2 (exit {result.returncode})")
        if not ok:
            failures.append(("missing tool", 2, "", result.stdout + result.stderr))

    finally:
        shutil.rmtree(work, ignore_errors=True)

    if failures:
        for name, expected, marker, output in failures:
            print(f"\n--- {name}: expected exit {expected} and '{marker}'", file=sys.stderr)
            print(output, file=sys.stderr)
        return 1
    print("ALL VALIDATOR CASES PASS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
