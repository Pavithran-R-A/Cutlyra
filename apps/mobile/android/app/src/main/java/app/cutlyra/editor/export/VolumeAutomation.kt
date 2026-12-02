package app.cutlyra.editor.export

import app.cutlyra.editor.edl.EdlAnimationChannel
import kotlin.math.pow

/**
 * Keyframed clip volume for the native exporter — a port of the engine's
 * `resolveEffectiveAudioGain` (`packages/editor-core/src/timeline/audio-state.ts`):
 * interpolate the dB value at clip-local time through the shared
 * [KeyframeEvaluator], then convert to a linear gain.
 *
 * Keyframes are CLIP-LOCAL (the clip's timeline, which is what the timeline
 * and the preview show), but the gain processor counts the samples the decoder
 * pushes through it — elapsed SOURCE audio. Those clocks only agree at 1x, so a
 * retimed clip passes a [RetimeAudioClock] and each frame is converted to clip
 * time before the channel is evaluated. Without it a 2x clip applied the whole
 * authored ramp over its source window, sliding the envelope against the
 * picture.
 *
 * Pure Kotlin with no Android types so `VolumeAutomationTest` can run it on the
 * JVM: `ClipGainAudioProcessor` is the only production consumer.
 */
internal class VolumeAutomation(
    private val channel: EdlAnimationChannel,
    private val baseVolumeDb: Double,
    ticksPerSecond: Long,
    sampleRate: Int,
    /** Source ticks -> clip ticks, or `null` while the clip is not retimed. */
    private val clock: RetimeAudioClock? = null,
) {
    /** Ticks advanced by one audio FRAME (one sample per channel). */
    private val frameTicks: Double =
        ticksPerSecond.toDouble() / sampleRate.coerceAtLeast(1).toDouble()

    /** Linear gain at `frameIndex` frames into the clip's source audio. */
    fun gainAtFrame(frameIndex: Long): Float {
        val sourceTicks = Math.round(frameIndex.toDouble() * frameTicks)
        val ticks = clock?.clipTicksAt(sourceTicks) ?: sourceTicks
        val resolvedDb = KeyframeEvaluator.value(channel, ticks, baseVolumeDb)
        return 10.0.pow(resolvedDb / 20.0).toFloat()
    }

    /** The clip's last source tick this automation can address, for callers
     *  that want to bound a sweep (tests, diagnostics). */
    fun lastKeyTick(): Long = channel.keyframes.maxOfOrNull { it.timeTicks } ?: 0L
}
