package app.cutlyra.editor.export

import java.io.File

/**
 * The export's free-storage admission decision, extracted from
 * [Media3Exporter]'s prepare lambda so the decision itself is reachable from a
 * plain JVM test.
 *
 * Why this exists (D-036): the check used to live inline and was wrapped in
 * `runCatching { ... }.getOrNull()`. `null` is also the value that means "there
 * is enough space", so ANY failure inside the check - a `StatFs` that cannot
 * measure, a sizing pass that throws - exported blind. On the POCO a 1200 s
 * export at 20 Mbps (6,141,486,080 bytes required) was admitted with 2.91 GB
 * free and started encoding.
 *
 * The contract here is FAIL CLOSED: [refusalFor] returns `null` only when a
 * measurement was actually taken and it covers the request. Every other
 * outcome returns a user-facing refusal sentence.
 */
object ExportStorageAdmission {

    /**
     * Shown when the export cannot be sized or the free space cannot be
     * measured. Deliberately does not claim "not enough space" - we do not
     * know that - only that the check could not run, which blocks the export
     * just the same.
     */
    const val UNMEASURABLE_MESSAGE =
        "Could not check free storage before exporting. Free some space and try again."

    /**
     * Returns the refusal sentence, or `null` when the export may proceed.
     *
     * @param probe any file on the partition the export will write to
     *   (`ExportWorkspace.root` / `noBackupFilesDir/exports`).
     * @param durationUs expected output duration, microseconds.
     */
    fun refusalFor(
        probe: File,
        bitrateBitsPerSecond: Int,
        durationUs: Long,
    ): String? = runCatching {
        val freeBytes = ExportStoragePreflight.availableBytes(probe)
        val requiredBytes = ExportStoragePreflight.requiredBytes(
            bitrateBitsPerSecond = bitrateBitsPerSecond,
            durationUs = durationUs,
        )
        ExportStoragePreflight.refusalMessage(freeBytes, requiredBytes)
    }.getOrElse {
        // Sizing or measuring threw. Never fall through to "allowed".
        UNMEASURABLE_MESSAGE
    }

    /**
     * True when the export was refused for a reason that means "the check could
     * not run", as opposed to a genuine shortage. Used only for logging.
     */
    fun isUnmeasurable(message: String?): Boolean = message == UNMEASURABLE_MESSAGE
}
