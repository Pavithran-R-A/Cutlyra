package app.cutlyra.editor.export

import java.io.File
import java.util.concurrent.atomic.AtomicBoolean

/**
 * One export attempt: its output file, its cleanup obligations and its single
 * terminal outcome.
 *
 * Media3 does not promise any listener callback for a cancelled export, and a
 * cancelled `Transformer` can also deliver `onError` later, after the user
 * already started a new export. Before this class existed, cleanup (processed
 * audio pins, overlay bitmap recycling) lived only in the terminal callback,
 * so a cancel could leak every full-frame RGBA overlay bitmap it had decoded,
 * and a late callback from the old Transformer could clear the NEW export's
 * slots.
 *
 * Every success, failure and cancellation therefore goes through exactly one
 * [cleanupOnce] and at most one [publishOutcomeOnce]. Both are idempotent, so
 * a cancel racing media3's own callback is safe: the first caller wins, the
 * second is a no-op. [commitOutput] marks the point after which the encoded
 * file must never be deleted (a cancel arriving during verification or Gallery
 * publication must not destroy the user's finished video).
 *
 * The class itself holds no Android state, so its rules are covered by JVM
 * unit tests (`ExportSessionTest`); `Media3Exporter` supplies the Android
 * cleanup work.
 */
internal class ExportSession(
    val outputFile: File,
    /** Releases the per-attempt resources that must not outlive it —
     *  processed-audio pins, for example. Overlay bitmaps are released by
     *  `Media3Exporter` with a short grace period, because Media3 may still be
     *  uploading them on its own renderer thread. */
    private val onCleanup: () -> Unit,
    /** Delivers this attempt's events to its own caller only. */
    val onEvent: (Media3Exporter.Event) -> Unit = {},
    /** This attempt's own overlay/audio resources. Never shared with another
     *  attempt, so a late callback can only release what it created. */
    val resources: ExportResourceOwner? = null,
) {
    private val cleanupClaimed = AtomicBoolean(false)
    private val outcomeClaimed = AtomicBoolean(false)
    private val outputCommitted = AtomicBoolean(false)

    @Volatile
    private var cancelled = false

    /** Set by `Media3Exporter.cancel`; survives into the terminal path so no
     *  software retry tier starts for a cancelled attempt. */
    val isCancelled: Boolean get() = cancelled

    fun requestCancel() {
        cancelled = true
    }

    /** True once the encoded file is complete and must not be deleted. */
    val outputIsCommitted: Boolean get() = outputCommitted.get()

    fun commitOutput() {
        outputCommitted.set(true)
    }

    /** True while this attempt has not published its terminal event yet. */
    val hasOutcome: Boolean get() = outcomeClaimed.get()

    val isCleanedUp: Boolean get() = cleanupClaimed.get()

    /**
     * Runs [onCleanup] exactly once per attempt.
     *
     * Returns true for the caller that performed the cleanup.
     */
    fun cleanupOnce(): Boolean {
        if (!cleanupClaimed.compareAndSet(false, true)) return false
        onCleanup()
        return true
    }

    /**
     * Claims the right to publish this attempt's single terminal outcome.
     *
     * Returns false for every later terminal event of the same attempt.
     */
    fun publishOutcomeOnce(): Boolean = outcomeClaimed.compareAndSet(false, true)
}
