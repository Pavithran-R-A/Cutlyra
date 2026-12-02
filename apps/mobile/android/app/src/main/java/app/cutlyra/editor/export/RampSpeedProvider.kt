package app.cutlyra.editor.export

import androidx.media3.common.C
import androidx.media3.common.audio.SpeedProvider
import app.cutlyra.editor.edl.EdlSpeedRamp
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToLong

/**
 * Media3 speed provider for a multi-point speed ramp.
 *
 * THE TIME BASE
 * `SpeedProvider` is queried in the media item's OWN (clipped) source time:
 * media3 derives an item's duration with
 * `SpeedProviderUtil.getDurationAfterSpeedProviderApplied(speedProvider,
 * presentationDurationUs)` and `SpeedProviderMapper` starts its segment table at
 * time 0 (verified against the pinned media3 1.11.0 sources). `EdlClip.speedRamp`
 * is authored on the clip's own timeline, so this provider's inputs are all
 * clip-local source microseconds — no `sourceStartTicks` offset belongs here; the
 * MediaItem's ClippingConfiguration already re-bases the media.
 *
 * THE DISCRETIZATION
 * Media3 can only express a PIECEWISE-CONSTANT speed (`getSpeed` holds until the
 * next `getNextSpeedChangeTimeUs`). The shared engine's ramp is piecewise linear
 * or smoothstep, so it is sampled into a bounded number of steps:
 *
 *  - output time is split into at most [MAX_SEGMENTS] equal windows per authored
 *    interval (deterministic, independent of clip length);
 *  - each window's speed is `sourceUs / outputUs` for that window, computed from
 *    the EXACT integral of the shared profile;
 *  - each source-time boundary is the same integral rounded to a microsecond.
 *
 * Because every step's output duration is derived from the same source/output
 * boundary pair, the steps' output durations sum to the consumed source span
 * mapped back through the curve: total output duration equals the clip's
 * `durationTicks` within rounding, never a constant-mean approximation. The
 * worst-case speed error inside a step is `(maxRate - minRate) / segments`;
 * durations and segment boundaries are exact to one microsecond.
 *
 * RATES
 * Every emitted speed is strictly positive and finite (Media3 `checkState`s
 * this). Zero-length steps are merged so `getNextSpeedChangeTimeUs` always
 * advances, which `SpeedProviderMapper` also requires.
 */
