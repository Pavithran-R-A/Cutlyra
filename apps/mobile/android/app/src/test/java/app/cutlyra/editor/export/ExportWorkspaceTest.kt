package app.cutlyra.editor.export

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

/**
 * Export staging area ownership: abandoned outputs (left by an unhandled
 * process death) are removed on the next export, while the live export's own
 * file, a fresh file still being written, and unrelated names survive.
 */
class ExportWorkspaceTest {

    @get:Rule
    val temp = TemporaryFolder()

    private fun aged(root: File, name: String, ageMs: Long): File {
        val file = File(root, name).apply { writeText("partial") }
        assertTrue("could not age $name", file.setLastModified(System.currentTimeMillis() - ageMs))
        return file
    }

    @Test
    fun creates_unique_managed_outputs() {
        val root = temp.newFolder("exports")
        val first = ExportWorkspace.createOutput(root, "mp4")
        val second = ExportWorkspace.createOutput(root, "mp4")
        assertTrue(first.name.startsWith("export-"))
        assertTrue(first.name.endsWith(".mp4"))
        assertTrue(first != second)
        assertTrue(ExportWorkspace.isManagedOutput(first))
        assertTrue(ExportWorkspace.isManagedOutput(File(root, "export-x.webm")))
        assertFalse(ExportWorkspace.isManagedOutput(File(root, "notes.txt")))
        assertFalse(ExportWorkspace.isManagedOutput(File(root, "export-x.mov")))
    }

    @Test
    fun removes_aged_abandoned_outputs_only() {
        val root = temp.newFolder("exports")
        val abandoned = aged(root, "export-abandoned.mp4", 5 * 60_000L)
        val abandonedWebm = aged(root, "export-abandoned.webm", 5 * 60_000L)
        val fresh = aged(root, "export-fresh.mp4", 500L)
        val unrelated = aged(root, "thumb.png", 5 * 60_000L)

        val removed = ExportWorkspace.sweepAbandoned(root, keep = null)

        assertEquals(listOf(abandoned.name, abandonedWebm.name).sorted(), removed.map { it.name }.sorted())
        assertFalse(abandoned.exists())
        assertFalse(abandonedWebm.exists())
        assertTrue(fresh.exists())
        assertTrue(unrelated.exists())
    }

    @Test
    fun never_removes_the_live_export() {
        val root = temp.newFolder("exports")
        val live = aged(root, "export-live.mp4", 10 * 60_000L)
        val abandoned = aged(root, "export-old.mp4", 10 * 60_000L)

        val removed = ExportWorkspace.sweepAbandoned(root, keep = live)

        assertEquals(listOf(abandoned.name), removed.map { it.name })
        assertTrue(live.exists())
        assertFalse(abandoned.exists())
    }

    /**
     * Ownership outranks age. A Gallery publication of a long export can take
     * minutes while a new export is already allowed to start; its file may be
     * far older than the age threshold and must still survive the sweep.
     */
    @Test
    fun an_owned_output_survives_any_sweep_until_it_is_released() {
        val root = temp.newFolder("exports")
        val publishing = aged(root, "export-publishing.mp4", 30 * 60_000L)
        ExportWorkspace.claim(publishing)
        try {
            assertTrue(ExportWorkspace.isOwned(publishing))
            assertEquals(emptyList<File>(), ExportWorkspace.sweepAbandoned(root, keep = null))
            assertTrue("an output still being published must never be swept", publishing.exists())
        } finally {
            ExportWorkspace.release(publishing)
        }
        assertFalse(ExportWorkspace.isOwned(publishing))
        // Once released, the same file is ordinary abandoned output again.
        assertEquals(listOf(publishing.name), ExportWorkspace.sweepAbandoned(root, keep = null).map { it.name })
        assertFalse(publishing.exists())
    }

    @Test
    fun ownership_is_per_file_not_per_directory() {
        val root = temp.newFolder("exports")
        val owned = aged(root, "export-owned.mp4", 5 * 60_000L)
        val abandoned = aged(root, "export-abandoned.mp4", 5 * 60_000L)
        ExportWorkspace.claim(owned)
        try {
            assertEquals(
                listOf(abandoned.name),
                ExportWorkspace.sweepAbandoned(root, keep = null).map { it.name },
            )
            assertTrue(owned.exists())
        } finally {
            ExportWorkspace.release(owned)
        }
    }

    @Test
    fun repeated_sweeps_are_idempotent() {
        val root = temp.newFolder("exports")
        aged(root, "export-one.mp4", 60_000L)
        assertEquals(1, ExportWorkspace.sweepAbandoned(root, keep = null).size)
        assertEquals(0, ExportWorkspace.sweepAbandoned(root, keep = null).size)
    }

    @Test
    fun missing_directory_is_not_an_error() {
        val missing = File(temp.root, "never-created")
        assertEquals(emptyList<File>(), ExportWorkspace.sweepAbandoned(missing, keep = null))
    }
}
