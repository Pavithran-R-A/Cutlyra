package app.cutlyra.editor.export

import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.Base64
import kotlin.math.abs
import kotlin.math.log10
import kotlin.math.max
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The native denoiser must agree with the shared TypeScript model, because the
 * preview and the export are only honest if they produce the same audio.
 *
 * `noise-reduction-input.b64` / `noise-reduction-output.b64` are a fixture
 * generated ONCE by `denoisePcm` (strength 12 dB, frame 1024) over 2048
 * deterministic samples — a clip shorter than the padding span, which is the
 * case that used to slip through untouched. The comparison is sample by sample,
 * so a change to the Kotlin arithmetic without the model (or the reverse) fails
 * here rather than shipping two different renderers.
 */
class NoiseReductionTest {

    private val fixture = readMeta()

    private fun readMeta(): Map<String, String> =
        resource("noise-reduction-meta.txt")
            .lineSequence()
            .filter { it.contains('=') }
            .associate { line ->
                val (key, value) = line.split('=', limit = 2)
                key.trim() to value.trim()
            }

    private fun resource(name: String): String =
        javaClass.classLoader!!.getResourceAsStream(name)
            ?.bufferedReader()
            ?.use { it.readText() }
            ?: error("missing test resource $name")

    private fun decodeBase64(name: String): FloatArray {
        val bytes = Base64.getDecoder().decode(resource(name).trim())
        val buffer = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)
        return FloatArray(bytes.size / 4) { buffer.float }
    }

    /** Same deterministic generator as the TypeScript tests (no Math.random). */
    private fun whiteNoise(length: Int, amplitude: Double = 0.1, seed: Int = 0x12345678): FloatArray {
        val samples = FloatArray(length)
        var state = seed.toLong() and 0xffff_ffffL
        for (i in 0 until length) {
            state = (1664525L * state + 1013904223L) and 0xffff_ffffL
            samples[i] = (((state.toDouble() / 0xffff_ffffL.toDouble()) * 2 - 1) * amplitude).toFloat()
        }
        return samples
    }

    private fun sine(length: Int, frequency: Double, amplitude: Double = 0.1): FloatArray =
        FloatArray(length) { i ->
            (amplitude * kotlin.math.sin(2 * kotlin.math.PI * frequency * i / SAMPLE_RATE)).toFloat()
        }

    private fun rms(samples: FloatArray): Double {
        var sum = 0.0
        for (sample in samples) sum += sample.toDouble() * sample
        return kotlin.math.sqrt(sum / max(1, samples.size))
    }

    private fun toneAmplitude(samples: FloatArray, frequency: Double): Double {
        var real = 0.0
        var imaginary = 0.0
        for (i in samples.indices) {
            val angle = 2 * kotlin.math.PI * frequency * i / SAMPLE_RATE
            real += samples[i] * kotlin.math.cos(angle)
            imaginary += samples[i] * kotlin.math.sin(angle)
        }
        return 2 * kotlin.math.sqrt(real * real + imaginary * imaginary) / samples.size
    }

    @Test
    fun `matches the shared TypeScript model sample by sample`() {
        val input = decodeBase64("noise-reduction-input.b64")
        val expected = decodeBase64("noise-reduction-output.b64")
        assertEquals(fixture["length"]!!.toInt(), input.size)

        val result = NoiseReduction.denoise(
            samples = arrayOf(input),
            params = NoiseReductionParams(enabled = true, strengthDb = 12.0),
        )

        assertEquals(fixture["frames"]!!.toInt(), result.frames)
        val worst = NoiseReduction.maxAbsDiff(expected, result.samples[0])
        // Float32 output plus Math.hypot vs kotlin.math.hypot: agreement well
        // inside the 1/32768 int16 step means the two renderers are the same.
        assertTrue("max sample diff vs TS model was $worst", worst < 1e-6)
    }

    @Test
    fun `attenuates noise by the measured amount`() {
        val input = decodeBase64("noise-reduction-input.b64")
        val expectedDb = fixture["reductionDb"]!!.toDouble()
        val result = NoiseReduction.denoise(
            samples = arrayOf(input),
            params = NoiseReductionParams(enabled = true, strengthDb = 12.0),
        )
        val measured = NoiseReduction.reductionDb(input, result.samples[0])
        assertEquals(expectedDb, measured, 0.01)
        assertTrue("expected real attenuation, got $measured dB", measured > 6)
    }

    @Test
    fun `bypass and zero strength return exact copies`() {
        val input = whiteNoise(length = 4096)
        val bypassed = NoiseReduction.denoise(
            samples = arrayOf(input),
            params = NoiseReductionParams(enabled = false, strengthDb = 12.0),
        )
        assertEquals(0, bypassed.frames)
        assertNotSame(input, bypassed.samples[0])
        assertTrue(input.contentEquals(bypassed.samples[0]))

        val zero = NoiseReduction.denoise(
            samples = arrayOf(input),
            params = NoiseReductionParams(enabled = true, strengthDb = 0.0),
        )
        assertTrue(input.contentEquals(zero.samples[0]))
    }

    @Test
    fun `denoises clips shorter than the padding span`() {
        // Regression: padding frames used to enter the noise percentile, so a
        // short clip got an all-zero profile and came back untouched.
        for (length in intArrayOf(1024, 2048, 4096)) {
            val input = whiteNoise(length = length)
            val result = NoiseReduction.denoise(
                samples = arrayOf(input),
                params = NoiseReductionParams(enabled = true, strengthDb = 12.0),
            )
            assertTrue("no frames analysed for $length", result.frames > 0)
            val reductionDb = 20 * log10(rms(input) / max(1e-12, rms(result.samples[0])))
            assertTrue("only $reductionDb dB at $length samples", reductionDb > 3)
        }
    }

    @Test
    fun `preserves a tone while removing the noise bed`() {
        val tone = sine(SAMPLE_RATE, 1000.0)
        val noise = whiteNoise(SAMPLE_RATE, 0.05)
        val input = FloatArray(SAMPLE_RATE) { i ->
            noise[i] + if (i >= SAMPLE_RATE / 2) tone[i] else 0f
        }
        val result = NoiseReduction.denoise(
            samples = arrayOf(input),
            params = NoiseReductionParams(enabled = true, strengthDb = 12.0),
        )
        val before = toneAmplitude(input.copyOfRange(SAMPLE_RATE / 2, input.size), 1000.0)
        val after = toneAmplitude(result.samples[0].copyOfRange(SAMPLE_RATE / 2, input.size), 1000.0)
        val retainedDb = 20 * log10(after / max(1e-12, before))
        assertTrue("tone moved by $retainedDb dB", abs(retainedDb) < 2)
    }

    @Test
    fun `keeps stereo channels independent`() {
        val left = whiteNoise(SAMPLE_RATE, 0.1, seed = 1)
        val right = FloatArray(SAMPLE_RATE)
        val result = NoiseReduction.denoise(
            samples = arrayOf(left, right),
            params = NoiseReductionParams(enabled = true, strengthDb = 12.0),
        )
        assertEquals(2, result.samples.size)
        assertEquals(0.0, rms(result.samples[1]), 1e-9)
        assertTrue(rms(result.samples[0]) < rms(left))
    }

    @Test
    fun `rejects mismatched channel lengths`() {
        try {
            NoiseReduction.denoise(
                samples = arrayOf(FloatArray(10), FloatArray(9)),
                params = NoiseReductionParams(enabled = true, strengthDb = 12.0),
            )
            throw AssertionError("expected IllegalArgumentException")
        } catch (expected: IllegalArgumentException) {
            // expected
        }
    }

    private companion object {
        const val SAMPLE_RATE = 44100
    }
}
