package app.cutlyra.editor.export

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * JVM coverage for the source-time -> clip-time mapping the volume envelope
 * needs on retimed clips.
 *
 * Before this, `VolumeAutomation` evaluated the (clip-local) keyframe channel
 * at SOURCE ticks, so any clip whose speed was not 1x played its authored
 * envelope at the wrong moment: at 2x the whole ramp was consumed by the first
 * half of the audible source, and at 0.5x it only got halfway.
 */
class RetimeAudioClockTest {

    private val ticksPerSecond = 120_000L

    @Test
    fun constant_clockDividesSourceTimeByTheSpeed() {
        assertEquals(0L, RetimeAudioClock.constant(2.0).clipTicksAt(0L))
        // 1 s of source at 2x is 0.5 s of clip.
        assertEquals(60_000L, RetimeAudioClock.constant(2.0).clipTicksAt(ticksPerSecond))
        // 1 s of source at 0.5x is 2 s of clip.
        assertEquals(240_000L, RetimeAudioClock.constant(0.5).clipTicksAt(ticksPerSecond))
    }

    @Test
    fun constant_clockClampsNegativeSourceTime() {
        assertEquals(0L, RetimeAudioClock.constant(2.0).clipTicksAt(-500L))
    }

    @Test
    fun stepClockFollowsEachStepsOwnRate() {
        // Step 0: source 0..1000 -> clip 0..500 (2x).
        // Step 1: source 1000..2000 -> clip 500..2500 (0.5x).
        val clock = RetimeAudioClock.ofSteps(
            sourceBounds = longArrayOf(0L, 1_000L, 2_000L),
            clipBounds = longArrayOf(0L, 500L, 2_500L),
        )
        assertEquals(2, clock.segments())
        assertEquals(250L, clock.clipTicksAt(500L))
        assertEquals(500L, clock.clipTicksAt(1_000L))
        assertEquals(1_500L, clock.clipTicksAt(1_500L))
        assertEquals(2_500L, clock.clipTicksAt(2_000L))
    }

    @Test
    fun stepClockMergesStepsThatCannotAdvance() {
        // The middle boundary is a duplicate once rounded to ticks; it must be
        // merged instead of producing a zero-length (dividing) step.
        val clock = RetimeAudioClock.ofSteps(
            sourceBounds = longArrayOf(0L, 1_000L, 1_000L, 2_000L),
            clipBounds = longArrayOf(0L, 500L, 500L, 1_500L),
        )
        assertEquals(2, clock.segments())
        assertEquals(250L, clock.clipTicksAt(500L))
        assertEquals(1_500L, clock.clipTicksAt(2_000L))
    }

    @Test
    fun stepClockIsMonotoneAcrossTheWholeSpan() {
        val clock = RetimeAudioClock.ofSteps(
            sourceBounds = longArrayOf(0L, 30_000L, 90_000L, 120_000L),
            clipBounds = longArrayOf(0L, 20_000L, 60_000L, 100_000L),
        )
        var previous = -1L
        var source = 0L
        while (source <= 120_000L) {
            val clip = clock.clipTicksAt(source)
            assertTrue("clip time went backwards at source=$source: $previous -> $clip", clip >= previous)
            previous = clip
            source += 1_000L
        }
        assertEquals(100_000L, clock.clipTicksAt(120_000L))
    }
}
