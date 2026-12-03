package app.cutlyra.editor.export

import android.content.Context
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMuxer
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
import app.cutlyra.editor.edl.EdlSpeedPoint
import app.cutlyra.editor.edl.EdlSpeedRamp
import app.cutlyra.editor.edl.EdlTrack
import app.cutlyra.editor.edl.EdlTrackKind
import app.cutlyra.editor.edl.EdlTrackType
import app.cutlyra.editor.edl.EdlTransform
import app.cutlyra.editor.test.R
import org.junit.After
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.math.PI
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * Decoded-AAC proof for keyframed clip volume (D0.3, corrected in D1).
 *
 * The envelope is authored on the CLIP's timeline, and the gain stage sees clip
 * time: media3 Transformer applies a clip's speed in its PRE-PROCESSING audio
 * pipeline (`SpeedChangingAudioProcessor`, added by
 * `maybeAddSpeedChangingEffects`) so the item's own effects are handed
 * output-rate frames — `EditedMediaItem.getDurationAfterEffectsApplied` says
 * speed changing happens "before samples reach user-provided effects".
 *
 * D0 read that as "decoded SOURCE samples" and divided the frame clock by the
 * clip's speed. D1's matrix measured the result on API-35: a 2x clip's
 * envelope fell at -30 dB/s over an authored -60 dB/s, and a 0.5x clip's at
 * twice its authored rate — 1/speed of the authored curve in both cases. The
 * clock is gone; the frame counter is the clip clock again, which is what the
 * preview resolves.
 *
 * Harness: a full-scale sine-tone WAV on an audio track, a video-only main
 * track (contributes no audio), a clip whose `volume` channel ramps 0 dB ->
 * -60 dB linearly across the CLIP, then decode the export's AAC and measure
 * RMS in windows. The same project is exported again WITHOUT the channel as the
 * control, so speed, trim and duration cancel out.
 *
 * Expected linear gains (dB -> amplitude) for a 1 s ramp: -15 dB = 0.178 at
 * 0.25 s of the clip, -30 dB = 0.0316 at 0.5 s; windows are integrated because
 * a 0.2 s window covers 12 dB of ramp.
 */
@RunWith(AndroidJUnit4::class)
class ExportVolumeKeyframesInstrumentedTest {
    private lateinit var context: Context
    private lateinit var testContext: Context
    private lateinit var sourceClip: File
    private val ticksPerSecond = 120_000L
    private val tempFiles = mutableListOf<File>()

    @Before
    fun setUp() {
        context = ApplicationProvider.getApplicationContext()
        testContext = InstrumentationRegistry.getInstrumentation().context
        sourceClip = File(context.cacheDir, "volume_source_${System.nanoTime()}.mp4")
        testContext.resources.openRawResource(R.raw.test_clip).use { input ->
            sourceClip.outputStream().use { output -> input.copyTo(output) }
        }
    }

    @After
    fun tearDown() {
        sourceClip.delete()
        tempFiles.forEach { runCatching { it.delete() } }
    }

    private fun identityTransform() = EdlTransform(0.0, 0.0, 1.0, 1.0, 0.0)

    private fun tmp(name: String): File =
        File(context.cacheDir, "volume_${name}_${System.nanoTime()}.mp4").also { tempFiles += it }

    /** A linear 0 dB -> -60 dB `volume` ramp across the clip's own timeline. */
    private fun volumeRamp(clipDurationTicks: Long) = EdlAnimationChannel(
        propertyPath = "volume",
        componentKey = null,
        extrapolationBefore = "hold",
        extrapolationAfter = "hold",
        keyframes = listOf(
            EdlKeyframe(
                keyframeId = "k-start",
                timeTicks = 0L,
                value = 0.0,
                interpolation = "linear",
                leftHandle = null,
                rightHandle = null,
            ),
            EdlKeyframe(
                keyframeId = "k-end",
                timeTicks = clipDurationTicks,
                value = -60.0,
                interpolation = "linear",
                leftHandle = null,
                rightHandle = null,
            ),
        ),
    )

