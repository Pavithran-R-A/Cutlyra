package app.cutlyra.editor.export

import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMetadataRetriever
import app.cutlyra.editor.edl.Edl
import app.cutlyra.editor.edl.EdlClip
import app.cutlyra.editor.edl.EdlTrackKind
import app.cutlyra.editor.edl.EdlTrackType
import java.io.File

/**
 * Semantic pre-publication verification of an encoded export (release
 * blocker, 2026-12-15 hardening).
 *
 * The previous check proved only that the file exists, is non-empty and can
 * be probed. The Product Ad defect shipped exactly such a file: a readable,
 * non-empty 5.6 s MP4 of an 11.6 s timeline, reported as success and
 * published to the Gallery. This verifier compares the file Media3 wrote
 * against the EXPECTED composition, derived from the canonical plan
 * ([MainTrackPlacements] — the same compressed timeline `EdlToComposition`
 * builds, not a second UI-side calculation):
 *
 *  - the video samples' presentation coverage must reach the expected
 *    visual end and must not run far past it, and coverage must start at
 *    the beginning of the timeline (sample times, not container duration
 *    metadata, which lies in both directions: `METADATA_KEY_DURATION`
 *    unit confusion was observed on the R8 emulator, and a 1-frame proxy
 *    reports ~0);
 *  - the output geometry must match the requested resolution exactly;
 *  - when audio is expected (any audible clip on any track and
 *    `output.includeAudio`), an audio track must be present WITH samples
 *    covering the expected audio end.
 *
 * Sample times are read in EXTRACTION (decode) order, which for codecs
 * with B-frames is NOT presentation order: timestamps legitimately step
 * backward between samples. Coverage is therefore judged from the
 * minimum/maximum presentation timestamps over the whole scan, never
 * from strict monotonicity and never from the final sample read.
 *
 * Tolerances are bounded constants derived from the output frame
 * interval and codec packet durations — never a percentage of the
 * timeline — so a materially truncated long project cannot pass: the
 * last video sample may precede the expected end by at most one output
 * frame interval plus the fixed rounding allowance below. Variable-frame-
 * rate sources produce uneven spacing; only coverage (start, end) is
 * checked, not spacing. Slow-motion and speed ramps change sample COUNT,
 * not the timeline end, so they pass by construction. A silent project
 * (no audible clip, or audio excluded in the output settings, or every
 * audible clip muted) requires NO audio track; when audio IS required,
 * a track with no samples is a failure, never a pass.
 *
 * Cost: one bounded pass over sample TIMESTAMPS per track (no sample bytes
 * are read), plus the track format headers — the same lightweight native
 * stream inspection the contract asks for. Deeper decoded-pixel proof
 * stays in the instrumented regression suite.
 *
 * Failure is loud and actionable: the caller must not report success, must
 * not publish to MediaStore, and must delete the rejected file.
 */
object ExportOutputVerifier {

    /** Fixed rounding allowance on top of one output frame interval. */
    const val END_TOLERANCE_US = 120_000L

    /**
     * How far the audio track may end before the expected audio end and
     * still pass (container rounding on the final AAC frame, ~23 ms at
     * 48 kHz, plus priming). A fixed bound, never a share of the timeline.
     */
    const val AUDIO_END_TOLERANCE_US = 250_000L

    /**
     * Presentation coverage of one scanned track: everything the checks
     * need, distinguished instead of collapsed into a nullable timestamp,
     * so "no samples" (empty track), "extractor failed" (scan == null) and
     * "samples cover the wrong span" stay separate failure causes.
     */
    internal data class TrackScan(
        val sampleCount: Int,
        /** Smallest presentation timestamp seen. */
        val minUs: Long,
        /** Largest presentation timestamp seen (presentation coverage end). */
        val maxUs: Long,
        /** Samples whose timestamp stepped backward vs. the previous one
         *  (expected with B-frame reordering; counted for diagnostics). */
        val backwardSteps: Int,
        /**
         * Median positive gap between consecutive presentation timestamps,
         * in microseconds; 0 when there are fewer than two samples.
         *
         * This is the real frame spacing the exporter produced. A 5 fps
         * source written at 24 fps output keeps its own 200 ms spacing
         * (Cutlyra does not duplicate frames), which the output frame rate
         * alone cannot predict (D-037).
         */
        val typicalGapUs: Long = 0L,
    )

