package app.cutlyra.editor.export

import java.io.File
import org.junit.After
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * D-036: the export's free-storage admission must FAIL CLOSED.
 *
 * These drive [ExportStorageAdmission.refusalFor] - the exact function
 * [Media3Exporter] calls before any render or encode work - rather than only the
 * `requiredBytes` / `refusalMessage` helpers. The historical bug lived in the
 * wiring around those helpers: `runCatching { ... }.getOrNull()` returned the
 * same `null` that means "there is enough space", and
 * `availableBytes` returned `Long.MAX_VALUE` when `StatFs` could not measure.
 * Neither was covered, so both suites stayed green while a 1200 s export
 * requiring 6.14 GB was admitted with 2.91 GB free on the POCO.
 *
 * `android.os.StatFs` is not mocked under JVM unit tests, so calling
 * `availableBytes` here throws - which is precisely the failure mode that used
 * to read as "unlimited space".
 */
class ExportStorageAdmissionTest {

    private val probe = File("app-private-exports")

    @After
    fun clearOverride() {
        ExportStoragePreflight.freeBytesOverrideForTest = null
    }

    @Test
    fun unmeasurable_free_space_is_refused_not_treated_as_unlimited() {
        ExportStoragePreflight.freeBytesOverrideForTest = null

        val refusal = ExportStorageAdmission.refusalFor(
            probe = probe,
            bitrateBitsPerSecond = 20_000_000,
            durationUs = 1_200_000_000L,
        )

        assertNotNull("a failed measurement must refuse the export", refusal)
        assertTrue(
            "0 available must produce the ordinary shortage sentence",
            refusal!!.contains("Not enough free storage"),
        )
    }

    @Test
    fun measured_and_sufficient_space_is_allowed() {
        ExportStoragePreflight.freeBytesOverrideForTest = Long.MAX_VALUE

        assertNull(
            ExportStorageAdmission.refusalFor(probe, 20_000_000, 1_200_000_000L),
        )
    }

    @Test
    fun one_byte_below_the_requirement_is_refused() {
        val required = ExportStoragePreflight.requiredBytes(
            bitrateBitsPerSecond = 20_000_000,
            durationUs = 1_200_000_000L,
        )
        ExportStoragePreflight.freeBytesOverrideForTest = required - 1L

        assertNotNull(ExportStorageAdmission.refusalFor(probe, 20_000_000, 1_200_000_000L))

        ExportStoragePreflight.freeBytesOverrideForTest = required
        assertNull(
            "exactly enough space must be admitted",
            ExportStorageAdmission.refusalFor(probe, 20_000_000, 1_200_000_000L),
        )
    }

    /**
     * The POCO measurement, replayed: 2.91 GB free against a 6.14 GB
     * requirement was admitted by the old code.
     */
    @Test
    fun the_measured_poco_case_is_refused() {
        ExportStoragePreflight.freeBytesOverrideForTest = 2_913_000_000L

        val refusal = ExportStorageAdmission.refusalFor(probe, 20_000_000, 1_200_000_000L)

        assertNotNull("the POCO case must refuse", refusal)
        assertTrue(refusal!!.contains("Free some space"))
    }
}
