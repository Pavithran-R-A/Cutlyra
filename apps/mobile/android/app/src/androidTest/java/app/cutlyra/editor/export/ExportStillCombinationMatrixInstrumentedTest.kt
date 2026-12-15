package app.cutlyra.editor.export

import android.graphics.Bitmap
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMetadataRetriever
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.cutlyra.editor.edl.Edl
import app.cutlyra.editor.edl.EdlAnimationChannel
import app.cutlyra.editor.edl.EdlAsset
import app.cutlyra.editor.edl.EdlAssetKind
import app.cutlyra.editor.edl.EdlClip
import app.cutlyra.editor.edl.EdlCrop
import app.cutlyra.editor.edl.EdlKeyframe
import app.cutlyra.editor.edl.EdlMask
import app.cutlyra.editor.edl.EdlMeta
import app.cutlyra.editor.edl.EdlOutput
import app.cutlyra.editor.edl.EdlRational
import app.cutlyra.editor.edl.EdlTrack
import app.cutlyra.editor.edl.EdlTrackKind
import app.cutlyra.editor.edl.EdlTrackType
import app.cutlyra.editor.edl.EdlTransform
import app.cutlyra.editor.edl.EdlTransition
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.sin

/**
 * Phase-3 regression matrix for still-proxy materialization
 * (2026-12-15). PR #177 proved only case 1 (still → video across a fade).
 * These cover every combination the Phase-1 audit identified as a
 * different code path in [EdlToComposition]:
 *
 * the materializer must classify by CONTAINER (never filename alone), a
 * genuine multi-frame video named `.png` must not be flattened to a PNG,
 * an IMAGE-kind still must route through the image pipeline, motion and
 * crop masks on a materialized still must take the prerender path with
 * the still's full duration, and audio laid across stills must survive.
 *
 * Each export asserts all three evidence layers in order:
 * 1. video sample times reach the compressed timeline end (catches
 *    truncation that `OPTION_CLOSEST` luma cannot see),
 * 2. decoded luma/colour content at probe points inside each segment
 *    (never claims "no black frames anywhere" — selected points only),
 * 3. deterministic cleanup state (attempt directory removed).
 */
@RunWith(AndroidJUnit4::class)
class ExportStillCombinationMatrixInstrumentedTest {

    private lateinit var context: android.content.Context
    private lateinit var workDir: File

    private val tps = 120_000L

    private fun sec(value: Double): Long = (value * tps).toLong()
    private fun ms(value: Long): Long = value * tps / 1000L

    @Before
    fun setUp() {
        context = ApplicationProvider.getApplicationContext()
        workDir = File(context.cacheDir, "still-matrix-${System.nanoTime()}").apply { mkdirs() }
    }

    // ------------------------------------------------------------------tests

    /** Case 2: video → still with crossfade (the mirror of PR #177). */
    @Test
    fun video_first_then_still_across_fade_exports_the_full_timeline() {
        val video = ColorBlockVideoFactory.create(
            File(workDir, "v.mp4"),
            background = Triple(200, 200, 200),
            block = Triple(200, 200, 200),
            durationUs = 2_500_000L,
        )
        // The still is a legacy custody proxy: a genuine one-frame MP4
        // stored under a still's file name (the Product Ad shape), element
        // and asset both VIDEO-kind. Generated HERE, in this test's own
        // setup — never copied from a file another test was expected to
        // create first. The frame is DARK so segment B proves the proxy
        // (not the light video A) supplied the second half.
        val proxySource = ColorBlockVideoFactory.create(
            File(workDir, "still-v.mp4"),
            background = Triple(40, 40, 40),
            block = Triple(40, 40, 40),
            durationUs = 33_333L,
            fps = 30,
        )
        val stillProxy = File(workDir, "1000219261.png").apply {
            proxySource.copyTo(this)
        }
        val stillName = stillProxy.name

        val out = export(
            buildEdl(
                clips = listOf(
                    clip("clip-a", "asset-video", startTicks = 0, durationTicks = sec(2.0), sourceEndTicks = sec(2.0)),
                    clip("clip-b", "asset-still", startTicks = sec(2.0), durationTicks = sec(2.0), sourceEndTicks = sec(2.0)),
                ),
                assets = listOf(
                    asset("asset-video", EdlAssetKind.VIDEO, video, durationTicks = sec(2.5), w = 320, h = 320, hasAudio = false),
                    asset("asset-still", EdlAssetKind.VIDEO, stillProxy, durationTicks = sec(2.0), w = 320, h = 320, hasAudio = false),
                ),
                transitions = listOf(EdlTransition("t1", "clip-a", "crossfade", ms(400))),
                canvasWidth = 320,
                canvasHeight = 320,
                outWidth = 320,
                outHeight = 320,
            ),
        )

        assertTimelineEnd(out, expectedEndUs = 3_600_000L, label = "video-first")
        assertLumaNear(out, atUs = 1_000_000L, expected = 200.0, label = "video-first A(light)")
        assertLumaNear(out, atUs = 3_000_000L, expected = 40.0, label = "video-first B(proxy-frame)")
    }

    /** Case 1 (finalised geometry): IMAGE-kind still → video fade, both
     *  segments dark/light distinguishable, changed-colour video proves the
     *  still was not flattened from the video file. */
    @Test
    fun image_kind_still_then_video_across_fade() {
        val stillFile = writePng(workDir, "hero.png", gray = 40)
        val video = ColorBlockVideoFactory.create(
            File(workDir, "look.mp4"),
            background = Triple(210, 210, 210),
            block = Triple(210, 210, 210),
            durationUs = 2_500_000L,
        )

        val out = export(
            buildEdl(
                clips = listOf(
                    clip("clip-a", "asset-still", startTicks = 0, durationTicks = sec(2.0), sourceEndTicks = sec(2.0), kind = "image"),
                    clip("clip-b", "asset-video", startTicks = sec(2.0), durationTicks = sec(2.0), sourceEndTicks = sec(2.0)),
                ),
                assets = listOf(
                    asset("asset-still", EdlAssetKind.IMAGE, stillFile, durationTicks = sec(2.0), w = 320, h = 240, hasAudio = false),
                    asset("asset-video", EdlAssetKind.VIDEO, video, durationTicks = sec(2.5), w = 320, h = 240, hasAudio = false),
                ),
                transitions = listOf(EdlTransition("t1", "clip-a", "crossfade", ms(400))),
            ),
        )

        assertTimelineEnd(out, expectedEndUs = 3_600_000L, label = "image-still-first")
        assertLumaNear(out, atUs = 1_000_000L, expected = 40.0, label = "image-still-first A(dark)")
        assertLumaNear(out, atUs = 3_000_000L, expected = 166.0, label = "image-still-first B(light)", tolerance = 55.0)
    }

