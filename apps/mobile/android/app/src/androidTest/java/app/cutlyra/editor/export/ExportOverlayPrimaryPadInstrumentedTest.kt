package app.cutlyra.editor.export

import android.content.Context
import android.media.MediaExtractor
import android.media.MediaFormat
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import app.cutlyra.editor.edl.Edl
import app.cutlyra.editor.edl.EdlAnimationChannel
import app.cutlyra.editor.edl.EdlAsset
import app.cutlyra.editor.edl.EdlAssetKind
import app.cutlyra.editor.edl.EdlClip
import app.cutlyra.editor.edl.EdlKeyframe
import app.cutlyra.editor.edl.EdlMeta
import app.cutlyra.editor.edl.EdlOutput
import app.cutlyra.editor.edl.EdlRational
import app.cutlyra.editor.edl.EdlTrack
import app.cutlyra.editor.edl.EdlTrackKind
import app.cutlyra.editor.edl.EdlTrackType
import app.cutlyra.editor.edl.EdlTransform
import app.cutlyra.editor.edl.EdlTransition
import app.cutlyra.editor.test.R
import org.junit.After
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.nio.ByteBuffer
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * End-to-end half of the POCO Gate B3 regression (structural half:
 * `ExportCrossfadeLuminanceInstrumentedTest.overlay_sequence_is_padded_
 * to_project_end_and_gated_to_its_span`).
 *
 * The physical defect (Gate B3, QA3 `ba8c6291`): two sequential main-track
 * clips built from the SAME 20.5 s source plus a short overlay ending at the
 * first clip boundary exported a 20.46 s VIDEO stream (592 frames) inside a
 * 41.01 s container — the second main clip was audio-only. Overlay sequences
 * registered before the base become Media3's primary (clock) sequence, and
 * without a trailing pad the export clock ended with the overlay.
 *
 * This miniature reproduces that exact shape with real exported media: the
 * bundled 2 s `test_clip.mp4` (video + AAC audio) appended twice on the main
 * track, a solid-blue overlay clip ending at the 1 s clip boundary, and a
 * real `Media3Exporter` export. Assertions read the produced MP4 back:
 * video samples must reach the full 2 s project length, the blue overlay
 * must be visible inside its span and gone after it (the base clip underneath
 * — not the pad's black frames — must show through), and audio must run the
 * full project.
 *
 * Variants pin the neighbouring shapes the pad/gate must not break: a leading
 * overlay gap, multiple overlays with a gap between them, keyframed overlay
 * opacity, and a crossfade transition at the clip boundary with a short
 * overlay present.
 */
@RunWith(AndroidJUnit4::class)
class ExportOverlayPrimaryPadInstrumentedTest {
    private lateinit var context: Context
    private lateinit var mainSource: File
    private lateinit var blueSource: File
    private lateinit var outputFile: File

    private val ticksPerSecond = 120_000L
    private val oneSecondTicks = ticksPerSecond

    @Before
    fun setUp() {
        context = ApplicationProvider.getApplicationContext()
        val testContext = InstrumentationRegistry.getInstrumentation().context
        mainSource = File(context.cacheDir, "b3pad_main_${System.nanoTime()}.mp4")
        testContext.resources.openRawResource(R.raw.test_clip).use { input ->
            mainSource.outputStream().use { output -> input.copyTo(output) }
        }
        blueSource = File(context.cacheDir, "b3pad_blue_${System.nanoTime()}.mp4")
        SolidColorVideoFactory.create(
            blueSource,
            listOf(SolidColorVideoFactory.BLUE),
            segmentDurationUs = 2_000_000L,
        )
        outputFile = File(context.cacheDir, "b3pad_export_${System.nanoTime()}.mp4")
    }

    @After
    fun tearDown() {
        mainSource.delete()
        blueSource.delete()
        outputFile.delete()
    }

    // -- the defect shape -----------------------------------------------------

    @Test
    fun short_overlay_ending_at_first_boundary_does_not_truncate_video() {
        val edl = buildEdl(
            overlayClips = listOf(overlayClip("o1", startTicks = 0, durationTicks = oneSecondTicks)),
        )
        val out = runExport(edl)

        assertStreamReachesEnd(out, "video/", expectedEndUs = 2_000_000L)
        assertStreamReachesEnd(out, "audio/", expectedEndUs = 2_000_000L)
        // Inside the span the overlay covers the base...
        assertBlueDominant(out, atUs = 500_000L)
        // ...after it ends the SECOND main clip is what shows (decoded pixels,
        // not the pad's black frames and not a frozen overlay tail).
        assertMainVisible(out, atUs = 1_500_000L)
        assertMainVisible(out, atUs = 1_900_000L)
    }

    @Test
    fun leading_overlay_gap_shows_base_then_overlay() {
        val edl = buildEdl(
            overlayClips = listOf(
                overlayClip("o1", startTicks = oneSecondTicks, durationTicks = oneSecondTicks),
            ),
        )
        val out = runExport(edl)

        assertStreamReachesEnd(out, "video/", expectedEndUs = 2_000_000L)
        assertStreamReachesEnd(out, "audio/", expectedEndUs = 2_000_000L)
        assertMainVisible(out, atUs = 500_000L)
        assertBlueDominant(out, atUs = 1_500_000L)
    }

    @Test
    fun multiple_overlays_with_gap_do_not_truncate_or_bleed() {
        val halfSecond = oneSecondTicks / 2
        val edl = buildEdl(
            overlayClips = listOf(
                overlayClip("o1", startTicks = 0, durationTicks = halfSecond),
                overlayClip("o2", startTicks = oneSecondTicks + halfSecond, durationTicks = halfSecond),
            ),
        )
        val out = runExport(edl)

        assertStreamReachesEnd(out, "video/", expectedEndUs = 2_000_000L)
        assertStreamReachesEnd(out, "audio/", expectedEndUs = 2_000_000L)
        assertBlueDominant(out, atUs = 250_000L)
        assertMainVisible(out, atUs = 1_000_000L)
        assertBlueDominant(out, atUs = 1_750_000L)
    }

    @Test
    fun animated_opacity_overlay_runs_full_project() {
        val fadeIn = EdlAnimationChannel(
            propertyPath = "opacity",
            componentKey = null,
            extrapolationBefore = "hold",
            extrapolationAfter = "hold",
            keyframes = listOf(
                EdlKeyframe(
                    keyframeId = "k0", timeTicks = 0, value = 0.0,
                    interpolation = "linear", leftHandle = null, rightHandle = null,
                ),
                EdlKeyframe(
                    keyframeId = "k1", timeTicks = 2 * oneSecondTicks, value = 1.0,
                    interpolation = "linear", leftHandle = null, rightHandle = null,
                ),
            ),
        )
        val edl = buildEdl(
            overlayClips = listOf(
                overlayClip(
                    "o1", startTicks = 0, durationTicks = 2 * oneSecondTicks,
                    animations = listOf(fadeIn),
                ),
            ),
        )
        val out = runExport(edl)

        assertStreamReachesEnd(out, "video/", expectedEndUs = 2_000_000L)
        assertStreamReachesEnd(out, "audio/", expectedEndUs = 2_000_000L)
        // Early: opacity ~0.125 at 250 ms — base dominates, not solid blue.
        assertNotBlueDominant(out, atUs = 250_000L)
        assertMainVisible(out, atUs = 250_000L)
        // Late: opacity ~0.875 at 1.75 s — overlay clearly dominant.
        assertBlueDominant(out, atUs = 1_750_000L)
    }

    @Test
    fun crossfade_at_boundary_with_short_overlay_keeps_full_video() {
        val edl = buildEdl(
            overlayClips = listOf(overlayClip("o1", startTicks = 0, durationTicks = oneSecondTicks)),
            withCrossfade = true,
        )
        val out = runExport(edl)

        assertStreamReachesEnd(out, "video/", expectedEndUs = 2_000_000L)
        assertStreamReachesEnd(out, "audio/", expectedEndUs = 2_000_000L)
        assertBlueDominant(out, atUs = 500_000L)
        // Around the compressed seam (≈1 s) frames must be real content:
        // neither black nor a stuck overlay frame.
        assertMainVisible(out, atUs = 950_000L)
        assertMainVisible(out, atUs = 1_050_000L)
        assertMainVisible(out, atUs = 1_500_000L)
    }

    // -- export + decoded-media assertions ------------------------------------

    private fun runExport(edl: Edl): File {
        outputFile.delete()
        val latch = CountDownLatch(1)
        val events = mutableListOf<Media3Exporter.Event>()
        Media3Exporter.start(context, edl, outputFile) { event ->
            events.add(event)
            if (event is Media3Exporter.Event.Done || event is Media3Exporter.Event.Error) {
                latch.countDown()
            }
        }
        assertTrue(
            "B3-pad export did not terminate within 180s",
            latch.await(180, TimeUnit.SECONDS),
        )
        val terminal = events.lastOrNull()
        if (terminal !is Media3Exporter.Event.Done) {
            fail("expected B3-pad export to succeed, got: $terminal")
        }
        val done = terminal as Media3Exporter.Event.Done
        assertTrue("exported file must exist and be non-empty", done.outputFile.length() > 0)
        return done.outputFile
    }

    /**
     * Last sample PTS and sample count for [mimePrefix].
     *
     * Uses the proven sample loop from `ExportFrameRateInstrumentedTest`:
     * `readSampleData` must run BEFORE `sampleTime` is read. Reading
     * `sampleTime` first works for the video track (selectTrack loads its
     * first sample) but returns -1 for the audio track on this API level,
     * which made the old loop exit at count=0 and falsely report a missing
     * audio stream (PR #174 CI: all 5 tests failed only on this helper).
     * The failure message now dumps the full track inventory so a genuinely
     * audio-less export is distinguishable from a helper bug.
     */
    private fun streamInventory(file: File, mimePrefix: String): Pair<Long, Int> {
        val extractor = MediaExtractor()
        try {
            extractor.setDataSource(file.absolutePath)
            val tracks = mutableListOf<String>()
            for (i in 0 until extractor.trackCount) {
                val format = extractor.getTrackFormat(i)
                val mime = format.getString(MediaFormat.KEY_MIME) ?: "<no-mime>"
                tracks.add("$i:$mime")
                if (!mime.startsWith(mimePrefix)) continue
                extractor.selectTrack(i)
                val buffer = ByteBuffer.allocate(1024 * 1024)
                var lastUs = -1L
                var count = 0
                while (true) {
                    buffer.clear()
                    if (extractor.readSampleData(buffer, 0) < 0) break
                    val t = extractor.sampleTime
                    if (t >= 0) lastUs = t
                    count++
                    extractor.advance()
                }
                assertTrue(
                    "expected $mimePrefix samples in $file; tracks=$tracks",
                    count > 0,
                )
                return lastUs to count
            }
            fail("no $mimePrefix track found in $file; tracks=$tracks")
            error("unreachable")
        } finally {
            extractor.release()
        }
    }

    private fun assertStreamReachesEnd(file: File, mimePrefix: String, expectedEndUs: Long) {
        val (lastUs, count) = streamInventory(file, mimePrefix)
        // Last PTS is one frame early by construction; allow 250 ms of slack
        // for frame quantization / priming, but a truncated (overlay-length)
        // stream misses by ~1 s and fails loudly.
        assertTrue(
            "$mimePrefix stream must reach the ~${expectedEndUs}us project end " +
                "(the B3 defect ended video at the 1s overlay boundary); " +
                "last PTS=${lastUs}us samples=$count",
            lastUs >= expectedEndUs - 250_000L,
        )
    }

    private fun isBlueDominant(file: File, atUs: Long): Boolean {
        val (r, g, b) = SolidColorVideoFactory.centerPixelAt(file, atUs)
        return b > r + 30 && b > g + 30
    }

    private fun assertBlueDominant(file: File, atUs: Long) {
        val pixel = SolidColorVideoFactory.centerPixelAt(file, atUs)
        assertTrue(
            "frame at ${atUs}us should be the solid-blue overlay, center pixel was $pixel",
            isBlueDominant(file, atUs),
        )
    }

    private fun assertNotBlueDominant(file: File, atUs: Long) {
        val pixel = SolidColorVideoFactory.centerPixelAt(file, atUs)
        assertTrue(
            "frame at ${atUs}us should NOT be solid blue (overlay faded/absent), center pixel was $pixel",
            !isBlueDominant(file, atUs),
        )
    }

    /** Real base content: decodable, not near-black, not the blue overlay. */
    private fun assertMainVisible(file: File, atUs: Long) {
        val frame = SolidColorVideoFactory.pixelAt(file, atUs, 0.5, 0.5)
        val (r, g, b) = frame
        assertTrue(
            "frame at ${atUs}us must be real main-track content, not black pad; center pixel was $frame",
            r + g + b > 90,
        )
        assertNotBlueDominant(file, atUs)
    }

    // -- EDL fixture ------------------------------------------------------------

    private fun identityTransform() = EdlTransform(0.0, 0.0, 1.0, 1.0, 0.0)

    private fun mainClip(clipId: String, startTicks: Long): EdlClip = EdlClip(
        clipId = clipId,
        kind = "video",
        assetId = "asset-main",
        name = clipId,
        startTicks = startTicks,
        durationTicks = oneSecondTicks,
        sourceStartTicks = 0,
        sourceEndTicks = oneSecondTicks,
        speed = EdlRational(1, 1),
        maintainPitch = false,
        volumeDb = 0.0,
        muted = false,
        hidden = false,
        transform = identityTransform(),
        opacity = 1.0,
        effects = emptyList(),
        hasMasks = false,
        animations = emptyList(),
        params = emptyMap(),
    )

    private fun overlayClip(
        clipId: String,
        startTicks: Long,
        durationTicks: Long,
        animations: List<EdlAnimationChannel> = emptyList(),
    ): EdlClip = EdlClip(
        clipId = clipId,
        kind = "video",
        assetId = "asset-blue",
        name = clipId,
        startTicks = startTicks,
        durationTicks = durationTicks,
        sourceStartTicks = 0,
        sourceEndTicks = durationTicks,
        speed = EdlRational(1, 1),
        maintainPitch = false,
        volumeDb = 0.0,
        muted = false,
        hidden = false,
        transform = identityTransform(),
        opacity = 1.0,
        effects = emptyList(),
        hasMasks = false,
        animations = animations,
        params = emptyMap(),
    )

    private fun buildEdl(
        overlayClips: List<EdlClip>,
        withCrossfade: Boolean = false,
    ): Edl {
        val mainAsset = EdlAsset(
            assetId = "asset-main",
            kind = EdlAssetKind.VIDEO,
            name = mainSource.name,
            sourceUri = mainSource.toURI().toString(),
            codec = null,
            width = 320,
            height = 240,
            durationTicks = 2 * oneSecondTicks,
            rotationDegrees = 0,
            hasAudio = true,
        )
        val blueAsset = EdlAsset(
            assetId = "asset-blue",
            kind = EdlAssetKind.VIDEO,
            name = blueSource.name,
            sourceUri = blueSource.toURI().toString(),
            codec = null,
            width = 320,
            height = 240,
            durationTicks = 2 * oneSecondTicks,
            rotationDegrees = 0,
            hasAudio = false,
        )
        return Edl(
            meta = EdlMeta(
                edlVersion = 1,
                generator = "cutlyra-b3-pad-e2e-test",
                ticksPerSecond = ticksPerSecond,
                frameRate = EdlRational(30, 1),
                canvasWidth = 320,
                canvasHeight = 240,
                projectId = "proj-b3pad",
                projectName = "B3 Pad E2E Fixture",
                sceneId = "scene-1",
                sceneName = "Scene 1",
                durationTicks = 2 * oneSecondTicks,
            ),
            assets = listOf(mainAsset, blueAsset),
            tracks = listOf(
                EdlTrack(
                    trackId = "track-main",
                    kind = EdlTrackKind.MAIN,
                    trackType = EdlTrackType.VIDEO,
                    name = "Main",
                    zIndex = 0,
                    muted = false,
                    hidden = false,
                    clips = listOf(
                        mainClip("c1", startTicks = 0),
                        mainClip("c2", startTicks = oneSecondTicks),
                    ),
                ),
                EdlTrack(
                    trackId = "track-overlay",
                    kind = EdlTrackKind.OVERLAY,
                    trackType = EdlTrackType.VIDEO,
                    name = "Overlay",
                    zIndex = 1,
                    muted = false,
                    hidden = false,
                    clips = overlayClips,
                ),
            ),
            transitions = if (withCrossfade) {
                listOf(
                    EdlTransition(
                        transitionId = "t-1",
                        afterClipId = "c1",
                        kind = "crossfade",
                        durationTicks = oneSecondTicks / 5,
                    ),
                )
            } else {
                emptyList()
            },
            overlays = emptyList(),
            output = EdlOutput(
                container = "mp4",
                videoCodec = "avc1",
                audioCodec = "mp4a",
                bitrate = 4_000_000,
                fps = EdlRational(30, 1),
                resolutionWidth = 320,
                resolutionHeight = 240,
                includeAudio = true,
            ),
        )
    }
}
