package app.cutlyra.editor.export

import androidx.media3.effect.StaticOverlaySettings
import androidx.media3.transformer.EditedMediaItemSequence
import app.cutlyra.editor.edl.EdlParser
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The encoder frame bound (see `EncoderFrameBudget`) makes media3 render each
 * output frame explicitly with its presentation time. On the API 35 emulator
 * that rendering path composites transition windows without the incoming head
 * — the four motion-transition pixel gates then measure the base clip alone —
 * so the bound must apply ONLY to single-input compositions. These tests pin
 * the gate to the same conditions that make media3 build a VideoCompositor:
 * a live transition window, or an overlay/PiP clip that becomes its own video
 * input.
 */
class ExportCompositorGateTest {
    private val tps = 120_000L
    private val clipTicks = 2 * tps

    private fun rate(numerator: Int = 1, denominator: Int = 1) =
        JSONObject().put("numerator", numerator).put("denominator", denominator)

    private fun clip(clipId: String, assetId: String?, kind: String, startTicks: Long) = JSONObject()
        .put("clipId", clipId)
        .put("kind", kind)
        .put("assetId", assetId ?: JSONObject.NULL)
        .put("name", clipId)
        .put("startTicks", startTicks)
        .put("durationTicks", clipTicks)
        .put("sourceStartTicks", 0L)
        .put("sourceEndTicks", clipTicks)
        .put("trimEndTicks", 0L)
        .put("speed", rate())
        .put("maintainPitch", false)
        .put("volumeDb", 0.0)
        .put("muted", false)
        .put("hidden", false)
        .put(
            "transform",
            JSONObject()
                .put("positionX", 0.0)
                .put("positionY", 0.0)
                .put("scaleX", 1.0)
                .put("scaleY", 1.0)
                .put("rotateDegrees", 0.0),
        )
        .put("opacity", 1.0)
        .put("blendMode", "normal")
        .put("effects", JSONArray())
        .put("masks", JSONArray())
        .put("animations", JSONArray())
        .put("captionWords", JSONArray())
        .put("params", JSONObject())

    private fun mainTrack(vararg clips: JSONObject) = JSONObject()
        .put("trackId", "main")
        .put("kind", "main")
        .put("trackType", "video")
        .put("name", "Main")
        .put("zIndex", 0)
        .put("muted", false)
        .put("hidden", false)
        .put("clips", JSONArray(clips.toList()))

    private fun overlayTrack(clip: JSONObject) = JSONObject()
        .put("trackId", "overlay-1")
        .put("kind", "overlay")
        .put("trackType", "video")
        .put("name", "Overlay 1")
        .put("zIndex", 1)
        .put("muted", false)
        .put("hidden", false)
        .put("clips", JSONArray().put(clip))

    private fun edlJson(
        tracks: List<JSONObject>,
        transitions: List<JSONObject> = emptyList(),
    ) = JSONObject()
        .put("\$schema", "https://cutlyra.dev/schema/edl-v1.json")
        .put(
            "meta",
            JSONObject()
                .put("edlVersion", 1)
                .put("generator", "test")
                .put("ticksPerSecond", tps)
                .put("frameRate", rate(30, 1))
                .put("canvas", JSONObject().put("width", 1600).put("height", 720))
                .put("projectId", "p")
                .put("projectName", "project")
                .put("sceneId", "s")
                .put("sceneName", "scene")
                .put("durationTicks", clipTicks * tracks.size),
        )
        .put(
            "assets",
            JSONArray().put(
                JSONObject()
                    .put("assetId", "a1")
                    .put("kind", "video")
                    .put("name", "clip.mp4")
                    .put("sourceUri", "/tmp/clip.mp4")
                    .put("proxyUri", JSONObject.NULL)
                    .put("codec", JSONObject.NULL)
                    .put("width", 1600)
                    .put("height", 720)
                    .put("durationTicks", clipTicks)
                    .put("rotationDegrees", 0)
                    .put("hasAudio", true),
            ),
        )
        .put("tracks", JSONArray(tracks))
        .put("transitions", JSONArray(transitions))
        .put("overlays", JSONArray())
        .put(
            "output",
            JSONObject()
                .put("container", "mp4")
                .put("videoCodec", "h264")
                .put("audioCodec", "aac")
                .put("bitrate", 5_000_000)
                .put("fps", rate(30, 1))
                .put("resolution", JSONObject().put("width", 1600).put("height", 720))
                .put("includeAudio", true),
        )

    private fun transition(kind: String) = JSONObject()
        .put("transitionId", "tr1")
        .put("afterClipId", "c1")
        .put("kind", kind)
        .put("durationTicks", tps / 2)