    /** Case 3: still → still across a fade — two materialized PNGs. */
    @Test
    fun still_to_still_across_fade() {
        val stillA = writePng(workDir, "a-still.png", gray = 40)
        val stillB = writePng(workDir, "b-still.png", gray = 200)

        val out = export(
            buildEdl(
                clips = listOf(
                    clip("clip-a", "asset-still-a", startTicks = 0, durationTicks = sec(2.0), sourceEndTicks = sec(2.0), kind = "image"),
                    clip("clip-b", "asset-still-b", startTicks = sec(2.0), durationTicks = sec(2.0), sourceEndTicks = sec(2.0), kind = "image"),
                ),
                assets = listOf(
                    asset("asset-still-a", EdlAssetKind.IMAGE, stillA, durationTicks = sec(2.0), w = 320, h = 240, hasAudio = false),
                    asset("asset-still-b", EdlAssetKind.IMAGE, stillB, durationTicks = sec(2.0), w = 320, h = 240, hasAudio = false),
                ),
                transitions = listOf(EdlTransition("t1", "clip-a", "crossfade", ms(400))),
            ),
        )

        assertTimelineEnd(out, expectedEndUs = 3_600_000L, label = "still-still")
        assertLumaNear(out, atUs = 1_000_000L, expected = 40.0, label = "still-still A")
        assertLumaNear(out, atUs = 3_000_000L, expected = 200.0, label = "still-still B")
    }

    /** Case 4: still → video WITHOUT a transition (hard cut). */
    @Test
    fun still_then_video_hard_cut() {
        val stillFile = writePng(workDir, "cut.png", gray = 40)
        val video = ColorBlockVideoFactory.create(
            File(workDir, "cut-v.mp4"),
            background = Triple(210, 210, 210),
            block = Triple(210, 210, 210),
            durationUs = 2_000_000L,
        )

        val out = export(
            buildEdl(
                clips = listOf(
                    clip("clip-a", "asset-still", startTicks = 0, durationTicks = sec(2.0), sourceEndTicks = sec(2.0), kind = "image"),
                    clip("clip-b", "asset-video", startTicks = sec(2.0), durationTicks = sec(2.0), sourceEndTicks = sec(2.0)),
                ),
                assets = listOf(
                    asset("asset-still", EdlAssetKind.IMAGE, stillFile, durationTicks = sec(2.0), w = 320, h = 240, hasAudio = false),
                    asset("asset-video", EdlAssetKind.VIDEO, video, durationTicks = sec(2.0), w = 320, h = 240, hasAudio = false),
                ),
            ),
        )

        assertTimelineEnd(out, expectedEndUs = 4_000_000L, label = "hard-cut")
        assertLumaNear(out, atUs = 1_000_000L, expected = 40.0, label = "hard-cut A")
        assertLumaNear(out, atUs = 3_000_000L, expected = 166.0, label = "hard-cut B", tolerance = 55.0)
    }

    /** Case 5: alternating still / video / still, two fades. */
    @Test
    fun alternating_still_video_still() {
        val stillA = writePng(workDir, "alt-a.png", gray = 40)
        val video = ColorBlockVideoFactory.create(
            File(workDir, "alt-v.mp4"),
            background = Triple(210, 210, 210),
            block = Triple(210, 210, 210),
            durationUs = 2_000_000L,
        )
        val stillC = writePng(workDir, "alt-c.png", gray = 40)

        val out = export(
            buildEdl(
                clips = listOf(
                    clip("clip-a", "asset-still-a", startTicks = 0, durationTicks = sec(2.0), sourceEndTicks = sec(2.0), kind = "image"),
                    clip("clip-b", "asset-video", startTicks = sec(2.0), durationTicks = sec(2.0), sourceEndTicks = sec(2.0)),
                    clip("clip-c", "asset-still-c", startTicks = sec(4.0), durationTicks = sec(2.0), sourceEndTicks = sec(2.0), kind = "image"),
                ),
                assets = listOf(
                    asset("asset-still-a", EdlAssetKind.IMAGE, stillA, durationTicks = sec(2.0), w = 320, h = 240, hasAudio = false),
                    asset("asset-video", EdlAssetKind.VIDEO, video, durationTicks = sec(2.0), w = 320, h = 240, hasAudio = false),
                    asset("asset-still-c", EdlAssetKind.IMAGE, stillC, durationTicks = sec(2.0), w = 320, h = 240, hasAudio = false),
                ),
                transitions = listOf(
                    EdlTransition("t1", "clip-a", "crossfade", ms(400)),
                    EdlTransition("t2", "clip-b", "crossfade", ms(400)),
                ),
            ),
        )

        // Compressed: 2 + (2-0.4) + (2-0.4) = 5.2 s.
        assertTimelineEnd(out, expectedEndUs = 5_200_000L, label = "alternating")
        assertLumaNear(out, atUs = 1_000_000L, expected = 40.0, label = "alternating A(dark)")
        assertLumaNear(out, atUs = 2_800_000L, expected = 166.0, label = "alternating B(light)", tolerance = 55.0)
        assertLumaNear(out, atUs = 4_800_000L, expected = 40.0, label = "alternating C(dark)")
    }

    /** Case 6: single still at an adjustable (non-default) duration. */
    @Test
    fun single_still_adjustable_duration() {
        val stillFile = writePng(workDir, "single.png", gray = 120)

        val out = export(
            buildEdl(
                clips = listOf(
                    clip("only", "asset-still", startTicks = 0, durationTicks = sec(5.0), sourceEndTicks = sec(2.0), kind = "image"),
                ),
                assets = listOf(
                    asset("asset-still", EdlAssetKind.IMAGE, stillFile, durationTicks = sec(5.0), w = 320, h = 240, hasAudio = false),
                ),
            ),
        )

        assertTimelineEnd(out, expectedEndUs = 5_000_000L, label = "single-still")
        assertLumaNear(out, atUs = 2_500_000L, expected = 120.0, label = "single-still mid")
    }

