package app.cutlyra.editor.export

import kotlin.math.roundToLong

/**
 * Maps SOURCE audio ticks to CLIP (timeline) ticks.
 *
 * Volume keyframes are authored on the clip's own timeline — that is what
 * `resolveEffectiveAudioGain` evaluates in the preview
 * (`packages/editor-core/src/timeline/audio-state.ts`), and what the user sees
 * on the timeline. The export gain stage, however, advances a frame counter
 * over the decoded SOURCE audio (`ClipGainAudioProcessor.transform` counts
 * samples as the decoder pushes them). For an untimed clip the two clocks are
 * the same; the moment `speed != 1` they are not, and an envelope evaluated on
 * source time slides relative to the picture: a 2x clip applied the whole
 * authored ramp over the source window instead of over the visible clip.
 *
 * [RampSpeedProvider] already owns the authored curve discretisation, so this
 * class is a plain inverse of that same piecewise table: within step *i* the
 * source advances `rates[i]` ticks per clip tick, so
 * `clip = clipStart + (source - sourceStart) / rate`.
 *
 * Pure Kotlin (no media3, no Android) so the JVM suite covers it.
 */
internal class RetimeAudioClock private constructor(
    /** Source tick at which each step starts; strictly increasing, starts at 0. */
    private val sourceStarts: LongArray,
    /** Clip tick at which each step starts; strictly increasing, starts at 0. */
    private val clipStarts: LongArray,
    /** Source ticks per clip tick for each step (index-aligned with the starts). */
    private val rates: DoubleArray,
) {
    /** Clip tick the frame at [sourceTicks] belongs to. */
    fun clipTicksAt(sourceTicks: Long): Long {
        if (sourceTicks <= 0L) return 0L
        var low = 0
        var high = sourceStarts.size - 1
        while (low < high) {
            val mid = (low + high + 1) ushr 1
            if (sourceStarts[mid] <= sourceTicks) low = mid else high = mid - 1
        }
        val advance = (sourceTicks - sourceStarts[low]).toDouble() / rates[low]
        return clipStarts[low] + advance.roundToLong()
    }

    /** Steps in the piecewise table (1 for a constant speed). */
    fun segments(): Int = rates.size

    companion object {
        /**
         * Constant speed: a 2x clip consumes 2 source ticks per clip tick, so
         * [sourceTicksPerClipTick] is the clip speed itself.
         */
        fun constant(sourceTicksPerClipTick: Double): RetimeAudioClock {
            require(sourceTicksPerClipTick > 0.0 && sourceTicksPerClipTick.isFinite()) {
                "retime rate must be positive and finite, got $sourceTicksPerClipTick"
            }
            return RetimeAudioClock(
                sourceStarts = longArrayOf(0L),
                clipStarts = longArrayOf(0L),
                rates = doubleArrayOf(sourceTicksPerClipTick),
            )
        }

        /**
         * Piecewise table from parallel boundary arrays (both starting at 0,
         * one entry per step boundary plus the end). Degenerate boundaries —
         * steps that do not advance in BOTH clocks once rounded to ticks — are
         * merged, exactly as [RampSpeedProvider] merges them, so callers may
         * pass the provider's microsecond table converted to ticks without
         * pre-cleaning it.
         */
        fun ofSteps(sourceBounds: LongArray, clipBounds: LongArray): RetimeAudioClock {
            require(sourceBounds.size == clipBounds.size) {
                "retime tables must align: ${sourceBounds.size} source vs ${clipBounds.size} clip"
            }
            require(sourceBounds.size >= 2) { "a retime table needs at least one step" }
            require(sourceBounds[0] == 0L && clipBounds[0] == 0L) {
                "a retime table must start at 0/0, got ${sourceBounds[0]}/${clipBounds[0]}"
            }
            val acceptedSource = ArrayList<Long>(sourceBounds.size)
            val acceptedClip = ArrayList<Long>(clipBounds.size)
            acceptedSource.add(0L)
            acceptedClip.add(0L)
            for (index in 1 until sourceBounds.size) {
                val sourceDelta = sourceBounds[index] - acceptedSource[acceptedSource.size - 1]
                val clipDelta = clipBounds[index] - acceptedClip[acceptedClip.size - 1]
                if (sourceDelta <= 0L || clipDelta <= 0L) continue
                acceptedSource.add(sourceBounds[index])
                acceptedClip.add(clipBounds[index])
            }
            // Boundary k starts segment k, and segment k runs from boundary k
            // to k+1, so the START table drops the final boundary: the last
            // segment simply extends past it.
            val count = acceptedSource.size - 1
            require(count >= 1) { "a retime table produced no usable step" }
            return RetimeAudioClock(
                sourceStarts = LongArray(count) { acceptedSource[it] },
                clipStarts = LongArray(count) { acceptedClip[it] },
                rates = DoubleArray(count) { index ->
                    (acceptedSource[index + 1] - acceptedSource[index]).toDouble() /
                        (acceptedClip[index + 1] - acceptedClip[index]).toDouble()
                },
            )
        }
    }
}