    @Test
    fun plain_two_clip_timeline_is_single_input() {
        val edl = EdlParser.parse(
            edlJson(
                listOf(
                    mainTrack(clip("c1", "a1", "video", 0), clip("c2", "a1", "video", clipTicks)),
                ),
            ),
        )
        assertFalse(EdlToComposition.usesVideoCompositor(edl))
    }

    @Test
    fun a_live_transition_needs_the_compositor() {
        val edl = EdlParser.parse(
            edlJson(
                listOf(
                    mainTrack(clip("c1", "a1", "video", 0), clip("c2", "a1", "video", clipTicks)),
                ),
                transitions = listOf(transition("cross_fade")),
            ),
        )
        assertTrue(EdlToComposition.usesVideoCompositor(edl))
    }

    @Test
    fun a_dormant_transition_does_not() {
        // Unknown kind -> hard cut inside MainTrackPlacements: no window, no head.
        val edl = EdlParser.parse(
            edlJson(
                listOf(
                    mainTrack(clip("c1", "a1", "video", 0), clip("c2", "a1", "video", clipTicks)),
                ),
                transitions = listOf(transition("not_a_transition")),
            ),
        )
        assertFalse(EdlToComposition.usesVideoCompositor(edl))
    }

    @Test
    fun an_overlay_video_clip_needs_the_compositor() {
        val edl = EdlParser.parse(
            edlJson(
                listOf(
                    mainTrack(clip("c1", "a1", "video", 0)),
                    overlayTrack(clip("o1", "a1", "video", 0)),
                ),
            ),
        )
        assertTrue(EdlToComposition.usesVideoCompositor(edl))
    }

    @Test
    fun an_overlay_sequence_is_padded_to_the_project_end_and_gated_to_its_span() {
        // POCO Gate B3 regression: overlay sequences are registered BEFORE
        // the base, so the first one becomes the sequence Media3 takes the
        // export clock from. Without a trailing pad the video stream ended
        // at the first overlay clip's end (20.46s) while audio ran to
        // 41.01s. Pin both halves of the fix: the first sequence's total
        // duration reaches the project end, and the compositor keeps the
        // input transparent outside the clip span but unchanged inside it.
        val edl = EdlParser.parse(
            edlJson(
                listOf(
                    mainTrack(
                        clip("c1", "a1", "video", 0),
                        clip("c2", "a1", "video", clipTicks),
                    ),
                    overlayTrack(clip("o1", "a1", "video", 0)),
                ),
            ),
        )
        val composition = EdlToComposition.buildComposition(edl)
        val sequences = composition.sequences
        assertEquals(3, sequences.size)
        // No motion heads: overlay first, base second, audio sequence last.
        val primary = sequences[0]
        val base = sequences[1]
        val usPerClip = clipTicks * 1_000_000L / tps
        assertEquals(2 * usPerClip, sequenceDurationUs(primary))
        assertEquals(2 * usPerClip, sequenceDurationUs(base))

        val settings = composition.videoCompositorSettings
            ?: error("multi-video-input composition must carry compositor settings")
        // Outside the 2s overlay span (in the trailing pad): transparent, so
        // the pad's black frames cannot cover the base underneath.
        assertEquals(
            0f,
            (settings.getOverlaySettings(0, 2 * usPerClip + 500_000L) as StaticOverlaySettings)
                .alphaScale,
            0f,
        )
        // Inside the span the static clip opacity (1.0) is unchanged.
        assertEquals(
            1f,
            (settings.getOverlaySettings(0, 500_000L) as StaticOverlaySettings).alphaScale,
            0f,
        )
    }

    /** Total sequence length: every item's clipped duration, gaps included
     *  (a gap is an item whose media is the blank GapMediaItem, so its
     *  clipping duration is the gap length). */
    private fun sequenceDurationUs(sequence: EditedMediaItemSequence): Long =
        sequence.editedMediaItems.sumOf { item ->
            val clipping = item.mediaItem.clippingConfiguration
            clipping.endPositionUs - clipping.startPositionUs
        }

    @Test
    fun a_prerendered_sticker_overlay_does_not() {
        // Stickers/graphics/text carry no media asset: they are drawn from the
        // prerendered overlay bitmaps, not from a second video input.
        val edl = EdlParser.parse(
            edlJson(
                listOf(
                    mainTrack(clip("c1", "a1", "video", 0)),
                    overlayTrack(clip("o1", null, "sticker", 0)),
                ),
            ),
        )
        assertFalse(EdlToComposition.usesVideoCompositor(edl))
    }
}
