package app.cutlyra.editor.export

import android.graphics.Bitmap
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMetadataRetriever
import android.media.MediaMuxer
import android.opengl.EGL14
import android.opengl.EGLConfig
import android.opengl.EGLExt
import android.opengl.GLES20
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
import app.cutlyra.editor.edl.EdlTransition
import org.junit.After
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.math.abs

/**
 * POCO physical-qualification regression (Product Ad template, 2026-12-14):
 * a still-image clip FOLLOWED BY a video clip across a fade exported as
 * only the still, truncated at the fade window's start (5.6 s of an 11.6 s
 * timeline; frames inside the file all showed the still).
 *
 * Shape of the failing project on device (read back from the app's own
 * IndexedDB): the still's asset is `type:"video"` — the importer stores
 * every still as a one-frame MP4 proxy — and its element is `type:"video"`
 * too. Native export therefore builds it as a VIDEO item clipped to
 * 0..6 s over a 1-frame source, with no `setDurationUs`. This fixture is
 * that exact shape at test scale: clip A duration 2 s over a 1-frame
 * source, clip B a real 2.5 s video, 400 ms crossfade.
 *
 * Compressed timeline: A [0, 2.0s), window [1.6s, 2.0s), B-front-trimmed
 * [2.0s, 3.6s). Correct output: ~3.6 s, dark at 1.0 s, light at 3.0 s.
 * The defect produced a file ending at the window start (1.6 s here)
 * showing only clip A.
 *
 * Strengthened proof (2026-12-15): `OPTION_CLOSEST` returns a nearby frame
 * even past the true end, so luma alone cannot prove truncation. This test
 * asserts the real video sample times and the stream duration, the still
 * content before the window, the blend inside it, the video content after
 * it, and the absence of black frames — in that order — so a RED run names
 * the exact failure (short file vs wrong pixels) instead of a luma guess.
 * RED evidence preserved in `audit/pr177-red/` (run 49470556590 logcat:
 * `stillfirst: lumaA@189.0 lumaB@189.0`, `MPEG4Writer: 0-duration samples
 * found: 1` for the 1-frame fixture — the 189/189 pair was the old
 * 2-timestamp luma check reading the same nearest frame twice, which is
 * why the sample-time assertions below come FIRST).
 */
@RunWith(AndroidJUnit4::class)
class ExportStillFirstCrossfadeInstrumentedTest {
    private lateinit var context: android.content.Context
    private lateinit var stillFile: File
    private lateinit var videoFile: File
    private lateinit var outputFile: File

    private val ticksPerSecond = 120_000L

    @Before
    fun setUp() {
        context = ApplicationProvider.getApplicationContext()
        stillFile = File(context.cacheDir, "stillfirst_still_${System.nanoTime()}.mp4")
        videoFile = File(context.cacheDir, "stillfirst_video_${System.nanoTime()}.mp4")
        outputFile = File(context.cacheDir, "stillfirst_export_${System.nanoTime()}.mp4")
    }

    @After
    fun tearDown() {
        stillFile.delete()
        videoFile.delete()
        outputFile.delete()
    }

