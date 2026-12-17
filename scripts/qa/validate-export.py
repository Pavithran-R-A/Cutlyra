#!/usr/bin/env python
"""Qualify an exported video file against the release acceptance gates.

This checks the FILE, not the app's log and not a UI message. It separates
what it actually proves into three classes, and says which class failed:

  BASIC (container)
    * stream count and stream kinds;
    * coded geometry exactly as requested (the 720p/1080p defect);
    * frame rate as requested;
    * container duration within tolerance;
    * the VIDEO STREAM's own duration within tolerance of the requested
      duration — the container duration alone is the max over streams,
      so a file whose video ends halfway (audio running on underneath)
      used to PASS here. When a video duration is requested it is also
      checked against the container duration itself, so the two streams
      cannot drift apart undetected. `--video-duration` states the
      intended VISUAL length explicitly, so a project where audio
      legitimately extends beyond the last visual element (a muted or
      removed visual tail, an audio-only outro) is judged on its video
      stream, not forced to match the longer container. Without it,
      `--duration` keeps its strict both-streams meaning.

  INTEGRITY
    * the whole file decodes without an error (`ffmpeg -xerror -fps_mode vfr`),
      which a broken muxer or a truncated file fails. `vfr` keeps the file's
      own variable timestamps: the exporter preserves source cadence by
      design (see docs/qa/EXPORT_LIFECYCLE_QUALIFICATION.md), and the default
      CFR re-grid rejects valid VFR files whose mixed cadences collide on one
      output grid tick.

  SEMANTIC (what the pixels and samples actually are)
    * a decoded frame is not black (no missing layer at all);
    * an expected colour is present at a given time and place — this is
      what proves a transition layer or an overlay really is composed
      (a non-black frame does NOT prove it);
    * audio is present, starts when it should, and is in sync with video;
    * audio is not silent (RMS) and not clipped (sample PEAK near 0 dBFS,
      which an average RMS measurement hides).

A run may pass BASIC and INTEGRITY while failing SEMANTIC; the exit status
and the printed summary keep the difference visible.

Needs ffprobe and ffmpeg. Set FFPROBE / FFMPEG, or put them on PATH:
  winget install Gyan.FFmpeg      (Windows)
  brew install ffmpeg             (macOS)

Usage:
  scripts/qa/validate-export.py FILE --width 1600 --height 720 \\
      --duration 41 --fps 30 --expect-streams 2 \\
      --pixel-at 20:800,360=E81C2A \\
      --audio-start 0.0

Exit status: 0 all requested checks passed, 1 a check failed,
2 the tools are missing.
"""

import argparse
import json
import os
import re
import shutil
import subprocess
import sys


# ---------------------------------------------------------------- tools


def tool(name: str, env: str) -> str:
    override = os.environ.get(env)
    if override:
        if not os.path.isfile(override):
            print(f"error: {env}={override} does not exist", file=sys.stderr)
            raise SystemExit(2)
        return override
    found = shutil.which(name)
    if not found:
        print(f"error: {name} not found; set {env} or install ffmpeg", file=sys.stderr)
        raise SystemExit(2)
    return found


def run(args):
    return subprocess.run(args, capture_output=True, text=True, errors="replace")


def run_bytes(args):
    return subprocess.run(args, capture_output=True)


# ---------------------------------------------------------------- probe


def probe(ffprobe: str, path: str) -> dict:
    result = run([ffprobe, "-v", "error", "-print_format", "json",
                  "-show_streams", "-show_format", path])
    if result.returncode != 0:
        raise SystemExit(f"ffprobe failed: {result.stderr.strip()}")
    return json.loads(result.stdout)


def fps_of(video: dict) -> float:
    for key in ("avg_frame_rate", "r_frame_rate"):
        raw = video.get(key) or ""
        if "/" in raw:
            num, _, den = raw.partition("/")
            try:
                num, den = float(num), float(den)
            except ValueError:
                continue
            if den > 0 and num > 0:
                return num / den
    return 0.0


# ---------------------------------------------------------------- pixels


def grab_region(ffmpeg: str, path: str, at_seconds: float,
                width: int, height: int, x: int, y: int) -> bytes:
    result = run_bytes([
        ffmpeg, "-v", "error", "-ss", f"{at_seconds:.3f}", "-i", path,
        "-frames:v", "1", "-vf", f"crop={width}:{height}:{x}:{y}",
        "-f", "rawvideo", "-pix_fmt", "rgb24", "-",
    ])
    return result.stdout