class RampSpeedProvider private constructor(
    /** Clip-local SOURCE microseconds at which the speed changes. */
    private val changeTimesUs: LongArray,
    private val speeds: FloatArray,
    /** Full source-time step boundary table (one entry per step, plus the end). */
    private val sourceBoundariesUs: LongArray,
    /** Full output-time step boundary table, parallel to the source table. */
    private val outputBoundariesUs: LongArray,
    /** Output duration this provider produces, in microseconds. */
    val expectedDurationUs: Long,
) : SpeedProvider {

    override fun getSpeed(timeUs: Long): Float {
        if (changeTimesUs.isEmpty()) return 1f
        var low = 0
        var high = changeTimesUs.size - 1
        while (low < high) {
            val mid = (low + high + 1) ushr 1
            if (changeTimesUs[mid] <= timeUs) low = mid else high = mid - 1
        }
        return speeds[low]
    }

    override fun getNextSpeedChangeTimeUs(timeUs: Long): Long {
        // First change STRICTLY after `timeUs`; media3 checks `next > timeUs`.
        var low = 0
        var high = changeTimesUs.size
        while (low < high) {
            val mid = (low + high) ushr 1
            if (changeTimesUs[mid] <= timeUs) low = mid + 1 else high = mid
        }
        return if (low >= changeTimesUs.size) C.TIME_UNSET else changeTimesUs[low]
    }

    /** Speeds per emitted step, for diagnostics/tests. */
    fun stepSpeeds(): FloatArray = speeds.copyOf()

    /** Source-time boundaries per emitted step, for diagnostics/tests. */
    fun stepChangeTimesUs(): LongArray = changeTimesUs.copyOf()

    /** Full source-time boundary table (steps + 1). Audio retiming reads this. */
    fun sourceStepBoundariesUs(): LongArray = sourceBoundariesUs.copyOf()

    /**
     * Full output-time boundary table (steps + 1), index-aligned with
     * [sourceStepBoundariesUs]. Together they invert the curve back to clip
     * time for the volume envelope (`RetimeAudioClock`).
     */
    fun outputStepBoundariesUs(): LongArray = outputBoundariesUs.copyOf()

    companion object {
        /**
         * Upper bound on emitted steps. 64 keeps the provider table trivial
         * while making the worst-case speed error of any user-reachable ramp
         * (0.01..5) at most 5/64 ≈ 8% inside a step — and step boundaries are
         * exact, so duration and sync do not accumulate that error.
         */
        const val MAX_SEGMENTS = 64

        private const val MIN_RATE = 0.01
        private const val MAX_RATE = 5.0

        private data class Point(val at: Double, val rate: Double)

        private fun smoothStep(x: Double): Double = x * x * (3 - 2 * x)

        private fun easeValue(x: Double, smooth: Boolean): Double =
            if (smooth) smoothStep(x) else x

        private fun easeIntegral(x: Double, smooth: Boolean): Double =
            if (smooth) x * x * x - x * x * x * x / 2 else x * x / 2

        private fun readPoints(ramp: EdlSpeedRamp, durationTicks: Long): List<Point> {
            require(durationTicks > 0) { "ramp clip duration must be > 0, got $durationTicks" }
            val points = ramp.points
            require(points.size >= 2) { "speed ramp needs at least two points" }
            return points.map { point ->
                val at = point.atTicks.toDouble() / durationTicks.toDouble()
                val rate = point.rate.toDouble()
                require(rate in MIN_RATE..MAX_RATE) {
                    "speed ramp rate $rate is outside $MIN_RATE..$MAX_RATE"
                }
                require(at in 0.0..1.0) { "speed ramp point at ${point.atTicks} is outside the clip" }
                Point(at = at, rate = rate)
            }
        }

        private fun rateAt(points: List<Point>, u: Double, smooth: Boolean): Double {
            if (u <= 0) return points.first().rate
            if (u >= 1) return points.last().rate
            for (index in 0 until points.size - 1) {
                val left = points[index]
                val right = points[index + 1]
                if (u > right.at) continue
                val span = right.at - left.at
                if (span <= 0) return right.rate
                val x = (u - left.at) / span
                return left.rate + (right.rate - left.rate) * easeValue(x, smooth)
            }
            return points.last().rate
        }

        /** The same integral `retime/ramp.ts` evaluates: ∫₀ᵘ rate(x) dx. */
        private fun sourceFractionAt(
            points: List<Point>,
            u: Double,
            smooth: Boolean,
        ): Double {
            val target = u.coerceIn(0.0, 1.0)
            var accumulated = 0.0
            for (index in 0 until points.size - 1) {
                val left = points[index]
                val right = points[index + 1]
                val span = right.at - left.at
                				if (target >= right.at) {
					accumulated += span *
						(left.rate + (right.rate - left.rate) * easeIntegral(1.0, smooth))
					continue
				}
				if (span <= 0) return accumulated
				val x = (target - left.at) / span
				return accumulated +
					span *
					(left.rate * x + (right.rate - left.rate) * easeIntegral(x, smooth))
            }
            return accumulated
        }

        /**
         * Build the provider for one clip. [sourceSpanTicks] is
         * `sourceEndTicks - sourceStartTicks`; [clipDurationTicks] is the
         * retimed timeline span. Both are EDL integer ticks.
         */
        fun create(
            ramp: EdlSpeedRamp,
            clipDurationTicks: Long,
            sourceSpanTicks: Long,
            ticksPerSecond: Long,
        ): RampSpeedProvider {
            require(ticksPerSecond > 0) { "ticksPerSecond must be > 0" }
            require(sourceSpanTicks > 0) { "a ramped clip must consume source media" }
            val points = readPoints(ramp, clipDurationTicks)
            val smooth = ramp.easing == "smooth"

            val durationUsExact = clipDurationTicks.toDouble() * 1_000_000.0 / ticksPerSecond
            val durationUs = durationUsExact.roundToLong()
            val spanUs = (sourceSpanTicks.toDouble() * 1_000_000.0 / ticksPerSecond).roundToLong()
            require(durationUs > 0 && spanUs > 0) {
                "ramped clip is shorter than one microsecond"
            }

            val intervals = points.size - 1
            val perInterval = max(1, MAX_SEGMENTS / intervals)
            val steps = intervals * perInterval

            // Boundaries as (outputUs, sourceUs). Both must strictly advance;
            // a boundary that fails to on a very short clip is merged away.
            val outputBoundaries = ArrayList<Long>(steps + 1)
            val sourceBoundaries = ArrayList<Long>(steps + 1)
            outputBoundaries.add(0L)
            sourceBoundaries.add(0L)

            for (step in 1..steps) {
                if (step == steps) {
                    // Force the exact end so the whole source span is consumed.
                    val lastOut = outputBoundaries.last()
                    val lastSrc = sourceBoundaries.last()
                    if (durationUs > lastOut && spanUs > lastSrc) {
                        outputBoundaries.add(durationUs)
                        sourceBoundaries.add(spanUs)
                    } else {
                        // Degenerate tail: extend the last step to the end.
                        outputBoundaries[outputBoundaries.size - 1] = max(durationUs, lastOut + 1)
                        sourceBoundaries[sourceBoundaries.size - 1] = max(spanUs, lastSrc + 1)
                    }
                    continue
                }
                				val u = step.toDouble() / steps
				val outUs = (u * durationUsExact).roundToLong()
				// `sourceFractionAt` is ∫rate du in units of CLIP DURATIONS (the
				// same quantity `retime/ramp.ts` multiplies by the clip's
				// duration). Multiplying by the SOURCE span here would apply the
				// mean rate twice.
				val srcUs = (sourceFractionAt(points, u, smooth) * durationUsExact).roundToLong()
                if (outUs > outputBoundaries.last() && srcUs > sourceBoundaries.last()) {
                    outputBoundaries.add(outUs)
                    sourceBoundaries.add(srcUs)
                }
            }

            require(outputBoundaries.size >= 2) {
                "speed ramp produced no usable step for a ${clipDurationTicks}-tick clip"
            }

            val speeds = FloatArray(outputBoundaries.size - 1) { index ->
                val outputDelta = outputBoundaries[index + 1] - outputBoundaries[index]
                val sourceDelta = sourceBoundaries[index + 1] - sourceBoundaries[index]
                require(outputDelta > 0 && sourceDelta > 0) {
                    "degenerate ramp step $index (output=$outputDelta, source=$sourceDelta)"
                }
                val speed = sourceDelta.toDouble() / outputDelta.toDouble()
                require(speed.isFinite() && speed > 0.0) { "ramp produced invalid speed $speed" }
                speed.toFloat()
            }

            val changeTimes = LongArray(sourceBoundaries.size - 1) { index ->
                sourceBoundaries[index]
            }
            val expectedDurationUs = outputBoundaries.last()
            return RampSpeedProvider(
                changeTimesUs = changeTimes,
                speeds = speeds,
                sourceBoundariesUs = sourceBoundaries.toLongArray(),
                outputBoundariesUs = outputBoundaries.toLongArray(),
                expectedDurationUs = expectedDurationUs,
            )
        }

        /** Rate of the authored curve at normalized clip time — tests only. */
        fun authoredRateAt(ramp: EdlSpeedRamp, durationTicks: Long, u: Double): Double =
            rateAt(readPoints(ramp, durationTicks), u, ramp.easing == "smooth")

        /** Exact integral of the authored curve, in clip durations — tests only. */
        fun authoredSourceFractionAt(
            ramp: EdlSpeedRamp,
            durationTicks: Long,
            u: Double,
        ): Double = sourceFractionAt(readPoints(ramp, durationTicks), u, ramp.easing == "smooth")

        /** Number of steps `create` will emit, for boundedness tests. */
        fun segmentCountFor(ramp: EdlSpeedRamp): Int {
            val intervals = (ramp.points.size - 1).coerceAtLeast(1)
            return min(MAX_SEGMENTS, intervals * max(1, MAX_SEGMENTS / intervals))
        }
    }
}