    @Test
    fun still_first_then_video_across_fade_exports_the_full_timeline() {
        createSolidColorClip(stillFile, DARK_GRAY, frameCount = 1)
        createSolidColorClip(videoFile, LIGHT_GRAY, frameCount = 75) // 2.5 s source

        val latch = CountDownLatch(1)
        val events = mutableListOf<Media3Exporter.Event>()
        Media3Exporter.start(context, buildFixtureEdl(), outputFile) { event ->
            events.add(event)
            if (event is Media3Exporter.Event.Done || event is Media3Exporter.Event.Error) {
                latch.countDown()
            }
        }
        assertTrue("export did not terminate within 120s", latch.await(120, TimeUnit.SECONDS))
        val terminal = events.lastOrNull()
        assertTrue("expected export to succeed, got: $terminal", terminal is Media3Exporter.Event.Done)
        val done = terminal as Media3Exporter.Event.Done

        // 1) True timeline end FIRST (OPTION_CLOSEST would hide truncation).
        //    Expected compressed end 3.6 s; the defect ends at the window
        //    start, 1.6 s. Last video sample must sit near 3.6 s.
        val times = videoSampleTimesUs(done.outputFile)
        val expectedEndUs = 3_600_000L
        println("stillfirst: samples=${times.size} first=${times.firstOrNull()} last=${times.lastOrNull()}")
        assertTrue(
            "exported no video frames",
            times.size >= 2,
        )
        for (i in 1 until times.size) {
            assertTrue(
                "video sample times must strictly increase: ${times[i - 1]} -> ${times[i]}",
                times[i] > times[i - 1],
            )
        }
        val lastUs = times.last().toDouble()
        assertTrue(
            "timeline truncated: last video sample at ${times.last()}us, expected near ${expectedEndUs}us " +
                "(defect ends at the 1.6s window start); durationUs=${durationUs(done.outputFile)}",
            abs(lastUs - expectedEndUs) <= 120_000.0,
        )
        val durUs = durationUs(done.outputFile)
        assertTrue(
            "stream duration ${durUs}us should cover the 3.6s compressed timeline",
            durUs in 3_400_000L..3_900_000L,
        )

        // 2) Content: still before, blend inside, video after. Baselines are
        // sampled from THIS file outside the window, so colour conversion
        // constants cancel (same method as the luminance harness).
        val lumaA = meanLuma(done.outputFile, atUs = 1_000_000L)
        val lumaB = meanLuma(done.outputFile, atUs = 3_000_000L)
        val lumaMid = meanLuma(done.outputFile, atUs = 1_800_000L) // window centre, a=0.5
        println("stillfirst: lumaA=$lumaA lumaB=$lumaB lumaMid=$lumaMid")
        assertTrue(
            "fixture sanity: the two solid levels must be far apart, got A=$lumaA B=$lumaB",
            lumaB - lumaA > 80.0,
        )
        assertTrue(
            "still content before the transition must stay dark, got $lumaA (light=$lumaB)",
            lumaA < lumaB - 80.0,
        )
        val expectedMid = 0.5 * (lumaA + lumaB)
        assertTrue(
            "blend at window centre ${lumaMid} should be near ${expectedMid} (A=$lumaA B=$lumaB)",
            abs(lumaMid - expectedMid) <= 35.0,
        )
        assertTrue(
            "video content after the transition must stay light, got $lumaB (dark=$lumaA)",
            lumaB > lumaA + 80.0,
        )
        // 3) No unexpected black frames at the probe points.
        for ((label, luma) in listOf("A" to lumaA, "mid" to lumaMid, "B" to lumaB)) {
            assertTrue("unexpected black frame at $label: luma=$luma", luma > 20.0)
        }
    }

    // -- EDL fixture ----------------------------------------------------------

