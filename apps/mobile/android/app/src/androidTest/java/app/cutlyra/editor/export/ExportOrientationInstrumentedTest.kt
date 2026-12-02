package app.cutlyra.editor.export

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Matrix
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMetadataRetriever
import android.net.Uri
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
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
import app.cutlyra.editor.media.ProxyTranscoder
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * Portrait-export geometry evidence (D0.1).
 *
 * The question this answers is not "what numbers did the encoder write?" but
 * "what does a player SHOW?". Media3 1.11.0 deliberately stores portrait
 * frames landscape-coded with a clockwise display rotation
 * (`VideoEncoderWrapper.getSurfaceInfo`: encoders allow larger widths than
 * heights, so the graph rotates the frame counter-clockwise and the muxer adds
 * the clockwise matrix). A file may therefore be 320x240 + rotation=90 and
 * still be a correct 240x320 portrait export. Asserting coded dimensions
 * alone cannot tell that apart from a real geometry defect, so every
 * assertion here is on **presented** geometry (coded size with the container
 * rotation applied) plus **decoded pixels expressed in presented
 * orientation**.
 *
 * The fixture ([ColorBlockVideoFactory]) is coded left-half RED, right-half
 * BLUE. A +90° display rotation maps the coded left column onto the displayed
 * TOP row, so:
 *
 *  - an upright portrait source presents left RED / right BLUE;
 *  - a camera-style landscape source with a 90° display hint presents TOP RED
 *    / BOTTOM BLUE — upright, filling the portrait canvas, not sideways;
 *  - a landscape source without a hint stays 320x240 left RED / right BLUE
 *    (the control that proves the hint, not the canvas, drives rotation).
 *
 * The proxy transcode is checked too, because the preview proxy is a separate
 * Media3 `Transformer` path that must not strip rotation from camera media.
 */
@RunWith(AndroidJUnit4::class)
class ExportOrientationInstrumentedTest {
    private lateinit var context: Context
    private val ticksPerSecond = 120_000L
    private val tempFiles = mutableListOf<File>()

    private val RED = Triple(220, 24, 24)
    private val BLUE = Triple(24, 24, 220)

    @Before
    fun setUp() {
        context = ApplicationProvider.getApplicationContext()
    }

    @After
    fun tearDown() {
        tempFiles.forEach { runCatching { it.delete() } }
    }

    private fun tmp(name: String): File =
        File(context.cacheDir, "orient_${name}_${System.nanoTime()}.mp4").also { tempFiles += it }

    /** Coded track size and container display rotation, straight from the muxer's metadata. */
    private data class Coded(val width: Int, val height: Int, val rotation: Int) {
        override fun toString(): String = "${width}x$height rotation=$rotation"
    }

    private fun coded(file: File): Coded {
        val extractor = MediaExtractor()
        try {
            extractor.setDataSource(file.absolutePath)
            for (index in 0 until extractor.trackCount) {
                val format = extractor.getTrackFormat(index)
                val mime = format.getString(MediaFormat.KEY_MIME) ?: continue
                if (!mime.startsWith("video/")) continue
                val w = if (format.containsKey(MediaFormat.KEY_WIDTH)) format.getInteger(MediaFormat.KEY_WIDTH) else 0
                val h = if (format.containsKey(MediaFormat.KEY_HEIGHT)) format.getInteger(MediaFormat.KEY_HEIGHT) else 0
                val rotation = if (format.containsKey(MediaFormat.KEY_ROTATION)) format.getInteger(MediaFormat.KEY_ROTATION) else 0
                return Coded(w, h, rotation)
            }
            throw AssertionError("${file.name} has no video track")
        } finally {
            extractor.release()
        }
    }

    /** Geometry a player presents: coded size with the display matrix applied. */
    private fun presented(file: File, label: String): Pair<Int, Int> {
        val c = coded(file)
        val quarterTurn = ((c.rotation % 360) + 360) % 360 % 180 == 90
        val shown = if (quarterTurn) c.height to c.width else c.width to c.height
        assertTrue("$label has no decodable video track: $c", shown.first > 0 && shown.second > 0)
        return shown
    }

    /**
     * Decodes a frame and returns it in PRESENTED orientation, so pixel
     * assertions read the same way a viewer sees the file. Devices differ on
     * whether `getFrameAtTime` already applies the container rotation, so the
     * mapping is decided by comparing the decoded size with the presented one.
     */
    private fun presentedFrame(file: File, label: String, atUs: Long = 200_000L): Bitmap {
        val (presentedW, presentedH) = presented(file, label)
        val retriever = MediaMetadataRetriever()
        try {
            retriever.setDataSource(file.absolutePath)
            val decoded = retriever.getFrameAtTime(atUs, MediaMetadataRetriever.OPTION_CLOSEST_SYNC)
                ?: throw AssertionError("$label has no frame at ${atUs}us")
            val frame = decoded.copy(Bitmap.Config.ARGB_8888, false)
                ?: throw AssertionError("$label frame copy failed")
            decoded.recycle()
            if (frame.width == presentedW && frame.height == presentedH) return frame
            val rotation = coded(file).rotation
            val quarterTurn = ((rotation % 360) + 360) % 360 % 180 == 90
            if (!quarterTurn) return frame
            val rotated = Bitmap.createBitmap(
                frame, 0, 0, frame.width, frame.height,
                Matrix().apply { postRotate(rotation.toFloat()) }, false,
            )
            frame.recycle()
            return rotated
        } finally {
            retriever.release()
        }
    }