    /**
     * 1 s clip at 2x (2 s of source), optionally keyframed. `animations` is the
     * only difference between the control export and the measured one.
     */
    private fun buildEdl(
        wav: File,
        animations: List<EdlAnimationChannel>,
        muted: Boolean = false,
        durationTicks: Long = ticksPerSecond,
        sourceStartTicks: Long = 0L,
        sourceEndTicks: Long = 2 * ticksPerSecond,
        speed: EdlRational = EdlRational(2, 1),
        speedRamp: EdlSpeedRamp? = null,
    ): Edl {
        val clipDurationTicks = durationTicks
        val sourceSpanTicks = sourceEndTicks - sourceStartTicks
        val video = createVideoOnlyFixture()
        tempFiles += video
        val videoAsset = EdlAsset(
            assetId = "asset-video",
            kind = EdlAssetKind.VIDEO,
            name = video.name,
            sourceUri = video.toURI().toString(),
            codec = null,
            width = 320,
            height = 240,
            durationTicks = 2 * ticksPerSecond,
            rotationDegrees = 0,
            hasAudio = false,
        )
        val videoClip = EdlClip(
            clipId = "clip-video",
            kind = "video",
            assetId = videoAsset.assetId,
            name = "v",
            startTicks = 0,
            durationTicks = clipDurationTicks,
            sourceStartTicks = 0,
            sourceEndTicks = clipDurationTicks,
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
        val audioAsset = EdlAsset(
            assetId = "asset-audio",
            kind = EdlAssetKind.AUDIO,
            name = wav.name,
            sourceUri = wav.toURI().toString(),
            codec = null,
            width = 0,
            height = 0,
            durationTicks = sourceSpanTicks,
            rotationDegrees = 0,
            hasAudio = true,
        )
        val audioClip = EdlClip(
            clipId = "clip-audio",
            kind = "audio",
            assetId = audioAsset.assetId,
            name = wav.name,
            startTicks = 0,
            durationTicks = clipDurationTicks,
            sourceStartTicks = sourceStartTicks,
            sourceEndTicks = sourceEndTicks,
            // 2x by default: the clip plays the whole 2 s of source in 1 s.
            speed = speed,
            maintainPitch = false,
            volumeDb = 0.0,
            muted = muted,
            hidden = false,
            transform = identityTransform(),
            opacity = 1.0,
            speedRamp = speedRamp,
            effects = emptyList(),
            hasMasks = false,
            animations = animations,
            params = emptyMap(),
        )
        return Edl(
            meta = EdlMeta(
                edlVersion = 1,
                generator = "cutlyra-volume-keyframe-test",
                ticksPerSecond = ticksPerSecond,
                frameRate = EdlRational(30, 1),
                canvasWidth = 320,
                canvasHeight = 240,
                projectId = "proj-volume-keyframe",
                projectName = "Volume Keyframe Fixture",
                sceneId = "scene-1",
                sceneName = "Scene 1",
                durationTicks = clipDurationTicks,
            ),
            assets = listOf(videoAsset, audioAsset),
            tracks = listOf(
                EdlTrack(
                    trackId = "track-main",
                    kind = EdlTrackKind.MAIN,
                    trackType = EdlTrackType.VIDEO,
                    name = "Main",
                    zIndex = 0,
                    muted = false,
                    hidden = false,
                    clips = listOf(videoClip),
                ),
                EdlTrack(
                    trackId = "track-audio",
                    kind = EdlTrackKind.AUDIO,
                    trackType = EdlTrackType.AUDIO,
                    name = "Audio",
                    zIndex = 1,
                    muted = false,
                    hidden = false,
                    clips = listOf(audioClip),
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
                resolutionWidth = 320,
                resolutionHeight = 240,
                includeAudio = true,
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
        assertTrue("export '$name' did not terminate: $events", latch.await(180, TimeUnit.SECONDS))
        val terminal = events.lastOrNull()
        assertTrue("export '$name' failed: $terminal", terminal is Media3Exporter.Event.Done)
        assertTrue("export '$name' wrote no file", out.exists() && out.length() > 0)
        return out
    }

    /** Full-scale-ish sine tone at 44100 Hz / 16-bit PCM mono. */
    private fun synthesizeWav(toneHz: Double, toneSeconds: Double = 2.0): File {
        val file = File(context.cacheDir, "volume_tone_${System.nanoTime()}.wav")
        tempFiles += file
        val sampleRate = 44_100
        val seconds = toneSeconds
        val samples = (sampleRate * seconds).toInt()
        val dataBytes = samples * 2
        val out = java.io.DataOutputStream(file.outputStream().buffered())
        fun le16(value: Int) {
            out.write(value and 0xFF)
            out.write((value shr 8) and 0xFF)
        }
        fun le32(value: Int) {
            out.write(value and 0xFF)
            out.write((value shr 8) and 0xFF)
            out.write((value shr 16) and 0xFF)
            out.write((value shr 24) and 0xFF)
        }
        out.writeBytes("RIFF")
        le32(36 + dataBytes)
        out.writeBytes("WAVEfmt ")
        le32(16)
        le16(1)
        le16(1)
        le32(sampleRate)
        le32(sampleRate * 2)
        le16(2)
        le16(16)
        out.writeBytes("data")
        le32(dataBytes)
        val amplitude = 28_000.0
        for (index in 0 until samples) {
            val t = index.toDouble() / sampleRate
            le16((amplitude * sin(2 * PI * toneHz * t)).toInt())
        }
        out.flush()
        out.close()
        assertTrue("tone not written", file.exists() && file.length() > 0)
        return file
    }

    /** Remuxes [file] to video-only, so the main track contributes no audio. */
    private fun createVideoOnlyFixture(): File {
        val destination = File(context.cacheDir, "volume_video_${System.nanoTime()}.mp4")
        val extractor = MediaExtractor()
        extractor.setDataSource(sourceClip.absolutePath)
        var track = -1
        for (index in 0 until extractor.trackCount) {
            val format = extractor.getTrackFormat(index)
            val mime = format.getString(MediaFormat.KEY_MIME) ?: continue
            if (mime.startsWith("video/")) {
                track = index
                break
            }
        }
        assertTrue("fixture clip has no video track", track >= 0)
        extractor.selectTrack(track)
        val format = extractor.getTrackFormat(track)
        val mime = format.getString(MediaFormat.KEY_MIME)!!
        val muxer = MediaMuxer(destination.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
        val destinationTrack = muxer.addTrack(format)
        muxer.start()
        val buffer = ByteBuffer.allocate(1 shl 20)
        val info = MediaCodec.BufferInfo()
        try {
            while (true) {
                val size = extractor.readSampleData(buffer, 0)
                if (size < 0) break
                info.set(0, size, extractor.sampleTime, extractor.sampleFlags)
                muxer.writeSampleData(destinationTrack, buffer, info)
                extractor.advance()
            }
        } finally {
            muxer.stop()
            muxer.release()
            extractor.release()
        }
        assertTrue("video-only fixture not written", destination.exists() && destination.length() > 0)
        return destination
    }

    private data class DecodedAudio(val sampleRate: Int, val channelZero: DoubleArray)

    /** Decodes the export's audio track to mono (first channel) Int16 values. */
    private fun decodeAudio(file: File): DecodedAudio {
        val extractor = MediaExtractor()
        extractor.setDataSource(file.absolutePath)
        var audioTrack = -1
        var format: MediaFormat? = null
        for (index in 0 until extractor.trackCount) {
            val trackFormat = extractor.getTrackFormat(index)
            val mime = trackFormat.getString(MediaFormat.KEY_MIME)
            if (mime?.startsWith("audio/") == true) {
                audioTrack = index
                format = trackFormat
                break
            }
        }
        assertTrue("exported file has no audio track", audioTrack >= 0)
        val sourceFormat = format!!
        val mimeType = sourceFormat.getString(MediaFormat.KEY_MIME)
            ?: throw IllegalStateException("audio track has no mime type")
        var sampleRate = if (sourceFormat.containsKey(MediaFormat.KEY_SAMPLE_RATE)) {
            sourceFormat.getInteger(MediaFormat.KEY_SAMPLE_RATE)
        } else {
            44_100
        }
        var channelCount = if (sourceFormat.containsKey(MediaFormat.KEY_CHANNEL_COUNT)) {
            sourceFormat.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
        } else {
            1
        }
        val codec = MediaCodec.createDecoderByType(mimeType)
        codec.configure(format, null, null, 0)
        codec.start()
        extractor.selectTrack(audioTrack)

        val collected = ArrayList<Short>(64 * 1024)
        val bufferInfo = MediaCodec.BufferInfo()
        val outputBuffer = ByteBuffer.allocate(32_768 * 4).order(ByteOrder.LITTLE_ENDIAN)
        var sawEos = false
        val deadline = System.currentTimeMillis() + 30_000
        while (System.currentTimeMillis() <= deadline) {
            if (!sawEos) {
                val inIndex = codec.dequeueInputBuffer(1_000)
                if (inIndex >= 0) {
                    val size = extractor.readSampleData(codec.getInputBuffer(inIndex)!!, 0)
                    if (size < 0) {
                        codec.queueInputBuffer(inIndex, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                        sawEos = true
                    } else {
                        codec.queueInputBuffer(inIndex, 0, size, extractor.sampleTime, extractor.sampleFlags)
                        extractor.advance()
                    }
                }
            }
            val outIndex = codec.dequeueOutputBuffer(bufferInfo, 1_000)
            when (outIndex) {
                MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> {
                    val outputFormat = codec.outputFormat
                    if (outputFormat.containsKey(MediaFormat.KEY_SAMPLE_RATE)) {
                        sampleRate = outputFormat.getInteger(MediaFormat.KEY_SAMPLE_RATE)
                    }
                    if (outputFormat.containsKey(MediaFormat.KEY_CHANNEL_COUNT)) {
                        channelCount = outputFormat.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
                    }
                }
                MediaCodec.INFO_TRY_AGAIN_LATER -> if (sawEos) break
                else -> {
                    if ((bufferInfo.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) sawEos = true
                    outputBuffer.clear()
                    outputBuffer.put(codec.getOutputBuffer(outIndex)!!)
                    outputBuffer.flip()
                    while (outputBuffer.remaining() >= 2) {
                        collected.add(outputBuffer.short)
                    }
                    codec.releaseOutputBuffer(outIndex, false)
                }
            }
        }
        codec.stop()
        codec.release()
        extractor.release()

        val channels = channelCount.coerceAtLeast(1)
        val channelZero = ArrayList<Double>(collected.size / channels + 1)
        var index = 0
        while (index + channels <= collected.size) {
            channelZero.add(collected[index].toDouble())
            index += channels
        }
        return DecodedAudio(sampleRate = sampleRate, channelZero = channelZero.toDoubleArray())
    }

    /** RMS of the decoded mono track over [fromSeconds, toSeconds). */
    private fun windowRms(decoded: DecodedAudio, fromSeconds: Double, toSeconds: Double): Double {
        val from = (fromSeconds * decoded.sampleRate).toInt().coerceAtLeast(0)
        val to = (toSeconds * decoded.sampleRate).toInt().coerceAtMost(decoded.channelZero.size)
        if (to <= from) return 0.0
        var sumsq = 0.0
        for (index in from until to) {
            val sample = decoded.channelZero[index]
            sumsq += sample * sample
        }
        return sqrt(sumsq / (to - from))
    }

    /**
     * Expected RMS, relative to an unshaped tone, of the authored ramp over
     * [fromSeconds, toSeconds) when it is read on the CLIP timeline.
     *
     * The channel is 0 dB -> -60 dB across a 1 s clip, so amplitude at clip
     * time t is 10^(-60t/20) = 10^(-1.5t). A window has to be integrated
     * rather than sampled at its centre: over 0.2 s the ramp falls 12 dB, and
     * the RMS is dominated by the loud end of the window.
     */
    private fun expectedGainRms(
        fromSeconds: Double,
        toSeconds: Double,
        durationSeconds: Double = 1.0,
    ): Double {
        val steps = 2_000
        var sumsq = 0.0
        for (index in 0 until steps) {
            val t = fromSeconds + (toSeconds - fromSeconds) * (index + 0.5) / steps
            val gain = Math.pow(10.0, -3.0 * t / durationSeconds)
            sumsq += gain * gain
        }
        return sqrt(sumsq / steps)
    }

    private fun assertWithin(label: String, actual: Double, expected: Double, tolerance: Double = 0.25) {
        assertTrue(
            "$label: expected ${(expected * 100).toInt()}% of the control level +-${(tolerance * 100).toInt()}%, " +
                "got ${(actual * 100).toInt()}%",
            actual in (expected * (1 - tolerance))..(expected * (1 + tolerance)),
        )
    }

    @Test
    fun keyframed_volume_follows_the_clip_timeline_on_a_sped_clip() {
        val wav = synthesizeWav(440.0)
        val clipTicks = ticksPerSecond

        val control = decodeAudio(export(buildEdl(wav, animations = emptyList()), "control"))
        val measured = decodeAudio(
            export(buildEdl(wav, animations = listOf(volumeRamp(clipTicks))), "keyframed"),
        )

        // The control is the "projects that never keyed volume are unchanged"
        // promise at decoded-sample level: flat across the clip.
        val controlStart = windowRms(control, 0.15, 0.35)
        val controlEnd = windowRms(control, 0.65, 0.85)
        assertTrue("control should be audible: $controlStart", controlStart > 500.0)
        assertTrue(
            "control must stay flat ($controlStart vs $controlEnd)",
            kotlin.math.abs(controlStart - controlEnd) < 0.2 * controlStart,
        )

        // Both windows are named by their position in the CLIP, which on this
        // 1 s clip starting at 0 is also their position in the exported file.
        // A source-time envelope would be finished half-way through the clip;
        // a speed-scaled frame clock (the removed D0 retime) ran it at half
        // the authored rate, which is what D1 measured and reverted.
        val early = windowRms(measured, 0.15, 0.35) / controlStart
        val middle = windowRms(measured, 0.40, 0.60) / controlStart
        assertWithin("quarter of the clip [0.15s, 0.35s)", early, expectedGainRms(0.15, 0.35))
        assertWithin("clip midpoint [0.40s, 0.60s)", middle, expectedGainRms(0.40, 0.60))
        assertTrue("the ramp must fall across the clip ($early -> $middle)", middle < early)
    }

    /**
     * D1: at 1x the clip clock is the output clock, so a source trim must not
     * move the envelope. The clip takes the second second of a 3 s tone.
     */
    @Test
    fun keyframed_volume_keeps_the_clip_clock_under_a_source_trim() {
        val wav = synthesizeWav(440.0, toneSeconds = 3.0)
        assertEnvelopeMatches(
            name = "trimmed",
            edlFor = { animations ->
                buildEdl(
                    wav = wav,
                    animations = animations,
                    durationTicks = ticksPerSecond,
                    sourceStartTicks = ticksPerSecond,
                    sourceEndTicks = 2 * ticksPerSecond,
                    speed = EdlRational(1, 1),
                )
            },
            durationSeconds = 1.0,
        )
    }

    /**
     * D1: 0.5x stretches a 1 s source span over a 2 s clip. The envelope is
     * authored across those 2 s, so the export must fall over the whole clip,
     * not over the first second of it.
     */
    @Test
    fun keyframed_volume_keeps_the_clip_clock_at_half_speed() {
        val wav = synthesizeWav(440.0, toneSeconds = 3.0)
        val clipTicks = 2 * ticksPerSecond
        assertEnvelopeMatches(
            name = "halfspeed",
            edlFor = { animations ->
                buildEdl(
                    wav = wav,
                    animations = animations,
                    durationTicks = clipTicks,
                    sourceStartTicks = ticksPerSecond,
                    sourceEndTicks = 2 * ticksPerSecond,
                    speed = EdlRational(1, 2),
                )
            },
            durationSeconds = 2.0,
            windows = listOf(0.3 to 0.7, 0.8 to 1.2),
        )
    }

    /**
     * D1: a multi-point (linear 1x -> 3x) ramp consumes 2 s of source across a
     * 1 s clip, so its mean rate is 2x — but the envelope still runs on the
     * clip's 1 s, exactly as it does for a constant 2x clip.
     */
    @Test
    fun keyframed_volume_keeps_the_clip_clock_across_a_speed_ramp() {
        val wav = synthesizeWav(440.0, toneSeconds = 3.0)
        val ramp = EdlSpeedRamp(
            easing = "linear",
            points = listOf(
                EdlSpeedPoint(atTicks = 0L, rate = EdlRational(1, 1)),
                EdlSpeedPoint(atTicks = ticksPerSecond, rate = EdlRational(3, 1)),
            ),
        )
        assertEnvelopeMatches(
            name = "ramped",
            edlFor = { animations ->
                buildEdl(
                    wav = wav,
                    animations = animations,
                    durationTicks = ticksPerSecond,
                    sourceStartTicks = 0L,
                    sourceEndTicks = 2 * ticksPerSecond,
                    speed = EdlRational(2, 1),
                    speedRamp = ramp,
                )
            },
            durationSeconds = 1.0,
            tolerance = 0.30,
        )
    }

    /**
     * Measures the exported envelope against the authored ramp, integrated over
     * the same windows. The control is the SAME project without the channel, so
     * speed, trim and duration cancel out and only the envelope differs.
     */
    private fun assertEnvelopeMatches(
        name: String,
        edlFor: (List<EdlAnimationChannel>) -> Edl,
        durationSeconds: Double,
        windows: List<Pair<Double, Double>> = listOf(0.15 to 0.35, 0.40 to 0.60),
        tolerance: Double = 0.25,
    ) {
        val control = decodeAudio(export(edlFor(emptyList()), "$name-control"))
        val measured = decodeAudio(export(edlFor(listOf(volumeRamp((durationSeconds * ticksPerSecond).toLong()))), name))
        val first = windows.first()
        val firstControl = windowRms(control, first.first, first.second)
        assertTrue("control should be audible: $firstControl", firstControl > 500.0)
        for ((windowFrom, windowTo) in windows) {
            // Each window is measured against the UNSHAPED control over the same
            // window: the ratio is then the envelope alone, with the source
            // tone, its trim and its retiming cancelled out.
            val controlLevel = windowRms(control, windowFrom, windowTo)
            assertTrue("control should be audible in [$windowFrom, $windowTo): $controlLevel", controlLevel > 500.0)
            val ratio = windowRms(measured, windowFrom, windowTo) / controlLevel
            val expected = expectedGainRms(windowFrom, windowTo, durationSeconds)
            assertTrue(
                "$name [${windowFrom}s, ${windowTo}s) of a ${durationSeconds}s clip: " +
                    "expected ${(expected * 100).toInt()}% of the control +-" +
                    "${(tolerance * 100).toInt()}%, got ${(ratio * 100).toInt()}%",
                ratio in (expected * (1 - tolerance))..(expected * (1 + tolerance)),
            )
        }
    }

    /**
     * D0.2: a muted clip that still carries volume keys exports instead of
     * failing. There is no audio for the envelope to shape — the preview plays
     * silence too — so the export succeeds and, if it keeps an audio track at
     * all, that track is silent.
     */
    @Test
    fun a_muted_clip_carrying_volume_keys_exports_instead_of_failing() {
        val wav = synthesizeWav(440.0)
        val edl = buildEdl(
            wav = wav,
            animations = listOf(volumeRamp(ticksPerSecond)),
            muted = true,
        )
        val output = export(edl, "muted")

        // Silence may be represented either by an absent audio track or by a
        // silent one; both are the preview's behaviour.
        val decoded = runCatching { decodeAudio(output) }.getOrNull() ?: return
        val level = windowRms(decoded, 0.0, 5.0)
        assertTrue("a muted clip must export silence, got RMS $level", level < 1.0)
    }
}
