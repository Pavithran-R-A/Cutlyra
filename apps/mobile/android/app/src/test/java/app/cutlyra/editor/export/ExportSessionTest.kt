package app.cutlyra.editor.export

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.util.concurrent.atomic.AtomicInteger

/**
 * The terminal-outcome contract every export attempt depends on: a cancel
 * that media3 never reports, and a late media3 callback from an old attempt,
 * must not publish a second outcome, run cleanup twice, or delete a finished
 * file.
 */
class ExportSessionTest {

    private val cleanupCalls = AtomicInteger()
    private val delivered = mutableListOf<Media3Exporter.Event>()

    private fun session(): ExportSession = ExportSession(
        outputFile = File("build/session-test-output.mp4"),
        onCleanup = { cleanupCalls.incrementAndGet() },
        onEvent = { delivered.add(it) },
    )

    @Test
    fun publishes_exactly_one_terminal_outcome() {
        val session = session()
        assertTrue(session.publishOutcomeOnce())
        assertFalse("a second terminal callback must be ignored", session.publishOutcomeOnce())
        assertTrue(session.hasOutcome)
    }

    @Test
    fun cleanup_runs_exactly_once_however_many_paths_reach_it() {
        val session = session()
        assertTrue(session.cleanupOnce())
        assertFalse(session.cleanupOnce())
        assertFalse(session.cleanupOnce())
        assertEquals(1, cleanupCalls.get())
        assertTrue(session.isCleanedUp)
    }

    @Test
    fun cancel_is_sticky_and_survives_into_the_terminal_path() {
        val session = session()
        assertFalse(session.isCancelled)
        session.requestCancel()
        assertTrue("a cancel must never be undone by a later retry", session.isCancelled)
    }

    @Test
    fun a_committed_output_is_protected_from_a_late_cancel() {
        val session = session()
        assertFalse(session.outputIsCommitted)
        session.commitOutput()
        session.requestCancel()
        assertTrue("a cancel after completion must not mark the file disposable", session.outputIsCommitted)
    }

    @Test
    fun cleanup_and_outcome_gates_are_independent() {
        // A cancel finalises an attempt (cleanup + outcome) while media3 may
        // still deliver its own error later: both gates must hold, and the
        // order they are claimed in must not matter.
        val first = session()
        first.cleanupOnce()
        assertTrue(first.publishOutcomeOnce())

        val second = session()
        assertTrue(second.publishOutcomeOnce())
        assertTrue(second.cleanupOnce())
        assertFalse(second.publishOutcomeOnce())
    }

    /** A recording owner, so a session's resources can be checked in isolation. */
    private class FakeOwner : ExportResourceOwner {
        var retired = 0
        var overlayReleased = 0
        var audioReleased = 0

        override fun retireOverlay() {
            retired++
        }

        override fun releaseOverlay(afterMs: Long) {
            overlayReleased++
        }

        override fun releaseAudio() {
            audioReleased++
        }
    }

    @Test
    fun a_session_owns_only_the_resources_it_was_given() {
        val ownerA = FakeOwner()
        val ownerB = FakeOwner()
        val sessionA = ExportSession(
            outputFile = File("build/session-test-output-a.mp4"),
            onCleanup = { ownerA.releaseAudio() },
            resources = ownerA,
        )
        val sessionB = ExportSession(
            outputFile = File("build/session-test-output-b.mp4"),
            onCleanup = { ownerB.releaseAudio() },
            resources = ownerB,
        )

        // A finishes twice (cancel + a late media3 callback); B never finishes.
        sessionA.cleanupOnce()
        sessionA.resources?.retireOverlay()
        sessionA.resources?.releaseOverlay(0L)
        sessionA.cleanupOnce()
        sessionA.resources?.retireOverlay()
        sessionA.resources?.releaseOverlay(0L)

        assertEquals(1, ownerA.audioReleased)
        // The fake owner counts calls; `ExportResources` is what makes each
        // release exactly once (see ExportResourcesTest).
        assertEquals(2, ownerA.overlayReleased)
        assertEquals("session B's resources must be untouched", 0, ownerB.audioReleased)
        assertEquals(0, ownerB.overlayReleased)
        assertEquals(0, ownerB.retired)
        assertFalse("session B has not finished", sessionB.hasOutcome)
    }
}
