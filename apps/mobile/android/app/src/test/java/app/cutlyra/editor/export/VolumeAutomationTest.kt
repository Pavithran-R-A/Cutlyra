package app.cutlyra.editor.export

import app.cutlyra.editor.edl.EdlAnimationChannel
import app.cutlyra.editor.edl.EdlKeyframe
import app.cutlyra.editor.edl.EdlRational
import app.cutlyra.editor.edl.EdlSpeedPoint
import app.cutlyra.editor.edl.EdlSpeedRamp
import kotlin.math.abs
import kotlin.math.pow
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * JVM coverage for keyframed clip volume in the native export gain stage.
 *
 * The point of these tests is the thing the preview already promised: a
 * `volume` keyframe channel must reach decoded export audio as the same dB
 * curve the preview plays. Before this, `EdlToComposition` refused the whole
 * clip, so a keyframed volume ramp exported as an error rather than as audio.
 */
class VolumeAutomationTest {

    private val ticksPerSecond = 120_000L

    private fun keyframe(tick: Long, value: Double) = EdlKeyframe(
        keyframeId = "k-$tick",
        timeTicks = tick,
        value = value,
        interpolation = "linear",
        leftHandle = null,
        rightHandle = null,
    )

    private fun channel(vararg keys: EdlKeyframe) = EdlAnimationChannel(
        propertyPath = "volume",
        componentKey = null,
        extrapolationBefore = "hold",
        extrapolationAfter = "hold",
        keyframes = keys.toList(),
    )

    /** dB -> linear, the same conversion the processor uses. */
    private fun linear(db: Double): Double = 10.0.pow(db / 20.0)

    @Test
    fun constantChannelResolvesToTheBaseLevelEverywhere() {
        val automation = VolumeAutomation(
            channel = channel(keyframe(0L, -6.0), keyframe(ticksPerSecond, -6.0)),
            baseVolumeDb = -6.0,
            ticksPerSecond = ticksPerSecond,
            sampleRate = 48_000,
        )
        for (frame in longArrayOf(0L, 4_800L, 24_000L, 47_999L)) {
            assertEquals(linear(-6.0), automation.gainAtFrame(frame).toDouble(), 1e-3)
        }
    }

    @Test
    fun linearRampIsFollowedFrameByFrameFromUnityToSilence() {
        val automation = VolumeAutomation(
            channel = channel(keyframe(0L, 0.0), keyframe(ticksPerSecond, -60.0)),
            baseVolumeDb = 0.0,
            ticksPerSecond = ticksPerSecond,
            sampleRate = 1000,
        )
        // sampleRate 1000 -> one frame is 120 ticks, so frame f sits at
        // f/1000 of a second into the clip.
        val halfway = automation.gainAtFrame(500).toDouble()
        assertEquals(linear(-30.0), halfway, 2e-3)
        // The curve is monotone, not just right at the midpoint.
        assertTrue(automation.gainAtFrame(250) > automation.gainAtFrame(500))
        assertTrue(automation.gainAtFrame(500) > automation.gainAtFrame(750))
        assertTrue(automation.gainAtFrame(1000) < 0.01f)
    }

    @Test
    fun gainsHoldAtTheAuthoredEdgesAndNeverExtrapolate() {
        val automation = VolumeAutomation(
            channel = channel(keyframe(0L, 6.0), keyframe(ticksPerSecond, -12.0)),
            baseVolumeDb = 0.0,
            ticksPerSecond = ticksPerSecond,
            sampleRate = 1000,
        )
        // Same rule as the preview: hold the edge value rather than ramping
        // off into nonsense when the clip outlasts its keyframes.
        assertEquals(linear(6.0), automation.gainAtFrame(0).toDouble(), 1e-3)
        assertEquals(linear(-12.0), automation.gainAtFrame(10_000).toDouble(), 1e-3)
    }

    @Test
    fun boostThenCutCrossesUnityWhereTheKeysSayItDoes() {
        val automation = VolumeAutomation(
            channel = channel(keyframe(0L, 6.0), keyframe(ticksPerSecond, -6.0)),
            baseVolumeDb = 0.0,
            ticksPerSecond = ticksPerSecond,
            sampleRate = 1000,
        )
        val mid = automation.gainAtFrame(500).toDouble()
        assertEquals(1.0, mid, 2e-3)
        assertTrue(abs(mid - 1.0) < 0.005)
    }

