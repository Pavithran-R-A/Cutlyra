package app.cutlyra.editor.export

import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.Base64
import java.util.concurrent.CancellationException
import kotlin.math.abs
import kotlin.math.log10
import kotlin.math.max
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/**
 * The native denoiser must agree with the shared TypeScript model, because the
 * preview and the export are only honest if they produce the same audio.
 *
 * The fixtures under `src/test/resources` are generated ONCE by `denoisePcm`
 * (`packages/editor-core/scripts/generate-noise-reduction-parity-fixture.ts`):
 *
 *  - `noise-reduction-*`: 2048 deterministic samples, strength 12 dB, frame
 *    1024 — a clip shorter than the padding span, the case that used to slip
 *    through untouched before padding frames were dropped from the percentile.
 *  - `noise-reduction-strided-*`: 65536 samples with `maxProfileFrames = 32`,
 *    which forces the bounded-memory profile subsampling (stride > 1). This is
 *    what keeps the two implementations' approximation identical, not just
 *    their all-frames path.
 *
 * Comparisons are sample by sample, so a change to the Kotlin arithmetic
 * without the model (or the reverse) fails here rather than shipping two
 * different renderers.
 */
class NoiseReductionTest {

    private val fixture = readMeta("noise-reduction-meta.txt")
    private val stridedFixture = readMeta("noise-reduction-strided-meta.txt")

    private fun readMeta(name: String): Map<String, String> =
        resource(name)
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

    /** Same deterministic generator as the TypeScript tests (no Random). */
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

