package app.cutlyra.editor.export

import android.content.Context
import java.io.File
import java.util.Collections
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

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
 *
 * Ownership, not age, is the primary rule. The bridge calls [claim] when it
 * creates an output and [release] only after the Gallery publication thread
 * has finished (or a terminal error made the file unusable), so an output is
 * protected while it is prepared, encoded, verified and copied — even when
 * that takes minutes, and even though a new export may start as soon as the
 * encoder reports Done. A file is removed only when it is (a) named like a
 * managed export, (b) not owned by any live attempt, (c) not the file the
 * current export just created, and (d) older than [ABANDONED_MIN_AGE_MS].
 * Rule (d) is a backstop for files left by an older process generation, where
 * the in-memory ownership set cannot know about them.
 */
object ExportWorkspace {
    const val DIR_NAME = "exports"

    /** A file this fresh may belong to a live export or a publish copy. */
    const val ABANDONED_MIN_AGE_MS = 10_000L

    private const val PREFIX = "export-"
    private const val STILL_DIR_PREFIX = "still-"
    private val EXTENSIONS = listOf(".mp4", ".webm")

    /** Paths of outputs a live attempt still owns (this process only). */
    private val owned: MutableSet<String> =
        Collections.newSetFromMap(ConcurrentHashMap<String, Boolean>())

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
     * A fresh, uniquely named attempt directory for preparation artifacts
     * (materialized stills) under [root]. Unlike the process-shared cache
     * the previous still preparation used, this directory belongs to ONE
     * export attempt: its name carries a random UUID, so a later retry can
     * never read, overwrite or delete files an earlier attempt created, and
     * the attempt's cleanup deletes the whole directory.
     */
    fun createAttemptDir(root: File): File {
        if (!root.exists()) root.mkdirs()
        return File(root, "$STILL_DIR_PREFIX${UUID.randomUUID()}").apply { mkdirs() }
    }

    /** True for attempt directories [createAttemptDir] created. */
    fun isManagedAttemptDir(file: File): Boolean =
        file.isDirectory && file.name.startsWith(STILL_DIR_PREFIX)

    /** Deletes an attempt directory and everything inside it. */
    fun deleteAttemptDir(directory: File) {
        if (!directory.exists()) return
        directory.walkBottomUp().forEach { runCatching { it.delete() } }
    }

    /**
     * Deletes attempt directories left behind by a process that died before
     * its cleanup could run. [sweepAbandoned] only removes managed OUTPUT
     * files, so without this an interrupted preparation would leak its
     * stills forever.A directory is removed only when it is (a) an attempt
     * directory, (b) not owned by a live attempt, and (c) older than
     * [minAgeMs] — the same ownership-plus-age rule as outputs.
     *
     * Returns the directories actually removed.
     */
    fun sweepAttemptDirs(
        root: File,
        nowMs: Long = System.currentTimeMillis(),
        minAgeMs: Long = ABANDONED_MIN_AGE_MS,
    ): List<File> {
        val entries = root.listFiles() ?: return emptyList()
        val removed = mutableListOf<File>()
        for (entry in entries) {
            if (!isManagedAttemptDir(entry)) continue
            if (isOwned(entry)) continue
            if (nowMs - entry.lastModified() < minAgeMs) continue
            deleteAttemptDir(entry)
            if (!entry.exists()) removed.add(entry)
        }
        return removed
    }

    /** Marks [file] as owned by a live attempt until [release]. */
    fun claim(file: File) {
        owned.add(file.absolutePath)
    }

    /** The owning attempt is finished with [file]. */
    fun release(file: File) {
        owned.remove(file.absolutePath)
    }

    fun isOwned(file: File): Boolean = owned.contains(file.absolutePath)

    /**
     * Deletes abandoned managed outputs in [root]. [keep] is the output of the
     * export that is starting right now and is never deleted; so is every
     * file still owned by a live attempt.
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
            if (isOwned(entry)) continue
            if (nowMs - entry.lastModified() < minAgeMs) continue
            if (entry.delete()) removed.add(entry)
        }
        return removed
    }
}
