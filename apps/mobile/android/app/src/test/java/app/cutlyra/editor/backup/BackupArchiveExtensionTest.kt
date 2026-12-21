package app.cutlyra.editor.backup

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Archive manifest `extension` validation: the extension is appended to a
 * generated media file name on restore, so a crafted manifest must not inject
 * path separators or an absolute path through it.
 */
class BackupArchiveExtensionTest {
    @Test
    fun accepts_normal_media_extensions() {
        for (ext in listOf(".mp4", ".webm", ".m4a", ".jpg", ".png", ".a", ".b-c")) {
            assertTrue("expected $ext to be accepted", BackupArchive.isSafeExtension(ext))
        }
    }

    @Test
    fun rejects_path_separators_absolute_paths_and_empty_extensions() {
        for (ext in listOf(
            "",
            ".",
            "mp4",
            "/absolute",
            "../up",
            ".a/b",
            ".a\\b",
            ".a\u0000b",
            "." + "a".repeat(16),
        )) {
            assertFalse("expected ${ext.take(24)} to be rejected", BackupArchive.isSafeExtension(ext))
        }
    }
}
