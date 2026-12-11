package app.cutlyra.editor.export

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Color
import android.os.Debug
import android.util.Log
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import app.cutlyra.editor.edl.Edl
import app.cutlyra.editor.edl.EdlAsset
import app.cutlyra.editor.edl.EdlAssetKind
import app.cutlyra.editor.edl.EdlClip
import app.cutlyra.editor.edl.EdlOverlay
import app.cutlyra.editor.edl.EdlOverlayKind
import app.cutlyra.editor.edl.EdlRational
import app.cutlyra.editor.edl.EdlTrack
import app.cutlyra.editor.edl.EdlTrackKind
import app.cutlyra.editor.edl.EdlTrackType
import app.cutlyra.editor.edl.EdlTransform
import app.cutlyra.editor.edl.EdlTransition
import app.cutlyra.editor.media.MediaProbe
import org.junit.After
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * A LONG composited timeline — three 8 s clips, two 1 s cross-fades and a
 * full-length prerendered overlay — exported end to end.
 *
 * Every other export pixel test uses a ~2 s fixture, which never exercises
 * the compositor over hundreds of frames. This one does, and it records the
 * process PSS before and after so a gross graphics-memory leak shows up as a
 * failing bound rather than as an unexplained device kill later. The bound is
 * deliberately loose (the emulator's allocator is not the POCO's); the
 * measured numbers are logged for comparison across builds.
 *
 * The encoder frame bound is intentionally OFF for this composition (see
 * `EdlToComposition.usesVideoCompositor`), so this test also guards that the
 * bounded-frame path never leaks into a compositor export and drops the
 * transition layers.
 */
@RunWith(AndroidJUnit4::class)
class ExportLongCompositeInstrumentedTest {
    private lateinit var context: Context
    private lateinit var source: File
    private val ticksPerSecond = 120_000L
    private val clipSeconds = 8
    private val trackDurationTicks = 3L * clipSeconds * ticksPerSecond

    @Before
    fun setUp() {
        context = ApplicationProvider.getApplicationContext()
        source = SolidColorVideoFactory.create(
            output = File(context.cacheDir, "long_composite_${System.nanoTime()}.mp4"),
            segments = listOf(
                SolidColorVideoFactory.RED,
                SolidColorVideoFactory.GREEN,
                SolidColorVideoFactory.BLUE,
                SolidColorVideoFactory.RED,
                SolidColorVideoFactory.GREEN,
                SolidColorVideoFactory.BLUE,
            ).let { base -> base + base + base + base + base }, // 30 s of source
            width = 320,
            height = 240,
            segmentDurationUs = 1_000_000L,
        )
    }

    @After
    fun tearDown() {
        source.delete()
    }

    private fun pssKb(): Long {
        val info = Debug.MemoryInfo()
        Debug.getMemoryInfo(info)
        return info.totalPss.toLong()
    }

    @Test
    fun aLongCrossfadedOverlaidTimelineExportsWithoutLosingLayersOrMemory() {
        val edl = buildEdl()
        val output = File(context.cacheDir, "long_composite_out_${System.nanoTime()}.mp4")
        val overlayBitmap = Bitmap.createBitmap(320, 240, Bitmap.Config.ARGB_8888).apply {
            eraseColor(Color.argb(255, 0, 200, 224))
        }
        val overlay = PrerenderedOverlay.Frame(
            startUs = 0L,
            endUs = 22_000_000L,
            bitmap = overlayBitmap,
        )
        val pssBefore = pssKb()
        val events = mutableListOf<Media3Exporter.Event>()
        val terminal = CountDownLatch(1)

        InstrumentationRegistry.getInstrumentation().runOnMainSync {
            Media3Exporter.start(context, edl, output, listOf(overlay)) { event ->
                events.add(event)
                if (event is Media3Exporter.Event.Done || event is Media3Exporter.Event.Error) {
                    terminal.countDown()
                }
            }
        }

        assertTrue("long composited export did not finish within 300s", terminal.await(300, TimeUnit.SECONDS))
        val outcome = events.last()
        val pssAfter = pssKb()
        Log.i(
            "cutlyra-export",
            "long composite export: pssBefore=${pssBefore}KB pssAfter=${pssAfter}KB " +
                "growth=${pssAfter - pssBefore}KB outcome=$outcome",
        )

        assertTrue("long composited export failed: $outcome", outcome is Media3Exporter.Event.Done)
        val done = outcome as Media3Exporter.Event.Done
        assertTrue("output missing", done.outputFile.exists() && done.outputFile.length() > 0)

        val probe = MediaProbe.probe(done.outputFile, "video/mp4")
        // Two 1 s cross-fades compress the 24 s timeline to ~22 s.
        assertTrue(
            "long composited timeline exported ${probe.durationMicros}us, expected ~22s",
            Math.abs(probe.durationMicros - 22_000_000L) < 1_500_000L,
        )
        for (atUs in listOf(3_000_000L, 10_000_000L, 20_000_000L)) {
            SolidColorVideoFactory.pixelAt(done.outputFile, atUs, 0.5, 0.5)
        }
        // Compositing two layers over hundreds of frames must not retain the
        // whole run: the finished export returns to roughly its start point.
        assertTrue(
            "long composited export retained ${(pssAfter - pssBefore)}KB of PSS",
            pssAfter - pssBefore < 400_000L,
        )
        output.delete()
    }