    private fun isRed(pixel: Int): Boolean {
        val red = (pixel shr 16) and 0xFF
        val blue = pixel and 0xFF
        return red > blue + 40
    }

    private fun isBlue(pixel: Int): Boolean {
        val red = (pixel shr 16) and 0xFF
        val blue = pixel and 0xFF
        return blue > red + 40
    }

    private fun hex(pixel: Int) = String.format("#%08X", pixel)

    private fun assertLeftRedRightBlue(label: String, frame: Bitmap) {
        val y = frame.height / 2
        val left = frame.getPixel(frame.width / 4, y)
        val right = frame.getPixel(frame.width * 3 / 4, y)
        assertTrue(
            "$label should present RED on the left and BLUE on the right; " +
                "got left=${hex(left)} right=${hex(right)}",
            isRed(left) && isBlue(right),
        )
    }

    private fun assertTopRedBottomBlue(label: String, frame: Bitmap) {
        val x = frame.width / 2
        val top = frame.getPixel(x, frame.height / 4)
        val bottom = frame.getPixel(x, frame.height * 3 / 4)
        assertTrue(
            "$label should present RED on top and BLUE on the bottom; " +
                "got top=${hex(top)} bottom=${hex(bottom)}",
            isRed(top) && isBlue(bottom),
        )
    }

    /**
     * Coded-left-half RED / coded-right-half BLUE fixture; [orientationHintDegrees]
     * as a phone camera writes it.
     *
     * The halves are spelled out instead of relying on the factory's default
     * centre block, because the probes here sample at 25% and 75% of the frame:
     * with the default block both probes land in the background.
     */
    private fun fixture(name: String, width: Int, height: Int, orientationHintDegrees: Int = 0): File =
        ColorBlockVideoFactory.create(
            output = tmp(name),
            background = RED,
            block = BLUE,
            width = width,
            height = height,
            durationUs = 1_200_000L,
            blockLeft = width / 2,
            blockRight = width,
            blockTop = 0,
            blockBottom = height,
            orientationHintDegrees = orientationHintDegrees,
        )

    private fun edl(
        source: File,
        sourceWidth: Int,
        sourceHeight: Int,
        sourceRotation: Int,
        canvasWidth: Int,
        canvasHeight: Int,
    ): Edl {
        val clipTicks = ticksPerSecond
        val asset = EdlAsset(
            assetId = "asset-1",
            kind = EdlAssetKind.VIDEO,
            name = source.name,
            sourceUri = Uri.fromFile(source).toString(),
            codec = null,
            width = sourceWidth,
            height = sourceHeight,
            durationTicks = 3 * ticksPerSecond,
            rotationDegrees = sourceRotation,
            hasAudio = false,
        )
        val clip = EdlClip(
            clipId = "clip-a",
            kind = "video",
            assetId = asset.assetId,
            name = "a",
            startTicks = 0,
            durationTicks = clipTicks,
            sourceStartTicks = 0,
            sourceEndTicks = clipTicks,
            speed = EdlRational(1, 1),
            maintainPitch = false,
            volumeDb = 0.0,
            muted = true,
            hidden = false,
            transform = EdlTransform(0.0, 0.0, 1.0, 1.0, 0.0),
            opacity = 1.0,
            framing = "fit",
            effects = emptyList(),
            hasMasks = false,
            animations = emptyList(),
            params = mapOf("framing" to "fit"),
        )
        return Edl(
            meta = EdlMeta(
                edlVersion = 1,
                generator = "cutlyra-orientation-test",
                ticksPerSecond = ticksPerSecond,
                frameRate = EdlRational(30, 1),
                canvasWidth = canvasWidth,
                canvasHeight = canvasHeight,
                projectId = "proj-orient",
                projectName = "Orientation Fixture",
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
                bitrate = 4_000_000,
                fps = EdlRational(30, 1),
                resolutionWidth = canvasWidth,
                resolutionHeight = canvasHeight,
                includeAudio = false,
            ),
        )
    }

