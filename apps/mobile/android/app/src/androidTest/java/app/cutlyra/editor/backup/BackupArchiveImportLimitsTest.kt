package app.cutlyra.editor.backup

import android.content.Context
import android.net.Uri
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.security.MessageDigest
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

@RunWith(AndroidJUnit4::class)
class BackupArchiveImportLimitsTest {
    private lateinit var context: Context
    private lateinit var workDir: File
    private lateinit var archiveFile: File

    @Before
    fun setUp() {
        context = ApplicationProvider.getApplicationContext()
        workDir = File(context.cacheDir, "backup_limits_${System.nanoTime()}").apply { mkdirs() }
        archiveFile = File(workDir, "crafted.cutlyra-backup")
    }

    @After
    fun tearDown() {
        workDir.deleteRecursively()
    }

    private fun sha256(bytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

    private fun buildArchive(manifest: JSONObject, entries: Map<String, ByteArray>): File {
        ZipOutputStream(archiveFile.outputStream()).use { zip ->
            zip.putNextEntry(ZipEntry("manifest.json"))
            zip.write(manifest.toString().toByteArray(Charsets.UTF_8))
            zip.closeEntry()
            for ((path, bytes) in entries) {
                zip.putNextEntry(ZipEntry(path))
                zip.write(bytes)
                zip.closeEntry()
            }
        }
        return archiveFile
    }

    private fun baseManifest(projectPath: String, projectBytes: ByteArray, mediaPath: String, mediaBytes: ByteArray, ext: String = ".mp4"): JSONObject =
        JSONObject().apply {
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
                        put("extension", ext)
                    }))
                }))
            }))
        }

    @Test
    fun rejects_malformed_manifest_json() {
        ZipOutputStream(archiveFile.outputStream()).use { zip ->
            zip.putNextEntry(ZipEntry("manifest.json"))
            zip.write("not json".toByteArray(Charsets.UTF_8))
            zip.closeEntry()
        }
        try {
            BackupArchive.import(context, Uri.fromFile(archiveFile))
            fail("expected rejection")
        } catch (e: BackupArchive.ArchiveException) {
            assertEquals("CORRUPT_ARCHIVE", e.code)
        }
    }

    @Test
    fun rejects_malformed_metadata() {
        val projectJson = """{"metadata":{"id":"proj-crafted","name":"Crafted"}}"""
        val projectBytes = projectJson.toByteArray(Charsets.UTF_8)
        val mediaBytes = byteArrayOf(1, 2, 3)
        val projectPath = "data/proj-crafted/project.json"
        val mediaPath = "data/proj-crafted/media/a1/proxy.mp4"
        // manifest missing appVersion/createdAt -> malformed metadata
        val manifest = JSONObject().apply {
            put("format", "cutlyra-backup")
            put("formatVersion", 1)
            put("projects", JSONArray().put(JSONObject().apply {
                put("id", "proj-crafted")
                put("name", "Crafted")
                put("projectEntry", JSONObject().apply {
                    put("path", projectPath)
                    put("sizeBytes", projectBytes.size.toLong())
                    put("sha256", sha256(projectBytes))
                })
                put("assets", JSONArray())
            }))
        }
        buildArchive(manifest, mapOf(projectPath to projectBytes, mediaPath to mediaBytes))
        try {
            BackupArchive.import(context, Uri.fromFile(archiveFile))
            fail("expected rejection")
        } catch (e: BackupArchive.ArchiveException) {
            assertEquals("CORRUPT_ARCHIVE", e.code)
        }
    }

    @Test
    fun rejects_oversized_manifest_via_limits() {
        val projectJson = """{"metadata":{"id":"proj-crafted","name":"Crafted"}}"""
        val projectBytes = projectJson.toByteArray(Charsets.UTF_8)
        val mediaBytes = byteArrayOf(1, 2, 3)
        val projectPath = "data/proj-crafted/project.json"
        val mediaPath = "data/proj-crafted/media/a1/proxy.mp4"
        val manifest = baseManifest(projectPath, projectBytes, mediaPath, mediaBytes)
        val archive = buildArchive(manifest, mapOf(projectPath to projectBytes, mediaPath to mediaBytes))
        val limits = BackupArchive.Limits(maxManifestBytes = 8)
        try {
            BackupArchive.import(context, Uri.fromFile(archive), limits)
            fail("expected rejection")
        } catch (e: BackupArchive.ArchiveException) {
            assertEquals("CORRUPT_ARCHIVE", e.code)
        }
    }

    @Test
    fun rejects_oversized_project_json_via_limits() {
        val projectJson = """{"metadata":{"id":"proj-crafted","name":"Crafted"}}"""
        val projectBytes = projectJson.toByteArray(Charsets.UTF_8)
        val mediaBytes = byteArrayOf(1, 2, 3)
        val projectPath = "data/proj-crafted/project.json"
        val mediaPath = "data/proj-crafted/media/a1/proxy.mp4"
        val manifest = baseManifest(projectPath, projectBytes, mediaPath, mediaBytes)
        val archive = buildArchive(manifest, mapOf(projectPath to projectBytes, mediaPath to mediaBytes))
        val limits = BackupArchive.Limits(maxProjectJsonBytes = 4)
        try {
            BackupArchive.import(context, Uri.fromFile(archive), limits)
            fail("expected rejection")
        } catch (e: BackupArchive.ArchiveException) {
            assertEquals("CORRUPT_ARCHIVE", e.code)
        }
    }

    @Test
    fun rejects_oversized_individual_entry_via_limits() {
        val projectJson = """{"metadata":{"id":"proj-crafted","name":"Crafted"}}"""
        val projectBytes = projectJson.toByteArray(Charsets.UTF_8)
        val mediaBytes = byteArrayOf(1, 2, 3, 4, 5)
        val projectPath = "data/proj-crafted/project.json"
        val mediaPath = "data/proj-crafted/media/a1/proxy.mp4"
        val manifest = baseManifest(projectPath, projectBytes, mediaPath, mediaBytes)
        val archive = buildArchive(manifest, mapOf(projectPath to projectBytes, mediaPath to mediaBytes))
        val limits = BackupArchive.Limits(maxEntryBytes = 2)
        try {
            BackupArchive.import(context, Uri.fromFile(archive), limits)
            fail("expected rejection")
        } catch (e: BackupArchive.ArchiveException) {
            assertEquals("CORRUPT_ARCHIVE", e.code)
        }
    }

    @Test
    fun rejects_too_many_entries_via_limits() {
        val projectJson = """{"metadata":{"id":"proj-crafted","name":"Crafted"}}"""
        val projectBytes = projectJson.toByteArray(Charsets.UTF_8)
        val mediaBytes = byteArrayOf(1, 2, 3)
        val projectPath = "data/proj-crafted/project.json"
        val mediaPath = "data/proj-crafted/media/a1/proxy.mp4"
        val manifest = baseManifest(projectPath, projectBytes, mediaPath, mediaBytes)
        val archive = buildArchive(manifest, mapOf(projectPath to projectBytes, mediaPath to mediaBytes))
        // manifest + project + media = 3 entries; cap at 2
        val limits = BackupArchive.Limits(maxEntryCount = 2)
        try {
            BackupArchive.import(context, Uri.fromFile(archive), limits)
            fail("expected rejection")
        } catch (e: BackupArchive.ArchiveException) {
            assertEquals("CORRUPT_ARCHIVE", e.code)
        }
    }

    @Test
    fun rejects_aggregate_limit_via_limits() {
        val projectJson = """{"metadata":{"id":"proj-crafted","name":"Crafted"}}"""
        val projectBytes = projectJson.toByteArray(Charsets.UTF_8)
        val mediaBytes = byteArrayOf(1, 2, 3, 4, 5)
        val projectPath = "data/proj-crafted/project.json"
        val mediaPath = "data/proj-crafted/media/a1/proxy.mp4"
        val manifest = baseManifest(projectPath, projectBytes, mediaPath, mediaBytes)
        val archive = buildArchive(manifest, mapOf(projectPath to projectBytes, mediaPath to mediaBytes))
        val limits = BackupArchive.Limits(maxTotalBytes = 4)
        try {
            BackupArchive.import(context, Uri.fromFile(archive), limits)
            fail("expected rejection")
        } catch (e: BackupArchive.ArchiveException) {
            assertEquals("CORRUPT_ARCHIVE", e.code)
        }
    }

    @Test
    fun rejects_path_traversal_entry() {
        ZipOutputStream(archiveFile.outputStream()).use { zip ->
            zip.putNextEntry(ZipEntry("../escape.txt"))
            zip.write(byteArrayOf(1, 2, 3))
            zip.closeEntry()
        }
        try {
            BackupArchive.import(context, Uri.fromFile(archiveFile))
            fail("expected rejection")
        } catch (e: BackupArchive.ArchiveException) {
            assertEquals("CORRUPT_ARCHIVE", e.code)
        }
    }

    @Test
    fun valid_archive_imports_normally() {
        val projectJson = """{"metadata":{"id":"proj-crafted","name":"Crafted"}}"""
        val projectBytes = projectJson.toByteArray(Charsets.UTF_8)
        val mediaBytes = byteArrayOf(1, 2, 3, 4)
        val projectPath = "data/proj-crafted/project.json"
        val mediaPath = "data/proj-crafted/media/a1/proxy.mp4"
        val manifest = baseManifest(projectPath, projectBytes, mediaPath, mediaBytes)
        buildArchive(manifest, mapOf(projectPath to projectBytes, mediaPath to mediaBytes))
        val result = BackupArchive.import(context, Uri.fromFile(archiveFile))
        assertEquals("proj-crafted", JSONObject(result.projectJson).getJSONObject("metadata").getString("id"))
        assertTrue(result.restoredFiles.isNotEmpty())
    }

    @Test
    fun valid_at_exact_limit() {
        val projectJson = """{"metadata":{"id":"proj-crafted","name":"Crafted"}}"""
        val projectBytes = projectJson.toByteArray(Charsets.UTF_8)
        val mediaBytes = byteArrayOf(1, 2, 3)
        val projectPath = "data/proj-crafted/project.json"
        val mediaPath = "data/proj-crafted/media/a1/proxy.mp4"
        val manifest = baseManifest(projectPath, projectBytes, mediaPath, mediaBytes)
        val archive = buildArchive(manifest, mapOf(projectPath to projectBytes, mediaPath to mediaBytes))
        // limits exactly allow the archive's actual counts/sizes
        val limits = BackupArchive.Limits(
            maxEntryCount = 10,
            maxEntryBytes = 100000L,
            maxTotalBytes = 100000L,
            maxManifestBytes = 100000L,
            maxProjectJsonBytes = 100000L,
        )
        val result = BackupArchive.import(context, Uri.fromFile(archive), limits)
        assertTrue(result.restoredFiles.isNotEmpty())
    }
}