    data class ExpectedOutput(
        /** Expected visual timeline end, microseconds from t=0. */
        val visualEndUs: Long,
        /** Expected audio timeline end (<= visual end when audio is trimmed
         *  to the picture; may exceed it for an intentional audio tail
         *  only when the plan keeps one — see [EdlToComposition]). */
        val audioEndUs: Long,
        val requireAudio: Boolean,
        val width: Int,
        val height: Int,
        /** Output frame rate num/den; the bounded end allowance is one
         *  frame interval (1_000_000 * den / num microseconds). */
        val fpsNumerator: Int = 30,
        val fpsDenominator: Int = 1,
    ) {
        /** One output frame interval in microseconds (floor 1 µs). */
        val frameIntervalUs: Long
            get() = if (fpsNumerator > 0) {
                maxOf(1L, 1_000_000L * fpsDenominator / fpsNumerator)
            } else {
                33_333L
            }
    }

    /**
     * Cap on the gap derived from the file itself. A still-image or very slow
     * sequence can legitimately produce a huge gap, and letting that gap set
     * the allowance would eventually hide real truncation; one second is well
     * above any deliverable frame rate while staying far below a material
     * shortfall.
     */
    const val MAX_DERIVED_FRAME_GAP_US = 1_000_000L

    /**
     * Bounded allowance for the check that the video track reaches the expected
     * end.
     *
     * D-037: this used to be one OUTPUT frame interval plus the rounding
     * constant. The exporter does not duplicate frames, so a source slower than
     * the output keeps its own spacing and the final sample can legitimately be
     * one SOURCE frame early: a 1200 s clip from 5 fps footage encoded to
     * 1199.8 s and was discarded as "truncated", leaving the customer with no
     * file at all.
     *
     * The allowance is therefore the larger of the output frame interval and
     * the spacing actually observed in the file, still bounded by a constant so
     * a materially truncated export cannot pass.
     */
    internal fun endAllowanceUs(expected: ExpectedOutput, typicalSampleGapUs: Long): Long {
        val observed = typicalSampleGapUs.coerceIn(0L, MAX_DERIVED_FRAME_GAP_US)
        return maxOf(expected.frameIntervalUs, observed) + END_TOLERANCE_US
    }

    /**
     * `null` when the video coverage is acceptable, otherwise the failure
     * sentence. Pure so both directions - a legitimate slow-source end and a
     * genuine truncation - are testable without an MP4.
     */
    internal fun endCoverageFailure(
        observedMaxUs: Long,
        expected: ExpectedOutput,
        typicalSampleGapUs: Long,
    ): String? {
        val allowanceUs = endAllowanceUs(expected, typicalSampleGapUs)
        return when {
            observedMaxUs < expected.visualEndUs - allowanceUs ->
                "export video ends at ${observedMaxUs / 1000.0}s but the timeline should " +
                    "reach ${expected.visualEndUs / 1000.0}s — the export is truncated"
            observedMaxUs > expected.visualEndUs + allowanceUs ->
                "export video ends at ${observedMaxUs / 1000.0}s but the timeline should " +
                    "reach only ${expected.visualEndUs / 1000.0}s — the export runs long"
            else -> null
        }
    }

    sealed interface Verdict {
        data object Pass : Verdict
        data class Fail(val reason: String) : Verdict
    }

    /**
     * The expected output for [edl], from the canonical compressed plan —
     * the same arithmetic `EdlToComposition.buildComposition` uses for the
     * base sequence end (`projectEndTicks`): the later of the main-track
     * end and any overlay visual track end, in microseconds.
     */
    fun expectedFor(edl: Edl): ExpectedOutput {
        val mainTrack = edl.mainTrack()
        val mainClips = mainTrack?.clips
            ?.filter { it.kind == "video" || it.kind == "image" }
            .orEmpty()
            .sortedBy { it.startTicks }
        val placements = MainTrackPlacements.build(mainClips, edl.transitions)
        val mainEndTicks = placements.placedClips
            .maxOfOrNull { it.clip.startTicks + it.clip.durationTicks } ?: 0L
        // PlacedClip.clip is already NORMALIZED by MainTrackPlacements.build:
        // its startTicks is the base-sequence position and its durationTicks
        // the post-trim span. The originals would double-count overlaps.
        val overlayVisualEndTicks = edl.tracks
            .asSequence()
            .filter {
                it.kind == EdlTrackKind.OVERLAY &&
                    (it.trackType == EdlTrackType.VIDEO || it.trackType == EdlTrackType.GRAPHIC)
            }
            .flatMap { it.clips.asSequence() }
            .maxOfOrNull { placements.remapNominalTick(it.startTicks) + it.durationTicks }
            ?: 0L
        val projectEndTicks = maxOf(mainEndTicks, overlayVisualEndTicks)

        // Audio is expected when the output includes it and at least one
        // audible clip is placed before the visual end. This mirrors the
        // composition's own gate and its trailing-audio exclusion.
        val requireAudio = edl.output.includeAudio && audibleBeforeEnd(edl, placements, projectEndTicks)

        val tps = edl.meta.ticksPerSecond
        val visualEndUs = ticksToUs(projectEndTicks, tps)
        return ExpectedOutput(
            visualEndUs = visualEndUs,
            audioEndUs = visualEndUs,
            requireAudio = requireAudio,
            width = edl.output.resolutionWidth,
            height = edl.output.resolutionHeight,
            fpsNumerator = edl.output.fps.numerator.toInt(),
            fpsDenominator = edl.output.fps.denominator.toInt(),
        )
    }

