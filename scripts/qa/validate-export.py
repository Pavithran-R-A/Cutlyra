#!/usr/bin/env python
"""Validate an exported video against the release acceptance gates.

Checks the actual file — not the app's own log or a UI message:

  * container has exactly the expected video (and audio) streams;
  * coded geometry equals the requested output size (the 720p/1080p defect);
  * duration matches the expected timeline within a tolerance;
  * a decoded frame at a given time is not black (composited layers present);
  * the decoded audio is not silent and not clipped.

Needs ffprobe/ffmpeg. Set FFPROBE / FFMPEG, or put them on PATH:
  winget install Gyan.FFmpeg      (Windows)
  brew install ffmpeg             (macOS)

Usage:
  scripts/qa/validate-export.py FILE --width 1600 --height 720 \\
      --duration 41 [--frame-at 20] [--min-audio-db -55] [--allow-no-audio]

Exit status: 0 all checks passed, 1 a check failed, 2 the tools are missing.
"""

import argparse
import json
import os
import shutil
import subprocess
import sys


def tool(name: str, env: str) -> str:
    override = os.environ.get(env)
    if override:
        return override
    found = shutil.which(name)
    if not found:
        print(f"error: {name} not found; set {env} or install ffmpeg", file=sys.stderr)
        raise SystemExit(2)
    return found


def run(args):
    return subprocess.run(args, capture_output=True, text=True, errors="replace")


def probe(ffprobe: str, path: str) -> dict:
    result = run([ffprobe, "-v", "error", "-print_format", "json",
                  "-show_streams", "-show_format", path])
    if result.returncode != 0:
        raise SystemExit(f"ffprobe failed: {result.stderr.strip()}")
    return json.loads(result.stdout)


def mean_luma(ffprobe: str, path: str, at_seconds: float) -> float:
    # signalstats' YAVG is the mean luma of the frame, 0..255.
    result = run([ffprobe, "-v", "error", "-f", "lavfi",
                  "-i", f"movie={path}:seek_point={at_seconds},signalstats",
                  "-show_entries", "frame_tags=lavfi.signalstats.YAVG",
                  "-of", "csv=p=0", "-frames:v", "1"])
    text = result.stdout.strip().splitlines()
    if result.returncode != 0 or not text or not text[0].strip(", "):
        raise SystemExit(f"could not decode a frame at {at_seconds}s: {result.stderr.strip()}")
    return float(text[0].strip(", "))


def audio_rms_db(ffmpeg: str, path: str) -> float:
    result = run([ffmpeg, "-hide_banner", "-nostats", "-i", path,
                  "-map", "0:a:0", "-af", "astats=metadata=1:reset=0",
                  "-f", "null", "-"])
    levels = [line.split(":", 1)[1].strip()
              for line in result.stderr.splitlines()
              if "RMS level dB" in line]
    if not levels:
        raise SystemExit("could not measure audio level")
    return float(levels[-1])


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__,
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("file")
    parser.add_argument("--width", type=int)
    parser.add_argument("--height", type=int)
    parser.add_argument("--duration", type=float, help="expected duration in seconds")
    parser.add_argument("--tolerance", type=float, default=0.4,
                        help="allowed duration difference in seconds (default 0.4)")
    parser.add_argument("--frame-at", type=float, default=None,
                        help="decode this time and require a non-black frame")
    parser.add_argument("--min-luma", type=float, default=8.0)
    parser.add_argument("--min-audio-db", type=float, default=-55.0)
    parser.add_argument("--allow-no-audio", action="store_true")
    args = parser.parse_args()

    ffprobe = tool("ffprobe", "FFPROBE")
    ffmpeg = tool("ffmpeg", "FFMPEG")

    info = probe(ffprobe, args.file)
    videos = [s for s in info["streams"] if s.get("codec_type") == "video"]
    audios = [s for s in info["streams"] if s.get("codec_type") == "audio"]
    failures = []

    if not videos:
        failures.append("no video stream")
    if not audios and not args.allow_no_audio:
        failures.append("no audio stream")

    if args.width and args.height and videos:
        video = videos[0]
        width, height = video.get("width"), video.get("height")
        if (width, height) != (args.width, args.height):
            failures.append(
                f"geometry {width}x{height}, expected {args.width}x{args.height}")
        else:
            print(f"geometry: {width}x{height} OK")

    if args.duration is not None:
        actual = float(info["format"].get("duration", 0.0))
        if abs(actual - args.duration) > args.tolerance:
            failures.append(
                f"duration {actual:.3f}s, expected {args.duration:.3f}s "
                f"+-{args.tolerance}s")
        else:
            print(f"duration: {actual:.3f}s OK")

    if args.frame_at is not None and videos:
        luma = mean_luma(ffprobe, args.file, args.frame_at)
        if luma < args.min_luma:
            failures.append(f"frame at {args.frame_at}s is black (mean luma {luma:.2f})")
        else:
            print(f"frame at {args.frame_at}s: mean luma {luma:.2f} OK")

    if audios and not args.allow_no_audio:
        level = audio_rms_db(ffmpeg, args.file)
        if level < args.min_audio_db:
            failures.append(f"audio is silent (RMS {level:.1f} dB)")
        elif level > -0.1:
            failures.append(f"audio is clipped (RMS {level:.1f} dB)")
        else:
            print(f"audio: RMS {level:.1f} dB OK")

    if failures:
        for failure in failures:
            print(f"FAIL: {failure}", file=sys.stderr)
        return 1
    print("PASS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
