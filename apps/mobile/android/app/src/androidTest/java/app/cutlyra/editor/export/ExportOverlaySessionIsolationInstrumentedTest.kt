package app.cutlyra.editor.export

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Color
import android.media.MediaMetadataRetriever
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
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
import app.cutlyra.editor.media.MediaProbe
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * Session-owned overlay resources on a real device.
 *
 * The defect this pins: the exporter used to keep ONE global "overlay
 * cleanup" for the most recent attempt, so a late terminal callback from a
 * cancelled export A scheduled the recycle of export B's full-frame bitmaps —
 * B could then be handed a recycled bitmap mid-encode.
 *
 * The sequence is exactly the reported race:
 * 1. start A with overlay bitmaps A;
 * 2. cancel A;
 * 3. start B immediately with different overlay bitmaps B;
 * 4. deliver a late terminal callback that belongs to A (the callback Media3
 *    may still deliver for a cancelled Transformer, which is why `finish` is
 *    `internal` and reachable from this suite);
 * 5. B's resources stay valid;
 * 6. B completes and its decoded pixels show B's overlay;
 * 7. each attempt releases only its own resources, once.
 */
@RunWith(AndroidJUnit4::class)
class ExportOverlaySessionIsolationInstrumentedTest {
    private lateinit var context: Context
    private lateinit var source: File
    private val ticksPerSecond = 120_000L
    private val tempFiles = mutableListOf<File>()

    @Before
    fun setUp() {
        context = ApplicationProvider.getApplicationContext()
        source = SolidColorVideoFactory.create(
            output = tmp("source", "mp4"),
            segments = listOf(
                SolidColorVideoFactory.RED,
                SolidColorVideoFactory.GREEN,
                SolidColorVideoFactory.BLUE,
                SolidColorVideoFactory.RED,
                SolidColorVideoFactory.GREEN,
                SolidColorVideoFactory.BLUE,
            ),
            width = 640,
            height = 360,
            segmentDurationUs = 1_000_000L,
        )
    }

    @After
    fun tearDown() {
        tempFiles.forEach { runCatching { it.delete() } }
    }

    private fun tmp(name: String, extension: String): File =
        File(context.cacheDir, "isolation_${name}_${System.nanoTime()}.$extension")
            .also { tempFiles += it }

    private fun solidOverlay(color: Int, endUs: Long = 6_000_000L): PrerenderedOverlay.Frame =
        PrerenderedOverlay.Frame(
            startUs = 0L,
            endUs = endUs,
            bitmap = Bitmap.createBitmap(640, 360, Bitmap.Config.ARGB_8888).apply {
                eraseColor(color)
            },
        )

    private fun terminalOf(events: List<Media3Exporter.Event>): List<Media3Exporter.Event> =
        events.filter {
            it is Media3Exporter.Event.Done || it is Media3Exporter.Event.Error
        }

    /** Fraction of the centre 40x40 box that is unmistakably magenta. */
    private fun magentaFraction(file: File, atUs: Long): Double {
        val retriever = MediaMetadataRetriever()
        try {
            retriever.setDataSource(file.absolutePath)
            val frame = retriever.getFrameAtTime(atUs, MediaMetadataRetriever.OPTION_CLOSEST)
                ?: error("no frame decodable at ${atUs}us")
            val bitmap = frame.copy(Bitmap.Config.ARGB_8888, false)
                ?: error("frame at ${atUs}us not convertible")
            val cx = bitmap.width / 2
            val cy = bitmap.height / 2
            var hits = 0
            var total = 0
            for (dy in -20 until 20) {
                for (dx in -20 until 20) {
                    val pixel = bitmap.getPixel(cx + dx, cy + dy)
                    if (Color.red(pixel) > 180 && Color.blue(pixel) > 180 && Color.green(pixel) < 120) {
                        hits++
                    }
                    total++
                }
            }
            return hits.toDouble() / total
        } finally {
            retriever.release()
        }
    }

