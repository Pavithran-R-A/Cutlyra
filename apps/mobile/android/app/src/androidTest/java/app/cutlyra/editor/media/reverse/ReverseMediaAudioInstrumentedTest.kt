package app.cutlyra.editor.media.reverse

import android.content.Context
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMuxer
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import app.cutlyra.editor.test.R
import org.junit.After
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.io.FileOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * Reversed AUDIO, proven from the decoded AAC track of the generated file.
 *
 * The source fixture is built here from two DISTINGUISHABLE tones (440 Hz then
 * 880 Hz) using the same production encoder (`ReversedAudio.encodeReversedAudio`)
 * fed a pre-reversed PCM pattern, so the source is a forward file whose halves
 * are unambiguous. Reversing it must swap them, which no constant tone or
 * duration check could prove.
 *
 * Covered: sample ordering, trim accuracy (a range that starts mid-tone), the
 * silent-reverse option, and the custody file itself being a normal playable
 * MP4 with both tracks.
 */
@RunWith(AndroidJUnit4::class)
class ReverseMediaAudioInstrumentedTest {
    private lateinit var context: Context
    private lateinit var testContext: Context
    private lateinit var workDir: File
    private lateinit var custody: File
    private lateinit var videoOnly: File

    private val lowHz = 440.0
    private val highHz = 880.0
    private val sampleRate = 44_100
    private val amplitude = 8_000.0

    @Before
    fun setUp() {
        context = ApplicationProvider.getApplicationContext()
        testContext = InstrumentationRegistry.getInstrumentation().context
        val stamp = System.nanoTime()
        workDir = File(context.cacheDir, "reverse_audio_$stamp").apply { mkdirs() }
        custody = File(context.noBackupFilesDir, "reverse-audio-test-$stamp").apply { mkdirs() }
        val sourceClip = File(workDir, "source.mp4")
        testContext.resources.openRawResource(R.raw.test_clip).use { input ->
            sourceClip.outputStream().use { output -> input.copyTo(output) }
        }
        videoOnly = createVideoOnlyFixture(sourceClip)
    }

    @After
    fun tearDown() {
        workDir.deleteRecursively()
        custody.deleteRecursively()
    }

    // --------------------------------------------------------------- fixtures

