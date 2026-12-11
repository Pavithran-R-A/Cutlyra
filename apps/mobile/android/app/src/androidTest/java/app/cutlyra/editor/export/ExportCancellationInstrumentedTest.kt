package app.cutlyra.editor.export

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Color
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
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * Export lifecycle on a real device: cancellation must publish exactly one
 * terminal outcome, stop progressing, delete its partial output, release the
 * overlay bitmaps that Media3 would otherwise keep until GC, and leave the
 * exporter ready for an immediate retry.
 *
 * This is the instrumentation counterpart of `ExportSessionTest` and
 * `ExportWorkspaceTest`: those prove the rules, this proves the rules hold
 * around real Media3 callbacks — including a cancelled `Transformer` that
 * delivers no callback at all.
 *
 * The fixture is generated on-device (no binary media in the repo):
 * [SolidColorVideoFactory] encodes six 1-second segments at 640x360, so a
 * cancel has several seconds of encoder work to land in.
 */
@RunWith(AndroidJUnit4::class)
class ExportCancellationInstrumentedTest {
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
        File(context.cacheDir, "cancel_${name}_${System.nanoTime()}.$extension")
            .also { tempFiles += it }

    private fun terminalOutcome(events: List<Media3Exporter.Event>): List<Media3Exporter.Event> =
        events.filter {
            it is Media3Exporter.Event.Done || it is Media3Exporter.Event.Error
        }

    /**
     * Cancel while the hardware encoder runs, then retry immediately on the
     * same EDL — the sheet's "Cancel export" flow.
     */
    @Test
    fun cancelDuringEncodingPublishesOneOutcomeCleansUpAndAllowsRetry() {
        val edl = buildEdl(seconds = 6)
        val output = tmp("cancelled", "mp4")
        val overlay = PrerenderedOverlay.Frame(
            startUs = 0L,
            endUs = 3_000_000L,
            bitmap = Bitmap.createBitmap(640, 360, Bitmap.Config.ARGB_8888).apply {
                eraseColor(Color.argb(255, 0, 200, 224))
            },
        )
        val events = CopyOnWriteArrayList<Media3Exporter.Event>()
        val firstProgress = CountDownLatch(1)
        val terminal = CountDownLatch(1)
        val instrumentation = InstrumentationRegistry.getInstrumentation()

        instrumentation.runOnMainSync {
            Media3Exporter.start(context, edl, output, listOf(overlay)) { event ->
                events.add(event)
                if (event is Media3Exporter.Event.Progress) firstProgress.countDown()
                if (event is Media3Exporter.Event.Done || event is Media3Exporter.Event.Error) {
                    terminal.countDown()
                }
            }
        }

        assertTrue(
            "the export never reported progress, so it never reached the encoder",
            firstProgress.await(60, TimeUnit.SECONDS),
        )
        instrumentation.runOnMainSync { Media3Exporter.cancel() }

        assertTrue("cancellation did not resolve within 15s", terminal.await(15, TimeUnit.SECONDS))
        // Give Media3 room to deliver its own (possibly absent) callback.
        Thread.sleep(2_000L)

        assertEquals(
            "a cancelled export must publish exactly one terminal outcome, got $events",
            1,
            terminalOutcome(events).size,
        )
        val outcome = terminalOutcome(events).single()
        assertTrue(
            "expected the cancellation outcome, got: $outcome",
            outcome is Media3Exporter.Event.Error && outcome.message == "export cancelled",
        )
        assertFalse("a cancelled export must delete its partial output", output.exists())
        assertTrue(
            "the export's overlay bitmaps must be recycled on cancellation",
            overlay.bitmap.isRecycled,
        )

        val countAfterCancel = events.size
        Thread.sleep(1_000L)
        assertEquals(
            "progress polling must stop after cancellation",
            countAfterCancel,
            events.size,
        )

        val retryOutput = tmp("retry", "mp4")
        val retryEvents = CopyOnWriteArrayList<Media3Exporter.Event>()
        val retryTerminal = CountDownLatch(1)
        instrumentation.runOnMainSync {
            Media3Exporter.start(context, edl, retryOutput) { event ->
                retryEvents.add(event)
                if (event is Media3Exporter.Event.Done || event is Media3Exporter.Event.Error) {
                    retryTerminal.countDown()
                }
            }
        }
        assertTrue("retry after cancel did not resolve within 180s", retryTerminal.await(180, TimeUnit.SECONDS))
        val retried = retryEvents.last()
        assertTrue("retry after cancel failed: $retried", retried is Media3Exporter.Event.Done)
        val done = retried as Media3Exporter.Event.Done
        assertTrue("retry output missing", done.outputFile.exists() && done.outputFile.length() > 0)
        val probe = MediaProbe.probe(done.outputFile, "video/mp4")
        assertTrue(
            "retried export duration ${probe.durationMicros}us is not the 6s timeline",
            Math.abs(probe.durationMicros - 6_000_000L) < 500_000L,
        )
    }

    /**
     * A second start while one export runs must be rejected without touching
     * the running attempt or leaking the rejected attempt's overlay bitmaps.
     */
    @Test
    fun aSecondStartIsRejectedWithoutDisturbingTheRunningExport() {
        val edl = buildEdl(seconds = 4)
        val firstOutput = tmp("first", "mp4")
        val rejectedOutput = tmp("rejected", "mp4")
        val rejectedOverlay = PrerenderedOverlay.Frame(
            startUs = 0L,
            endUs = 1_000_000L,
            bitmap = Bitmap.createBitmap(640, 360, Bitmap.Config.ARGB_8888).apply {
                eraseColor(Color.WHITE)
            },
        )
        val firstEvents = CopyOnWriteArrayList<Media3Exporter.Event>()
        val firstTerminal = CountDownLatch(1)
        val rejection = CountDownLatch(1)
        val instrumentation = InstrumentationRegistry.getInstrumentation()

        instrumentation.runOnMainSync {
            Media3Exporter.start(context, edl, firstOutput) { event ->
                firstEvents.add(event)
                if (event is Media3Exporter.Event.Done || event is Media3Exporter.Event.Error) {
                    firstTerminal.countDown()
                }
            }
            Media3Exporter.start(context, edl, rejectedOutput, listOf(rejectedOverlay)) { event ->
                if (event is Media3Exporter.Event.Error) rejection.countDown()
            }
        }

        assertTrue("the second start was not rejected", rejection.await(15, TimeUnit.SECONDS))
        assertTrue(
            "the rejected attempt's overlay bitmap must be recycled",
            rejectedOverlay.bitmap.isRecycled,
        )
        assertFalse("the rejected attempt must not create an output", rejectedOutput.exists())

        assertTrue("the running export did not finish within 180s", firstTerminal.await(180, TimeUnit.SECONDS))
        val outcome = firstEvents.last()
        assertTrue("the running export was disturbed: $outcome", outcome is Media3Exporter.Event.Done)
        val done = outcome as Media3Exporter.Event.Done
        assertTrue(done.outputFile.exists() && done.outputFile.length() > 0)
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
                generator = "cutlyra-export-cancel-test",
                ticksPerSecond = ticksPerSecond,
                frameRate = EdlRational(30, 1),
                canvasWidth = 640,
                canvasHeight = 360,
                projectId = "proj-cancel",
                projectName = "Cancellation Fixture",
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
