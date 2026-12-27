package app.cutlyra.editor.export

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Threshold math and refusal copy for the global video-export free-storage
 * preflight. The estimate is: ceil((video bitrate + 192 kbps audio) * duration)
 * bytes, doubled for the temporary file plus the Gallery publication copy, plus
 * the same-partition processed-audio cache allowance, plus the shared 16 MiB
 * reserve.
 */
class ExportStoragePreflightTest {

    private val mib = 1024L * 1024L

    /** Encoded output counted twice. */
    private val copies = ExportStoragePreflight.PEAK_COPIES

    /** `cacheDir` PCM intermediates sharing the `/data` partition (D-027). */
    private val intermediates = ExportStoragePreflight.INTERMEDIATES_ALLOWANCE_BYTES

    /** Shared safety reserve. */
    private val reserve = ExportStoragePreflight.RESERVE_BYTES

    @Test
    fun required_bytes_cover_both_copies_plus_shared_reserve() {
        // 5 Mbps video + 192 kbps audio = 649,000 bytes/s; 10 s = 6,490,000 B.
        val required = ExportStoragePreflight.requiredBytes(
            bitrateBitsPerSecond = 5_000_000,
            durationUs = 10_000_000L,
        )
        assertEquals(copies * 6_490_000L + intermediates + reserve, required)
    }

    @Test
    fun same_partition_cache_intermediates_are_reserved() {
        // D-027: the preflight must cover the processed-audio PCM `.wav` files
        // that ProcessedAudioExport keeps in cacheDir under its own 64 MiB
        // budget, because cacheDir and the encoded output share /data. A run
        // that only budgeted the encoded output passed admission and then hit
        // ENOSPC while rendering audio.
        assertTrue(
            "allowance must cover the whole processed-audio disk budget",
            intermediates >= 64 * mib,
        )
        assertTrue("a safety reserve must remain on top", reserve > 0L)
        val required = ExportStoragePreflight.requiredBytes(5_000_000, 10_000_000L)
        val encodedOnly = copies * 6_490_000L + reserve
        assertEquals(
            "allowance must be added, not folded into the reserve",
            encodedOnly + intermediates,
            required,
        )
        // The old budget must now be refused: it cannot also hold the cache.
        assertNotNull(
            "space for the encoded output alone must no longer be admitted",
            ExportStoragePreflight.refusalMessage(encodedOnly, required),
        )
    }

    @Test
    fun allows_exact_threshold_and_refuses_one_byte_below() {
        val required = ExportStoragePreflight.requiredBytes(
            bitrateBitsPerSecond = 2_000_000,
            durationUs = 3_000_000L,
        )
        assertNull(ExportStoragePreflight.refusalMessage(required, required))
        assertNull(ExportStoragePreflight.refusalMessage(required + 1, required))
        val message = ExportStoragePreflight.refusalMessage(required - 1, required)
        assertNotNull("one byte below the requirement must be refused", message)
        assertTrue(message!!.startsWith("Not enough free storage to export this video"))
        assertTrue(message.contains("MB available, needs"))
        assertTrue(message.contains("Free some space and try again."))
    }

    @Test
    fun estimate_scales_with_duration_and_bitrate() {
        val short = ExportStoragePreflight.requiredBytes(4_000_000, 10_000_000L)
        val long = ExportStoragePreflight.requiredBytes(4_000_000, 20_000_000L)
        val high = ExportStoragePreflight.requiredBytes(8_000_000, 10_000_000L)
        // Doubling duration doubles the encoded part, not the fixed parts.
        assertEquals(
            copies * (short - intermediates - reserve) + intermediates + reserve,
            long,
        )
        assertTrue("higher bitrate must need more space", high > short)
    }

    @Test
    fun zero_or_negative_inputs_still_require_the_reserve() {
        assertEquals(
            intermediates + reserve,
            ExportStoragePreflight.requiredBytes(0, 0L),
        )
        assertEquals(
            intermediates + reserve,
            ExportStoragePreflight.requiredBytes(-1, -1L),
        )
    }

    @Test
    fun absurd_inputs_saturate_instead_of_overflowing() {
        val required = ExportStoragePreflight.requiredBytes(
            bitrateBitsPerSecond = Int.MAX_VALUE,
            durationUs = Long.MAX_VALUE,
        )
        assertEquals(Long.MAX_VALUE, required)
        val message = ExportStoragePreflight.refusalMessage(4L * 1024L * 1024L * 1024L, required)
        assertNotNull("an impossible requirement must refuse, not wrap to a small number", message)
    }

    /**
     * D-036: `availableBytes` used to fall back to `Long.MAX_VALUE`, so a failed
     * measurement read as "unlimited space" and the gate silently admitted an
     * export that needed twice the free space. A check that cannot measure must
     * fail closed.
     */
    @Test
    fun unmeasurable_directory_fails_closed_instead_of_reporting_unlimited_space() {
        ExportStoragePreflight.freeBytesOverrideForTest = null
        val available = ExportStoragePreflight.availableBytes(
            File("this-path-cannot-be-measured-by-statfs"),
        )
        assertNotEquals(
            "a failed measurement must never read as unlimited space",
            Long.MAX_VALUE,
            available,
        )
        assertEquals(0L, available)
        // And 0 available must produce an ordinary refusal for any real request.
        val required = ExportStoragePreflight.requiredBytes(20_000_000, 1_200_000_000L)
        assertNotNull(ExportStoragePreflight.refusalMessage(available, required))
    }

    /**
     * D-036 follow-up: the caller passes the export OUTPUT file, which does not
     * exist until the encoder creates it. `StatFs` throws on a missing path, so
     * measuring the file directly failed on every real export - first as
     * "unlimited space" (the gate never refused) and then, once fail-closed, as
     * "0 bytes free" (the gate refused everything). Measure the partition via
     * the nearest existing ancestor instead.
     */
    @Test
    fun a_not_yet_created_output_file_is_measured_through_its_existing_parent() {
        val parent = kotlin.io.path.createTempDirectory("preflight").toFile()
        try {
            val notCreated = File(File(parent, "exports"), "export-abc.mp4")
            assertTrue("precondition: the output file must not exist", !notCreated.exists())

            val ancestor = ExportStoragePreflight.existingAncestor(notCreated)

            assertEquals(
                "the nearest existing ancestor is the partition to measure",
                parent.absoluteFile,
                ancestor.absoluteFile,
            )
        } finally {
            parent.deleteRecursively()
        }
    }

    @Test
    fun an_existing_directory_is_measured_as_itself() {
        val dir = kotlin.io.path.createTempDirectory("preflight2").toFile()
        try {
            assertEquals(dir.absoluteFile, ExportStoragePreflight.existingAncestor(dir).absoluteFile)
        } finally {
            dir.deleteRecursively()
        }
    }
}