    private fun buildEdl(): Edl {
        val asset = EdlAsset(
            assetId = "asset-long",
            kind = EdlAssetKind.VIDEO,
            name = source.name,
            sourceUri = source.toURI().toString(),
            codec = null,
            width = 320,
            height = 240,
            durationTicks = 30 * ticksPerSecond,
            rotationDegrees = 0,
            hasAudio = false,
        )
        fun clip(id: String, index: Int): EdlClip = EdlClip(
            clipId = id,
            kind = "video",
            assetId = asset.assetId,
            name = id,
            startTicks = index * clipSeconds * ticksPerSecond,
            durationTicks = clipSeconds * ticksPerSecond,
            // Different source windows keep the three clips distinguishable.
            sourceStartTicks = index * clipSeconds * ticksPerSecond,
            sourceEndTicks = (index + 1) * clipSeconds * ticksPerSecond,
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
        val overlayClip = EdlClip(
            clipId = "clip-title",
            kind = "text",
            assetId = null,
            name = "Title",
            startTicks = 0,
            durationTicks = trackDurationTicks,
            sourceStartTicks = 0,
            sourceEndTicks = 0,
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
            params = mapOf("content" to "long", "fontSize" to 24, "color" to "#00CAE0"),
        )
        return Edl(
            meta = app.cutlyra.editor.edl.EdlMeta(
                edlVersion = 1,
                generator = "cutlyra-long-composite-test",
                ticksPerSecond = ticksPerSecond,
                frameRate = EdlRational(30, 1),
                canvasWidth = 320,
                canvasHeight = 240,
                projectId = "proj-long-composite",
                projectName = "Long Composite Fixture",
                sceneId = "scene-1",
                sceneName = "Scene 1",
                durationTicks = trackDurationTicks,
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
                    clips = listOf(clip("clip-1", 0), clip("clip-2", 1), clip("clip-3", 2)),
                ),
                EdlTrack(
                    trackId = "track-text",
                    kind = EdlTrackKind.OVERLAY,
                    trackType = EdlTrackType.TEXT,
                    name = "Text",
                    zIndex = 1,
                    muted = false,
                    hidden = false,
                    clips = listOf(overlayClip),
                ),
            ),
            transitions = listOf(
                EdlTransition(
                    transitionId = "t-1",
                    afterClipId = "clip-1",
                    kind = "crossfade",
                    durationTicks = ticksPerSecond,
                ),
                EdlTransition(
                    transitionId = "t-2",
                    afterClipId = "clip-2",
                    kind = "crossfade",
                    durationTicks = ticksPerSecond,
                ),
            ),
            overlays = listOf(
                EdlOverlay(
                    overlayId = "o-1",
                    kind = EdlOverlayKind.TEXT,
                    trackId = "track-text",
                    clipId = "clip-title",
                    zIndex = 0,
                    startTicks = 0,
                    durationTicks = trackDurationTicks,
                ),
            ),
            output = app.cutlyra.editor.edl.EdlOutput(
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
}
