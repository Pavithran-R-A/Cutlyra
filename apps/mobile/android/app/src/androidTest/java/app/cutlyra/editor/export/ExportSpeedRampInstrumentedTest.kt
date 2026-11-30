package app.cutlyra.editor.export

import android.content.Context
import android.graphics.Bitmap
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMetadataRetriever
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.cutlyra.editor.edl.Edl
import app.cutlyra.editor.edl.EdlAsset
import app.cutlyra.editor.edl.EdlAssetKind
import app.cutlyra.editor.edl.EdlClip
import app.cutlyra.editor.edl.EdlMeta
import app.cutlyra.editor.edl.EdlOutput
import app.cutlyra.editor.edl.EdlRational
import app.cutlyra.editor.edl.EdlSpeedPoint
import app.cutlyra.editor.edl.EdlSpeedRamp
import app.cutlyra.editor.edl.EdlTrack
import app.cutlyra.editor.edl.EdlTrackKind
import app.cutlyra.editor.edl.EdlTrackType
import app.cutlyra.editor.edl.EdlTransform
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.math.abs
import kotlin.math.roundToInt
import kotlin.math.roundToLong

/**
 * Decoded-MP4 verification for speed ramps through the REAL Media3 exporter.
 *
 * Source: [GradedFrameVideoFactory] — 90 frames at 30 fps, each a flat colour
 * whose red channel rises by 2 per frame. Decoding the export at a known output
 * time and reading the mean red therefore says WHICH source frame is on screen,
 * so the test measures the applied speed instead of trusting the provider.
 *
 * Checks:
 *  - total container duration ≈ the EDL clip duration, for 0.5x/1x/2x/4x;
 *  - decoded source position follows the SHARED curve
 *    (`RampSpeedProvider.authoredSourceFractionAt`), not a constant mean;
 *  - a valley curve really plays slowly in the middle;
 *  - video sample timestamps strictly increase and end at the duration;
 *  - portrait media exports with the same timing.
 *
 * Audio: the generated fixture is video-only, so this test does not claim
 * decoded-audio pitch verification. The provider's source-time mapping (the
 * part audio shares) is covered by `RampSpeedProviderTest`'s use of media3's
 * own `getDurationAfterSpeedProviderApplied`.
 */
@RunWith(AndroidJUnit4::class)
class ExportSpeedRampInstrumentedTest {
    private lateinit var context: Context
    private lateinit var sourceClip: File
    private val outputs = mutableListOf<File>()
    private val ticksPerSecond = 120_000L
    private val sourceFps = 30
    private val sourceFrames = 90

    @Before
    fun setUp() {
        context = ApplicationProvider.getApplicationContext()
        sourceClip = File(context.cacheDir, "ramp_source_${System.nanoTime()}.mp4")
        GradedFrameVideoFactory.create(
            output = sourceClip,
            frames = sourceFrames,
            fps = sourceFps,
            width = 320,
            height = 240,
        )
    }

    @After
    fun tearDown() {
        sourceClip.delete()
        outputs.forEach { it.delete() }
    }

    private fun ticks(seconds: Double): Long = (seconds * ticksPerSecond).roundToLong()

    private fun speedPoint(atTicks: Long, speed: Double): EdlSpeedPoint =
        EdlSpeedPoint(atTicks = atTicks, rate = EdlRational((speed * 1000).roundToLong(), 1000))