    @Test
    fun aLateCallbackFromACancelledExportNeverTouchesTheNextExportsOverlay() {
        val edl = buildEdl(seconds = 6)
        val overlayA = solidOverlay(Color.argb(255, 0, 200, 224))
        val overlayB = solidOverlay(Color.MAGENTA)
        val instrumentation = InstrumentationRegistry.getInstrumentation()

        // 1. Export A, with A's overlay bitmaps.
        val eventsA = CopyOnWriteArrayList<Media3Exporter.Event>()
        val progressA = CountDownLatch(1)
        val terminalA = CountDownLatch(1)
        val outputA = tmp("a", "mp4")
        instrumentation.runOnMainSync {
            Media3Exporter.start(context, edl, outputA, listOf(overlayA)) { event ->
                eventsA.add(event)
                if (event is Media3Exporter.Event.Progress) progressA.countDown()
                if (event is Media3Exporter.Event.Done || event is Media3Exporter.Event.Error) {
                    terminalA.countDown()
                }
            }
        }
        assertTrue(
            "export A never reached the encoder",
            progressA.await(60, TimeUnit.SECONDS),
        )
        val sessionA = Media3Exporter.activeSessionForTest()
        assertNotNull("export A did not register a session", sessionA)

        // 2. Cancel A and let it finalise.
        instrumentation.runOnMainSync { Media3Exporter.cancel() }
        assertTrue("A did not terminate", terminalA.await(15, TimeUnit.SECONDS))

        // 3. Start B at once, with B's own overlay bitmaps. No pause: an
        //    immediate retry is exactly the flow under test.
        val eventsB = CopyOnWriteArrayList<Media3Exporter.Event>()
        val progressB = CountDownLatch(1)
        val terminalB = CountDownLatch(1)
        val outputB = tmp("b", "mp4")
        instrumentation.runOnMainSync {
            Media3Exporter.start(context, edl, outputB, listOf(overlayB)) { event ->
                eventsB.add(event)
                if (event is Media3Exporter.Event.Progress) progressB.countDown()
                if (event is Media3Exporter.Event.Done || event is Media3Exporter.Event.Error) {
                    terminalB.countDown()
                }
            }
        }
        assertTrue("export B never reached the encoder", progressB.await(60, TimeUnit.SECONDS))

        // 4. Deliver a terminal callback that belongs to A, as a cancelled
        //    Transformer still can.
        instrumentation.runOnMainSync {
            Media3Exporter.finish(
                sessionA!!,
                Media3Exporter.Event.Done(sessionA.outputFile, 0L, 0L),
            )
        }

        // 5. B's resources are still valid: A's release cannot reach them.
        assertFalse(
            "a late callback from export A recycled export B's overlay bitmaps",
            overlayB.bitmap.isRecycled,
        )
        assertTrue("A did not publish a second outcome", terminalOf(eventsA).size == 1)
        assertTrue("A's own late callback leaked to B's listener", terminalOf(eventsB).isEmpty())

        // 6. B completes, with B's overlay in the decoded frames.
        assertTrue("B did not terminate", terminalB.await(180, TimeUnit.SECONDS))
        val terminal = eventsB.last()
        assertTrue("retry with a different overlay failed: $terminal", terminal is Media3Exporter.Event.Done)
        val done = terminal as Media3Exporter.Event.Done
        assertEquals("B must publish exactly one terminal outcome", 1, terminalOf(eventsB).size)
        assertTrue("B produced no output", done.outputFile.exists() && done.outputFile.length() > 0L)
        val probe = MediaProbe.probe(done.outputFile, "video/mp4")
        assertTrue(
            "B's duration ${probe.durationMicros}us is not the 6s timeline",
            Math.abs(probe.durationMicros - 6_000_000L) < 500_000L,
        )
        val magenta = magentaFraction(done.outputFile, 1_500_000L)
        assertTrue(
            "B's overlay is missing or was corrupted: magenta fraction=$magenta",
            magenta > 0.9,
        )

        // 7. Each attempt released its own overlay exactly once.
        assertTrue("B's overlay must be released at its terminal event", overlayB.bitmap.isRecycled)
        assertTrue(
            "A's overlay must be released by A's own cleanup (1s grace after cancel)",
            overlayA.bitmap.isRecycled,
        )
        assertFalse("a cancelled export must leave no partial output", outputA.exists())
    }

    private fun buildEdl(seconds: Int): Edl {
        val durationTicks = seconds * ticksPerSecond
        val asset = EdlAsset(
            assetId = "asset-source",
            kind = EdlAssetKind.VIDEO,
            name = source.name,
            sourceUri = source.toURI().toString(),
            codec = null,
            width = 640,
            height = 360,
            durationTicks = durationTicks,
            rotationDegrees = 0,
            hasAudio = false,
        )
        val clip = EdlClip(
            clipId = "clip-main",
            kind = "video",
            assetId = asset.assetId,
            name = "main",
            startTicks = 0,
            durationTicks = durationTicks,
            sourceStartTicks = 0,
            sourceEndTicks = durationTicks,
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
        return Edl(
            meta = EdlMeta(
                edlVersion = 1,
                generator = "cutlyra-overlay-isolation-test",
                ticksPerSecond = ticksPerSecond,
                frameRate = EdlRational(30, 1),
                canvasWidth = 640,
                canvasHeight = 360,
                projectId = "proj-isolation",
                projectName = "Overlay Isolation Fixture",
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
                bitrate = 2_000_000,
                fps = EdlRational(30, 1),
                resolutionWidth = 640,
                resolutionHeight = 360,
                includeAudio = false,
            ),
        )
    }
}