    @Test
    fun lastKeyTickReportsTheAuthoredSpan() {
        val automation = VolumeAutomation(
            channel = channel(keyframe(0L, 0.0), keyframe(60_000L, -3.0)),
            baseVolumeDb = 0.0,
            ticksPerSecond = ticksPerSecond,
            sampleRate = 48_000,
        )
        assertEquals(60_000L, automation.lastKeyTick())
    }

    /**
     * The D0.3 defect: keyframes are clip-local, but the processor counts
     * SOURCE frames. At 0.5x a 1 s clip consumes 2 s of source, so the
     * envelope must be half-way through after 1 s of source audio.
     */
    @Test
    fun halfSpeedClipPlaysTheEnvelopeOnItsOwnTimeline() {
        // 1 s of source at 0.5x occupies 2 s of timeline, and the keyframes
        // are authored over that 2 s timeline.
        val automation = VolumeAutomation(
            channel = channel(keyframe(0L, 0.0), keyframe(2 * ticksPerSecond, -60.0)),
            baseVolumeDb = 0.0,
            ticksPerSecond = ticksPerSecond,
            sampleRate = 1000,
            clock = RetimeAudioClock.constant(0.5),
        )
        // frame 500 = 0.5 s of source = 1 s of the 2 s clip -> -30 dB.
        assertEquals(linear(-30.0), automation.gainAtFrame(500).toDouble(), 2e-3)
        assertEquals(linear(0.0), automation.gainAtFrame(0).toDouble(), 1e-3)
        // 1 s of source is the whole 2 s clip: the authored end.
        assertTrue(automation.gainAtFrame(1000) < 0.01f)
    }

    @Test
    fun doubleSpeedClipReachesTheEndOfTheEnvelopeHalfWayThroughTheSource() {
        val automation = VolumeAutomation(
            channel = channel(keyframe(0L, 0.0), keyframe(ticksPerSecond, -60.0)),
            baseVolumeDb = 0.0,
            ticksPerSecond = ticksPerSecond,
            sampleRate = 1000,
            clock = RetimeAudioClock.constant(2.0),
        )
        // At 2x the clip burns 2 s of source per 1 s of timeline, so 1 s of
        // source is the clip's midpoint (-30 dB) and 2 s is its authored end.
        assertEquals(linear(-30.0), automation.gainAtFrame(1000).toDouble(), 2e-3)
        assertTrue(automation.gainAtFrame(2000) < 0.01f)
        assertEquals(linear(0.0), automation.gainAtFrame(0).toDouble(), 1e-3)
    }

    /**
     * The ramp case uses the SAME piecewise table the exporter hands media3,
     * inverted - not a constant mean, and not a fresh approximation.
     */
    @Test
    fun rampClockFollowsTheProvidersOwnStepTable() {
        val clipDurationTicks = ticksPerSecond
        val sourceSpanTicks = 2 * ticksPerSecond
        val ramp = EdlSpeedRamp(
            easing = "linear",
            points = listOf(
                EdlSpeedPoint(0L, EdlRational(2, 1)),
                EdlSpeedPoint(clipDurationTicks, EdlRational(2, 1)),
            ),
        )
        val provider = RampSpeedProvider.create(
            ramp = ramp,
            clipDurationTicks = clipDurationTicks,
            sourceSpanTicks = sourceSpanTicks,
            ticksPerSecond = ticksPerSecond,
        )
        assertTrue("provider table is empty", provider.outputStepBoundariesUs().isNotEmpty())
        // Same conversion the processor applies: us -> EDL ticks.
        val ticksPerMicrosecond = ticksPerSecond.toDouble() / 1_000_000.0
        fun toTicks(boundaries: LongArray): LongArray =
            LongArray(boundaries.size) { index -> Math.round(boundaries[index] * ticksPerMicrosecond) }
        val clock = RetimeAudioClock.ofSteps(
            sourceBounds = toTicks(provider.sourceStepBoundariesUs()),
            clipBounds = toTicks(provider.outputStepBoundariesUs()),
        )
        // 2 s of source is the whole 1 s clip.
        assertEquals(
            clipDurationTicks.toDouble(),
            clock.clipTicksAt(sourceSpanTicks).toDouble(),
            1_000.0,
        )
        assertEquals(
            clipDurationTicks / 2.0,
            clock.clipTicksAt(ticksPerSecond).toDouble(),
            1_000.0,
        )
        assertEquals(0L, clock.clipTicksAt(0L))
    }
}
