package app.cutlyra.editor.export.audio

import app.cutlyra.editor.export.DenoiseCancellation
import app.cutlyra.editor.export.NoiseReduction
import app.cutlyra.editor.export.NoiseReductionParams
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.CancellationException
import kotlin.math.sin

/**
 * The export path's denoiser must be the SAME arithmetic as the in-memory one,
 * only windowed. These tests compare published int16 samples bit for bit
 * against `NoiseReduction.denoise`, which is itself fixture-pinned to the
 * TypeScript model, so a drift in either implementation fails here.
 */
class StreamingDenoiseTest {
    @get:Rule
    val folder = TemporaryFolder()

    private val sampleRate = 44_100

    private fun fixture(frames: Int, channels: Int): Array<FloatArray> =
        Array(channels) { channel ->
            FloatArray(frames) { i ->
                val tone = sin(2 * PI * 300 * i / sampleRate) * 0.4
                // Deterministic pseudo-noise so the profile has something to
                // subtract, different per channel.
                var state = (i * 2654435761L + channel * 40503L) and 0xffffL
                state = (state * 1103515245L + 12345L) and 0x7fffffffL
                val noise = ((state % 2001) - 1000) / 1000.0 * 0.08
                (tone + noise).toFloat()
            }
        }

    /**
     * The export path decodes to int16, so the file and the in-memory reference
     * must be derived from ONE short array. Quantising the floats twice (once
     * for the file, once for the reference) shifts samples by an LSB and makes
     * the comparison meaningless.
     */
    private fun quantizedShorts(channels: Array<FloatArray>): Array<ShortArray> =
        Array(channels.size) { channel ->
            ShortArray(channels[channel].size) { i ->
                PcmInt16Reader.toShort(channels[channel][i])
            }
        }

    private fun floatsOf(shorts: Array<ShortArray>): Array<FloatArray> =
        Array(shorts.size) { channel ->
            FloatArray(shorts[channel].size) { i -> shorts[channel][i] / 32768f }
        }

    private fun writePcm(file: File, shorts: Array<ShortArray>) {
        val frames = shorts[0].size
        val buffer = ByteBuffer.allocate(frames * shorts.size * WavPcm.BYTES_PER_SAMPLE)
            .order(ByteOrder.LITTLE_ENDIAN)
        for (frame in 0 until frames) {
            for (channel in shorts.indices) {
                buffer.putShort(shorts[channel][frame])
            }
        }
        file.writeBytes(buffer.array())
    }

    private fun readWavShorts(file: File): Array<ShortArray> {
        val header = requireNotNull(WavPcm.readHeader(file)) { "${file.name} is not a valid wav" }
        val bytes = file.readBytes()
        val payload = bytes.copyOfRange(WavPcm.HEADER_BYTES, bytes.size)
        val buffer = ByteBuffer.wrap(payload).order(ByteOrder.LITTLE_ENDIAN)
        return Array(header.channelCount) { channel ->
            ShortArray(header.frameCount.toInt()) { frame ->
                buffer.getShort((frame * header.channelCount + channel) * WavPcm.BYTES_PER_SAMPLE)
            }
        }
    }

    private fun expectedShorts(samples: FloatArray): ShortArray =
        ShortArray(samples.size) { PcmInt16Reader.toShort(samples[it]) }

    @Test
    fun `mono output matches the in-memory denoiser sample for sample`() {
        val frames = 4096
        val channels = floatsOf(quantizedShorts(fixture(frames, 1)))
        val pcm = folder.newFile("mono.pcm")
        writePcm(pcm, quantizedShorts(fixture(frames, 1)))
        val out = folder.newFile("mono.wav")
        val params = NoiseReductionParams(enabled = true, strengthDb = 12.0)

        val reader = PcmInt16Reader(pcm, sampleRate, 1, frames.toLong())
        val result = reader.use {
            StreamingDenoise.denoiseToWav(it, params, out)
        }

        val expected = expectedShorts(
            NoiseReduction.denoise(channels, params).samples[0],
        )
        val actual = readWavShorts(out)[0]
        assertEquals(frames.toLong(), result.frameCount)
        assertEquals(frames, actual.size)
        var worst = 0
        var worstAt = -1
        for (i in expected.indices) {
            val diff = kotlin.math.abs(expected[i].toInt() - actual[i].toInt())
            if (diff > worst) {
                worst = diff
                worstAt = i
            }
        }
        assertEquals(
            if (worstAt >= 0) {
                "drifted at $worstAt: expected ${expected[worstAt]} actual ${actual[worstAt]}"
            } else {
                "matched"
            },
            0,
            worst,
        )
    }

    @Test
    fun `stereo keeps its channels and length`() {
        val frames = 8192
        val channels = floatsOf(quantizedShorts(fixture(frames, 2)))
        val pcm = folder.newFile("stereo.pcm")
        writePcm(pcm, quantizedShorts(fixture(frames, 2)))
        val out = folder.newFile("stereo.wav")
        val params = NoiseReductionParams(enabled = true, strengthDb = 18.0)

        val result = PcmInt16Reader(pcm, sampleRate, 2, frames.toLong()).use {
            StreamingDenoise.denoiseToWav(it, params, out, frameSize = 512)
        }

        val denoised = NoiseReduction.denoise(channels, params, frameSize = 512).samples
        val actual = readWavShorts(out)
        assertEquals(2, actual.size)
        assertEquals(frames.toLong(), result.frameCount)
        for (channel in 0 until 2) {
            val expected = expectedShorts(denoised[channel])
            for (i in 0 until frames) {
                assertEquals(
                    "channel $channel frame $i",
                    expected[i].toInt(),
                    actual[channel][i].toInt(),
                )
            }
        }
        // Channels must not have been swapped: they carry different noise.
        assertFalse(actual[0].contentEquals(actual[1]))
    }

