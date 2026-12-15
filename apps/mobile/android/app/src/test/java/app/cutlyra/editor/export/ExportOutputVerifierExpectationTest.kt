package app.cutlyra.editor.export

import app.cutlyra.editor.edl.Edl
import app.cutlyra.editor.edl.EdlAsset
import app.cutlyra.editor.edl.EdlAssetKind
import app.cutlyra.editor.edl.EdlClip
import app.cutlyra.editor.edl.EdlMeta
import app.cutlyra.editor.edl.EdlOutput
import app.cutlyra.editor.edl.EdlRational
import app.cutlyra.editor.edl.EdlTrack
import app.cutlyra.editor.edl.EdlTrackKind
import app.cutlyra.editor.edl.EdlTrackType
import app.cutlyra.editor.edl.EdlTransform
import app.cutlyra.editor.edl.EdlTransition
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The semantic verifier's EXPECTATION derivation (pure plan math, JVM unit
 * test). The file comparison itself needs a real encoder (instrumented
 * suite); this pins the plan half: compressed-timeline end after crossfade
 * overlap, audio expectation, and geometry passthrough.
 */
class ExportOutputVerifierExpectationTest {

    private val tps = 120_000L

    private fun asset(id: String, hasAudio: Boolean) = EdlAsset(
        assetId = id,
        kind = EdlAssetKind.VIDEO,
        name = "$id.mp4",
        sourceUri = "file:///media/$id.mp4",
        codec = null,
        width = 320,
        height = 240,
        durationTicks = 2 * tps,
        rotationDegrees = 0,
        hasAudio = hasAudio,
    )

    private fun clip(
        id: String,
        assetId: String,
        startSeconds: Long,
        durationSeconds: Long = 2,
    ) = EdlClip(
        clipId = id,
        kind = "video",
        assetId = assetId,
        name = id,
        startTicks = startSeconds * tps,
        durationTicks = durationSeconds * tps,
        sourceStartTicks = 0,
        sourceEndTicks = durationSeconds * tps,
        speed = EdlRational(1, 1),
        maintainPitch = false,
        volumeDb = 0.0,
        muted = false,
        hidden = false,
        transform = EdlTransform(0.0, 0.0, 1.0, 1.0, 0.0),
        opacity = 1.0,
        effects = emptyList(),
        hasMasks = false,
        animations = emptyList(),
        params = emptyMap(),
    )

    private fun edl(
        clips: List<EdlClip>,
        assets: List<EdlAsset>,
        transitions: List<EdlTransition> = emptyList(),
        includeAudio: Boolean = true,
    ) = Edl(
        meta = EdlMeta(
            edlVersion = 1,
            generator = "verifier-test",
            ticksPerSecond = tps,
            frameRate = EdlRational(30, 1),
            canvasWidth = 320,
            canvasHeight = 240,
            projectId = "p",
            projectName = "P",
            sceneId = "s",
            sceneName = "S",
            durationTicks = clips.maxOf { it.startTicks + it.durationTicks },
        ),
        assets = assets,
        tracks = listOf(
            EdlTrack(
                trackId = "main",
                kind = EdlTrackKind.MAIN,
                trackType = EdlTrackType.VIDEO,
                name = "Main",
                zIndex = 0,
                muted = false,
                hidden = false,
                clips = clips,
            ),
        ),
        transitions = transitions,
        overlays = emptyList(),
        output = EdlOutput(
            container = "mp4",
            videoCodec = "avc1",
            audioCodec = "mp4a",
            bitrate = 4_000_000,
            fps = EdlRational(30, 1),
            resolutionWidth = 720,
            resolutionHeight = 1280,
            includeAudio = includeAudio,
        ),
    )

    @Test
    fun hard_cut_timeline_ends_at_the_sum_of_clip_durations() {
        val edl = edl(
            clips = listOf(
                clip("a", "asset-a", 0),
                clip("b", "asset-b", 2),
            ),
            assets = listOf(asset("asset-a", hasAudio = false), asset("asset-b", false)),
        )
        val expected = ExportOutputVerifier.expectedFor(edl)
        // 4 s nominal timeline; the verifier compares sample times with a
        // 120 ms rounding tolerance (see ExportOutputVerifier).
        assertEquals(4_000_000L, expected.visualEndUs)
        assertEquals(720, expected.width)
        assertEquals(1280, expected.height)
        assertFalse("no audible clip means no audio is required", expected.requireAudio)
    }

    @Test
    fun crossfade_compresses_the_timeline_by_the_overlap() {
        // Product Ad shape at test scale: 2 s + 2 s nominal, 0.4 s fade
        // after clip a -> compressed end 3.6 s.
        val edl = edl(
            clips = listOf(
                clip("a", "asset-a", 0),
                clip("b", "asset-b", 2),
            ),
            assets = listOf(asset("asset-a", hasAudio = false), asset("asset-b", false)),
            transitions = listOf(
                EdlTransition("t1", "a", "crossfade", 400L * tps / 1000),
            ),
        )
        val expected = ExportOutputVerifier.expectedFor(edl)
        assertEquals(3_600_000L, expected.visualEndUs)
    }

    @Test
    fun an_audible_clip_requires_an_audio_track() {
        val edl = edl(
            clips = listOf(clip("a", "asset-a", 0)),
            assets = listOf(asset("asset-a", hasAudio = true)),
        )
        assertTrue(ExportOutputVerifier.expectedFor(edl).requireAudio)
    }

    @Test
    fun excluded_audio_is_never_required() {
        val edl = edl(
            clips = listOf(clip("a", "asset-a", 0)),
            assets = listOf(asset("asset-a", hasAudio = true)),
            includeAudio = false,
        )
        assertFalse(ExportOutputVerifier.expectedFor(edl).requireAudio)
    }

    @Test
    fun a_muted_clip_does_not_require_audio() {
        val muted = clip("a", "asset-a", 0).copy(muted = true)
        val edl = edl(
            clips = listOf(muted),
            assets = listOf(asset("asset-a", hasAudio = true)),
        )
        assertFalse(ExportOutputVerifier.expectedFor(edl).requireAudio)
    }

    @Test
    fun truncated_end_allowance_is_bounded_not_proportional() {
        val expected = ExportOutputVerifier.ExpectedOutput(
            visualEndUs = 600_000_000L,
            audioEndUs = 600_000_000L,
            requireAudio = false,
            width = 720,
            height = 1280,
            fpsNumerator = 30,
            fpsDenominator = 1,
        )
        val allowanceUs = expected.frameIntervalUs + ExportOutputVerifier.END_TOLERANCE_US
        assertEquals(33_333L, expected.frameIntervalUs)
        assertEquals(153_333L, allowanceUs)
        assertTrue(
            "a 10-minute export truncated by 20 s must exceed the allowance",
            20_000_000L > allowanceUs,
        )
    }

    @Test
    fun an_image_clip_does_not_require_audio() {
        val still = clip("a", "asset-a", 0).copy(kind = "image")
        val edl = edl(
            clips = listOf(still),
            assets = listOf(asset("asset-a", hasAudio = true)),
        )
        assertFalse(ExportOutputVerifier.expectedFor(edl).requireAudio)
    }
}