    private fun buildFixtureEdl(): Edl {
        val oneSecondTicks = ticksPerSecond
        val clipTicks = 2 * oneSecondTicks

        fun asset(assetId: String, source: File, assetDurationTicks: Long, name: String = source.name) = EdlAsset(
            assetId = assetId,
            kind = EdlAssetKind.VIDEO,
            name = name,
            sourceUri = source.toURI().toString(),
            codec = null,
            width = 320,
            height = 240,
            durationTicks = assetDurationTicks,
            rotationDegrees = 0,
            hasAudio = false,
        )

        fun videoClip(clipId: String, assetId: String, startTicks: Long, sourceDurationTicks: Long) = EdlClip(
            clipId = clipId,
            kind = "video",
            assetId = assetId,
            name = clipId,
            startTicks = startTicks,
            durationTicks = clipTicks,
            sourceStartTicks = 0,
            sourceEndTicks = sourceDurationTicks,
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

        // The still: asset duration is the CLIP's 2 s span (what the importer
        // records for a still proxy), even though the source file holds one
        // frame. Clip B: 2 s used of a 2.5 s source.
        val clipA = videoClip("clip-a", "asset-still", startTicks = 0, sourceDurationTicks = clipTicks)
        val clipB = videoClip(
            "clip-b", "asset-video",
            startTicks = clipTicks,
            sourceDurationTicks = clipTicks,
        )

        return Edl(
            meta = EdlMeta(
                edlVersion = 1,
                generator = "cutlyra-stillfirst-test",
                ticksPerSecond = ticksPerSecond,
                frameRate = EdlRational(30, 1),
                canvasWidth = 320,
                canvasHeight = 240,
                projectId = "proj-stillfirst",
                projectName = "Still First Crossfade Fixture",
                sceneId = "scene-1",
                sceneName = "Scene 1",
                durationTicks = 2 * clipTicks,
            ),
            assets = listOf(
                // Custody keeps the ORIGINAL still file name, extension included.
                asset("asset-still", stillFile, clipTicks, name = "1000219261.png"),
                asset("asset-video", videoFile, clipTicks + clipTicks / 4),
            ),
            tracks = listOf(
                EdlTrack(
                    trackId = "track-main",
                    kind = EdlTrackKind.MAIN,
                    trackType = EdlTrackType.VIDEO,
                    name = "Main",
                    zIndex = 0,
                    muted = false,
                    hidden = false,
                    clips = listOf(clipA, clipB),
                ),
            ),
            transitions = listOf(
                EdlTransition(
                    transitionId = "t-1",
                    afterClipId = "clip-a",
                    kind = "crossfade",
                    durationTicks = 400L * ticksPerSecond / 1000,
                ),
            ),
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

    // -- measurement ----------------------------------------------------------

    /** Real video sample timestamps from the muxed file (never null-guessed). */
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

    private fun durationUs(file: File): Long {
        // Video track duration from the extractor format. METADATA_KEY_DURATION
        // is milliseconds on some builds and microseconds on others (observed
        // 3600 on the R8 emulator for a 3.6 s file), so it must not be trusted
        // as the timeline oracle — the sample times above already are.
        val extractor = MediaExtractor()
        try {
            extractor.setDataSource(file.absolutePath)
            for (index in 0 until extractor.trackCount) {
                val format = extractor.getTrackFormat(index)
                val mime = format.getString(MediaFormat.KEY_MIME) ?: continue
                if (mime.startsWith("video/")) {
                    return if (format.containsKey(MediaFormat.KEY_DURATION)) {
                        format.getLong(MediaFormat.KEY_DURATION)
                    } else {
                        -1L
                    }
                }
            }
            return -1L
        } finally {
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
            return sum / pixels.size
        } finally {
            frame?.recycle()
            retriever.release()
        }
    }

    // -- solid-color clip generator (mirrors the luminance harness) -----------

    private fun createSolidColorClip(target: File, gray: Int, frameCount: Int) {
        val width = 320
        val height = 240
        val fps = 30

        val format = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, width, height).apply {
            setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface)
            setInteger(MediaFormat.KEY_BIT_RATE, 2_000_000)
            setInteger(MediaFormat.KEY_FRAME_RATE, fps)
            setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 1)
        }

        val encoder = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_VIDEO_AVC)
        encoder.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
        val inputSurface = encoder.createInputSurface()
        encoder.start()

