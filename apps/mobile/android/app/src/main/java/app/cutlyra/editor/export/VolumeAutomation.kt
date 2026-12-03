package app.cutlyra.editor.export

import app.cutlyra.editor.edl.EdlAnimationChannel
import kotlin.math.pow

/**
 * Keyframed clip volume for the native exporter — a port of the engine's
 * `resolveEffectiveAudioGain` (`packages/editor-core/src/timeline/audio-state.ts`):
 * interpolate the dB value at clip-local time through the shared
 * [KeyframeEvaluator], then convert to a linear gain.
 *
 * CLOCK: keyframes are clip-local (the timeline the preview shows), and the
 * frame counter here is ALREADY clip time. Media3 Transformer applies a clip's
 * speed in its pre-processing audio pipeline — `Transformer
 * .maybeAddSpeedChangingEffects` adds a `SpeedChangingAudioProcessor` to
 * `preProcessingAudioProcessors`, and `EditedMediaItem
 * .getDurationAfterEffectsApplied` states that speed changing happens "before
 * samples reach user-provided effects" — so this processor is handed
 * output-rate frames for a retimed clip, not source frames. Dividing by the
 * clip's speed again (the D0 `RetimeAudioClock`) ran the envelope at 1/speed of
 * its authored rate; D1's decoded-AAC matrix measured exactly that on 2x and
 * 0.5x clips.
 *
 * Pure Kotlin with no Android types so `VolumeAutomationTest` can run it on
 * the JVM: `ClipGainAudioProcessor` is the only production consumer.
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

    /** Linear gain at `frameIndex` frames into the clip's OUTPUT audio. */
    fun gainAtFrame(frameIndex: Long): Float {
        val ticks = Math.round(frameIndex.toDouble() * frameTicks)
        val resolvedDb = KeyframeEvaluator.value(channel, ticks, baseVolumeDb)
        return 10.0.pow(resolvedDb / 20.0).toFloat()
    }

    /** The clip's last authored tick, for callers that want to bound a sweep
     *  (tests, diagnostics). */
    fun lastKeyTick(): Long = channel.keyframes.maxOfOrNull { it.timeTicks } ?: 0L
}
