package app.cutlyra.editor.export

import android.content.Context
import android.net.Uri
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.cutlyra.editor.backup.BackupArchive
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.security.MessageDigest
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

/**
 * A crafted backup archive must be rejected when its manifest tries to smuggle
 * an absolute path or path separator through the media file `extension` field.
 * The import must fail before writing any media file.
 */
@RunWith(AndroidJUnit4::class)
class BackupArchiveSecurityInstrumentedTest {
    private lateinit var context: Context
    private lateinit var workDir: File
    private lateinit var archiveFile: File

    @Before
    fun setUp() {
        context = ApplicationProvider.getApplicationContext()
        workDir = File(context.cacheDir, "backup_security_${System.nanoTime()}").apply { mkdirs() }
        archiveFile = File(workDir, "crafted.cutlyra-backup")
    }

    @After
    fun tearDown() {
        workDir.deleteRecursively()
    }

    private fun sha256(bytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

    @Test
    fun rejects_manifest_extension_with_path_separator_before_writing() {
        val projectJson = """{"metadata":{"id":"proj-crafted","name":"Crafted"}}"""
        val projectBytes = projectJson.toByteArray(Charsets.UTF_8)
        val mediaBytes = byteArrayOf(1, 2, 3, 4)
        val projectPath = "data/proj-crafted/project.json"
        val mediaPath = "data/proj-crafted/media/a1/proxy.mp4"

        val manifest = JSONObject().apply {
            put("format", "cutlyra-backup")
            put("formatVersion", 1)
            put("appVersion", "instrumentation")
            put("createdAt", "2026-01-01T00:00:00Z")
            put("projects", JSONArray().put(JSONObject().apply {
                put("id", "proj-crafted")
                put("name", "Crafted")
                put("projectEntry", JSONObject().apply {
                    put("path", projectPath)
                    put("sizeBytes", projectBytes.size.toLong())
                    put("sha256", sha256(projectBytes))
                })
                put("assets", JSONArray().put(JSONObject().apply {
                    put("id", "a1")
                    put("name", "clip.mp4")
                    put("type", "video")
                    put("sizeBytes", mediaBytes.size.toLong())
                    put("lastModified", 0L)
                    put("files", JSONArray().put(JSONObject().apply {
                        put("role", "proxy")
                        put("path", mediaPath)
                        put("sizeBytes", mediaBytes.size.toLong())
                        put("sha256", sha256(mediaBytes))
                        // Absolute path injection attempt.
                        put("extension", "/../files/evil")
                    }))
                }))
            }))
        }

        ZipOutputStream(archiveFile.outputStream()).use { zip ->
            zip.putNextEntry(ZipEntry("manifest.json"))
            zip.write(manifest.toString().toByteArray(Charsets.UTF_8))
            zip.closeEntry()
            zip.putNextEntry(ZipEntry(projectPath))
            zip.write(projectBytes)
            zip.closeEntry()
            zip.putNextEntry(ZipEntry(mediaPath))
            zip.write(mediaBytes)
            zip.closeEntry()
        }

        try {
            BackupArchive.import(context, Uri.fromFile(archiveFile))
            fail("crafted archive with path-like extension must be rejected")
        } catch (expected: BackupArchive.ArchiveException) {
            assertEquals("CORRUPT_ARCHIVE", expected.code)
        }

        // No file containing the injected path was created in the app's
        // files directory or in custody.
        val injected = File(context.filesDir, "evil")
        assertFalse("crafted extension must not write files/evil", injected.exists())
        val injectedNoBackup = File(context.noBackupFilesDir, "evil")
        assertFalse("crafted extension must not write no_backup/evil", injectedNoBackup.exists())
    }
}