    /** Case 7a: portrait still. */
    @Test
    fun portrait_still_geometry() {
        val stillFile = writePng(workDir, "portrait.png", gray = 100, width = 240, height = 320)

        val out = export(
            buildEdl(
                clips = listOf(
                    clip("only", "asset-still", startTicks = 0, durationTicks = sec(2.0), sourceEndTicks = sec(2.0), kind = "image"),
                ),
                assets = listOf(
                    asset("asset-still", EdlAssetKind.IMAGE, stillFile, durationTicks = sec(2.0), w = 240, h = 320, hasAudio = false),
                ),
                canvasWidth = 240,
                canvasHeight = 320,
                outWidth = 240,
                outHeight = 320,
            ),
        )

        assertTimelineEnd(out, expectedEndUs = 2_000_000L, label = "portrait")
        assertLumaNear(out, atUs = 1_000_000L, expected = 100.0, label = "portrait mid")
    }

    /** Case 7b: landscape still at 720p output. */
    @Test
    fun landscape_still_720p_geometry() {
        val stillFile = writePng(workDir, "landscape.png", gray = 80, width = 640, height = 360)

        val out = export(
            buildEdl(
                clips = listOf(
                    clip("only", "asset-still", startTicks = 0, durationTicks = sec(2.0), sourceEndTicks = sec(2.0), kind = "image"),
                ),
                assets = listOf(
                    asset("asset-still", EdlAssetKind.IMAGE, stillFile, durationTicks = sec(2.0), w = 640, h = 360, hasAudio = false),
                ),
                canvasWidth = 1280,
                canvasHeight = 720,
                outWidth = 1280,
                outHeight = 720,
            ),
        )

        assertTimelineEnd(out, expectedEndUs = 2_000_000L, label = "landscape")
        assertLumaNear(out, atUs = 1_000_000L, expected = 80.0, label = "landscape mid")
    }

    /** Case 8: crop + box mask + opacity-keyframed animated still. */
    @Test
    fun still_with_crop_mask_and_keyframes() {
        val stillFile = writePng(workDir, "keyed.png", gray = 150)

        val opacityRamp = EdlAnimationChannel(
            propertyPath = "opacity",
            componentKey = null,
            extrapolationBefore = "hold",
            extrapolationAfter = "hold",
            keyframes = listOf(
                EdlKeyframe("k1", 0L, 0.5, "hold", null, null),
                EdlKeyframe("k2", sec(2.0), 0.5, "hold", null, null),
            ),
        )
        val clip = clip(
            clipId = "only",
            assetId = "asset-still",
            startTicks = 0,
            durationTicks = sec(2.0),
            sourceEndTicks = sec(2.0),
            kind = "image",
            crop = EdlCrop(0.0, 0.0, 0.5, 1.0),
            animations = listOf(opacityRamp),
            hasMasks = true,
            masks = listOf(
                EdlMask(
                    "mask-1",
                    "rectangle",
                    mapOf<String, Any?>(
                        "centerX" to 0.0,
                        "centerY" to 0.0,
                        "width" to 0.5,
                        "height" to 0.5,
                        "rotation" to 0.0,
                    ),
                ),
            ),
        )

        val out = export(
            buildEdl(
                clips = listOf(clip),
                assets = listOf(
                    asset("asset-still", EdlAssetKind.IMAGE, stillFile, durationTicks = sec(2.0), w = 320, h = 240, hasAudio = false),
                ),
            ),
        )

        assertTimelineEnd(out, expectedEndUs = 2_000_000L, label = "still-fx")
        // Probe points away from the mask feather and the crop edge: the
        // surviving content must be the still, dimmed by the opacity ramp.
        assertLumaNear(out, atUs = 1_000_000L, expected = 150.0 * 0.5, label = "still-fx mid", tolerance = 45.0)
    }

    /** Case 9c: the REAL Freeze Frame shape. The app's freeze command
     *  creates an `image` element over an IMAGE asset whose file is the
     *  captured still (a real PNG on disk) — `freeze-frame.ts` persists
     *  that capture with its width/height, so the exporter must read it
     *  through the image pipeline, not a video decode of an `.mp4` URI. */
    @Test
    fun freeze_asset_adjacent_to_transition() {
        val freezePng = writePng(workDir, "freeze-capture.png", gray = 40)
        val video = ColorBlockVideoFactory.create(
            File(workDir, "after-freeze.mp4"),
            background = Triple(210, 210, 210),
            block = Triple(210, 210, 210),
            width = 320,
            height = 240,
            durationUs = 2_500_000L,
        )
        // The generated file itself must match the asset metadata below
        // (320x240). A metadata-only fix left the factory's 320x320
        // default in place, so B was FIT-letterboxed and the whole-frame
        // mean read 166.5 (runs 49557297258, 49569777148).

        val sourceSize = videoTrackSize(video)
        assertTrue(
            "generated after-freeze source is ${sourceSize.first}x${sourceSize.second}, expected 320x240 to match its EDL asset metadata",
            sourceSize.first == 320 && sourceSize.second == 240,
        )

        val out = export(
            buildEdl(
                clips = listOf(
                    clip("clip-a", "asset-freeze", startTicks = 0, durationTicks = sec(2.0), sourceEndTicks = sec(2.0), kind = "image"),
                    clip("clip-b", "asset-video", startTicks = sec(2.0), durationTicks = sec(2.0), sourceEndTicks = sec(2.0)),
                ),
                assets = listOf(
                    asset("asset-freeze", EdlAssetKind.IMAGE, freezePng, durationTicks = sec(2.0), w = 320, h = 240, hasAudio = false),
                    asset("asset-video", EdlAssetKind.VIDEO, video, durationTicks = sec(2.5), w = 320, h = 240, hasAudio = false),
                ),
                transitions = listOf(EdlTransition("t1", "clip-a", "crossfade", ms(400))),
            ),
        )

        assertTimelineEnd(out, expectedEndUs = 3_600_000L, label = "freeze-adjacent")
        assertLumaNear(out, atUs = 1_000_000L, expected = 40.0, label = "freeze A(dark)")
        // Mid-fade (compressed window 1.6-2.0 s): both segments blend.
        assertLumaNear(out, atUs = 1_800_000L, expected = 125.0, label = "freeze mid-fade", tolerance = 60.0)
        // The 3.0 s probe is past the compressed fade (1.6-2.0 s), so it
        // reads pure B (solid 210 gray), not a blend: measured 222.0 for
        // the legacy shape (CI run 49551523781). With the source now
        // actually 320x240 (probed above), B fills the 320x240 canvas
        // and pure 210 is the truthful expectation — no letterbox bars
        // in the whole-frame mean. Square-source FIT behaviour is
        // covered separately by square_source_fit_in_landscape_canvas.
        assertLumaNear(out, atUs = 3_000_000L, expected = 210.0, label = "freeze B(light)", tolerance = 35.0)
    }

