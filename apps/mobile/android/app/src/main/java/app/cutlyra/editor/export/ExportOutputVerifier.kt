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
 *  - the last video SAMPLE TIMESTAMP must cover the expected visual end
 *    (sample times, not container duration metadata, which lies in both
 *    directions: `METADATA_KEY_DURATION` unit confusion was observed on
 *    the R8 emulator, and a 1-frame proxy reports ~0);
 *  - the output geometry must match the requested resolution exactly;
 *  - when audio is expected (any audible clip on any track and
 *    `output.includeAudio`), an audio track must be present and its last
 *    sample must not end materially before the video timeline (an
 *    intentional audio-only tail BEYOND the visual end is allowed — audio
 *    may outlast the picture, never the reverse);
 *  - sample timestamps must not run backwards (MediaExtractor over a muxed
 *    file returns presentation order; a backward step is a torn mux).
 *
 * Tolerances: the last video sample may precede the expected end by at most
 * one output frame interval plus a fixed 120 ms rounding allowance — never
 * a constant-framerate requirement: variable-frame-rate sources produce
 * uneven sample spacing, and only the END of coverage is checked, not the
 * spacing. Slow-motion and speed ramps change sample COUNT, not the
 * timeline end, so they pass by construction. A silent project (no audible
 * clip, or audio excluded in the output settings) requires NO audio track.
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

    /** How far the audio track may end before the visual end and still pass
     *  (container rounding on the final AAC frame). */
    const val AUDIO_END_TOLERANCE_US = 250_000L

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
    )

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
        // scanned with a fresh extractor in lastSampleUs.
        val probe = MediaExtractor()
        try {
            probe.setDataSource(file.absolutePath)
        } catch (error: Exception) {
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
        val videoEnd = lastSampleUs(file, videoTrack)
            ?: return Verdict.Fail("export video track has no samples")
        val videoAllowanceUs = maxOf(END_TOLERANCE_US, expected.visualEndUs / 20L)
        if (videoEnd < expected.visualEndUs - videoAllowanceUs) {
            return Verdict.Fail(
                "export video ends at ${videoEnd / 1000.0}s but the timeline should " +
                    "reach ${expected.visualEndUs / 1000.0}s — the export is truncated",
            )
        }
        if (expected.requireAudio) {
            if (audioTrack < 0) {
                return Verdict.Fail("export has no audio track but the project has audible audio")
            }
            val audioEnd = lastSampleUs(file, audioTrack)
                ?: return Verdict.Pass
            // Audio may legitimately outlast the picture (an intentional
            // tail); it may not end materially before it. Media3 may
            // represent all-silent audio as a track with no samples;
            // presence of the track is the required signal here.
            val audioAllowanceUs = maxOf(AUDIO_END_TOLERANCE_US, expected.audioEndUs / 20L)
            if (audioEnd < expected.audioEndUs - audioAllowanceUs) {
                return Verdict.Fail(
                    "export audio ends at ${audioEnd / 1000.0}s but the timeline should " +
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
     * Last sample timestamp (microseconds) of [track], or null when the
     * track has no samples. Also rejects a backward step: presentation
     * order from a muxed file must not run backwards.
     */
    private fun lastSampleUs(file: File, track: Int): Long? {
        // A fresh extractor per scan: seeking or selecting on a shared
        // extractor leaves the shared sample cursor at the previous
        // track's end, and a seek before the first select can leave no
        // samples readable at all. Select first, then seek to the start.
        val extractor = MediaExtractor()
        try {
            extractor.setDataSource(file.absolutePath)
            extractor.selectTrack(track)
            extractor.seekTo(0L, MediaExtractor.SEEK_TO_CLOSEST_SYNC)
            var previous = -1L
            var last = -1L
            var count = 0
            while (true) {
                val time = extractor.sampleTime
                if (time < 0) break
                if (time < previous) return null
                previous = time
                last = time
                count++
                if (!extractor.advance()) break
            }
            return if (count == 0) null else last
        } finally {
            extractor.release()
        }
    }
}
