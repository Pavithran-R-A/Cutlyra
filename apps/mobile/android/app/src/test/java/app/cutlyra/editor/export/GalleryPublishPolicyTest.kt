package app.cutlyra.editor.export

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException

/**
 * D-028: Gallery publication used to report the FIRST failure and the only
 * retry was a full re-encode, while the finished file was left in
 * `noBackupFilesDir/exports` with no owner and no reader. [GalleryExportPublisher.publish]
 * now retries transient provider failures; this suite pins the policy that
 * decides when it may.
 *
 * The policy is pure by design so it can be proven without a device. What it
 * cannot prove is MediaStore's own behaviour — that half stays with the
 * instrumentation suite (`ExportGoldenFrameInstrumentedTest` publishes for
 * real).
 */
class GalleryPublishPolicyTest {
    private val policy = GalleryExportPublisher.PublishPolicy

    @Test
    fun attempts_are_bounded_and_the_first_one_has_no_delay() {
        assertEquals(3, policy.MAX_ATTEMPTS)
        assertEquals(0L, policy.delayBeforeAttemptMs(1))
        assertEquals(250L, policy.delayBeforeAttemptMs(2))
        assertEquals(1_000L, policy.delayBeforeAttemptMs(3))
        // Backoff must never grow past the last attempt a caller can reach.
        assertEquals(0L, policy.delayBeforeAttemptMs(0))
        assertEquals(0L, policy.delayBeforeAttemptMs(-1))
        assertEquals(0L, policy.delayBeforeAttemptMs(99))
    }

    @Test
    fun io_failures_are_transient_and_programming_errors_are_not() {
        assertTrue(policy.isTransient(IOException("MediaStore rejected the Cutlyra export")))
        assertTrue(policy.isTransient(IOException("opening failed", RuntimeException("inner"))))

        assertFalse(policy.isTransient(SecurityException("no WRITE_EXTERNAL_STORAGE")))
        assertFalse(policy.isTransient(IllegalArgumentException("bad column")))
        assertFalse(policy.isTransient(UnsupportedOperationException("not supported")))
        assertFalse(policy.isTransient(OutOfMemoryError()))
    }

    @Test
    fun an_unknown_failure_is_retried_once_rather_than_destroying_an_export() {
        // An unclassified throwable is more likely a provider wrinkle than a
        // permanent contract violation; a finished 10-minute encode is worth
        // one more attempt.
        assertTrue(policy.isTransient(IllegalStateException("provider busy")))
        assertTrue(policy.isTransient(RuntimeException("unexpected")))
    }

    @Test
    fun retries_stop_at_max_attempts_even_for_transient_failures() {
        val transient = IOException("busy")
        assertTrue(policy.shouldRetry(transient, 1))
        assertTrue(policy.shouldRetry(transient, 2))
        assertFalse("the third attempt is the last one", policy.shouldRetry(transient, 3))
        assertFalse(policy.shouldRetry(transient, 4))
    }

    @Test
    fun a_permanent_failure_is_never_retried() {
        for (attempt in 1..3) {
            assertFalse(
                "attempt $attempt must not retry a permanent failure",
                policy.shouldRetry(SecurityException("revoked"), attempt),
            )
        }
    }

    @Test
    fun a_transient_streak_costs_exactly_max_attempts_total_tries() {
        // Mirrors GalleryExportPublisher.publish()'s loop, so the bound and the
        // loop cannot disagree: attempts 1..MAX_ATTEMPTS, then the last error.
        var attempts = 0
        var attempt = 1
        var gaveUp = false
        while (!gaveUp) {
            attempts += 1
            val failure = IOException("attempt $attempt refused")
            if (!policy.shouldRetry(failure, attempt)) {
                gaveUp = true
                break
            }
            attempt += 1
        }
        assertTrue("the publish loop must terminate", gaveUp)
        assertEquals(policy.MAX_ATTEMPTS, attempts)
    }

    @Test
    fun a_permanent_failure_costs_one_try() {
        var attempts = 0
        var attempt = 1
        while (true) {
            attempts += 1
            val failure = SecurityException("revoked")
            if (!policy.shouldRetry(failure, attempt)) break
            attempt += 1
        }
        assertEquals("a permanent failure must fail fast", 1, attempts)
    }
}