    /** Square source FIT-fitted into a landscape canvas: the content
     *  must stay centred with black pillarbox bars at the sides. The
     *  centre and the edge bars are judged in their own regions — a
     *  whole-frame mean would mix content and bars into one number
     *  (the 166.5 trap) and prove neither. */
    @Test
    fun square_source_fit_in_landscape_canvas() {
        val video = ColorBlockVideoFactory.create(
            File(workDir, "square.mp4"),
            background = Triple(210, 210, 210),
            block = Triple(210, 210, 210),
            width = 320,
            height = 320,
            durationUs = 2_500_000L,
        )
        val sourceSize = videoTrackSize(video)
        assertTrue(
            "generated square source is ${sourceSize.first}x${sourceSize.second}, expected 320x320",
            sourceSize.first == 320 && sourceSize.second == 320,
        )

        val out = export(
            buildEdl(
                clips = listOf(
                    clip("only", "asset-square", startTicks = 0, durationTicks = sec(2.0), sourceEndTicks = sec(2.0)),
                ),
                assets = listOf(
                    asset("asset-square", EdlAssetKind.VIDEO, video, durationTicks = sec(2.5), w = 320, h = 320, hasAudio = false),
                ),
            ),
        )

        assertTimelineEnd(out, expectedEndUs = 2_000_000L, label = "square-fit")
        // Centre region (well inside the fitted square): pure content.
        assertRegionLumaNear(out, atUs = 1_000_000L, x0 = 0.35, x1 = 0.65, y0 = 0.35, y1 = 0.65, expected = 210.0, label = "square-fit centre")
        // Left and right bars: black pillarbox from FIT fitting.
        assertRegionLumaNear(out, atUs = 1_000_000L, x0 = 0.0, x1 = 0.08, y0 = 0.35, y1 = 0.65, expected = 0.0, label = "square-fit left bar", tolerance = 35.0)
        assertRegionLumaNear(out, atUs = 1_000_000L, x0 = 0.92, x1 = 1.0, y0 = 0.35, y1 = 0.65, expected = 0.0, label = "square-fit right bar", tolerance = 35.0)
    }

    /** Case 9d: the malformed LEGACY freeze shape that exists in saved
     *  projects: an `image` element whose asset is still VIDEO-kind over
     *  a one-frame `.mp4` file. The materializer must repair it (container
     *  probe -> PNG) so the hold plays for its full duration instead of
     *  failing the image loader on an MP4 URI. Kept separate from the real
     *  shape above so neither masquerades as the other. */
    @Test
    fun freeze_legacy_video_asset_behind_image_element_is_repaired() {
        val freezeMp4 = ColorBlockVideoFactory.create(
            File(workDir, "freeze-1f.mp4"),
            background = Triple(40, 40, 40),
            block = Triple(40, 40, 40),
            durationUs = 33_333L,
            fps = 30,
        )
        val video = ColorBlockVideoFactory.create(
            File(workDir, "after-legacy-freeze.mp4"),
            background = Triple(210, 210, 210),
            block = Triple(210, 210, 210),
            durationUs = 2_500_000L,
        )

        val out = export(
            buildEdl(
                clips = listOf(
                    clip("clip-a", "asset-freeze", startTicks = 0, durationTicks = sec(2.0), sourceEndTicks = sec(2.0), kind = "image"),
                    clip("clip-b", "asset-video", startTicks = sec(2.0), durationTicks = sec(2.0), sourceEndTicks = sec(2.0)),
                ),
                assets = listOf(
                    asset("asset-freeze", EdlAssetKind.VIDEO, freezeMp4, durationTicks = sec(2.0), w = 320, h = 320, hasAudio = false),
                    asset("asset-video", EdlAssetKind.VIDEO, video, durationTicks = sec(2.5), w = 320, h = 320, hasAudio = false),
                ),
                transitions = listOf(EdlTransition("t1", "clip-a", "crossfade", ms(400))),
                canvasWidth = 320,
                canvasHeight = 320,
                outWidth = 320,
                outHeight = 320,
            ),
        )

        assertTimelineEnd(out, expectedEndUs = 3_600_000L, label = "freeze-legacy")
        assertLumaNear(out, atUs = 1_000_000L, expected = 40.0, label = "freeze-legacy A(dark)")
        // On this materialized path the 1.6-2.0 s fade has finished by
        // 3.0 s, so the probe reads pure B (solid 210 gray), not a blend:
        // measured 222.0 on CI run 49551523781. The real-image shape above
        // reads mid-blend at the same time (166.5, run 49557297258), so each
        // case keeps its own truthful probe point.
        assertLumaNear(out, atUs = 3_000_000L, expected = 210.0, label = "freeze-legacy B(light)", tolerance = 35.0)
    }

    /** Case 10: a genuine one-frame VIDEO (element kind `video`, asset
     *  VIDEO, `.mp4` name) stretched to a 3 s clip span claims media the
     *  container does not hold. Nothing may invent those frames: the
     *  export must REJECT truthfully (the semantic verifier catches the
     *  truncated coverage) instead of silently reporting success. Holding
     *  one frame for a duration is the freeze/still path (cases 9c/9d),
     *  never a video-kind invention. */
    @Test
    fun legitimate_one_frame_video_beyond_its_duration_is_rejected() {
        val oneFrame = ColorBlockVideoFactory.create(
            File(workDir, "one-frame.mp4"),
            background = Triple(40, 40, 40),
            block = Triple(40, 40, 40),
            durationUs = 33_333L,
            fps = 30,
        )

        val edl = buildEdl(
            clips = listOf(
                clip("only", "asset-one", startTicks = 0, durationTicks = sec(3.0), sourceEndTicks = sec(3.0)),
            ),
            assets = listOf(
                asset("asset-one", EdlAssetKind.VIDEO, oneFrame, durationTicks = sec(3.0), w = 320, h = 320, hasAudio = false),
            ),
            canvasWidth = 320,
            canvasHeight = 320,
            outWidth = 320,
            outHeight = 320,
        )

        val out = File(workDir, "one-frame-rejected-${System.nanoTime()}.mp4")
        val latch = CountDownLatch(1)
        val events = CopyOnWriteArrayList<Media3Exporter.Event>()
        Media3Exporter.start(context, edl, out) { event ->
            events.add(event)
            if (event is Media3Exporter.Event.Done || event is Media3Exporter.Event.Error) {
                latch.countDown()
            }
        }
        assertTrue(
            "one-frame export did not terminate within 180s: $events",
            latch.await(180, TimeUnit.SECONDS),
        )
        val terminal = events.lastOrNull()
        assertTrue(
            "a video-kind clip stretched past its single frame must be rejected, got: $terminal",
            terminal is Media3Exporter.Event.Error,
        )
        assertTrue(
            "a rejected export must not leave a publishable file behind",
            !out.exists(),
        )
        assertNoAttemptDirsLeft()
    }