    private fun createVideoOnlyFixture(source: File): File {
        val destination = File(workDir, "video_only.mp4")
        val extractor = MediaExtractor()
        val muxer = MediaMuxer(destination.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
        var muxerStarted = false
        try {
            extractor.setDataSource(source.absolutePath)
            var sourceVideoTrack = -1
            for (index in 0 until extractor.trackCount) {
                val mime = extractor.getTrackFormat(index).getString(MediaFormat.KEY_MIME)
                if (mime?.startsWith("video/") == true) {
                    sourceVideoTrack = index
                    break
                }
            }
            assertTrue("source fixture must contain a video track", sourceVideoTrack >= 0)
            val format = extractor.getTrackFormat(sourceVideoTrack)
            val destinationTrack = muxer.addTrack(format)
            extractor.selectTrack(sourceVideoTrack)
            muxer.start()
            muxerStarted = true
            val buffer = ByteBuffer.allocate(1_048_576)
            val info = MediaCodec.BufferInfo()
            while (true) {
                buffer.clear()
                val size = extractor.readSampleData(buffer, 0)
                if (size < 0) break
                info.set(0, size, extractor.sampleTime, extractor.sampleFlags)
                muxer.writeSampleData(destinationTrack, buffer, info)
                extractor.advance()
            }
        } finally {
            if (muxerStarted) muxer.stop()
            muxer.release()
            extractor.release()
        }
        return destination
    }

    /** Mono 16-bit PCM: each entry is `hz` for `seconds`, written IN ORDER. */
    private fun writePcm(segments: List<Pair<Double, Double>>, name: String): ReversedAudio.PcmInfo {
        val file = File(workDir, name)
        var frames = 0L
        FileOutputStream(file).use { out ->
            val buffer = ByteBuffer.allocate(4096 * 2).order(ByteOrder.LITTLE_ENDIAN)
            for ((hz, seconds) in segments) {
                val samples = (seconds * sampleRate).toInt()
                for (i in 0 until samples) {
                    val t = i / sampleRate.toDouble()
                    buffer.putShort((amplitude * sin(2 * PI * hz * t)).toInt().toShort())
                    if (buffer.remaining() < 2) {
                        out.write(buffer.array(), 0, buffer.position())
                        buffer.clear()
                    }
                }
                frames += samples
            }
            if (buffer.position() > 0) out.write(buffer.array(), 0, buffer.position())
        }
        return ReversedAudio.PcmInfo(
            pcmFile = file,
            sampleRate = sampleRate,
            channelCount = 1,
            frameCount = frames,
        )
    }

    /**
     * A forward source MP4: 2 s of video + audio that is 440 Hz then 880 Hz.
     *
     * `encodeReversedAudio` writes its input backwards, so the PCM handed to it
     * is written pre-reversed — the resulting file is forward [440, 880].
     */
    private fun buildToneSource(): File {
        val preReversed = writePcm(listOf(highHz to 1.0, lowHz to 1.0), "source-pcm.pcm")
        val audioOnly = File(workDir, "source-audio.mp4")
        try {
            ReversedAudio.encodeReversedAudio(preReversed, audioOnly)
        } finally {
            preReversed.pcmFile.delete()
        }
        val source = File(workDir, "tone_source.mp4")
        // Sanity: the fixture itself must be forward [440, 880].
        ReversedAudio.muxVideoAndAudio(videoOnly, audioOnly, source)
        val forward = decodeAudio(source)
        val lowFirst = level(forward, lowHz, 0.1, 0.8)
        val highFirst = level(forward, highHz, 0.1, 0.8)
        assertTrue(
            "fixture must start with 440 Hz (low=$lowFirst high=$highFirst)",
            lowFirst > highFirst * 2,
        )
        return source
    }

    // -------------------------------------------------------------------- run

    private fun reverse(
        source: File,
        startMs: Long,
        endMs: Long,
        includeAudio: Boolean,
    ): ReverseMediaGenerator.GeneratedMedia =
        ReverseMediaGenerator.generate(
            sourceFile = source,
            startMs = startMs,
            endMs = endMs,
            fps = 30,
            custodyRoot = custody,
            includeAudio = includeAudio,
        )

    // --------------------------------------------------------------- decoding

    private data class DecodedAudio(val samples: DoubleArray, val sampleRate: Int)

    private fun hasAudioTrack(file: File): Boolean {
        val extractor = MediaExtractor()
        return try {
            extractor.setDataSource(file.absolutePath)
            (0 until extractor.trackCount).any { index ->
                extractor.getTrackFormat(index)
                    .getString(MediaFormat.KEY_MIME)
                    ?.startsWith("audio/") == true
            }
        } finally {
            extractor.release()
        }
    }

    private fun decodeAudio(file: File): DecodedAudio {
        val extractor = MediaExtractor()
        extractor.setDataSource(file.absolutePath)
        var audioTrack = -1
        var format: MediaFormat? = null
        for (index in 0 until extractor.trackCount) {
            val trackFormat = extractor.getTrackFormat(index)
            if (trackFormat.getString(MediaFormat.KEY_MIME)?.startsWith("audio/") == true) {
                audioTrack = index
                format = trackFormat
                break
            }
        }
        assertTrue("generated file has no audio track", audioTrack >= 0)
        val sourceFormat = format!!
        val mimeType = sourceFormat.getString(MediaFormat.KEY_MIME)!!
        var rate = if (sourceFormat.containsKey(MediaFormat.KEY_SAMPLE_RATE)) {
            sourceFormat.getInteger(MediaFormat.KEY_SAMPLE_RATE)
        } else {
            sampleRate
        }
        var channels = if (sourceFormat.containsKey(MediaFormat.KEY_CHANNEL_COUNT)) {
            sourceFormat.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
        } else {
            1
        }
        val codec = MediaCodec.createDecoderByType(mimeType)
        codec.configure(sourceFormat, null, null, 0)
        codec.start()
        extractor.selectTrack(audioTrack)

        val collected = ArrayList<Short>(64 * 1024)
        val info = MediaCodec.BufferInfo()
        val output = ByteBuffer.allocate(32_768 * 4).order(ByteOrder.LITTLE_ENDIAN)
        var sawEos = false
        val deadline = System.currentTimeMillis() + 30_000
        while (System.currentTimeMillis() < deadline) {
            if (!sawEos) {
                val inIndex = codec.dequeueInputBuffer(1_000)
                if (inIndex >= 0) {
                    val input = codec.getInputBuffer(inIndex)!!
                    val size = extractor.readSampleData(input, 0)
                    if (size < 0) {
                        codec.queueInputBuffer(inIndex, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                        sawEos = true
                    } else {
                        codec.queueInputBuffer(inIndex, 0, size, extractor.sampleTime, extractor.sampleFlags)
                        extractor.advance()
                    }
                }
            }
            val outIndex = codec.dequeueOutputBuffer(info, 1_000)
            when (outIndex) {
                MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> {
                    val outFormat = codec.outputFormat
                    if (outFormat.containsKey(MediaFormat.KEY_SAMPLE_RATE)) {
                        rate = outFormat.getInteger(MediaFormat.KEY_SAMPLE_RATE)
                    }
                    if (outFormat.containsKey(MediaFormat.KEY_CHANNEL_COUNT)) {
                        channels = outFormat.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
                    }
                }
                MediaCodec.INFO_TRY_AGAIN_LATER -> if (sawEos) break
                else -> {
                    if ((info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) sawEos = true
                    output.clear()
                    output.put(codec.getOutputBuffer(outIndex)!!)
                    output.flip()
                    while (output.remaining() >= 2) collected.add(output.short)
                    codec.releaseOutputBuffer(outIndex, false)
                }
            }
        }
        codec.stop()
        codec.release()
        extractor.release()
        val channelCount = channels.coerceAtLeast(1)
        val mono = ArrayList<Double>(collected.size / channelCount + 1)
        var index = 0
        while (index + channelCount <= collected.size) {
            mono.add(collected[index].toDouble())
            index += channelCount
        }
        return DecodedAudio(mono.toDoubleArray(), rate)
    }

    private fun toneAmplitude(samples: DoubleArray, rate: Int, hz: Double): Double {
        if (samples.isEmpty()) return 0.0
        val omega = 2.0 * PI * hz / rate
        val coefficient = 2.0 * cos(omega)
        var s1 = 0.0
        var s2 = 0.0
        for (sample in samples) {
            val s0 = sample + coefficient * s1 - s2
            s2 = s1
            s1 = s0
        }
        val real = s1 - s2 * cos(omega)
        val imaginary = s2 * sin(omega)
        return 2.0 * sqrt(real * real + imaginary * imaginary) / samples.size
    }

    private fun level(audio: DecodedAudio, hz: Double, fromSec: Double, toSec: Double): Double {
        val from = max(0, (fromSec * audio.sampleRate).toInt())
        val to = minOf(audio.samples.size, (toSec * audio.sampleRate).toInt())
        if (to <= from) return 0.0
        return toneAmplitude(audio.samples.copyOfRange(from, to), audio.sampleRate, hz)
    }

    private fun rms(audio: DecodedAudio, fromSec: Double, toSec: Double): Double {
        val from = max(0, (fromSec * audio.sampleRate).toInt())
        val to = minOf(audio.samples.size, (toSec * audio.sampleRate).toInt())
        if (to <= from) return 0.0
        var sum = 0.0
        for (i in from until to) sum += audio.samples[i] * audio.samples[i]
        return sqrt(sum / (to - from))
    }

    private fun format(value: Double): String = "%.0f".format(value)

    // ----------------------------------------------------------------- tests

    @Test
    fun reversed_audio_is_the_source_audio_in_reverse_order() {
        val source = buildToneSource()
        val generated = reverse(source, 0, 2_000, includeAudio = true)

        assertTrue("the generated file must report audio", generated.hasAudio)
        assertTrue("the generated file must really carry an audio track", hasAudioTrack(generated.file))
        val decoded = decodeAudio(generated.file)
        val firstLow = level(decoded, lowHz, 0.1, 0.8)
        val firstHigh = level(decoded, highHz, 0.1, 0.8)
        val lastLow = level(decoded, lowHz, 1.2, 1.8)
        val lastHigh = level(decoded, highHz, 1.2, 1.8)
        println(
            "REVERSE AUDIO first half low=${format(firstLow)} high=${format(firstHigh)}; " +
                "second half low=${format(lastLow)} high=${format(lastHigh)}",
        )
        assertTrue(
            "the reversed file must start with the source's SECOND half (880 Hz), got low=${format(firstLow)} high=${format(firstHigh)}",
            firstHigh > 4_000.0 && firstHigh > firstLow * 3,
        )
        assertTrue(
            "the reversed file must end with the source's FIRST half (440 Hz), got low=${format(lastLow)} high=${format(lastHigh)}",
            lastLow > 4_000.0 && lastLow > lastHigh * 3,
        )
        val duration = decoded.samples.size / decoded.sampleRate.toDouble()
        println("REVERSE AUDIO duration=${"%.3f".format(duration)}s")
        assertTrue("reversed audio must cover the range ($duration s)", abs(duration - 2.0) < 0.15)
    }

    @Test
    fun a_trimmed_range_reverses_exactly_that_range() {
        val source = buildToneSource()
        // 0.5..1.5 s spans the 440/880 boundary: reversed, the 880 half comes
        // first for ~0.5 s, then the 440 half.
        val generated = reverse(source, 500, 1_500, includeAudio = true)
        val decoded = decodeAudio(generated.file)
        val headHigh = level(decoded, highHz, 0.05, 0.40)
        val headLow = level(decoded, lowHz, 0.05, 0.40)
        val tailLow = level(decoded, lowHz, 0.60, 0.95)
        val tailHigh = level(decoded, highHz, 0.60, 0.95)
        println(
            "REVERSE AUDIO trimmed head low=${format(headLow)} high=${format(headHigh)}; " +
                "tail low=${format(tailLow)} high=${format(tailHigh)}",
        )
        assertTrue(
            "a trimmed reverse must begin with the range's LAST audio (880 Hz), got ${format(headHigh)} vs ${format(headLow)}",
            headHigh > 4_000.0 && headHigh > headLow * 3,
        )
        val headRms = rms(decoded, 0.05, 0.40)
        val tailRms = rms(decoded, 0.60, 0.95)
        println(
            "REVERSE AUDIO trimmed rms head=${format(headRms)} tail=${format(tailRms)}",
        )
        assertTrue(
            "a trimmed reverse must end with the range's FIRST audio (440 Hz) dominating 880 Hz, got low=${format(tailLow)} vs high=${format(tailHigh)}",
            tailLow > 1_000.0 && tailLow > tailHigh * 10,
        )
        assertTrue(
            "a trimmed reverse must keep the same tone energy in both halves (head=${format(headRms)} tail=${format(tailRms)})",
            headRms > 1_000.0 && tailRms > 1_000.0 && tailRms > headRms * 0.3 && tailRms < headRms * 3.0,
        )
        val duration = decoded.samples.size / decoded.sampleRate.toDouble()
        println("REVERSE AUDIO trimmed duration=${"%.3f".format(duration)}s")
        assertTrue("trimmed reversed audio must be ~1.0 s, was $duration s", abs(duration - 1.0) < 0.12)
    }

    @Test
    fun silent_reverse_remains_a_choice_and_still_writes_a_valid_file() {
        val source = buildToneSource()
        val generated = reverse(source, 0, 2_000, includeAudio = false)
        assertTrue("a silent reverse must report hasAudio=false", !generated.hasAudio)
        assertTrue("a silent reverse must have no audio track", !hasAudioTrack(generated.file))
        assertTrue("the silent reverse must still be a real file", generated.file.length() > 0L)
        // The video track survives the two-pass path.
        val extractor = MediaExtractor()
        try {
            extractor.setDataSource(generated.file.absolutePath)
            assertTrue(
                "the silent reverse must still carry its video track",
                (0 until extractor.trackCount).any { index ->
                    extractor.getTrackFormat(index)
                        .getString(MediaFormat.KEY_MIME)
                        ?.startsWith("video/") == true
                },
            )
        } finally {
            extractor.release()
        }
    }
}