        val muxer = MediaMuxer(target.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
        var muxerStarted = false
        var trackIndex = -1
        val bufferInfo = MediaCodec.BufferInfo()

        val eglDisplay = EGL14.eglGetDisplay(EGL14.EGL_DEFAULT_DISPLAY)
        check(EGL14.eglInitialize(eglDisplay, null, 0, null, 0)) { "eglInitialize failed" }
        val configAttribs = intArrayOf(
            EGL14.EGL_RED_SIZE, 8,
            EGL14.EGL_GREEN_SIZE, 8,
            EGL14.EGL_BLUE_SIZE, 8,
            EGL14.EGL_ALPHA_SIZE, 8,
            EGL14.EGL_RENDERABLE_TYPE, EGL14.EGL_OPENGL_ES2_BIT,
            0x3142, 1,
            EGL14.EGL_NONE,
        )
        val configs = arrayOfNulls<EGLConfig>(1)
        val numConfigs = IntArray(1)
        check(EGL14.eglChooseConfig(eglDisplay, configAttribs, 0, configs, 0, 1, numConfigs, 0)) { "eglChooseConfig failed" }
        val config = checkNotNull(configs[0]) { "no EGL config" }
        val eglContext = EGL14.eglCreateContext(
            eglDisplay,
            config,
            EGL14.EGL_NO_CONTEXT,
            intArrayOf(EGL14.EGL_CONTEXT_CLIENT_VERSION, 2, EGL14.EGL_NONE),
            0,
        )
        val eglSurface = EGL14.eglCreateWindowSurface(
            eglDisplay,
            config,
            inputSurface,
            intArrayOf(EGL14.EGL_NONE),
            0,
        )
        check(EGL14.eglMakeCurrent(eglDisplay, eglSurface, eglSurface, eglContext)) { "eglMakeCurrent failed" }

        fun drainEncoder(endOfStream: Boolean) {
            val timeoutUs = if (endOfStream) 10_000L else 0L
            while (true) {
                val index = encoder.dequeueOutputBuffer(bufferInfo, timeoutUs)
                when {
                    index == MediaCodec.INFO_TRY_AGAIN_LATER -> {
                        if (!endOfStream) return
                    }
                    index == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> {
                        trackIndex = muxer.addTrack(encoder.outputFormat)
                        muxer.start()
                        muxerStarted = true
                    }
                    index >= 0 -> {
                        val encoded = checkNotNull(encoder.getOutputBuffer(index))
                        if (bufferInfo.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG != 0) {
                            bufferInfo.size = 0
                        }
                        if (bufferInfo.size > 0 && muxerStarted) {
                            encoded.position(bufferInfo.offset)
                            encoded.limit(bufferInfo.offset + bufferInfo.size)
                            muxer.writeSampleData(trackIndex, encoded, bufferInfo)
                        }
                        val eos = bufferInfo.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0
                        encoder.releaseOutputBuffer(index, false)
                        if (eos) return
                    }
                }
            }
        }

        try {
            val color = gray / 255f
            var ptsNs = 0L
            for (frameIndex in 0 until frameCount) {
                GLES20.glClearColor(color, color, color, 1f)
                GLES20.glClear(GLES20.GL_COLOR_BUFFER_BIT)
                EGLExt.eglPresentationTimeANDROID(eglDisplay, eglSurface, ptsNs)
                check(EGL14.eglSwapBuffers(eglDisplay, eglSurface)) { "eglSwapBuffers failed at frame $frameIndex" }
                ptsNs += 1_000_000_000L / fps
                drainEncoder(endOfStream = false)
            }
            encoder.signalEndOfInputStream()
            drainEncoder(endOfStream = true)
        } finally {
            EGL14.eglMakeCurrent(
                eglDisplay,
                EGL14.EGL_NO_SURFACE,
                EGL14.EGL_NO_SURFACE,
                EGL14.EGL_NO_CONTEXT,
            )
            EGL14.eglDestroySurface(eglDisplay, eglSurface)
            EGL14.eglDestroyContext(eglDisplay, eglContext)
            EGL14.eglTerminate(eglDisplay)
            try {
                encoder.stop()
            } catch (_: IllegalStateException) {
            }
            encoder.release()
            if (muxerStarted) {
                muxer.stop()
            }
            muxer.release()
        }
        check(target.length() > 0) { "solid-color clip generation produced an empty file" }
    }

    private companion object {
        const val DARK_GRAY = 48
        const val LIGHT_GRAY = 192
    }
}
