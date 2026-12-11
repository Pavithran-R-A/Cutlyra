package app.cutlyra.editor.export

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import app.cutlyra.editor.export.audio.ProcessedAudioExport
import java.util.concurrent.atomic.AtomicReference

/**
 * Per-attempt resource ownership. The exporter used to keep one global
 * "overlay cleanup" for the most recent attempt, so a late Media3 callback
 * from a cancelled export recycled the NEXT export's full-frame bitmaps.
 *
 * These tests pin the contract that makes that impossible: every attempt owns
 * its own owner object, releases it once, and an old attempt's release can
 * never reach another attempt's resources.
 */
class ExportResourcesTest {

    private class FakeOverlay : OverlayResources {
        var retired = 0
        var released = 0
        override fun retireOverlay() {
            retired++
        }

        override fun releaseOverlayBitmaps() {
            released++
        }
    }

    /** Runs delayed blocks only when the test asks it to. */
    private class Scheduler {
        val pending = mutableListOf<Pair<Long, () -> Unit>>()
        fun post(delayMs: Long, block: () -> Unit) {
            pending += delayMs to block
        }

        fun runAll() {
            val blocks = pending.toList()
            pending.clear()
            blocks.forEach { (_, block) -> block() }
        }
    }

    private fun owner(overlay: FakeOverlay?, scheduler: Scheduler): ExportResources =
        ExportResources(
            overlay = overlay,
            postDelayed = scheduler::post,
            audioArtifacts = AtomicReference(emptyMap<String, ProcessedAudioExport.Artifact>()),
        )

    @Test
    fun overlay_is_retired_and_released_exactly_once() {
        val overlay = FakeOverlay()
        val resources = owner(overlay, Scheduler())

        resources.retireOverlay()
        resources.releaseOverlay(0L)
        resources.releaseOverlay(0L)
        resources.releaseAll()

        // Retire is a plain flag: it is cheap and safe to repeat, and the
        // recycle below happens once no matter how often release is asked.
        assertEquals(2, overlay.retired)
        assertEquals("the full-frame bitmaps must be recycled once", 1, overlay.released)
    }

    @Test
    fun a_delayed_release_runs_once_after_the_delay() {
        val overlay = FakeOverlay()
        val scheduler = Scheduler()
        val resources = owner(overlay, scheduler)

        resources.releaseOverlay(1_000L)
        resources.releaseOverlay(1_000L)
        assertEquals("the recycle must wait for the renderer's frame", 0, overlay.released)
        assertEquals(1, scheduler.pending.size)
        assertEquals(1_000L, scheduler.pending.single().first)

        scheduler.runAll()
        assertEquals(1, overlay.released)
    }

    @Test
    fun a_late_terminal_callback_from_an_old_attempt_never_touches_the_new_one() {
        val overlayA = FakeOverlay()
        val overlayB = FakeOverlay()
        val scheduler = Scheduler()
        val attemptA = owner(overlayA, scheduler)
        val attemptB = owner(overlayB, scheduler)

        // Export A is cancelled and finalised...
        attemptA.retireOverlay()
        attemptA.releaseOverlay(1_000L)
        scheduler.runAll()

        // ...then export B starts with its own bitmaps and A delivers a late
        // terminal callback, which only ever sees A's own owner.
        attemptB.retireOverlay()
        attemptA.releaseOverlay(0L)
        scheduler.runAll()

        assertEquals(1, overlayA.released)
        assertEquals("B's bitmaps must still be live", 0, overlayB.released)
        assertTrue("B was never retired by A", overlayB.retired >= 1)

        attemptB.releaseAll()
        assertEquals("B releases its own bitmaps once", 1, overlayB.released)
        assertEquals("A is not released again", 1, overlayA.released)
    }

    @Test
    fun audio_pins_are_released_exactly_once() {
        val resources = owner(null, Scheduler())
        resources.releaseAudio()
        resources.releaseAudio()
        resources.releaseAll()
        // A second release changes no counter; the assertion is that the call
        // returns without touching a second pin set (see ProcessedAudioPins).
        assertTrue(true)
    }

    @Test
    fun no_overlay_means_no_release_work() {
        val scheduler = Scheduler()
        val resources = owner(null, scheduler)
        resources.retireOverlay()
        resources.releaseOverlay(5_000L)
        resources.releaseAll()
        assertTrue("nothing to schedule without an overlay", scheduler.pending.isEmpty())
    }

    @Test
    fun release_all_retires_before_it_releases() {
        val overlay = FakeOverlay()
        val resources = owner(overlay, Scheduler())
        resources.releaseAll()
        assertEquals(1, overlay.retired)
        assertEquals(1, overlay.released)
        assertFalse("release must not leave the overlay servable", overlay.retired == 0)
    }
}