    /**
     * Verifies [file] against [expected]. Never throws for a readable file;
     * an unreadable file is a Fail with the reason named.
     */
    fun verify(file: File, expected: ExpectedOutput): Verdict {
        if (!file.isFile || file.length() == 0L) {
            return Verdict.Fail("export file is missing or empty")
        }
        // One extractor reads the track headers; each track's samples are
        // scanned with a fresh extractor in scanTrack. The probe is
        // released on EVERY path, including a setDataSource failure.
        val probe = MediaExtractor()
        try {
            probe.setDataSource(file.absolutePath)
        } catch (error: Exception) {
            probe.release()
            return Verdict.Fail(
                "export file is unreadable: ${error.message ?: error.javaClass.simpleName}",
            )
        }
        try {
        var videoTrack = -1
        var audioTrack = -1
        var width = -1
        var height = -1
        for (index in 0 until probe.trackCount) {
            val format = probe.getTrackFormat(index)
            val mime = format.getString(MediaFormat.KEY_MIME) ?: continue
            when {
                mime.startsWith("video/") && videoTrack < 0 -> {
                    videoTrack = index
                    if (format.containsKey(MediaFormat.KEY_WIDTH)) {
                        width = format.getInteger(MediaFormat.KEY_WIDTH)
                    }
                    if (format.containsKey(MediaFormat.KEY_HEIGHT)) {
                        height = format.getInteger(MediaFormat.KEY_HEIGHT)
                    }
                }
                mime.startsWith("audio/") && audioTrack < 0 -> audioTrack = index
            }
        }
        if (videoTrack < 0) return Verdict.Fail("export has no video track")
        // Media3 may code portrait video as landscape plus a 90/270
        // degree display matrix. Geometry must use the presented size.
        val rotationDegrees = videoRotationDegrees(file.absolutePath)
        val displayWidth = if (rotationDegrees % 180 == 90) height else width
        val displayHeight = if (rotationDegrees % 180 == 90) width else height
        if (displayWidth != expected.width || displayHeight != expected.height) {
            return Verdict.Fail(
                "export geometry ${displayWidth}x$displayHeight does not match the requested " +
                    "${expected.width}x${expected.height}",
            )
        }
        val video = scanTrack(file, videoTrack)
            ?: return Verdict.Fail("export video track could not be scanned")
        if (video.sampleCount == 0) {
            return Verdict.Fail("export video track has no samples")
        }
        // Bounded allowance for the START. The end uses the file's own sample
        // spacing as well, because the exporter does not duplicate frames
        // (D-037); the start has no such excuse. Neither is a share of the
        // timeline — a 10-minute project truncated by 20 s still fails.
        val allowanceUs = expected.frameIntervalUs + END_TOLERANCE_US
        if (video.minUs > allowanceUs) {
            return Verdict.Fail(
                "export video starts at ${video.minUs / 1000.0}s but the timeline " +
                    "starts at 0.0s — initial coverage is missing",
            )
        }
        endCoverageFailure(video.maxUs, expected, video.typicalGapUs)?.let { return Verdict.Fail(it) }
        if (expected.requireAudio) {
            if (audioTrack < 0) {
                return Verdict.Fail("export has no audio track but the project has audible audio")
            }
            val audio = scanTrack(file, audioTrack)
                ?: return Verdict.Fail("export audio track could not be scanned")
            if (audio.sampleCount == 0) {
                return Verdict.Fail(
                    "export audio track has no samples but the project has audible audio",
                )
            }
            if (audio.maxUs < expected.audioEndUs - AUDIO_END_TOLERANCE_US) {
                return Verdict.Fail(
                    "export audio ends at ${audio.maxUs / 1000.0}s but the timeline should " +
                        "reach ${expected.audioEndUs / 1000.0}s — the audio is truncated",
                )
            }
        }
        return Verdict.Pass
        } catch (error: Exception) {
        return Verdict.Fail(
            "export could not be verified: ${error.message ?: error.javaClass.simpleName}",
        )
        } finally {
            probe.release()
        }
    }

