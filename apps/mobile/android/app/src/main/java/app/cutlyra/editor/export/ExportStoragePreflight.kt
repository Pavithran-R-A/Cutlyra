package app.cutlyra.editor.export

import android.os.StatFs
import java.io.File

/**
 * Global free-storage admission for every native video export.
 *
 * Before this check existed, only the still-proxy materializer and the
 * noise-reduction pre-pass refused a full disk. A plain video export started
 * encoding with no storage admission at all, so a full device could fail
 * halfway through the encode or during Gallery publication with an encoder or
 * I/O error instead of one clear message before any work began.
 *
 * Threshold derivation (no invented constant):
 *  - ENCODED SIZE: [app.cutlyra.editor.edl.EdlOutput.bitrate] is the export
 *    sheet's video bitrate preset (2/5/10/20 Mbps). The AAC audio track adds
 *    at most about 192 kbps, so the estimate uses `bitrate + 192_000` bits/s
 *    over the expected output duration (rounded up).
 *  - PEAK COPIES: Media3 writes the temporary MP4 into
 *    `noBackupFilesDir/exports`; [GalleryExportPublisher.publish] then
 *    COPIES that file into MediaStore on the same `/data` partition before the
 *    temporary file is deleted, so two full copies can exist at peak.
 *  - RESERVE: 16 MiB, the same reserve [StillProxyMaterializer] and
 *    [app.cutlyra.editor.export.audio.ProcessedAudioExport] already use for
 *    the same partition (headroom for the muxer index, rename and filesystem
 *    overhead).
 */
object ExportStoragePreflight {
    /** Shared 16 MiB reserve used by the existing per-feature storage checks. */
    const val RESERVE_BYTES = 16L * 1024L * 1024L

    /** Upper allowance for the AAC audio track next to the video bitrate. */
    const val AUDIO_BITRATE_ALLOWANCE_BPS = 192_000L

    /** Temporary output + Gallery publication copy coexist on `/data`. */
    const val PEAK_COPIES = 2L

    /**
     * Peak bytes this export's own same-partition intermediates can hold
     * *outside* the encoded output.
     *
     * [app.cutlyra.editor.export.audio.ProcessedAudioExport] keeps PCM `.wav`
     * renderings in `cacheDir` under a 64 MiB disk budget, and `cacheDir` lives
     * on the same `/data` partition as `noBackupFilesDir/exports` and the
     * MediaStore copy. The preflight used to count only the encoded output, so
     * a run could pass admission and then hit ENOSPC while writing a
     * processed-audio intermediate (D-027). 64 MiB is that budget verbatim, so
     * the estimate can never under-count what the directory is allowed to hold.
     */
    const val INTERMEDIATES_ALLOWANCE_BYTES = 64L * 1024L * 1024L

    /**
     * Test-only override so the instrumentation suite can simulate a
     * low-storage device without filling the emulator disk. Always `null`
     * in production.
     */
    internal var freeBytesOverrideForTest: Long? = null

    /**
     * Bytes that must be free on the export partition for a clip whose
     * output video bitrate is [bitrateBitsPerSecond] and whose compressed
     * timeline duration is [durationUs] microseconds. Saturates at
     * [Long.MAX_VALUE] instead of overflowing.
     *
     * Counts the encoded output twice (temporary file + Gallery copy), the
     * same-partition cache intermediates ([INTERMEDIATES_ALLOWANCE_BYTES]) and
     * the safety reserve.
     */
    fun requiredBytes(bitrateBitsPerSecond: Int, durationUs: Long): Long {
        val bitsPerSecond =
            bitrateBitsPerSecond.coerceAtLeast(0).toLong() + AUDIO_BITRATE_ALLOWANCE_BPS
        val bytesPerSecond = (bitsPerSecond + 7L) / 8L
        val duration = durationUs.coerceAtLeast(0L)
        val encodedBytes = ceilDiv(saturatingMultiply(bytesPerSecond, duration), 1_000_000L)
        return saturatingAdd(
            saturatingAdd(
                saturatingMultiply(encodedBytes, PEAK_COPIES),
                INTERMEDIATES_ALLOWANCE_BYTES,
            ),
            RESERVE_BYTES,
        )
    }

    /** Available bytes on the filesystem that holds [directory]. */
    fun availableBytes(directory: File): Long =
        freeBytesOverrideForTest ?: runCatching {
            StatFs(directory.absolutePath).availableBytes
        }.getOrDefault(Long.MAX_VALUE)

    /**
     * Returns a user-facing refusal sentence when [freeBytes] cannot cover
     * [requiredBytes], or `null` when the export may start.
     */
    fun refusalMessage(freeBytes: Long, requiredBytes: Long): String? {
        if (freeBytes >= requiredBytes) return null
        return "Not enough free storage to export this video " +
            "(${toMegabytes(freeBytes)} MB available, needs ${toMegabytes(requiredBytes)} MB). " +
            "Free some space and try again."
    }

    private fun ceilDiv(value: Long, divisor: Long): Long =
        if (value == Long.MAX_VALUE) Long.MAX_VALUE else (value + divisor - 1L) / divisor

    private fun saturatingMultiply(a: Long, b: Long): Long {
        if (a <= 0L || b <= 0L) return 0L
        if (a > Long.MAX_VALUE / b) return Long.MAX_VALUE
        return a * b
    }

    private fun saturatingAdd(a: Long, b: Long): Long =
        if (a > Long.MAX_VALUE - b) Long.MAX_VALUE else a + b

    private fun toMegabytes(bytes: Long): Long {
        if (bytes <= 0L) return 0L
        if (bytes > Long.MAX_VALUE - 1_048_575L) return Long.MAX_VALUE / 1_048_576L + 1L
        return (bytes + 1_048_575L) / 1_048_576L
    }
}
