package app.cutlyra.editor.export

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

/**
 * Attempt-owned still-preparation directories: each attempt gets a unique
 * directory, cleanup deletes exactly that directory, and the sweep removes
 * only abandoned (aged, unowned) attempt directories left by a dead
 * process — never a live attempt's directory and never an output file.
 */
class ExportWorkspaceAttemptDirTest {

    @get:Rule
    val temp = TemporaryFolder()

    private fun agedDir(root: File, name: String, ageMs: Long): File {
        val dir = File(root, name).apply { mkdirs() }
        File(dir, "still-0.png").writeText("png")
        assertTrue("could not age $name", dir.setLastModified(System.currentTimeMillis() - ageMs))
        return dir
    }

    @Test
    fun attempt_dirs_are_unique_per_attempt() {
        val root = temp.newFolder("exports")
        val first = ExportWorkspace.createAttemptDir(root)
        val second = ExportWorkspace.createAttemptDir(root)
        assertTrue(first != second)
        assertTrue(ExportWorkspace.isManagedAttemptDir(first))
        assertTrue(ExportWorkspace.isManagedAttemptDir(second))
        assertTrue(first.isDirectory)
    }

    @Test
    fun delete_attempt_dir_removes_only_that_directory() {
        val root = temp.newFolder("exports")
        val mine = ExportWorkspace.createAttemptDir(root)
        val other = ExportWorkspace.createAttemptDir(root)
        File(mine, "still-0.png").writeText("png")
        File(other, "still-0.png").writeText("png")

        ExportWorkspace.deleteAttemptDir(mine)

        assertFalse(mine.exists())
        assertTrue("a newer attempt's directory must survive", other.exists())
        assertTrue(File(other, "still-0.png").exists())
    }

    @Test
    fun sweep_removes_aged_abandoned_attempt_dirs_only() {
        val root = temp.newFolder("exports")
        val abandoned = agedDir(root, "still-abandoned", 5 * 60_000L)
        val fresh = agedDir(root, "still-fresh", 500L)
        val output = File(root, "export-old.mp4").apply { writeText("partial") }
        assertTrue(output.setLastModified(System.currentTimeMillis() - 5 * 60_000L))

        val removed = ExportWorkspace.sweepAttemptDirs(root)

        assertEquals(listOf(abandoned.name), removed.map { it.name })
        assertFalse(abandoned.exists())
        assertTrue(fresh.exists())
        assertTrue("attempt-dir sweep must never touch outputs", output.exists())
    }

    @Test
    fun an_owned_attempt_dir_survives_the_sweep_until_released() {
        val root = temp.newFolder("exports")
        val live = agedDir(root, "still-live", 30 * 60_000L)
        ExportWorkspace.claim(live)
        try {
            assertEquals(emptyList<File>(), ExportWorkspace.sweepAttemptDirs(root))
            assertTrue(live.exists())
        } finally {
            ExportWorkspace.release(live)
        }
        val removed = ExportWorkspace.sweepAttemptDirs(root)
        assertEquals(listOf(live.name), removed.map { it.name })
        assertFalse(live.exists())
    }

    @Test
    fun unrelated_directories_are_never_attempt_dirs() {
        val root = temp.newFolder("exports")
        val other = File(root, "profiles").apply { mkdirs() }
        assertFalse(ExportWorkspace.isManagedAttemptDir(other))
        assertEquals(emptyList<File>(), ExportWorkspace.sweepAttemptDirs(root))
        assertTrue(other.exists())
    }
}
