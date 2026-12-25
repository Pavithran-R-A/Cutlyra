package app.cutlyra.editor.export

import android.content.ContentValues
import android.content.Context
import android.net.Uri
import android.os.Environment
import android.provider.MediaStore
import java.io.File
import java.io.IOException
import java.util.UUID

/**
 * Publish a verified native export into the USER'S Movies/Cutlyra library,
 * rather than returning an inaccessible noBackupFilesDir file:// handle.
 *
 * API 29+ (this app's minSdk) supports scoped MediaStore inserts without
 * broad storage or READ_MEDIA_VIDEO permissions. The item stays pending
 * until every byte is copied; a failure removes the pending item, so a
 * half-copied video never becomes visible in the Gallery.
 *
 * RETRY POLICY (D-028). MediaStore publication is the last step of a long
 * encode and the step most likely to fail transiently: a busy `MediaProvider`
 * process, a scoped-storage wake-up, or a disk that frees space a moment later
 * all throw once and then succeed. Before this, the FIRST failure surfaced as
 * "Video encoded but Save to Gallery failed" and the ONLY retry was a full
 * re-encode, so a one-second hiccup cost the whole export. [PublishPolicy] now
 * retries the whole publish (a fresh pending insert per attempt) for errors
 * classified as transient, and stops immediately for errors that cannot
 * succeed on retry — an unsupported extension or a revoked permission must not
 * spin.
 *
 * Every attempt deletes its own pending item before throwing, so a retried
 * publication never leaves orphaned hidden rows behind.
 */
object GalleryExportPublisher {
    /**
     * Attempt/delay/classification rules for the publish step. Pure, so the
     * JVM suite can prove the policy without a device; the MediaStore calls
     * themselves are what the instrumentation suite exercises.
     */
    object PublishPolicy {
        /** Total attempts, including the first. */
        const val MAX_ATTEMPTS = 3

        /** Backoff before attempt [attempt] (1-based); 0 for the first try. */
        fun delayBeforeAttemptMs(attempt: Int): Long = when (attempt) {
            // 250 ms and 1 s: long enough for a busy provider to settle, short
            // enough that the user is still looking at the progress overlay.
            2 -> 250L
            3 -> 1_000L
            else -> 0L
        }

        /**
         * True when re-running the publish could plausibly succeed.
         *
         * `IOException` covers `insert` returning null, `openOutputStream`
         * returning null and a failed `update` to un-pend — all points the
         * provider can refuse now and accept later. A `SecurityException`
         * (permission revoked mid-export), an `IllegalArgumentException` (bad
         * column/value) and an `UnsupportedOperationException` are permanent by
         * construction.
         */
        fun isTransient(error: Throwable): Boolean = when (error) {
            is IOException -> true
            is SecurityException -> false
            is IllegalArgumentException -> false
            is UnsupportedOperationException -> false
            // Never retry after the process is already out of memory.
            is OutOfMemoryError -> false
            // Unknown failures: one more attempt is cheaper than destroying a
            // finished export.
            else -> true
        }

        /** True when [error] should be retried after attempt [attempt]. */
        fun shouldRetry(error: Throwable, attempt: Int): Boolean =
            attempt < MAX_ATTEMPTS && isTransient(error)
    }

    /**
     * Publishes [source] into Movies/Cutlyra, retrying transient failures per
     * [PublishPolicy]. Throws the last failure once the attempts are
     * exhausted. Never touches [source]: the caller owns the file, so a caller
     * that concludes it is unusable must delete it itself (see
     * `NativeBridgePlugin`).
     */
    fun publish(context: Context, source: File): Uri {
        var attempt = 1
        while (true) {
            try {
                return publishOnce(context, source)
            } catch (error: Exception) {
                if (!PublishPolicy.shouldRetry(error, attempt)) throw error
                val delay = PublishPolicy.delayBeforeAttemptMs(attempt + 1)
                if (delay > 0L) {
                    try {
                        Thread.sleep(delay)
                    } catch (interrupted: InterruptedException) {
                        Thread.currentThread().interrupt()
                        throw error
                    }
                }
                attempt += 1
            }
        }
    }

    /** One pending insert, one full copy, one un-pend. Deletes on failure. */
    private fun publishOnce(context: Context, source: File): Uri {
        require(source.isFile && source.length() > 0L) {
            "cannot publish an empty or missing export"
        }

        val extension = source.extension.lowercase()
        require(extension == "mp4" || extension == "webm") {
            "unsupported video export extension: $extension"
        }
        val mimeType = if (extension == "webm") "video/webm" else "video/mp4"
        val values = ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, "Cutlyra-${UUID.randomUUID()}.$extension")
            put(MediaStore.MediaColumns.MIME_TYPE, mimeType)
            put(MediaStore.MediaColumns.RELATIVE_PATH, "${Environment.DIRECTORY_MOVIES}/Cutlyra")
            put(MediaStore.MediaColumns.IS_PENDING, 1)
        }
        val resolver = context.contentResolver
        val uri = resolver.insert(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, values)
            ?: throw IOException("MediaStore rejected the Cutlyra export")

        try {
            val output = resolver.openOutputStream(uri, "w")
                ?: throw IOException("MediaStore failed to open the export destination")
            output.use { stream ->
                source.inputStream().use { input -> input.copyTo(stream) }
                stream.flush()
            }
            val complete = ContentValues().apply {
                put(MediaStore.MediaColumns.IS_PENDING, 0)
            }
            if (resolver.update(uri, complete, null, null) != 1) {
                throw IOException("MediaStore could not finalize the Cutlyra export")
            }
        } catch (error: Exception) {
            try {
                resolver.delete(uri, null, null)
            } catch (_: Exception) {
                // Preserve the original cause. A pending item stays hidden.
            }
            throw error
        }
        return uri
    }
}