    private fun export(edl: Edl, name: String): File {
        val out = tmp(name)
        val latch = CountDownLatch(1)
        val events = mutableListOf<Media3Exporter.Event>()
        Media3Exporter.start(context, edl, out) { event ->
            events.add(event)
            if (event is Media3Exporter.Event.Done || event is Media3Exporter.Event.Error) {
                latch.countDown()
            }
        }
        assertTrue("export '$name' did not terminate within 180s: $events", latch.await(180, TimeUnit.SECONDS))
        val terminal = events.lastOrNull()
        assertTrue("export '$name' failed: $terminal", terminal is Media3Exporter.Event.Done)
        assertTrue("export '$name' wrote no file", out.exists() && out.length() > 0)
        return out
    }

    /**
     * Upright portrait source, portrait project: nothing to rotate, and the
     * export must still present 240x320 with the picture the right way up.
     */
    @Test
    fun uprightPortraitSource_presentsUprightPortraitExport() {
        val source = fixture("portrait_source", width = 240, height = 320)
        assertEquals("fixture must be coded portrait with no hint", Coded(240, 320, 0), coded(source))

        val out = export(
            edl(source, 240, 320, 0, 240, 320),
            "portrait_source",
        )
        assertEquals(
            "portrait project must PRESENT 240x320 (coded ${coded(out)}); a 320x240 " +
                "presentation with no rotation metadata is a real geometry defect",
            240 to 320,
            presented(out, "portrait source export"),
        )
        assertLeftRedRightBlue("upright portrait source", presentedFrame(out, "portrait source"))
    }

    /**
     * The camera case: the container stores landscape pixels plus a 90° display
     * hint (320x240 rotation=90, i.e. a 240x320 portrait clip). The export must
     * honour that matrix — rotate the pixels upright into the portrait canvas —
     * instead of presenting a sideways landscape frame.
     */
    @Test
    fun landscapeSourceWithRotationHint_presentsUprightPortraitExport() {
        val source = fixture("rotated_source", width = 320, height = 240, orientationHintDegrees = 90)
        assertEquals(
            "fixture must carry the camera display hint",
            Coded(320, 240, 90),
            coded(source),
        )

        val out = export(
            edl(source, 320, 240, 90, 240, 320),
            "rotated_source",
        )
        assertEquals(
            "a 320x240 source with rotation=90 is a 240x320 portrait clip and must present " +
                "240x320 (export coded ${coded(out)})",
            240 to 320,
            presented(out, "rotated source export"),
        )
        // +90° display rotation maps the coded left column onto the displayed
        // TOP row, so red-on-top proves the pixels were rotated, not merely
        // re-labelled with metadata.
        assertTopRedBottomBlue("rotated camera source", presentedFrame(out, "rotated source"))
    }

    /**
     * Control: the same fixture without a hint, in a landscape project. It must
     * stay 320x240 with red on the left — so a pass in the test above comes
     * from the display matrix, not from the exporter rotating everything.
     */
    @Test
    fun landscapeSourceWithoutHint_staysLandscape() {
        val source = fixture("landscape_source", width = 320, height = 240)
        assertEquals(Coded(320, 240, 0), coded(source))

        val out = export(
            edl(source, 320, 240, 0, 320, 240),
            "landscape_source",
        )
        assertEquals(
            "landscape project must present 320x240 (export coded ${coded(out)})",
            320 to 240,
            presented(out, "landscape source export"),
        )
        assertLeftRedRightBlue("landscape source", presentedFrame(out, "landscape source"))
    }

    /**
     * The preview proxy is a separate Media3 `Transformer` path; it must keep
     * the camera rotation so the editor never shows a sideways proxy for media
     * the export handles upright.
     */
    @Test
    fun proxyTranscode_preservesRotation() {
        val source = fixture("proxy_source", width = 320, height = 240, orientationHintDegrees = 90)
        val latch = CountDownLatch(1)
        var result: File? = null
        var failure: String? = null
        ProxyTranscoder.start(
            context = context,
            assetId = "asset-proxy",
            sourceFile = source,
            targetShortEdgePx = 240,
            shortGop = true,
        ) { event ->
            when (event) {
                is ProxyTranscoder.Event.Done -> {
                    result = event.outputFile
                    latch.countDown()
                }
                is ProxyTranscoder.Event.Error -> {
                    failure = event.message
                    latch.countDown()
                }
                is ProxyTranscoder.Event.Progress -> Unit
            }
        }
        assertTrue("proxy transcode did not terminate within 180s", latch.await(180, TimeUnit.SECONDS))
        val proxy = result ?: throw AssertionError("proxy transcode failed: $failure")
        tempFiles += proxy

        assertEquals(
            "the preview proxy must present 240x320 for a 240-short-edge portrait source " +
                "(coded ${coded(proxy)}); losing the rotation makes the editor show it sideways",
            240 to 320,
            presented(proxy, "proxy export"),
        )
        assertTopRedBottomBlue("proxy transcode", presentedFrame(proxy, "proxy"))
    }
}