    @Test
    fun `stereo channels stay separated`() {
        val frames = 2048
        val left = FloatArray(frames) { 0.3f }
        val right = FloatArray(frames) { -0.3f }
        val pcm = folder.newFile("split.pcm")
        writePcm(pcm, quantizedShorts(arrayOf(left, right)))
        val out = folder.newFile("split.wav")

        PcmInt16Reader(pcm, sampleRate, 2, frames.toLong()).use {
            StreamingDenoise.denoiseToWav(
                it,
                NoiseReductionParams(enabled = true, strengthDb = 12.0),
                out,
            )
        }

        val actual = readWavShorts(out)
        // Symmetric input, so the two channels must stay symmetric and of
        // opposite sign — a channel-conversion bug breaks this immediately.
        for (frame in 0 until frames) {
            assertEquals(-actual[1][frame].toInt(), actual[0][frame].toInt())
            assertTrue(actual[0][frame] > 0)
        }
    }

    @Test
    fun `bypass copies the source exactly`() {
        val frames = 1024
        val pcm = folder.newFile("bypass.pcm")
        writePcm(pcm, quantizedShorts(fixture(frames, 1)))
        val out = folder.newFile("bypass.wav")

        PcmInt16Reader(pcm, sampleRate, 1, frames.toLong()).use {
            StreamingDenoise.denoiseToWav(
                it,
                NoiseReductionParams(enabled = false, strengthDb = 12.0),
                out,
            )
        }

        val actual = readWavShorts(out)[0]
        val pcmBytes = ByteBuffer.wrap(pcm.readBytes()).order(ByteOrder.LITTLE_ENDIAN)
        val source = ShortArray(frames) { i ->
            pcmBytes.getShort(i * WavPcm.BYTES_PER_SAMPLE)
        }
        assertTrue(actual.contentEquals(source))
    }

    @Test
    fun `reads stay inside one analysis window`() {
        val frames = 120_000
        val pcm = folder.newFile("bounded.pcm")
        writePcm(pcm, quantizedShorts(fixture(frames, 1)))
        val out = folder.newFile("bounded.wav")

        val reader = PcmInt16Reader(pcm, sampleRate, 1, frames.toLong())
        reader.use {
            StreamingDenoise.denoiseToWav(
                it,
                NoiseReductionParams(enabled = true, strengthDb = 12.0),
                out,
            )
        }
        assertEquals(1024, reader.maxWindowFrames)
        // Two passes over ~235 hops; nothing scales with the clip inside a read.
        assertTrue(reader.windowReads < 2_000)
        assertEquals(frames.toLong(), readWavShorts(out)[0].size.toLong())
    }

    @Test
    fun `cancellation publishes nothing`() {
        val frames = 40_000
        val pcm = folder.newFile("cancel.pcm")
        writePcm(pcm, quantizedShorts(fixture(frames, 1)))
        val out = File(folder.root, "cancel.wav")
        var windows = 0

        val failure = runCatching {
            PcmInt16Reader(pcm, sampleRate, 1, frames.toLong()).use { reader ->
                StreamingDenoise.denoiseToWav(
                    source = reader,
                    params = NoiseReductionParams(enabled = true, strengthDb = 12.0),
                    output = out,
                    cancellation = object : DenoiseCancellation {
                        override fun isCancelled(): Boolean = ++windows > 12
                    },
                )
            }
        }.exceptionOrNull()

        assertTrue(failure is CancellationException)
        assertFalse("a cancelled render must not leave a published file", out.exists())
        assertNull(WavPcm.readHeader(out))
    }

    @Test
    fun `a truncated wav is rejected by the header check`() {
        val pcm = folder.newFile("trunc-src.pcm")
        writePcm(pcm, quantizedShorts(fixture(2048, 1)))
        val out = folder.newFile("trunc.wav")
        PcmInt16Reader(pcm, sampleRate, 1, 2048L).use {
            StreamingDenoise.denoiseToWav(
                it,
                NoiseReductionParams(enabled = true, strengthDb = 12.0),
                out,
            )
        }
        assertNotNull(WavPcm.readHeader(out))
        val bytes = out.readBytes()
        out.writeBytes(bytes.copyOfRange(0, bytes.size - 40))
        assertNull(WavPcm.readHeader(out))
    }

    @Test
    fun `exact frame count follows the trimmed span, not the decode rounding`() {
        assertEquals(
            44_100L,
            app.cutlyra.editor.export.audio.ProcessedAudioExport.exactFrameCount(
                sourceTicks = 120_000L,
                ticksPerSecond = 120_000L,
                sampleRate = 44_100,
            ),
        )
        assertEquals(
            22_050L,
            app.cutlyra.editor.export.audio.ProcessedAudioExport.exactFrameCount(
                sourceTicks = 60_000L,
                ticksPerSecond = 120_000L,
                sampleRate = 44_100,
            ),
        )
    }

    private companion object {
        const val PI = kotlin.math.PI
    }
}