    private fun Boolean?.orFalse(): Boolean = this ?: false

    private fun audibleBeforeEnd(
        edl: Edl,
        placements: MainTrackPlacements,
        projectEndTicks: Long,
    ): Boolean {
        fun audible(clip: app.cutlyra.editor.edl.EdlClip, placedStartTicks: Long): Boolean {
            if (clip.muted || clip.kind == "image" || clip.assetId == null || placedStartTicks >= projectEndTicks) return false
            val asset = edl.assetById(clip.assetId) ?: return false
            return asset.kind != app.cutlyra.editor.edl.EdlAssetKind.IMAGE && asset.hasAudio
        }
        val main = edl.mainTrack()
        return (!main?.muted.orFalse() && placements.placedClips.any { audible(it.clip, it.clip.startTicks) }) ||
            edl.tracks
                .filter { it.kind == EdlTrackKind.AUDIO && !it.muted }
                .any { track -> track.clips.any { audible(it, placements.remapNominalTick(it.startTicks)) } }
    }

    private fun videoRotationDegrees(path: String): Int {
        val retriever = MediaMetadataRetriever()
        return try {
            retriever.setDataSource(path)
            val raw = retriever
                .extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION)
                ?.toIntOrNull()
                ?: 0
            ((raw % 360) + 360) % 360
        } catch (_: Exception) {
            0
        } finally {
            retriever.release()
        }
    }

    /**
     * Bounded presentation-coverage scan of [track]: sample count, the
     * smallest and largest presentation timestamps seen, and how often
     * timestamps stepped backward in extraction order. Returns null only
     * when the extractor cannot open the file at all. The extractor is
     * released on every path.
     *
     * A fresh extractor per scan: seeking or selecting on a shared
     * extractor leaves the shared sample cursor at the previous track's
     * end, and a seek before the first select can leave no samples
     * readable at all. Select first, then seek to the start. Backward
     * steps are NORMAL (B-frame reordering: extraction order is decode
     * order, timestamps are presentation times) and never fail the scan.
     */
    private fun scanTrack(file: File, track: Int): TrackScan? {
        val extractor = MediaExtractor()
        try {
            extractor.setDataSource(file.absolutePath)
        } catch (_: Exception) {
            extractor.release()
            return null
        }
        try {
            extractor.selectTrack(track)
            extractor.seekTo(0L, MediaExtractor.SEEK_TO_CLOSEST_SYNC)
            var previous = Long.MIN_VALUE
            var minUs = Long.MAX_VALUE
            var maxUs = -1L
            var count = 0
            var backward = 0
            val gaps = ArrayList<Long>(MAX_GAP_SAMPLES)
            while (count < MAX_SCAN_SAMPLES) {
                val time = extractor.sampleTime
                if (time < 0) break
                if (time < previous) {
                    backward++
                } else if (previous != Long.MIN_VALUE && gaps.size < MAX_GAP_SAMPLES) {
                    val gap = time - previous
                    if (gap > 0) gaps.add(gap)
                }
                previous = time
                if (time < minUs) minUs = time
                if (time > maxUs) maxUs = time
                count++
                if (!extractor.advance()) break
            }
            gaps.sort()
            return TrackScan(
                sampleCount = count,
                minUs = if (count == 0) -1L else minUs,
                maxUs = if (count == 0) -1L else maxUs,
                backwardSteps = backward,
                typicalGapUs = if (gaps.isEmpty()) 0L else gaps[gaps.size / 2],
            )
        } finally {
            extractor.release()
        }
    }

    /** Hard cap on samples visited per track: a bounded timestamp pass,
     *  never an unbounded walk over a pathological file (~5.5 hours at
     *  30 fps / ~46 hours of AAC frames before the cap bites). */
    private const val MAX_SCAN_SAMPLES = 2_000_000

    /** Gaps kept for the median spacing estimate. The first frames are
     *  representative and this keeps the scan allocation bounded. */
    private const val MAX_GAP_SAMPLES = 1024
}