    private fun reductionDb(input: FloatArray, output: FloatArray): Double =
        20 * log10(rms(input) / max(1e-12, rms(output)))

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
        assertEquals(fixture["profileFrames"]!!.toInt(), result.profileFrames)
        val worst = NoiseReduction.maxAbsDiff(expected, result.samples[0])
        // Float32 output plus Math.hypot vs kotlin.math.hypot: agreement well
        // inside the 1/32768 int16 step means the two renderers are the same.
        assertTrue("max sample diff vs TS model was $worst", worst < 1e-6)
    }

    @Test
    fun `matches the shared model on the bounded-profile strided path`() {
        val input = decodeBase64("noise-reduction-strided-input.b64")
        val expected = decodeBase64("noise-reduction-strided-output.b64")
        val cap = stridedFixture["maxProfileFrames"]!!.toInt()
        val result = NoiseReduction.denoise(
            samples = arrayOf(input),
            params = NoiseReductionParams(enabled = true, strengthDb = 12.0),
            maxProfileFrames = cap,
        )

        assertEquals(stridedFixture["frames"]!!.toInt(), result.frames)
        assertEquals(stridedFixture["profileFrames"]!!.toInt(), result.profileFrames)
        assertEquals(stridedFixture["profileStride"]!!.toInt(), result.profileStride)
        assertTrue("expected subsampled profile", result.profileStride > 1)
        val worst = NoiseReduction.maxAbsDiff(expected, result.samples[0])
        assertTrue("max sample diff vs strided TS model was $worst", worst < 1e-6)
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
        assertEquals(0, bypassed.profileFrames)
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
            val attenuation = reductionDb(input, result.samples[0])
            assertTrue("only $attenuation dB at $length samples", attenuation > 3)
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

    @Test
    fun `working set is a small constant regardless of clip length`() {
        // The old implementation kept every frame's spectrum: ~230 MB per
        // stereo minute, ~6.9 GB for thirty. This must stay in the low MB.
        val bytes = NoiseReduction.workingBytes()
        assertTrue("working set too large: $bytes", bytes < 4L * 1024 * 1024)
        assertEquals(bytes, NoiseReduction.workingBytes())
    }

    @Test
    fun `long clips cap the profile instead of growing memory`() {
        // ~9 s at 44.1 kHz: far more analysis frames than the default cap.
        val input = whiteNoise(length = 400_000)
        val result = NoiseReduction.denoise(
            samples = arrayOf(input),
            params = NoiseReductionParams(enabled = true, strengthDb = 12.0),
        )
        assertTrue("expected frame count, got ${result.frames}", result.frames > NoiseReduction.MAX_PROFILE_FRAMES)
        assertTrue(
            "profile not bounded: ${result.profileFrames}",
            result.profileFrames <= NoiseReduction.MAX_PROFILE_FRAMES,
        )
        assertEquals(input.size, result.samples[0].size)
        assertTrue("no attenuation on long clip", reductionDb(input, result.samples[0]) > 6)
    }

    @Test
    fun `reports bounded monotonic progress and finishes at one`() {
        val input = whiteNoise(length = 200_000)
        val fractions = ArrayList<Double>()
        NoiseReduction.denoise(
            samples = arrayOf(input),
            params = NoiseReductionParams(enabled = true, strengthDb = 12.0),
            onProgress = { fractions.add(it) },
        )
        assertTrue("expected several progress steps, got ${fractions.size}", fractions.size > 2)
        assertTrue("too many progress steps: ${fractions.size}", fractions.size < 1000)
        assertEquals(1.0, fractions.last(), 1e-9)
        for (i in 1 until fractions.size) {
            assertTrue("progress went backwards: $fractions", fractions[i] >= fractions[i - 1])
        }
    }

    @Test
    fun `cancellation aborts without touching the input`() {
        val input = whiteNoise(length = 200_000)
        var calls = 0
        try {
            NoiseReduction.denoise(
                samples = arrayOf(input),
                params = NoiseReductionParams(enabled = true, strengthDb = 12.0),
                cancellation = object : DenoiseCancellation {
                    override fun isCancelled(): Boolean = ++calls > 1
                },
            )
            fail("expected CancellationException")
        } catch (expected: CancellationException) {
            // expected: the caller retries or reports a failure, never exports.
        }
        // The caller's array is never modified, so a retry is safe.
        assertTrue("input was mutated", rms(input) > 0.05)
    }

    @Test
    fun `reports monotonic progress across stereo channels once at one`() {
        // Regression: each channel restarted its own 0..1 report, so the bar
        // fell back to 0 % at channel two and reached 100 % twice.
        val left = whiteNoise(length = 120_000, seed = 3)
        val right = whiteNoise(length = 120_000, seed = 4)
        val fractions = ArrayList<Double>()
        NoiseReduction.denoise(
            samples = arrayOf(left, right),
            params = NoiseReductionParams(enabled = true, strengthDb = 12.0),
            onProgress = { fractions.add(it) },
        )
        assertTrue("expected several progress steps, got ${fractions.size}", fractions.size > 10)
        for (i in 1 until fractions.size) {
            assertTrue("progress went backwards: $fractions", fractions[i] >= fractions[i - 1])
        }
        assertEquals("1.0 must be reported exactly once", 1, fractions.count { it == 1.0 })
        assertEquals(1.0, fractions.last(), 1e-9)
        assertTrue("1.0 was reported before the job finished", fractions[fractions.size - 2] < 1.0)
        assertTrue(
            "the second channel never advanced past the first",
            fractions.any { it >= 0.5 && it < 0.6 },
        )
    }

    @Test
    fun `rejects a non-finite percentile`() {
        try {
            NoiseReduction.denoise(
                samples = arrayOf(whiteNoise(length = 4096)),
                params = NoiseReductionParams(enabled = true, strengthDb = 12.0),
                noisePercentile = Double.NaN,
            )
            fail("expected IllegalArgumentException")
        } catch (expected: IllegalArgumentException) {
            // expected: NaN would have poisoned every output sample.
        }
    }

    @Test
    fun `bounds the profile store for the largest frame`() {
        val worst = NoiseReduction.workingBytes(frameSize = 16_384, maxProfileFrames = 8192)
        val budget = NoiseReduction.PROFILE_SAMPLE_BUDGET * 8L + 2L * 1024 * 1024
        assertTrue("worst-case working set $worst exceeds budget", worst < budget)
        assertTrue(NoiseReduction.workingBytes() < worst)
    }

    private companion object {
        const val SAMPLE_RATE = 44100
    }
}
