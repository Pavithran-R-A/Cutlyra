package app.cutlyra.editor.backup

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * JVM-level checks for D-019 archive hardening helpers. Import-level behavior
 * (streaming, caps) is covered by the instrumented suite because it needs an
 * Android Context.
 */
class BackupArchiveLimitsJvmTest {
    @Test
    fun constants_are_documented_and_sane() {
        assertTrue(BackupArchive.MAX_ENTRY_COUNT > 0)
        assertTrue(BackupArchive.MAX_ENTRY_BYTES >= 1024)
        assertTrue(BackupArchive.MAX_TOTAL_BYTES >= BackupArchive.MAX_ENTRY_BYTES)
        assertTrue(BackupArchive.MAX_MANIFEST_BYTES >= 1024)
        assertTrue(BackupArchive.MAX_PROJECT_JSON_BYTES >= BackupArchive.MAX_MANIFEST_BYTES)
    }

    @Test
    fun verifySafePath_rejects_traversal_and_unsafe() {
        for (p in listOf("", "../x", "/abs", "a\\b", "a\u0000b", "C:/x", "a/../b")) {
            try {
                BackupArchive.verifySafePath(p)
                throw AssertionError("expected rejection for $p")
            } catch (e: BackupArchive.ArchiveException) {
                assertEquals("CORRUPT_ARCHIVE", e.code)
            }
        }
        // legitimate
        BackupArchive.verifySafePath("data/proj/media/a1/proxy.mp4")
        BackupArchive.verifySafePath("manifest.json")
    }

    @Test
    fun isSafeExtension_boundaries() {
        assertTrue(BackupArchive.isSafeExtension(".ab"))
        assertFalse(BackupArchive.isSafeExtension("." + "a".repeat(16)))
    }
}
