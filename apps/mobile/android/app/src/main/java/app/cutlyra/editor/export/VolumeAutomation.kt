package app.cutlyra.editor.export

import app.cutlyra.editor.edl.EdlAnimationChannel
import kotlin.math.pow

/**
 * Keyframed clip volume for the native exporter — a port of the engine's
 * `resolveEffectiveAudioGain` (`packages/editor-core/src/timeline/audio-state.ts`):
 * interpolate the dB value at clip-local time through the shared
 * [KeyframeEvaluator], then convert to a linear gain.
 *
 * Times are SOURCE-local ticks. The gain processor counts the samples the
 * decoder pushes through it, which is exactly the clip's elapsed SOURCE audio,
 * so a keyframe authored 2 s into the clip is hit 2 s into the source no matter
 * what the clip's speed is. (Keyframes are clip-local by construction, and
 * clip-local here means the trim window's own timeline.)
 *
 * Pure Kotlin with no Android types so `VolumeAutomationTest` can run it on the
 * JVM: `ClipGainAudioProcessor` is the only production consumer.
 */
internal class VolumeAutomation(
    private val channel: EdlAnimationChannel,
    private val baseVolumeDb: Double,
    ticksPerSecond: Long,
    sampleRate: Int,
) {
    /** Ticks advanced by one audio FRAME (one sample per channel). */
    private val frameTicks: Double =
        ticksPerSecond.toDouble() / sampleRate.coerceAtLeast(1).toDouble()

    /** Linear gain at `frameIndex` frames into the clip's source audio. */
    fun gainAtFrame(frameIndex: Long): Float {
        val ticks = Math.round(frameIndex.toDouble() * frameTicks)
        val resolvedDb = KeyframeEvaluator.value(channel, ticks, baseVolumeDb)
        return 10.0.pow(resolvedDb / 20.0).toFloat()
    }

    /** The clip's last source tick this automation can address, for callers
     *  that want to bound a sweep (tests, diagnostics). */
    fun lastKeyTick(): Long = channel.keyframes.maxOfOrNull { it.timeTicks } ?: 0L
}
