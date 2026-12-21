package app.cutlyra.editor.export

import android.content.Context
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
import org.junit.After
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * Global video-export free-storage preflight (D-012):
 *  - a low-storage device refuses the export with one clear user-facing
 *    message BEFORE any encode work;
 *  - the refused attempt leaves no output file and no live exporter session;
 *  - after storage is available again, the same EDL exports successfully.
 *
 * Uses [ExportStoragePreflight.freeBytesOverrideForTest] so the test never
 * fills the emulator disk or touches app data.
 */
@RunWith(AndroidJUnit4::class)
class ExportStoragePreflightInstrumentedTest {
    private lateinit var context: Context
    private lateinit var source: File
    private val ticksPerSecond = 120_000L
    private val tempFiles = mutableListOf<File>()

    @Before
    fun setUp() {
        context = ApplicationProvider.getApplicationContext()
        ExportStoragePreflight.freeBytesOverrideForTest = null
        source = SolidColorVideoFactory.create(
            output = tmp("source", "mp4"),
            segments = listOf(SolidColorVideoFactory.RED),
            width = 320,
            height = 240,
            segmentDurationUs = 1_000_000L,
        )
    }

    @After
    fun tearDown() {
        ExportStoragePreflight.freeBytesOverrideForTest = null
        tempFiles.forEach { runCatching { it.delete() } }
    }

    private fun tmp(name: String, extension: String): File =
        File(context.cacheDir, "preflight_${name}_${System.nanoTime()}.$extension")
            .also { tempFiles += it }

    private fun buildEdl(): Edl {
        val clipTicks = ticksPerSecond
        val asset = EdlAsset(
            assetId = "asset-source",
            kind = EdlAssetKind.VIDEO,
            name = source.name,
            sourceUri = source.toURI().toString(),
            codec = null,
            width = 320,
            height = 240,
            durationTicks = clipTicks,
            rotationDegrees = 0,
            hasAudio = false,
        )
        val clip = EdlClip(
            clipId = "clip-main",
            kind = "video",
            assetId = asset.assetId,
            name = "main",
            startTicks = 0,
            durationTicks = clipTicks,
            sourceStartTicks = 0,
            sourceEndTicks = clipTicks,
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
                generator = "cutlyra-storage-preflight-test",
                ticksPerSecond = ticksPerSecond,
                frameRate = EdlRational(30, 1),
                canvasWidth = 320,
                canvasHeight = 240,
                projectId = "proj-preflight",
                projectName = "Storage Preflight Fixture",
                sceneId = "scene-1",
                sceneName = "Scene 1",
                durationTicks = clipTicks,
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
                resolutionWidth = 320,
                resolutionHeight = 240,
                includeAudio = false,
            ),
        )
    }

    private fun runExport(output: File): Pair<List<Media3Exporter.Event>, Boolean> {
        val events = CopyOnWriteArrayList<Media3Exporter.Event>()
        val terminal = CountDownLatch(1)
        InstrumentationRegistry.getInstrumentation().runOnMainSync {
            Media3Exporter.start(context, buildEdl(), output) { event ->
                events.add(event)
                if (event is Media3Exporter.Event.Done || event is Media3Exporter.Event.Error) {
                    terminal.countDown()
                }
            }
        }
        val reached = terminal.await(90, TimeUnit.SECONDS)
        return events.toList() to reached
    }

    @Test
    fun low_storage_refuses_before_encoding_cleans_up_and_allows_retry() {
        // 1 MB free is far below the estimate + 16 MiB reserve.
        ExportStoragePreflight.freeBytesOverrideForTest = 1024L * 1024L
        val refusedOutput = tmp("refused", "mp4")
        val (refusedEvents, refusedReached) = runExport(refusedOutput)
        assertTrue("expected a terminal event within 90s: $refusedEvents", refusedReached)
        val outcome = refusedEvents.last()
        assertTrue(
            "expected a storage refusal, got: $outcome",
            outcome is Media3Exporter.Event.Error &&
                outcome.message.startsWith("Not enough free storage to export this video"),
        )
        assertTrue(
            "the refusal must tell the user how much space is needed: ${(outcome as Media3Exporter.Event.Error).message}",
            outcome.message.contains("MB available, needs") &&
                outcome.message.contains("Free some space and try again."),
        )
        assertFalse("a refused export must not leave an output file", refusedOutput.exists())
        assertNull(
            "a refused export must release the exporter session",
            Media3Exporter.activeSessionForTest(),
        )

        // Storage recovers: the same EDL exports successfully.
        ExportStoragePreflight.freeBytesOverrideForTest = null
        val retryOutput = tmp("retry", "mp4")
        val (retryEvents, retryReached) = runExport(retryOutput)
        assertTrue("expected a terminal event within 90s: $retryEvents", retryReached)
        val retryOutcome = retryEvents.last()
        assertTrue("expected retry to succeed, got: $retryOutcome", retryOutcome is Media3Exporter.Event.Done)
        assertTrue("retry must produce output", retryOutput.length() > 0L)
    }
}
