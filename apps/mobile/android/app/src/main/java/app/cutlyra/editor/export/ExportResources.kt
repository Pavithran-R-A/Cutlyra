package app.cutlyra.editor.export

import app.cutlyra.editor.export.audio.ProcessedAudioExport
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

/** The overlay side of one attempt's resources that must be retired and
 *  released. Implemented by `PrerenderedOverlay`; a plain interface so the
 *  release rules are covered by JVM unit tests. */
internal interface OverlayResources {
    fun retireOverlay()
    fun releaseOverlayBitmaps()
}

/** One attempt's release obligations, as `ExportSession` sees them. No
 *  Android types, so `ExportSession` stays JVM-testable. */
internal interface ExportResourceOwner {
    fun retireOverlay()
    fun releaseOverlay(afterMs: Long = 0L)
    fun releaseAudio()
}

/**
 * Everything ONE export attempt must release, owned by that attempt only.
 *
 * Before this class, the exporter kept a single `overlayCleanup` field for
 * "the most recent attempt". A late Media3 callback from export A therefore
 * scheduled the recycle of whatever attempt happened to be current — export
 * B's full-frame RGBA bitmaps — so B could be handed a recycled bitmap in
 * the middle of its own encode. Static state also made "cleanup exactly
 * once" a property of the object rather than of the attempt.
 *
 * Ownership now lives here, one instance per attempt, held by its
 * `ExportSession`. A callback, cancel or retry that belongs to attempt A can
 * only ever retire and release A's resources.
 *
 * Release rules:
 *  * [retireOverlay] runs first on every terminal outcome, so no renderer
 *    can be handed a live frame that is about to be recycled;
 *  * [releaseOverlay] recycles at most once, optionally after a delay (a
 *    cancelled `Transformer` may still be uploading the frame it already
 *    fetched on its own GL thread);
 *  * [releaseAudio] drops the processed-audio pins at most once.
 */
internal class ExportResources(
    private val overlay: OverlayResources?,
    /** Runs [block] after [delayMs] on the exporter's main handler. Injected
     *  so the rules can be tested without Android. */
    private val postDelayed: (delayMs: Long, block: () -> Unit) -> Unit,
    private val audioArtifacts: AtomicReference<Map<String, ProcessedAudioExport.Artifact>>,
) : ExportResourceOwner {
    private val overlayReleased = AtomicBoolean(false)
    private val audioReleased = AtomicBoolean(false)

    override fun retireOverlay() {
        overlay?.retireOverlay()
    }

    /** Recycles this attempt's overlay bitmaps, at most once. */
    override fun releaseOverlay(afterMs: Long) {
        if (!overlayReleased.compareAndSet(false, true)) return
        val target = overlay ?: return
        if (afterMs <= 0L) target.releaseOverlayBitmaps() else postDelayed(afterMs) { target.releaseOverlayBitmaps() }
    }

    /** Drops this attempt's processed-audio pins, at most once. */
    override fun releaseAudio() {
        if (!audioReleased.compareAndSet(false, true)) return
        ProcessedAudioExport.releaseArtifacts(audioArtifacts.getAndSet(emptyMap()))
    }

    /** The terminal-outcome default: retire now, release now. */
    fun releaseAll() {
        retireOverlay()
        releaseAudio()
        releaseOverlay(0L)
    }
}
