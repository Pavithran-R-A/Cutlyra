package app.cutlyra.editor.export

import app.cutlyra.editor.edl.EdlAudioDucking
import app.cutlyra.editor.edl.EdlClip
import app.cutlyra.editor.edl.EdlRational
import app.cutlyra.editor.edl.EdlTransform
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.abs
import kotlin.math.pow

/**
 * The Kotlin ducking envelope against the SAME numbers the shared TS model
 * (`packages/editor-core/src/timeline/audio-ducking.ts`) is tested with. This
 * is the parity proof that preview and export cannot silently disagree about
 * the curve.
 */
class VoiceoverDuckingTest {
    private val tps = 120_000L
    private val settings = EdlAudioDucking(
        enabled = true,
        reductionDb = 12.0,
        attackMs = 150.0,
        releaseMs = 400.0,
    )
    private val target = 10.0.pow(-12.0 / 20.0)

    private fun envelope(
        intervals: List<DuckInterval>,
        s: EdlAudioDucking = settings,
    ): VoiceoverDucking = VoiceoverDucking(s, intervals, tps)

    private fun at(ducking: VoiceoverDucking, seconds: Double): Double =
        ducking.gainAt(seconds * tps).toDouble()

    private fun assertClose(expected: Double, actual: Double, tolerance: Double = 1e-5) {
        assertTrue(
            "expected $expected but was $actual",
            abs(expected - actual) <= tolerance,
        )
    }

    private val interval = listOf(DuckInterval(2 * tps, 3 * tps))

    @Test
    fun transparentWithoutDialogueOrWhenDisabled() {
        assertEquals(1.0, at(envelope(emptyList()), 2.5), 0.0)
        assertEquals(1.0, at(envelope(interval, settings.copy(enabled = false)), 2.5), 0.0)
        assertEquals(1.0, at(envelope(interval, settings.copy(reductionDb = 0.0)), 2.5), 0.0)
    }

    @Test
    fun attacksBeforeTheDialogueAndHoldsAtTheReduction() {
        assertClose(1.0, at(envelope(interval), 1.8))
        assertClose(1.0 + (target - 1.0) * 0.5, at(envelope(interval), 1.925), 1e-4)
        assertClose(target, at(envelope(interval), 2.0))
        assertClose(target, at(envelope(interval), 2.5))
        assertClose(target, at(envelope(interval), 2.999), 1e-4)
    }

    @Test
    fun releasesAfterTheDialogue() {
        assertClose(target, at(envelope(interval), 3.0))
        assertClose(target + (1.0 - target) * 0.5, at(envelope(interval), 3.2), 1e-4)
        assertClose(1.0, at(envelope(interval), 3.4), 1e-4)
        assertEquals(1.0, at(envelope(interval), 4.0), 0.0)
    }

    @Test
    fun overlappingDialogueHoldsDownUntilTheLastEnds() {
        val overlapping = listOf(
            DuckInterval(2 * tps, 3 * tps),
            DuckInterval(tps * 5 / 2, 4 * tps),
        )
        assertClose(target, at(envelope(overlapping), 3.2))
        assertClose(target + (1.0 - target) * 0.5, at(envelope(overlapping), 4.2), 1e-4)
        assertEquals(1.0, at(envelope(overlapping), 4.5), 0.0)
    }

    @Test
    fun attackIsClampedAtTimelineZero() {
        assertClose(target, at(envelope(listOf(DuckInterval(0, tps))), 0.0))
    }

    @Test
    fun onlyDialogueRoleClipsCreateIntervals() {
        val dialogue = clip("a", 1_000, 2_000, role = "dialogue")
        val music = clip("b", 1_000, 2_000, role = "music")
        val unassigned = clip("c", 1_000, 2_000, role = null)
        val mutedDialogue = clip("d", 1_000, 2_000, role = "dialogue", muted = true)
        assertEquals(
            listOf(DuckInterval(1_000, 3_000)),
            VoiceoverDucking.intervalsFrom(listOf(dialogue, music, unassigned, mutedDialogue)),
        )
    }

    @Test
    fun fromReturnsNullWhenNothingApplies() {
        val music = listOf(clip("b", 1_000, 2_000, role = "music"))
        assertNull(VoiceoverDucking.from(null, music, tps))
        assertNull(VoiceoverDucking.from(settings.copy(enabled = false), music, tps))
        assertNull(VoiceoverDucking.from(settings, music, tps))
        val dialogue = listOf(clip("a", 1_000, 2_000, role = "dialogue"))
        assertTrue(VoiceoverDucking.from(settings, dialogue, tps)!!.isActive)
        assertFalse(VoiceoverDucking.from(settings, dialogue, tps)!!.isActive.not())
    }

    private fun clip(
        clipId: String,
        startTicks: Long,
        durationTicks: Long,
        role: String?,
        muted: Boolean = false,
    ): EdlClip = EdlClip(
        clipId = clipId,
        kind = "audio",
        assetId = "asset-$clipId",
        name = clipId,
        startTicks = startTicks,
        durationTicks = durationTicks,
        sourceStartTicks = 0,
        sourceEndTicks = durationTicks,
        speed = EdlRational(1, 1),
        maintainPitch = false,
        volumeDb = 0.0,
        muted = muted,
        hidden = false,
        transform = EdlTransform(0.0, 0.0, 1.0, 1.0, 0.0),
        opacity = 1.0,
        audioRole = role,
        effects = emptyList(),
        hasMasks = false,
        animations = emptyList(),
        params = emptyMap(),
    )
}
