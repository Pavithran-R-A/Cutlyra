package app.cutlyra.editor.export

/**
 * Shared three-band biquad EQ coefficient math for the native Android export
 * path. Mirrors `packages/editor-core/src/audio/eq.ts` (RBJ Audio EQ Cookbook)
 * so the Kotlin coefficients can be compared against the TS reference in
 * `EqCoefficientParityTest`.
 *
 * Coefficients are returned as floatArrayOf(b0, b1, b2, a1, a2) with a0
 * normalized to 1 (i.e. a1/a2 are already divided by a0).
 */
object EqMath {

    fun lowShelfCoefs(gainDb: Float, sr: Double): FloatArray {
        val A = Math.pow(10.0, (gainDb / 40.0).toDouble()).toFloat()
        val freq = 200.0
        val q = 0.7071f
        val w0 = (2.0 * Math.PI * freq / sr).toFloat()
        val cosw0 = Math.cos(w0.toDouble()).toFloat()
        val sinw0 = Math.sin(w0.toDouble()).toFloat()
        val alpha = sinw0 / (2f * q)
        val sqrtA = Math.sqrt(A.toDouble()).toFloat()
        val b0 = A * ((A + 1f) - (A - 1f) * cosw0 + 2f * sqrtA * alpha)
        val b1 = 2f * A * ((A - 1f) - (A + 1f) * cosw0)
        val b2 = A * ((A + 1f) - (A - 1f) * cosw0 - 2f * sqrtA * alpha)
        val a0 = (A + 1f) + (A - 1f) * cosw0 + 2f * sqrtA * alpha
        val a1 = -2f * ((A - 1f) + (A + 1f) * cosw0)
        val a2 = (A + 1f) + (A - 1f) * cosw0 - 2f * sqrtA * alpha
        return floatArrayOf(b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0)
    }

    fun peakingCoefs(gainDb: Float, sr: Double): FloatArray {
        val A = Math.pow(10.0, (gainDb / 40.0).toDouble()).toFloat()
        val freq = 1000.0
        val q = 1f
        val w0 = (2.0 * Math.PI * freq / sr).toFloat()
        val cosw0 = Math.cos(w0.toDouble()).toFloat()
        val sinw0 = Math.sin(w0.toDouble()).toFloat()
        val alpha = sinw0 / (2f * q)
        val b0 = 1f + alpha * A
        val b1 = -2f * cosw0
        val b2 = 1f - alpha * A
        val a0 = 1f + alpha / A
        val a1 = -2f * cosw0
        val a2 = 1f - alpha / A
        return floatArrayOf(b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0)
    }

    fun highShelfCoefs(gainDb: Float, sr: Double): FloatArray {
        val A = Math.pow(10.0, (gainDb / 40.0).toDouble()).toFloat()
        val freq = 6000.0
        val q = 0.7071f
        val w0 = (2.0 * Math.PI * freq / sr).toFloat()
        val cosw0 = Math.cos(w0.toDouble()).toFloat()
        val sinw0 = Math.sin(w0.toDouble()).toFloat()
        val alpha = sinw0 / (2f * q)
        val sqrtA = Math.sqrt(A.toDouble()).toFloat()
        val b0 = A * ((A + 1f) + (A - 1f) * cosw0 + 2f * sqrtA * alpha)
        val b1 = -2f * A * ((A - 1f) + (A + 1f) * cosw0)
        val b2 = A * ((A + 1f) + (A - 1f) * cosw0 - 2f * sqrtA * alpha)
        val a0 = (A + 1f) - (A - 1f) * cosw0 + 2f * sqrtA * alpha
        val a1 = 2f * ((A - 1f) - (A + 1f) * cosw0)
        val a2 = (A + 1f) - (A - 1f) * cosw0 - 2f * sqrtA * alpha
        return floatArrayOf(b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0)
    }
}
