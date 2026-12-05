package app.cutlyra.editor.export

import androidx.media3.common.C
import androidx.media3.common.audio.AudioProcessor
import app.cutlyra.editor.edl.EdlEq
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.sin
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * `ClipGainAudioProcessor` re-creates its look-ahead limiter on flush. Without
 * that, a boosted clip loses clipping protection for every item after the
 * first flush: media3 restarts the processor stream and the old implementation
 * dropped the limiter, leaving only `Int16AudioProcessor`'s hard clamp (a
 * squared-off waveform at full scale).
 *
 * This is a JVM test, so it runs in `testDebugUnitTest` on every Android CI
 * build instead of waiting for the API-35 emulator.
 */
class ClipGainAudioProcessorTest {
    private val sampleRate = 44100
    private val format = AudioProcessor.AudioFormat(sampleRate, 1, C.ENCODING_PCM_16BIT)

    private fun loudTone(samples: Int, amplitude: Double = 0.9): ShortArray =
        ShortArray(samples) { index ->
            val t = index.toDouble() / sampleRate
            (amplitude * Short.MAX_VALUE * sin(2 * PI * 440.0 * t)).toInt().toShort()
        }

    private fun render(processor: ClipGainAudioProcessor, samples: ShortArray): ShortArray {
        val input = ByteBuffer.allocateDirect(samples.size * 2).order(ByteOrder.nativeOrder())
        input.asShortBuffer().put(samples)
        input.position(0)
        input.limit(samples.size * 2)
        processor.queueInput(input)
        val output = processor.output
        val rendered = ShortArray(output.remaining() / 2)
        output.order(ByteOrder.nativeOrder()).asShortBuffer().get(rendered)
        return rendered
    }

    private fun peak(samples: ShortArray): Int =
        samples.maxOfOrNull { abs(it.toInt()) } ?: 0

    @Test
    fun `limiter remains active after a flush`() {
        val processor = ClipGainAudioProcessor(volumeDb = 12.0, eq = EdlEq(bass = 12.0))
        processor.configure(format)
        processor.flush()

        val first = render(processor, loudTone(sampleRate))
        processor.flush()
        val second = render(processor, loudTone(sampleRate))

        // -1 dBFS ceiling, with a little room for int16 rounding.
        val ceiling = (LookaheadLimiter.CEILING * Short.MAX_VALUE).toInt() + 2
        assertTrue("first block peaked at ${peak(first)} (ceiling $ceiling)", peak(first) <= ceiling)
        assertTrue(
            "post-flush block peaked at ${peak(second)} (ceiling $ceiling) — the limiter was dropped",
            peak(second) <= ceiling,
        )
    }
}
