package app.cutlyra.editor.export

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Threshold math and refusal copy for the global video-export free-storage
 * preflight. The estimate is: ceil((video bitrate + 192 kbps audio) * duration)
 * bytes, doubled for the temporary file plus the Gallery publication copy,
 * plus the shared 16 MiB reserve.
 */
class ExportStoragePreflightTest {

    private val mib = 1024L * 1024L

    @Test
    fun required_bytes_cover_both_copies_plus_shared_reserve() {
        // 5 Mbps video + 192 kbps audio = 649,000 bytes/s; 10 s = 6,490,000 B.
        val required = ExportStoragePreflight.requiredBytes(
            bitrateBitsPerSecond = 5_000_000,
            durationUs = 10_000_000L,
        )
        assertEquals(2 * 6_490_000L + 16 * mib, required)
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
        // Doubling duration doubles the encoded part, not the fixed reserve.
        assertEquals(
            2 * (short - 16 * mib) + 16 * mib,
            long,
        )
        assertTrue("higher bitrate must need more space", high > short)
    }

    @Test
    fun zero_or_negative_inputs_still_require_the_reserve() {
        assertEquals(
            16 * mib,
            ExportStoragePreflight.requiredBytes(0, 0L),
        )
        assertEquals(
            16 * mib,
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
}