    private fun buildEdl(
        durationTicks: Long,
        sourceSpanTicks: Long,
        ramp: EdlSpeedRamp?,
        width: Int = 320,
        height: Int = 240,
        meanSpeed: Double = if (ramp == null) 1.0 else
            RampSpeedProvider.authoredSourceFractionAt(ramp, durationTicks, 1.0),
    ): Edl {
        val asset = EdlAsset(
            assetId = "asset-ramp",
            kind = EdlAssetKind.VIDEO,
            name = sourceClip.name,
            sourceUri = sourceClip.toURI().toString(),
            codec = null,
            width = 320,
            height = 240,
            durationTicks = ticks(3.0),
            rotationDegrees = 0,
            hasAudio = false,
        )
        val clip = EdlClip(
            clipId = "clip-ramp",
            kind = "video",
            assetId = asset.assetId,
            name = "ramped",
            startTicks = 0L,
            durationTicks = durationTicks,
            sourceStartTicks = 0L,
            sourceEndTicks = sourceSpanTicks,
            speed = EdlRational((meanSpeed * 1000).roundToLong(), 1000),
            maintainPitch = false,
            volumeDb = 0.0,
            muted = false,
            hidden = false,
            transform = EdlTransform(0.0, 0.0, 1.0, 1.0, 0.0),
            opacity = 1.0,
            speedRamp = ramp,
            effects = emptyList(),
            hasMasks = false,
            animations = emptyList(),
            params = emptyMap(),
        )
        return Edl(
            meta = EdlMeta(
                edlVersion = 1,
                generator = "cutlyra-speed-ramp-test",
                ticksPerSecond = ticksPerSecond,
                frameRate = EdlRational(30, 1),
                canvasWidth = width,
                canvasHeight = height,
                projectId = "proj-ramp",
                projectName = "Speed Ramp Fixture",
                sceneId = "scene-1",
                sceneName = "Scene 1",
                durationTicks = durationTicks,
            ),
            assets = listOf(asset),
            tracks = listOf(
                EdlTrack(
                    trackId = "track-main",
                    kind = EdlTrackKind.MAIN,
                    trackType = EdlTrackType.VIDEO,
                    name = "Main",
                    zIndex = 0,
                    muted = false,
                    hidden = false,
                    clips = listOf(clip),
                ),
            ),
            transitions = emptyList(),
            overlays = emptyList(),
            output = EdlOutput(
                container = "mp4",
                videoCodec = "avc1",
                audioCodec = "mp4a",
                bitrate = 4_000_000,
                fps = EdlRational(30, 1),
                resolutionWidth = width,
                resolutionHeight = height,
                includeAudio = false,
            ),
        )
    }

    private fun export(edl: Edl, name: String): File {
        val out = File(context.cacheDir, "ramp_${name}_${System.nanoTime()}.mp4")
        out.delete()
        val latch = CountDownLatch(1)
        val events = mutableListOf<Media3Exporter.Event>()
        Media3Exporter.start(context, edl, out) { event ->
            events.add(event)
            if (event is Media3Exporter.Event.Done || event is Media3Exporter.Event.Error) {
                latch.countDown()
            }
        }
        assertTrue(
            "export '$name' did not terminate within 180s: $events",
            latch.await(180, TimeUnit.SECONDS),
        )
        val terminal = events.lastOrNull()
        assertTrue("export '$name' failed: $terminal", terminal is Media3Exporter.Event.Done)
        assertTrue("export '$name' wrote no file", out.exists() && out.length() > 0)
        outputs.add(out)
        return out
    }