def mean_rgb(pixels: bytes):
    if not pixels:
        return None
    count = len(pixels) // 3
    if count == 0:
        return None
    r = sum(pixels[0::3]) / count
    g = sum(pixels[1::3]) / count
    b = sum(pixels[2::3]) / count
    return (r, g, b)


def parse_hex(color: str):
    value = color.lstrip("#")
    if len(value) != 6:
        raise SystemExit(f"bad colour '{color}'; expected RRGGBB")
    return tuple(int(value[i:i + 2], 16) for i in (0, 2, 4))


def parse_pixel_at(spec: str):
    """TIME:X,Y=RRGGBB"""
    try:
        time_part, rest = spec.split(":", 1)
        point, color = rest.split("=", 1)
        x_part, y_part = point.split(",", 1)
        return float(time_part), int(x_part), int(y_part), parse_hex(color)
    except ValueError:
        raise SystemExit(f"bad --pixel-at '{spec}'; expected TIME:X,Y=RRGGBB")


# ---------------------------------------------------------------- audio


def audio_levels(ffmpeg: str, path: str):
    """(rms_db, peak_db, first_sound_seconds) for the first audio stream."""
    result = run([ffmpeg, "-hide_banner", "-nostats", "-i", path,
                  "-map", "0:a:0", "-af",
                  "astats=metadata=1:reset=0,silencedetect=noise=-50dB:d=0.1",
                  "-f", "null", "-"])
    rms = [line.split(":", 1)[1].strip()
           for line in result.stderr.splitlines() if "RMS level dB" in line]
    peak = [line.split(":", 1)[1].strip()
            for line in result.stderr.splitlines() if "Peak level dB" in line]
    starts = [float(m) for m in re.findall(r"silence_end: ([-0-9.]+)", result.stderr)]
    silence_starts = [float(m) for m in re.findall(r"silence_start: ([-0-9.]+)", result.stderr)]
    if starts:
        first = starts[0]
    elif silence_starts and abs(silence_starts[0]) < 0.01:
        # The stream opens with silence and never leaves it: nothing audible.
        first = None
    else:
        # No leading silence at all: sound starts with the file.
        first = 0.0
    if not rms and not peak:
        return None
    return (
        float(rms[-1]) if rms else None,
        float(peak[-1]) if peak else None,
        first,
    )


# ---------------------------------------------------------------- checks


