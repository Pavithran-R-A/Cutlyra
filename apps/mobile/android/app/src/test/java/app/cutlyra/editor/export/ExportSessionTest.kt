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
}