    private fun durationMs(file: File): Long {
        val retriever = MediaMetadataRetriever()
        try {
            retriever.setDataSource(file.absolutePath)
            return retriever
                .extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)
                ?.toLongOrNull()
                ?: throw AssertionError("export has no duration metadata: ${file.name}")
        } finally {
            retriever.release()
        }
    }

    /** Mean red channel of the centre of the decoded frame at [timeUs]. */
    private fun meanRedAt(file: File, timeUs: Long): Double {
        val retriever = MediaMetadataRetriever()
        try {
            retriever.setDataSource(file.absolutePath)
            val frame = retriever.getFrameAtTime(
                timeUs,
                MediaMetadataRetriever.OPTION_CLOSEST_SYNC,
            ) ?: throw AssertionError("no frame at ${timeUs}us in ${file.name}")
            val bmp = frame.copy(Bitmap.Config.ARGB_8888, false)
                ?: throw AssertionError("could not convert frame of ${file.name}")
            val left = bmp.width / 4
            val right = bmp.width * 3 / 4
            val top = bmp.height / 4
            val bottom = bmp.height * 3 / 4
            var total = 0L
            var count = 0
            for (y in top until bottom step 4) {
                for (x in left until right step 4) {
                    total += (bmp.getPixel(x, y) shr 16) and 0xFF
                    count++
                }
            }
            bmp.recycle()
            frame.recycle()
            assertTrue("sampled no pixels", count > 0)
            return total.toDouble() / count
        } finally {
            retriever.release()
        }
    }

    /** Source frame index encoded by the graded fixture's red channel. */
    private fun frameIndexFromRed(red: Double): Double = (red - 20.0) / 2.0

    private fun videoSampleTimesUs(file: File): List<Long> {
        val extractor = MediaExtractor()
        try {
            extractor.setDataSource(file.absolutePath)
            var track = -1
            for (index in 0 until extractor.trackCount) {
                val format = extractor.getTrackFormat(index)
                val mime = format.getString(MediaFormat.KEY_MIME) ?: continue
                if (mime.startsWith("video/")) {
                    track = index
                    break
                }
            }
            assertTrue("export has no video track: ${file.name}", track >= 0)
            extractor.selectTrack(track)
            val times = mutableListOf<Long>()
            while (true) {
                val time = extractor.sampleTime
                if (time < 0) break
                times.add(time)
                if (!extractor.advance()) break
            }
            return times
        } finally {
            extractor.release()
        }
    }

    private fun assertDuration(ls: File, expectedTicks: Long, label: String) {
        val expectedMs = expectedTicks * 1000.0 / ticksPerSecond
        val actual = durationMs(ls).toDouble()
        assertTrue(
            "$label duration ${actual}ms should be ${expectedMs}ms +/- 70ms",
            abs(actual - expectedMs) <= 70.0,
        )
    }

    private fun assertTimestamps(file: File, expectedTicks: Long, label: String) {
        val times = videoSampleTimesUs(file)
        assertTrue("$label exported no frames", times.size >= 2)
        for (index in 1 until times.size) {
            assertTrue(
                "$label timestamps must strictly increase: ${times[index - 1]} -> ${times[index]}",
                times[index] > times[index - 1],
            )
        }
        val expectedUs = expectedTicks * 1_000_000.0 / ticksPerSecond
        val last = times.last().toDouble()
        assertTrue(
            "$label last frame at ${last}us should end near ${expectedUs}us",
            abs(last - expectedUs) <= 70_000.0,
        )
    }

    /**
     * The decoded source position at each sampled output time must match the
     * SHARED curve's integral. A constant-mean fallback would be linear and
     * fail this on any non-flat ramp.
     */
    private fun assertCurveFollowed(
        file: File,
        ramp: EdlSpeedRamp,
        durationTicks: Long,
        label: String,
    ) {
        val durationUs = durationTicks * 1_000_000.0 / ticksPerSecond
        for (step in 1..9) {
            val u = step / 10.0
            // Stay clear of the exact frame grid edges.
            val timeUs = (u * durationUs).roundToLong()
            val red = meanRedAt(file, timeUs)
            val decodedIndex = frameIndexFromRed(red)
            val expectedIndex =
                RampSpeedProvider.authoredSourceFractionAt(ramp, durationTicks, u) *
                    (durationTicks.toDouble() / ticksPerSecond) * sourceFps
            assertTrue(
                "$label at u=$u decoded source frame ${decodedIndex.roundToInt()} " +
                    "but the shared curve says ${expectedIndex.roundToInt()}",
                abs(decodedIndex - expectedIndex) <= 4.0,
            )
        }
    }

    @Test
    fun `constant speeds export the right duration and frame order`() {
        // 0.5x, 1x, 2x, 4x — every one a two-point flat ramp so the SAME path
        // native export uses for curves is exercised, not the legacy one.
        for ((speed, seconds) in listOf(0.5 to 1.0, 1.0 to 1.0, 2.0 to 1.0, 4.0 to 0.5)) {
            val durationTicks = ticks(seconds)
            val spanTicks = (durationTicks * speed).roundToLong()
            val ramp = EdlSpeedRamp(
                easing = "linear",
                points = listOf(
                    speedPoint(0L, speed),
                    speedPoint(durationTicks, speed),
                ),
            )
            val file = export(
                buildEdl(durationTicks, spanTicks, ramp),
                "const_${speed}",
            )
            assertDuration(file, durationTicks, "${speed}x")
            assertTimestamps(file, durationTicks, "${speed}x")
        }
    }

    @Test
    fun `a two-point ramp follows the integrated curve`() {
        val durationTicks = ticks(2.0)
        val ramp = EdlSpeedRamp(
            easing = "linear",
            points = listOf(speedPoint(0L, 0.5), speedPoint(durationTicks, 2.0)),
        )
        val spanTicks =
            (RampSpeedProvider.authoredSourceFractionAt(ramp, durationTicks, 1.0) * durationTicks)
                .roundToLong()
        val file = export(buildEdl(durationTicks, spanTicks, ramp), "linear_ramp")
        assertDuration(file, durationTicks, "linear ramp")
        assertTimestamps(file, durationTicks, "linear ramp")
        assertCurveFollowed(file, ramp, durationTicks, "linear ramp")
    }

    @Test
    fun `a smooth valley really plays slowly in the middle`() {
        val durationTicks = ticks(2.0)
        val ramp = EdlSpeedRamp(
            easing = "smooth",
            points = listOf(
                speedPoint(0L, 2.0),
                speedPoint(durationTicks / 2, 0.5),
                speedPoint(durationTicks, 2.0),
            ),
        )
        val spanTicks =
            (RampSpeedProvider.authoredSourceFractionAt(ramp, durationTicks, 1.0) * durationTicks)
                .roundToLong()
        val file = export(buildEdl(durationTicks, spanTicks, ramp), "valley")
        assertDuration(file, durationTicks, "valley")
        assertTimestamps(file, durationTicks, "valley")
        assertCurveFollowed(file, ramp, durationTicks, "valley")

        // Direct rate evidence: source frames advanced per output second in
        // the middle third must be well below the first third.
        fun framesPerSecond(from: Double, to: Double): Double {
            val a = meanRedAt(file, (from * 2_000_000.0).roundToLong())
            val b = meanRedAt(file, (to * 2_000_000.0).roundToLong())
            return ((frameIndexFromRed(b) - frameIndexFromRed(a)) / (to - from))
        }
        val early = framesPerSecond(0.05, 0.25)
        val middle = framesPerSecond(0.4, 0.6)
        val late = framesPerSecond(0.75, 0.95)
        assertTrue(
            "valley middle speed ($middle fps) must be well below the edges " +
                "($early / $late fps)",
            middle < 0.6 * minOf(early, late),
        )
    }

    @Test
    fun `portrait media keeps the same ramped timing`() {
        val durationTicks = ticks(1.0)
        val ramp = EdlSpeedRamp(
            easing = "linear",
            points = listOf(speedPoint(0L, 0.5), speedPoint(durationTicks, 0.5)),
        )
        val file = export(
            buildEdl(
                durationTicks = durationTicks,
                sourceSpanTicks = ticks(0.5),
                ramp = ramp,
                width = 240,
                height = 320,
            ),
            "portrait",
        )
        assertDuration(file, durationTicks, "portrait")
        assertTimestamps(file, durationTicks, "portrait")
        val retriever = MediaMetadataRetriever()
        val width = try {
            retriever.setDataSource(file.absolutePath)
            retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH)
                ?.toIntOrNull()
                ?: 0
        } finally {
            retriever.release()
        }
        assertEquals("portrait export must keep the portrait canvas", 240, width)
    }
}
