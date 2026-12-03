package app.cutlyra.editor.export

import app.cutlyra.editor.edl.EdlAudioDucking
import app.cutlyra.editor.edl.EdlClip
import kotlin.math.pow

/**
 * Automatic music-bed ducking for the native exporter — the KOTLIN PORT of
 * `packages/editor-core/src/timeline/audio-ducking.ts`, which is the shared
 * definition the preview also runs.
 *
 * Roles are explicit. A clip only ducks because `audioRole == "music"`; only a
 * clip with `audioRole == "dialogue"` creates an interval. An unassigned clip
 * is never attenuated and never triggers, so unrelated tracks cannot be ducked
 * by accident.
 *
 * Envelope for a dialogue interval `[s, e]` on the OUTPUT timeline:
 *
 *   1 ─┐                       ┌──── 1
 *      │＼                     │
 *      │  ＼ attack            │ release
 *      └────●──────────────────●
 *   s-attack  s                 e        e+release
 *
 * The attack ramp starts `attackMs` BEFORE the dialogue (clamped at timeline
 * zero) so the bed is already fully down on the first word. Release starts at
 * the dialogue's end. Overlapping intervals take the MINIMUM gain, so two
 * overlapping voiceovers hold the bed down through the second one and release
 * once, after the last one ends.
 *
 * Pure Kotlin, no Android types: `VoiceoverDuckingTest` runs it on the JVM and
 * `ClipGainAudioProcessor` is the only production consumer.
 */
internal data class DuckInterval(val startTicks: Long, val endTicks: Long)

internal class VoiceoverDucking(
    private val settings: EdlAudioDucking,
    intervals: List<DuckInterval>,
    private val ticksPerSecond: Long,
) {
    private val intervals: List<DuckInterval> = intervals
        .filter { it.endTicks > it.startTicks }
        .sortedWith(compareBy({ it.startTicks }, { it.endTicks }))
    private val target: Double = 10.0.pow(-settings.reductionDb / 20.0)
    private val attackTicks: Double = settings.attackMs / 1000.0 * ticksPerSecond
    private val releaseTicks: Double = settings.releaseMs / 1000.0 * ticksPerSecond

    /** False when this envelope can never attenuate anything. */
    val isActive: Boolean =
        settings.enabled && settings.reductionDb > 0.0 && this.intervals.isNotEmpty()

    /** Linear gain multiplier at an OUTPUT-timeline tick. */
    fun gainAt(timelineTicks: Double): Float {
        if (!isActive) return 1f
        var gain = 1.0
        for (interval in intervals) {
            val start = interval.startTicks.toDouble()
            val end = interval.endTicks.toDouble()
            val rampStart = start - attackTicks
            if (timelineTicks < rampStart) continue

            val current = when {
                timelineTicks < start ->
                    if (attackTicks > 0.0) {
                        1.0 + (target - 1.0) * ((timelineTicks - rampStart) / attackTicks)
                    } else {
                        target
                    }
                timelineTicks < end -> target
                timelineTicks < end + releaseTicks ->
                    if (releaseTicks > 0.0) {
                        target + (1.0 - target) * ((timelineTicks - end) / releaseTicks)
                    } else {
                        1.0
                    }
                else -> continue
            }
            if (current < gain) gain = current
        }
        return gain.toFloat()
    }

    companion object {
        /**
         * Dialogue intervals from the export's own audible clip lists, in the
         * OUTPUT timeline (callers pass clips whose `startTicks` have already
         * been remapped, exactly what the audio sequences place). A muted clip
         * is excluded by the caller — silence triggers nothing.
         */
        fun intervalsFrom(clips: List<EdlClip>): List<DuckInterval> = clips
            .filter { it.audioRole == "dialogue" && !it.muted && it.durationTicks > 0 }
            .map { DuckInterval(it.startTicks, it.startTicks + it.durationTicks) }

        /** Null when the document asks for no ducking, or there is nothing to trigger it. */
        fun from(
            settings: EdlAudioDucking?,
            dialogueClips: List<EdlClip>,
            ticksPerSecond: Long,
        ): VoiceoverDucking? {
            if (settings == null || !settings.enabled) return null
            val envelope = VoiceoverDucking(
                settings = settings,
                intervals = intervalsFrom(dialogueClips),
                ticksPerSecond = ticksPerSecond,
            )
            return if (envelope.isActive) envelope else null
        }
    }
}