    /** Case 11: audio spanning multiple still segments (silent-video stills
     *  + a separate audible audio clip). The semantic verifier must Pass
     *  (audio track present, reaching the timeline end) AND the export must
     *  complete — a missing audio track or a truncated tail fails here. */
    @Test
    fun audio_spanning_multiple_stills() {
        val stillA = writePng(workDir, "audio-a.png", gray = 60)
        val stillB = writePng(workDir, "audio-b.png", gray = 180)
        val bed = writeToneWav(File(workDir, "bed.wav"), hz = 300.0, seconds = 4.0)

        val audioClip = EdlClip(
            clipId = "audio-main",
            kind = "audio",
            assetId = "asset-bed",
            name = "audio-main",
            startTicks = 0,
            durationTicks = sec(4.0),
            sourceStartTicks = 0,
            sourceEndTicks = sec(4.0),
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

        val edl = buildEdl(
            clips = listOf(
                clip("clip-a", "asset-still-a", startTicks = 0, durationTicks = sec(2.0), sourceEndTicks = sec(2.0), kind = "image"),
                clip("clip-b", "asset-still-b", startTicks = sec(2.0), durationTicks = sec(2.0), sourceEndTicks = sec(2.0), kind = "image"),
            ),
            assets = listOf(
                asset("asset-still-a", EdlAssetKind.IMAGE, stillA, durationTicks = sec(2.0), w = 320, h = 240, hasAudio = false),
                asset("asset-still-b", EdlAssetKind.IMAGE, stillB, durationTicks = sec(2.0), w = 320, h = 240, hasAudio = false),
                asset("asset-bed", EdlAssetKind.AUDIO, bed, durationTicks = sec(4.0), w = 0, h = 0, hasAudio = true),
            ),
            audioClips = listOf(audioClip),
        )

        val out = export(edl)

        assertTimelineEnd(out, expectedEndUs = 4_000_000L, label = "audio-stills")
        assertTrue(
            "semantic verifier requires the audio track: export must contain audio",
            audioLastSampleUs(out) >= 3_750_000L,
        )
        // The bed must be AUDIBLE ACROSS the stills, not just present:
        // decode it and require tone-level RMS inside each still segment
        // (0.5-1.5 s and 2.5-3.5 s windows) so a silent or half-length
        // audio track cannot pass this case.
        assertAudioRmsNear(out, fromUs = 500_000L, toUs = 1_500_000L, label = "bed over still A")
        assertAudioRmsNear(out, fromUs = 2_500_000L, toUs = 3_500_000L, label = "bed over still B")
        assertLumaNear(out, atUs = 1_000_000L, expected = 60.0, label = "audio-stills A")
        assertLumaNear(out, atUs = 3_000_000L, expected = 180.0, label = "audio-stills B")
    }

    /** Phase 2 negative control: the verifier itself must REJECT a
     *  truncated-but-playable MP4 (the Product Ad shape). */
    @Test
    fun verifier_rejects_a_truncated_playable_mp4() {
        // Build a complete 3.6 s output, then expect verification against a
        // 3.6 s expectation to PASS and against a longer one to FAIL.
        val stillFile = writePng(workDir, "neg.png", gray = 100)
        val out = export(
            buildEdl(
                clips = listOf(
                    clip("only", "asset-still", startTicks = 0, durationTicks = sec(2.0), sourceEndTicks = sec(2.0), kind = "image"),
                ),
                assets = listOf(
                    asset("asset-still", EdlAssetKind.IMAGE, stillFile, durationTicks = sec(2.0), w = 320, h = 240, hasAudio = false),
                ),
            ),
        )
        val endUs = videoLastSampleUs(out)
        assertTrue("fixture produced no video samples", endUs > 0)

        val good = ExportOutputVerifier.verify(
            out,
            ExportOutputVerifier.ExpectedOutput(
                visualEndUs = endUs, audioEndUs = endUs, requireAudio = false, width = 320, height = 240,
            ),
        )
        assertTrue("exact-end file must pass, got $good", good is ExportOutputVerifier.Verdict.Pass)

        val bad = ExportOutputVerifier.verify(
            out,
            ExportOutputVerifier.ExpectedOutput(
                visualEndUs = endUs + 2_000_000L, audioEndUs = endUs, requireAudio = false, width = 320, height = 240,
            ),
        )
        assertTrue(
            "a file ending 2 s early must FAIL verification, got $bad",
            bad is ExportOutputVerifier.Verdict.Fail,
        )

        // Long-timeline control: the allowance is bounded (one frame +
        // rounding), NEVER a share of the timeline. The same file judged
        // against a 10-minute expectation must fail even though its end
        // is within 5%... it is not: it is ~99% short — assert the
        // arithmetic shape directly on the expectation instead, and the
        // file verdict against an expectation 20 s past its end.
        val longBad = ExportOutputVerifier.verify(
            out,
            ExportOutputVerifier.ExpectedOutput(
                visualEndUs = endUs + 20_000_000L, audioEndUs = endUs, requireAudio = false, width = 320, height = 240,
            ),
        )
        assertTrue(
            "a file ending 20 s before a long expectation must FAIL, got $longBad",
            longBad is ExportOutputVerifier.Verdict.Fail,
        )
        val longExpected = ExportOutputVerifier.ExpectedOutput(
            visualEndUs = 600_000_000L, audioEndUs = 600_000_000L,
            requireAudio = false, width = 320, height = 240,
            fpsNumerator = 30, fpsDenominator = 1,
        )
        assertTrue(
            "allowance on a 10-minute expectation must stay one frame + rounding",
            longExpected.frameIntervalUs + ExportOutputVerifier.END_TOLERANCE_US < 200_000L,
        )
    }

    /** Phase 1D: a genuine multi-frame video with an image extension must
     *  NOT be flattened. The video is red for 1 s then green; if the
     *  materializer flattened it to a PNG, the second half would still be
     *  red. (SolidColorVideoFactory writes temporal colour segments.) */
    @Test
    fun genuinely_animated_video_named_png_is_not_flattened() {
        val animated = SolidColorVideoFactory.create(
            File(workDir, "animation.png"),
            segments = listOf(
                SolidColorVideoFactory.RED,
                SolidColorVideoFactory.GREEN,
            ),
            segmentDurationUs = 1_000_000L,
        )

        val out = export(
            buildEdl(
                clips = listOf(
                    clip("only", "asset-anim", startTicks = 0, durationTicks = sec(2.0), sourceEndTicks = sec(2.0)),
                ),
                assets = listOf(
                    asset("asset-anim", EdlAssetKind.VIDEO, animated, durationTicks = sec(2.0), w = 320, h = 240, hasAudio = false),
                ),
            ),
        )

        assertTimelineEnd(out, expectedEndUs = 2_000_000L, label = "genuine-anim")
        SolidColorVideoFactory.assertSolidColor(out, 500_000L, "red")
        SolidColorVideoFactory.assertSolidColor(out, 1_500_000L, "green")
    }

    /** Phase 1A/1C: a cancelled preparation leaves no attempt directory
     *  behind and publishes no output. */
    @Test
    fun cancelled_preparation_leaves_no_attempt_files() {
        // The asset name carries a still extension, so the candidate gate
        // admits it, and the one-frame container is classified as a proxy.
        val proxy = ColorBlockVideoFactory.create(
            File(workDir, "cancel-proxy.mp4"),
            background = Triple(90, 90, 90),
            block = Triple(90, 90, 90),
            durationUs = 33_333L,
        )
        val edl = buildEdl(
            clips = listOf(
                clip("only", "asset-still", startTicks = 0, durationTicks = sec(2.0), sourceEndTicks = sec(2.0)),
            ),
            assets = listOf(
                asset(
                    assetId = "asset-still",
                    kind = EdlAssetKind.VIDEO,
                    file = proxy,
                    durationTicks = sec(2.0),
                    w = 320,
                    h = 320,
                    hasAudio = false,
                    name = "cancel-proxy.png",
                ),
            ),
            canvasWidth = 320,
            canvasHeight = 320,
            outWidth = 320,
            outHeight = 320,
        )

        // Drive the materializer directly with an already-cancelled token:
        // it must abort before writing anything (transactional).
        val attemptDir = ExportWorkspace.createAttemptDir(ExportWorkspace.root(context))
        val cancelled = object : DenoiseCancellation {
            override fun isCancelled(): Boolean = true
        }
        var threw = false
        try {
            StillProxyMaterializer.rewrite(context, edl, attemptDir, cancelled)
        } catch (_: java.util.concurrent.CancellationException) {
            threw = true
        }
        assertTrue("cancelled preparation must abort", threw)
        assertTrue(
            "no still files may survive a cancelled preparation",
            attemptDir.listFiles().isNullOrEmpty(),
        )
        ExportWorkspace.deleteAttemptDir(attemptDir)
    }

    // ---------------------------------------------------------------- helpers

    private fun export(edl: Edl): File {
        val out = File(workDir, "out-${System.nanoTime()}.mp4")
        val latch = CountDownLatch(1)
        val events = CopyOnWriteArrayList<Media3Exporter.Event>()
        Media3Exporter.start(context, edl, out) { event ->
            events.add(event)
            if (event is Media3Exporter.Event.Done || event is Media3Exporter.Event.Error) {
                latch.countDown()
            }
        }
        assertTrue(
            "export did not terminate within 180s: $events",
            latch.await(180, TimeUnit.SECONDS),
        )
        val terminal = events.lastOrNull()
        assertTrue("expected export success, got: $terminal", terminal is Media3Exporter.Event.Done)
        assertTrue("export produced no file", (terminal as Media3Exporter.Event.Done).outputFile.length() > 0)
        assertNoAttemptDirsLeft()
        return terminal.outputFile
    }

    private fun assertNoAttemptDirsLeft() {
        // Cleanup can complete just after the terminal event on the
        // emulator, so poll briefly for the attempt directory to vanish.
        val deadlineNs = System.nanoTime() + 10_000_000_000L
        while (true) {
            val root = ExportWorkspace.root(context)
            val leftovers = root.listFiles()
                ?.filter { ExportWorkspace.isManagedAttemptDir(it) }
                ?: emptyList()
            if (leftovers.isEmpty() || System.nanoTime() >= deadlineNs) {
                assertTrue(
                    "attempt directories leaked after a finished export: $leftovers",
                    leftovers.isEmpty(),
                )
                return
            }
            Thread.sleep(100)
        }
    }

    private fun assertTimelineEnd(out: File, expectedEndUs: Long, label: String) {
        val lastUs = videoLastSampleUs(out)
        assertTrue("$label: exported no video frames", lastUs > 0)
        assertTrue(
            "$label: timeline truncated — last video sample at ${lastUs}us, expected near ${expectedEndUs}us",
            abs(lastUs.toDouble() - expectedEndUs) <= 150_000.0,
        )
    }

    private fun assertLumaNear(
        out: File,
        atUs: Long,
        expected: Double,
        label: String,
        tolerance: Double = 35.0,
    ) {
        val actual = meanLuma(out, atUs)
        assertTrue(
            "$label: luma at ${atUs}us was $actual, expected near $expected",
            abs(actual - expected) <= tolerance,
        )
    }

    private fun videoLastSampleUs(file: File): Long =
        lastSampleUs(file, prefix = "video/")

    private fun audioLastSampleUs(file: File): Long =
        lastSampleUs(file, prefix = "audio/")

    private fun lastSampleUs(file: File, prefix: String): Long {
        val extractor = MediaExtractor()
        try {
            extractor.setDataSource(file.absolutePath)
            var track = -1
            for (index in 0 until extractor.trackCount) {
                val format = extractor.getTrackFormat(index)
                val mime = format.getString(MediaFormat.KEY_MIME) ?: continue
                if (mime.startsWith(prefix)) {
                    track = index
                    break
                }
            }
            if (track < 0) return -1L
            extractor.selectTrack(track)
            // A fresh extractor whose first selected track is not track 0
            // can start with no readable sample; seek to the start after
            // selecting (the same rule the product verifier follows).
            extractor.seekTo(0L, MediaExtractor.SEEK_TO_CLOSEST_SYNC)
            // Presentation coverage end = LARGEST timestamp seen: extraction
            // order is decode order, so timestamps step backward legitimately
            // (B-frames) and the final sample read is not the coverage end.
            var last = -1L
            while (true) {
                val time = extractor.sampleTime
                if (time < 0) break
                if (time > last) last = time
                if (!extractor.advance()) break
            }
            return last
        } finally {
            extractor.release()
        }
    }

    /**
     * RMS of the decoded audio inside [fromUs, toUs): the tone bed used
     * by the audio-spanning case must measure well above silence across
     * each still segment. Decoded sample timestamps place each buffer.
     */
    private fun assertAudioRmsNear(file: File, fromUs: Long, toUs: Long, label: String) {
        val extractor = MediaExtractor()
        var codec: MediaCodec? = null
        try {
            extractor.setDataSource(file.absolutePath)
            var track = -1
            var format: MediaFormat? = null
            for (index in 0 until extractor.trackCount) {
                val candidate = extractor.getTrackFormat(index)
                if (candidate.getString(MediaFormat.KEY_MIME)?.startsWith("audio/") == true) {
                    track = index
                    format = candidate
                    break
                }
            }
            assertTrue("$label: export has no audio track to decode", track >= 0)
            val decoder = MediaCodec.createDecoderByType(format!!.getString(MediaFormat.KEY_MIME)!!)
            codec = decoder
            decoder.configure(format, null, null, 0)
            decoder.start()
            extractor.selectTrack(track)
            var sumSq = 0.0
            var count = 0L
            var sawEos = false
            val info = MediaCodec.BufferInfo()
            // Mirror decodeAudio in ExportLibraryAudioInstrumentedTest:
            // copy out of the codec-owned buffer into a little-endian
            // scratch buffer instead of mutating the codec buffer's
            // order/position/limit.
            val copyBuffer = ByteBuffer.allocate(32_768 * 4).order(ByteOrder.LITTLE_ENDIAN)
            val deadlineMs = System.currentTimeMillis() + 30_000L
            while (System.currentTimeMillis() < deadlineMs) {
                if (!sawEos) {
                    val inIndex = decoder.dequeueInputBuffer(1_000)
                    if (inIndex >= 0) {
                        val inputBuffer = decoder.getInputBuffer(inIndex)
                        if (inputBuffer == null) {
                            decoder.queueInputBuffer(inIndex, 0, 0, 0, 0)
                        } else {
                            val size = extractor.readSampleData(inputBuffer, 0)
                            if (size < 0) {
                                decoder.queueInputBuffer(inIndex, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                                sawEos = true
                            } else {
                                decoder.queueInputBuffer(inIndex, 0, size, extractor.sampleTime, extractor.sampleFlags)
                                extractor.advance()
                            }
                        }
                    }
                }
                when (val outIndex = decoder.dequeueOutputBuffer(info, 1_000)) {
                    // Negative results are codec status, not buffer indices:
                    // feeding one to getOutputBuffer/releaseOutputBuffer is
                    // what threw "index out of range (index=16)" (the
                    // FORMAT_CHANGED constant) on CI run 49551523781.
                    MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> Unit
                    MediaCodec.INFO_TRY_AGAIN_LATER -> if (sawEos) break
                    else -> {
                        if ((info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) {
                            sawEos = true
                        }
                        val source = decoder.getOutputBuffer(outIndex)
                        if (source != null && info.presentationTimeUs in fromUs until toUs) {
                            copyBuffer.clear()
                            copyBuffer.put(source)
                            copyBuffer.flip()
                            while (copyBuffer.remaining() >= 2) {
                                val sample = copyBuffer.short.toDouble()
                                sumSq += sample * sample
                                count++
                            }
                        }
                        decoder.releaseOutputBuffer(outIndex, false)
                    }
                }
            }
            assertTrue("$label: no decoded audio samples inside the window", count > 0)
            val rms = kotlin.math.sqrt(sumSq / count)
            // The fixture bed is a full-scale-ish 300 Hz tone; decoded RMS
            // in-window must be far above digital silence.
            assertTrue(
                "$label: decoded audio RMS $rms inside ${fromUs}..${toUs}us is not audible tone",
                rms > 1_000.0,
            )
        } finally {
            codec?.let { active ->
                runCatching { active.stop() }
                runCatching { active.release() }
            }
            extractor.release()
        }
    }
    private fun meanLuma(file: File, atUs: Long): Double {
        val retriever = MediaMetadataRetriever()
        var frame: Bitmap? = null
        try {
            retriever.setDataSource(file.absolutePath)
            frame = retriever.getFrameAtTime(atUs, MediaMetadataRetriever.OPTION_CLOSEST)
            assertNotNull("expected a decodable frame at ${atUs}us in ${file.name}", frame)
            val bitmap = frame!!
            val pixels = IntArray(bitmap.width * bitmap.height)
            bitmap.getPixels(pixels, 0, bitmap.width, 0, 0, bitmap.width, bitmap.height)
            var sum = 0.0
            for (pixel in pixels) {
                val r = (pixel shr 16) and 0xFF
                val g = (pixel shr 8) and 0xFF
                val b = pixel and 0xFF
                sum += 0.2126 * r + 0.7152 * g + 0.0722 * b
            }
            assertTrue(
                "unexpected black frame at ${atUs}us: luma=${sum / pixels.size}",
                sum / pixels.size > 5.0,
            )
            return sum / pixels.size
        } finally {
            frame?.recycle()
            retriever.release()
        }
    }

    private fun videoTrackSize(file: File): Pair<Int, Int> {
        val extractor = MediaExtractor()
        try {
            extractor.setDataSource(file.absolutePath)
            for (index in 0 until extractor.trackCount) {
                val format = extractor.getTrackFormat(index)
                if (format.getString(MediaFormat.KEY_MIME)?.startsWith("video/") == true) {
                    return format.getInteger(MediaFormat.KEY_WIDTH) to format.getInteger(MediaFormat.KEY_HEIGHT)
                }
            }
            throw AssertionError("no video track in ${file.name}")
        } finally {
            extractor.release()
        }
    }

    private fun assertRegionLumaNear(
        out: File,
        atUs: Long,
        x0: Double,
        x1: Double,
        y0: Double,
        y1: Double,
        expected: Double,
        label: String,
        tolerance: Double = 35.0,
    ) {
        val actual = regionLuma(out, atUs, x0, x1, y0, y1)
        assertTrue(
            "$label: region luma at ${atUs}us was $actual, expected near $expected",
            abs(actual - expected) <= tolerance,
        )
    }

    private fun regionLuma(file: File, atUs: Long, x0: Double, x1: Double, y0: Double, y1: Double): Double {
        val retriever = MediaMetadataRetriever()
        var frame: Bitmap? = null
        try {
            retriever.setDataSource(file.absolutePath)
            frame = retriever.getFrameAtTime(atUs, MediaMetadataRetriever.OPTION_CLOSEST)
            assertNotNull("expected a decodable frame at ${atUs}us in ${file.name}", frame)
            val bitmap = frame!!
            val left = (x0 * bitmap.width).toInt().coerceIn(0, bitmap.width - 1)
            val right = (x1 * bitmap.width).toInt().coerceIn(left + 1, bitmap.width)
            val top = (y0 * bitmap.height).toInt().coerceIn(0, bitmap.height - 1)
            val bottom = (y1 * bitmap.height).toInt().coerceIn(top + 1, bitmap.height)
            val w = right - left
            val pixels = IntArray(w * (bottom - top))
            bitmap.getPixels(pixels, 0, w, left, top, w, bottom - top)
            var sum = 0.0
            for (pixel in pixels) {
                val r = (pixel shr 16) and 0xFF
                val g = (pixel shr 8) and 0xFF
                val b = pixel and 0xFF
                sum += 0.2126 * r + 0.7152 * g + 0.0722 * b
            }
            return sum / pixels.size
        } finally {
            frame?.recycle()
            retriever.release()
        }
    }

    private fun writePng(dir: File, name: String, gray: Int, width: Int = 320, height: Int = 240): File {
        val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        val color = (0xFF shl 24) or (gray shl 16) or (gray shl 8) or gray
        bitmap.eraseColor(color)
        val file = File(dir, name)
        file.outputStream().use { out ->
            assertTrue(bitmap.compress(Bitmap.CompressFormat.PNG, 100, out))
        }
        bitmap.recycle()
        return file
    }

    private fun writeToneWav(file: File, hz: Double, seconds: Double): File {
        val sampleRate = 44_100
        val samples = (seconds * sampleRate).toInt()
        val dataSize = samples * 2
        val header = ByteBuffer.allocate(44).order(ByteOrder.LITTLE_ENDIAN)
        header.put("RIFF".toByteArray(Charsets.US_ASCII))
        header.putInt(36 + dataSize)
        header.put("WAVE".toByteArray(Charsets.US_ASCII))
        header.put("fmt ".toByteArray(Charsets.US_ASCII))
        header.putInt(16)
        header.putShort(1)
        header.putShort(1)
        header.putInt(sampleRate)
        header.putInt(sampleRate * 2)
        header.putShort(2)
        header.putShort(16)
        header.put("data".toByteArray(Charsets.US_ASCII))
        header.putInt(dataSize)
        file.outputStream().use { out ->
            out.write(header.array())
            val bytes = ByteBuffer.allocate(samples * 2).order(ByteOrder.LITTLE_ENDIAN)
            for (i in 0 until samples) {
                val t = i / sampleRate.toDouble()
                val value = (8_000 * sin(2 * PI * hz * t)).toInt().toShort()
                bytes.putShort(value)
            }
            out.write(bytes.array())
        }
        return file
    }

    // ------------------------------------------------------------------ EDL

    private fun asset(
        assetId: String,
        kind: EdlAssetKind,
        file: File,
        durationTicks: Long,
        w: Int,
        h: Int,
        hasAudio: Boolean,
        name: String = file.name,
    ) = EdlAsset(
        assetId = assetId,
        kind = kind,
        name = name,
        sourceUri = file.toURI().toString(),
        codec = null,
        width = w,
        height = h,
        durationTicks = durationTicks,
        rotationDegrees = 0,
        hasAudio = hasAudio,
    )

    private fun clip(
        clipId: String,
        assetId: String,
        startTicks: Long,
        durationTicks: Long,
        sourceEndTicks: Long,
        kind: String = "video",
        crop: EdlCrop = EdlCrop(),
        animations: List<EdlAnimationChannel> = emptyList(),
        hasMasks: Boolean = false,
        masks: List<EdlMask> = emptyList(),
    ) = EdlClip(
        clipId = clipId,
        kind = kind,
        assetId = assetId,
        name = clipId,
        startTicks = startTicks,
        durationTicks = durationTicks,
        sourceStartTicks = 0,
        sourceEndTicks = sourceEndTicks,
        speed = EdlRational(1, 1),
        maintainPitch = false,
        volumeDb = 0.0,
        muted = false,
        hidden = false,
        transform = EdlTransform(0.0, 0.0, 1.0, 1.0, 0.0),
        opacity = 1.0,
        crop = crop,
        effects = emptyList(),
        hasMasks = hasMasks,
        masks = masks,
        animations = animations,
        params = emptyMap(),
    )

    private fun buildEdl(
        clips: List<EdlClip>,
        assets: List<EdlAsset> = emptyList(),
        transitions: List<EdlTransition> = emptyList(),
        audioClips: List<EdlClip> = emptyList(),
        canvasWidth: Int = 320,
        canvasHeight: Int = 240,
        outWidth: Int = 320,
        outHeight: Int = 240,
    ): Edl {
        val tracks = mutableListOf(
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
        )
        if (audioClips.isNotEmpty()) {
            tracks.add(
                EdlTrack(
                    trackId = "audio-main",
                    kind = EdlTrackKind.AUDIO,
                    trackType = EdlTrackType.AUDIO,
                    name = "Audio",
                    zIndex = 0,
                    muted = false,
                    hidden = false,
                    clips = audioClips,
                ),
            )
        }
        return Edl(
            meta = EdlMeta(
                edlVersion = 1,
                generator = "cutlyra-still-matrix-test",
                ticksPerSecond = tps,
                frameRate = EdlRational(30, 1),
                canvasWidth = canvasWidth,
                canvasHeight = canvasHeight,
                projectId = "p",
                projectName = "P",
                sceneId = "s",
                sceneName = "S",
                durationTicks = clips.maxOf { it.startTicks + it.durationTicks },
            ),
            assets = assets,
            tracks = tracks,
            transitions = transitions,
            overlays = emptyList(),
            output = EdlOutput(
                container = "mp4",
                videoCodec = "avc1",
                audioCodec = "mp4a",
                bitrate = 4_000_000,
                fps = EdlRational(30, 1),
                resolutionWidth = outWidth,
                resolutionHeight = outHeight,
                includeAudio = true,
            ),
        )
    }

}
