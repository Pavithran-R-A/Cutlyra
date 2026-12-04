package app.cutlyra.editor.export

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * TS/Kotlin coefficient parity: EqMath must agree with
 * packages/editor-core/src/audio/eq.ts within floating-point tolerance.
 * Reference values generated from the TS implementation.
 */
class EqCoefficientParityTest {

    private val tol = 1e-5f

    @Test
    fun `low shelf 0 dB at 44100 is identity`() {
        val c = EqMath.lowShelfCoefs(0f, 44100.0)
        assertArrayEquals(floatArrayOf(1f, -1.9597067f, 0.96050256f, -1.9597067f, 0.96050256f), c, tol)
    }

    @Test
    fun `low shelf 6 dB at 44100 matches TS`() {
        val c = EqMath.lowShelfCoefs(6f, 44100.0)
        assertArrayEquals(floatArrayOf(1.0070175f, -1.9658141f, 0.95992446f, -1.9660954f, 0.9666607f), c, tol)
    }

    @Test
    fun `low shelf -6 dB at 44100 matches TS`() {
        val c = EqMath.lowShelfCoefs(-6f, 44100.0)
        assertArrayEquals(floatArrayOf(0.9930314f, -1.9523945f, 0.9599244f, -1.9521152f, 0.9532351f), c, tol)
    }

    @Test
    fun `peaking 6 dB at 44100 matches TS`() {
        val c = EqMath.peakingCoefs(6f, 44100.0)
        assertArrayEquals(floatArrayOf(1.04763f, -1.8849913f, 0.85665643f, -1.8849913f, 0.9042865f), c, tol)
    }

    @Test
    fun `high shelf 6 dB at 44100 matches TS`() {
        val c = EqMath.highShelfCoefs(6f, 44100.0)
        assertArrayEquals(floatArrayOf(1.6368593f, -1.6536264f, 0.5862249f, -0.6867501f, 0.25620782f), c, tol)
    }

    @Test
    fun `high shelf -6 dB at 48000 matches TS`() {
        val c = EqMath.highShelfCoefs(-6f, 48000.0)
        assertArrayEquals(floatArrayOf(0.60184443f, -0.47043538f, 0.16955301f, -1.0884101f, 0.38937214f), c, tol)
    }

    @Test
    fun `coefficients finite at extreme gains`() {
        for (g in listOf(-12f, 0f, 12f)) {
            for (fn in listOf<(Float, Double) -> FloatArray>({ gg, sr -> EqMath.lowShelfCoefs(gg, sr) }, { gg, sr -> EqMath.peakingCoefs(gg, sr) }, { gg, sr -> EqMath.highShelfCoefs(gg, sr) })) {
                val c = fn(g, 48000.0)
                for (v in c) assertTrue(v.isFinite())
            }
        }
    }
}
