package app.cutlyra.editor.export

import android.content.Context
import java.io.File
import java.util.UUID

/**
 * Ownership of the private export staging area (`noBackupFilesDir/exports`).
 *
 * One export runs at a time, and each one writes a uniquely named temporary
 * file there. A completed export is copied into the Gallery and its private
 * file is then deleted; a handled failure deletes it too. An UNHANDLED
 * process death (for example the external SIGKILL seen on a 41 s 720p
 * export) leaves the partial file behind, because no code runs afterwards —
 * eight such files accumulated across repeated killed exports.
 *
 * [sweepAbandoned] is the recovery half: it removes managed export files that
 * no live export can still own. It is called when a new export starts, which
 * is also the first moment after a relaunch that could have abandoned output.
 * A file is only removed when it is (a) named like a managed export, (b) not
 * the file the current export just created, and (c) older than
 * [ABANDONED_MIN_AGE_MS] — so a file still being written, or still being
 * copied into the Gallery by the publish thread, is never touched.
 */
object ExportWorkspace {
    const val DIR_NAME = "exports"

    /** A file this fresh may belong to a live export or a publish copy. */
    const val ABANDONED_MIN_AGE_MS = 10_000L

    private const val PREFIX = "export-"
    private val EXTENSIONS = listOf(".mp4", ".webm")

    /** Creates (if needed) and returns the private export directory. */
    fun root(context: Context): File = File(context.noBackupFilesDir, DIR_NAME).apply { mkdirs() }

    /** A fresh, unique temporary output inside [root]. */
    fun createOutput(root: File, extension: String): File {
        if (!root.exists()) root.mkdirs()
        return File(root, "$PREFIX${UUID.randomUUID()}.$extension")
    }

    /** True only for names this workspace itself creates. */
    fun isManagedOutput(file: File): Boolean =
        EXTENSIONS.any { file.name.startsWith(PREFIX) && file.name.endsWith(it) }

    /**
     * Deletes abandoned managed outputs in [root]. [keep] is the output of the
     * export that is starting right now and is never deleted.
     *
     * Returns the files actually removed.
     */
    fun sweepAbandoned(
        root: File,
        keep: File?,
        nowMs: Long = System.currentTimeMillis(),
        minAgeMs: Long = ABANDONED_MIN_AGE_MS,
    ): List<File> {
        val entries = root.listFiles() ?: return emptyList()
        val keepPath = keep?.absolutePath
        val removed = mutableListOf<File>()
        for (entry in entries) {
            if (!entry.isFile || !isManagedOutput(entry)) continue
            if (keepPath != null && entry.absolutePath == keepPath) continue
            if (nowMs - entry.lastModified() < minAgeMs) continue
            if (entry.delete()) removed.add(entry)
        }
        return removed
    }
}