def main() -> int:
    parser = argparse.ArgumentParser(
        description=__doc__,
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    parser.add_argument("file")
    parser.add_argument("--width", type=int)
    parser.add_argument("--height", type=int)
    parser.add_argument("--fps", type=float, help="expected frame rate")
    parser.add_argument("--fps-tolerance", type=float, default=0.5,
                        help="allowed frame-rate difference (default 0.5 fps)")
    parser.add_argument("--expect-streams", type=int,
                        help="expected total stream count")
    parser.add_argument("--duration", type=float, help="expected duration in seconds")
    parser.add_argument("--video-duration", type=float,
                        help="expected VIDEO stream duration in seconds; "
                             "overrides the video-vs-container equality check "
                             "so audio may legitimately run longer")
    parser.add_argument("--tolerance", type=float, default=0.4,
                        help="allowed duration difference in seconds (default 0.4)")
    parser.add_argument("--no-decode", action="store_true",
                        help="skip the full-file decode check")
    parser.add_argument("--frame-at", type=float, default=None,
                        help="decode this time and require a non-black frame")
    parser.add_argument("--min-luma", type=float, default=8.0)
    parser.add_argument("--pixel-at", action="append", default=[],
                        metavar="TIME:X,Y=RRGGBB",
                        help="require this colour at this point (repeatable)")
    parser.add_argument("--pixel-region", type=int, default=40,
                        help="side of the square sampled around each point (default 40)")
    parser.add_argument("--pixel-tolerance", type=float, default=40.0,
                        help="allowed mean channel difference (default 40)")
    parser.add_argument("--min-audio-db", type=float, default=-55.0)
    parser.add_argument("--max-peak-db", type=float, default=-0.1,
                        help="peak above this means the mix is clipped (-0.1 dBFS)")
    parser.add_argument("--audio-start", type=float, default=None,
                        help="expected time of the first audible sample")
    parser.add_argument("--audio-start-tolerance", type=float, default=0.15)
    parser.add_argument("--allow-no-audio", action="store_true")
    args = parser.parse_args()

    ffprobe = tool("ffprobe", "FFPROBE")
    ffmpeg = tool("ffmpeg", "FFMPEG")

    try:
        info = probe(ffprobe, args.file)
    except SystemExit:
        # A truncated or unreadable file is a real failure, not a usage error
        # and not a missing tool: report it in the basic class.
        print("FAIL [BASIC]: not a readable media file", file=sys.stderr)
        return 1
    videos = [s for s in info["streams"] if s.get("codec_type") == "video"]
    audios = [s for s in info["streams"] if s.get("codec_type") == "audio"]

    basic = []
    integrity = []
    semantic = []

    # ---- BASIC: container
    if not videos:
        basic.append("no video stream")
    if args.expect_streams is not None:
        if len(info["streams"]) != args.expect_streams:
            basic.append(
                f"{len(info['streams'])} streams, expected {args.expect_streams}")
        else:
            print(f"streams: {len(info['streams'])} OK")

    if args.width and args.height and videos:
        video = videos[0]
        width, height = video.get("width"), video.get("height")
        if (width, height) != (args.width, args.height):
            basic.append(
                f"geometry {width}x{height}, expected {args.width}x{args.height}")
        else:
            print(f"geometry: {width}x{height} OK")

    if args.fps is not None and videos:
        actual_fps = fps_of(videos[0])
        if actual_fps <= 0:
            basic.append("frame rate not readable")
        elif abs(actual_fps - args.fps) > args.fps_tolerance:
            basic.append(
                f"frame rate {actual_fps:.3f}, expected {args.fps:.3f} "
                f"+-{args.fps_tolerance}")
        else:
            print(f"frame rate: {actual_fps:.3f} OK")

    if args.duration is not None:
        actual = float(info["format"].get("duration", 0.0))
        if abs(actual - args.duration) > args.tolerance:
            basic.append(
                f"duration {actual:.3f}s, expected {args.duration:.3f}s "
                f"+-{args.tolerance}s")
        else:
            print(f"duration: {actual:.3f}s OK")
        # The container duration is the LONGEST stream's duration, so the
        # check above passes a file whose video track ends halfway while
        # audio keeps playing (POCO Gate B3 defect: video 20.46s, audio
        # and format 41.01s — this validator wrongly PASSed it). Require
        # the video stream itself to reach the requested duration.
        #
        # --video-duration states the INTENDED visual length explicitly.
        # When it is given, the video stream is judged against IT rather
        # than against --duration/container: audio may then legitimately
        # run longer than the last visual element (e.g. an audio-only
        # outro, or speech whose visual tail was trimmed). Without it,
        # --duration keeps its strict meaning and the video stream must
        # also end together with the container.
        expected_video = args.video_duration
        if expected_video is None:
            expected_video = args.duration
        if videos:
            video_duration_raw = videos[0].get("duration")
            if video_duration_raw is None:
                basic.append("video stream duration not readable")
            else:
                video_duration = float(video_duration_raw)
                if abs(video_duration - expected_video) > args.tolerance:
                    basic.append(
                        f"video stream duration {video_duration:.3f}s, "
                        f"expected {expected_video:.3f}s "
                        f"+-{args.tolerance}s (container duration is "
                        f"{actual:.3f}s)")
                elif args.video_duration is None and abs(video_duration - actual) > args.tolerance:
                    basic.append(
                        f"video stream ends at {video_duration:.3f}s but the "
                        f"container ends at {actual:.3f}s "
                        f"(difference beyond {args.tolerance}s)")
                else:
                    print(f"video stream duration: {video_duration:.3f}s OK")

    elif args.video_duration is not None:
        # Visual length stated on its own (no --duration): judge the
        # video stream against it, and require only that the container
        # is at least that long — audio may legitimately run on.
        if videos:
            video_duration_raw = videos[0].get("duration")
            if video_duration_raw is None:
                basic.append("video stream duration not readable")
            else:
                video_duration = float(video_duration_raw)
                actual = float(info["format"].get("duration", 0.0))
                if abs(video_duration - args.video_duration) > args.tolerance:
                    basic.append(
                        f"video stream duration {video_duration:.3f}s, "
                        f"expected {args.video_duration:.3f}s "
                        f"+-{args.tolerance}s (container duration is "
                        f"{actual:.3f}s)")
                elif actual < video_duration - args.tolerance:
                    basic.append(
                        f"container ends at {actual:.3f}s before the video "
                        f"stream ends at {video_duration:.3f}s")
                else:
                    print(f"video stream duration: {video_duration:.3f}s OK")

    # ---- INTEGRITY: full decode
    if not args.no_decode:
        decoded = run([ffmpeg, "-v", "error", "-xerror", "-i", args.file,
                       "-fps_mode", "vfr", "-f", "null", "-"])
        errors = [line for line in decoded.stderr.splitlines() if line.strip()]
        if decoded.returncode != 0 or errors:
            detail = errors[0] if errors else f"exit {decoded.returncode}"
            integrity.append(f"full decode reported errors: {detail}")
        else:
            print("decode: whole file decoded without errors OK")

    # ---- SEMANTIC: video content
    pixel_specs = [parse_pixel_at(spec) for spec in args.pixel_at]
    if args.frame_at is not None and videos:
        # Mean luma from a decoded 320-wide centre sample.
        width = videos[0].get("width") or 0
        height = videos[0].get("height") or 0
        cw = min(160, width)
        ch = min(90, height)
        x = max(0, (width - cw) // 2)
        y = max(0, (height - ch) // 2)
        rgb = mean_rgb(grab_region(ffmpeg, args.file, args.frame_at, cw, ch, x, y))
        if rgb is None:
            semantic.append(f"no frame decodable at {args.frame_at}s")
        else:
            luma = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]
            if luma < args.min_luma:
                semantic.append(
                    f"frame at {args.frame_at}s is black (mean luma {luma:.2f})")
            else:
                print(f"frame at {args.frame_at}s: mean luma {luma:.2f} OK")

    for at_seconds, x, y, expected in pixel_specs:
        side = args.pixel_region
        rgb = mean_rgb(grab_region(ffmpeg, args.file, at_seconds, side, side,
                                   max(0, x - side // 2), max(0, y - side // 2)))
        if rgb is None:
            semantic.append(f"no frame decodable at {at_seconds}s")
            continue
        diff = max(abs(rgb[i] - expected[i]) for i in range(3))
        label = "0x%02x%02x%02x" % expected
        if diff > args.pixel_tolerance:
            semantic.append(
                f"at {at_seconds}s expected {label}, got "
                f"({rgb[0]:.0f},{rgb[1]:.0f},{rgb[2]:.0f})")
        else:
            print(f"pixels at {at_seconds}s: {label} OK (diff {diff:.0f})")

    # ---- SEMANTIC: audio
    if not audios and not args.allow_no_audio:
        semantic.append("no audio stream")
    if audios and not args.allow_no_audio:
        levels = audio_levels(ffmpeg, args.file)
        if levels is None:
            semantic.append("could not measure audio")
        else:
            rms, peak, first = levels
            if rms is not None and rms < args.min_audio_db:
                semantic.append(f"audio is silent (RMS {rms:.1f} dB)")
            elif rms is not None:
                print(f"audio RMS: {rms:.1f} dB OK")
            if peak is not None and peak > args.max_peak_db:
                semantic.append(
                    f"audio is clipped (peak {peak:.2f} dBFS > "
                    f"{args.max_peak_db} dBFS)")
            elif peak is not None:
                print(f"audio peak: {peak:.2f} dBFS OK")
            if args.audio_start is not None:
                if first is None:
                    semantic.append(
                        f"expected audible audio at {args.audio_start}s, heard none")
                elif abs(first - args.audio_start) > args.audio_start_tolerance:
                    semantic.append(
                        f"audio starts at {first:.3f}s, expected "
                        f"{args.audio_start:.3f}s "
                        f"+-{args.audio_start_tolerance}")
                else:
                    print(f"audio start: {first:.3f}s OK")

    # ---- summary
    failed = basic + integrity + semantic
    if failed:
        for label, items in (("BASIC", basic), ("INTEGRITY", integrity),
                             ("SEMANTIC", semantic)):
            for item in items:
                print(f"FAIL [{label}]: {item}", file=sys.stderr)
        return 1
    passed = ["basic"]
    if not args.no_decode:
        passed.append("integrity")
    if pixel_specs or args.frame_at is not None or (audios and not args.allow_no_audio):
        passed.append("semantic")
    print("PASS (" + "+".join(passed) + ")")
    return 0


if __name__ == "__main__":
    sys.exit(main())
