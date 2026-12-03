package app.cutlyra.editor.export

import app.cutlyra.editor.edl.EdlAnimationChannel
import app.cutlyra.editor.edl.EdlKeyframe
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
 *
 * The frame counter is CLIP time: Media3 Transformer applies speed in its
 * pre-processing audio pipeline, so this processor already sees output-rate
 * frames (see [VolumeAutomation]'s clock note). That is why nothing here takes
 * a speed — a 2 s envelope over a 2 s clip resolves the same way whatever the
 * clip's rate is.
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
     * D1: a 2 s envelope authored over a 2 s clip reaches its end at frame
     * 2 s — the output clock, not a source clock scaled by the clip's speed.
     */
    @Test
    fun aTwoSecondClipReachesTheEndOfItsEnvelopeOnTheOutputClock() {
        val automation = VolumeAutomation(
            channel = channel(keyframe(0L, 0.0), keyframe(2 * ticksPerSecond, -60.0)),

            baseVolumeDb = 0.0,
            ticksPerSecond = ticksPerSecond,
            sampleRate = 1000,
        )
        assertEquals(linear(-30.0), automation.gainAtFrame(1000).toDouble(), 2e-3)
        assertTrue(automation.gainAtFrame(2000) < 0.01f)
        assertEquals(linear(0.0), automation.gainAtFrame(0).toDouble(), 1e-3)
    }
}
