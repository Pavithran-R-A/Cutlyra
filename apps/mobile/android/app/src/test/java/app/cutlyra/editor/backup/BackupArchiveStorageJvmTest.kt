package app.cutlyra.editor.backup

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FilterInputStream
import java.io.IOException
import java.io.InputStream
import java.io.InterruptedIOException
import java.security.MessageDigest
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

/**
 * D-025 regression suite for restore storage admission (preflight + live
 * extraction guard), overflow-safe size math, cleanup, rollback and
 * preservation of existing projects.
 *
 * These run as plain JVM tests against [BackupArchive.importFromStream] with an
 * injected [BackupArchive.StorageCapacity] backed by the real temporary
 * directory, so no Android Context or real device storage is involved.
 */
class BackupArchiveStorageJvmTest {

    @get:Rule
    val temp = TemporaryFolder()

    private val mib = 1024L * 1024L

    // ------------------------------------------------------------------
    // Archive + filesystem helpers
    // ------------------------------------------------------------------

    private data class MediaEntry(
        val path: String,
        val role: String = "proxy",
        val extension: String = ".mp4",
        val bytes: ByteArray,
        val frameIndex: Int? = null,
    )

    private fun sha256(bytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

    private fun buildArchive(
        media: List<MediaEntry>,
        corruptPaths: Set<String> = emptySet(),
        projectJson: String = """{"metadata":{"id":"proj-1","name":"Test Project"}}""",
    ): ByteArray {
        val projectBytes = projectJson.toByteArray(Charsets.UTF_8)
        val files = JSONArray()
        for (m in media) {
            files.put(
                JSONObject().apply {
                    put("role", m.role)
                    put("path", m.path)
                    put("sizeBytes", m.bytes.size.toLong())
                    put(
                        "sha256",
                        if (m.path in corruptPaths) sha256(m.bytes + byteArrayOf(0)) else sha256(m.bytes),
                    )
                    put("extension", m.extension)
                    m.frameIndex?.let { put("frameIndex", it) }
                },
            )
        }
        val manifest = JSONObject().apply {
            put("format", "cutlyra-backup")
            put("formatVersion", 1)
            put("appVersion", "jvm-test")
            put("createdAt", "2026-01-01T00:00:00Z")
            put(
                "projects",
                JSONArray().put(
                    JSONObject().apply {
                        put("id", "proj-1")
                        put("name", "Test Project")
                        put(
                            "projectEntry",
                            JSONObject().apply {
                                put("path", "data/proj-1/project.json")
                                put("sizeBytes", projectBytes.size.toLong())
                                put("sha256", sha256(projectBytes))
                            },
                        )
                        put(
                            "assets",
                            JSONArray().put(
                                JSONObject().apply {
                                    put("id", "a1")
                                    put("name", "clip.mp4")
                                    put("type", "video")
                                    put("sizeBytes", media.sumOf { it.bytes.size.toLong() })
                                    put("lastModified", 0L)
                                    put("files", files)
                                },
                            ),
                        )
                    },
                ),
            )
        }
        val out = ByteArrayOutputStream()
        ZipOutputStream(out).use { zip ->
            zip.putNextEntry(ZipEntry("manifest.json"))
            zip.write(manifest.toString().toByteArray(Charsets.UTF_8))
            zip.closeEntry()
            zip.putNextEntry(ZipEntry("data/proj-1/project.json"))
            zip.write(projectBytes)
            zip.closeEntry()
            for (m in media) {
                zip.putNextEntry(ZipEntry(m.path))
                zip.write(m.bytes)
                zip.closeEntry()
            }
        }
        return out.toByteArray()
    }

    private fun randomBytes(size: Int, seed: Int = 7): ByteArray {
        val rnd = java.util.Random(seed.toLong())
        return ByteArray(size).also { rnd.nextBytes(it) }
    }

    /** Sum of file lengths under [root] (0 when it does not exist). */
    private fun usedBytes(root: File): Long {
        if (!root.exists()) return 0L
        var total = 0L
        root.walkTopDown().forEach { if (it.isFile) total += it.length() }
        return total
    }

    /** Constant free space, independent of what has been written. */
    private fun constantCapacity(free: Long): BackupArchive.StorageCapacity =
        BackupArchive.StorageCapacity { free }

    /** Models a real partition: free = [totalFree] - bytes currently under [root]. */
    private fun diskCapacity(root: File, totalFree: Long): BackupArchive.StorageCapacity =
        BackupArchive.StorageCapacity { totalFree - usedBytes(root) }

    private fun archiveException(expectedCode: String, block: () -> Unit): BackupArchive.ArchiveException {
        try {
            block()
        } catch (e: BackupArchive.ArchiveException) {
            assertEquals("unexpected ArchiveException code (message: ${e.message})", expectedCode, e.code)
            return e
        }
        fail("expected ArchiveException($expectedCode)")
        throw AssertionError("unreachable")
    }

    private fun stagingLeftovers(root: File): List<File> =
        File(root, "restore-staging").listFiles()?.toList().orEmpty()

    private fun seedExistingProject(root: File): Map<File, ByteArray> {
        val existing = linkedMapOf(
            File(root, "media/existing-project.mp4") to randomBytes(4096, seed = 99),
            File(root, "gif/existing-gif/frame-000.png") to randomBytes(512, seed = 100),
            File(root, "projects/existing-project.json") to """{"metadata":{"id":"existing"}}""".toByteArray(),
        )
        for ((file, bytes) in existing) {
            file.parentFile.mkdirs()
            file.writeBytes(bytes)
        }
        return existing
    }

    private fun assertExistingIntact(existing: Map<File, ByteArray>) {
        for ((file, bytes) in existing) {
            assertTrue("existing file was deleted: ${file.absolutePath}", file.isFile)
            assertArrayEquals("existing file was modified: ${file.absolutePath}", bytes, file.readBytes())
        }
    }

    // ------------------------------------------------------------------
    // Pure size math and refusal copy
    // ------------------------------------------------------------------

    @Test
    fun required_bytes_add_the_shared_reserve_without_overflow() {
        assertEquals(BackupArchive.IMPORT_RESERVE_BYTES, BackupArchive.importRequiredBytes(0L))
        assertEquals(BackupArchive.IMPORT_RESERVE_BYTES, BackupArchive.importRequiredBytes(-1L))
        assertEquals(BackupArchive.IMPORT_RESERVE_BYTES, BackupArchive.importRequiredBytes(Long.MIN_VALUE))
        assertEquals(4096L + BackupArchive.IMPORT_RESERVE_BYTES, BackupArchive.importRequiredBytes(4096L))
        assertEquals(Long.MAX_VALUE, BackupArchive.importRequiredBytes(Long.MAX_VALUE))
        assertEquals(Long.MAX_VALUE, BackupArchive.importRequiredBytes(Long.MAX_VALUE - 10L))
    }

    @Test
    fun refusal_allows_exact_threshold_and_refuses_one_byte_below() {
        val required = BackupArchive.importRequiredBytes(5 * mib)
        assertNull(BackupArchive.importStorageRefusal(required, required))
        assertNull(BackupArchive.importStorageRefusal(required + 1L, required))
        val detail = BackupArchive.importStorageRefusal(required - 1L, required)
        assertNotNull(detail)
        assertTrue(detail!!.contains("MB available"))
        assertTrue(detail.contains("MB needed"))
        assertTrue(detail.endsWith("Free some space and try again."))
    }

    @Test
    fun absurd_values_never_wrap_into_a_pass() {
        val required = BackupArchive.importRequiredBytes(Long.MAX_VALUE)
        assertEquals(Long.MAX_VALUE, required)
        assertNull(BackupArchive.importStorageRefusal(Long.MAX_VALUE, Long.MAX_VALUE))
        assertNotNull(BackupArchive.importStorageRefusal(Long.MAX_VALUE - 1L, Long.MAX_VALUE))
        assertNotNull(BackupArchive.importStorageRefusal(-5L, BackupArchive.IMPORT_RESERVE_BYTES))
        assertNotNull(BackupArchive.importStorageRefusal(Long.MIN_VALUE, Long.MAX_VALUE))
        // Message formatting must not overflow either.
        assertTrue(BackupArchive.toWholeMegabytes(Long.MAX_VALUE) > 0L)
        assertEquals(0L, BackupArchive.toWholeMegabytes(Long.MIN_VALUE))
        assertEquals(1L, BackupArchive.toWholeMegabytes(1L))
        assertEquals(1L, BackupArchive.toWholeMegabytes(mib))
        assertEquals(2L, BackupArchive.toWholeMegabytes(mib + 1L))
        val detail = BackupArchive.importStorageRefusal(4L * 1024L * mib, Long.MAX_VALUE)
        assertNotNull(detail)
        assertTrue(detail!!.contains("MB needed"))
    }

    // ------------------------------------------------------------------
    // Live streaming gate
    // ------------------------------------------------------------------

    @Test
    fun gate_meters_probes_and_aborts_before_the_reserve_is_spent() {
        val root = temp.newFolder("gate")
        val reserve = BackupArchive.IMPORT_RESERVE_BYTES
        val probes = ArrayDeque(listOf(reserve + 10_000L, reserve + 100L, reserve))
        val capacity = BackupArchive.StorageCapacity { probes.removeFirst() }
        val gate = BackupArchive.StreamingStorageGate(capacity, root, reserveBytes = reserve, maxAuthorizationBytes = 4 * mib)

        gate.beforeWrite(5_000L)
        gate.onWritten(5_000L)
        assertTrue("second small chunk must fit in the existing authorization", probes.size == 2)
        gate.beforeWrite(5_000L)
        gate.onWritten(5_000L)

        // Authorization exhausted: next write probes (second value: reserve + 100).
        gate.beforeWrite(50L)
        gate.onWritten(50L)
        gate.beforeWrite(50L)
        gate.onWritten(50L)
        assertTrue(probes.size == 1)

        // Now exactly at the reserve: not even one more byte may be written.
        val failure = archiveException("INSUFFICIENT_STORAGE") { gate.beforeWrite(1L) }
        assertTrue(failure.message!!.contains("safety margin"))
        assertTrue(failure.message!!.contains("Free some space and try again."))
        assertEquals(0, probes.size)
    }

    @Test
    fun gate_refuses_a_chunk_larger_than_headroom_above_the_reserve() {
        val root = temp.newFolder("gate-big-chunk")
        val reserve = BackupArchive.IMPORT_RESERVE_BYTES
        // 10 bytes above the reserve cannot cover a 64 KiB chunk.
        val gate = BackupArchive.StreamingStorageGate(constantCapacity(reserve + 10L), root)
        archiveException("INSUFFICIENT_STORAGE") { gate.beforeWrite(64 * 1024L) }
    }

    @Test
    fun gate_handles_unknown_capacity_and_absurd_values_without_overflow() {
        val root = temp.newFolder("gate-max")
        val gate = BackupArchive.StreamingStorageGate(constantCapacity(Long.MAX_VALUE), root)
        // 128 MiB through 64 KiB chunks on an "unbounded" capacity must neither
        // overflow nor refuse; authorization stays capped at the probe interval.
        repeat(2048) {
            gate.beforeWrite(64 * 1024L)
            gate.onWritten(64 * 1024L)
        }
        val hugeReserveGate = BackupArchive.StreamingStorageGate(
            storage = constantCapacity(Long.MAX_VALUE),
            destination = root,
            reserveBytes = Long.MAX_VALUE - 1L,
            maxAuthorizationBytes = 4 * mib,
        )
        archiveException("INSUFFICIENT_STORAGE") { hugeReserveGate.beforeWrite(64 * 1024L) }
    }

    // ------------------------------------------------------------------
    // End-to-end import lifecycle
    // ------------------------------------------------------------------

    @Test
    fun adequate_space_imports_and_commits_every_file() {
        val root = temp.newFolder("adequate")
        val media = randomBytes(128 * 1024)
        val archive = buildArchive(listOf(MediaEntry("data/proj-1/media/a1/proxy.mp4", bytes = media)))

        val result = BackupArchive.importFromStream(
            custodyRoot = root,
            source = ByteArrayInputStream(archive),
            storage = constantCapacity(1024 * mib),
            estimatedArchiveBytes = archive.size.toLong(),
        )

        assertEquals(1, result.restoredFiles.size)
        val restored = result.restoredFiles.single()
        assertEquals("proxy", restored.role)
        assertEquals(sha256(media), restored.sha256)
        assertTrue(restored.newPath.startsWith("media/"))
        assertArrayEquals(media, File(root, restored.newPath).readBytes())
        assertEquals(1, result.manifest.getInt("formatVersion"))
        assertTrue(result.projectJson.contains("proj-1"))
        assertTrue("staging must be cleaned after success", stagingLeftovers(root).isEmpty())
        assertFalse("staging root should be removed when no import is live", File(root, "restore-staging").exists())
    }

    @Test
    fun insufficient_space_is_refused_before_staging_or_extraction() {
        val root = temp.newFolder("insufficient")
        val existing = seedExistingProject(root)
        val archive = buildArchive(
            listOf(MediaEntry("data/proj-1/media/a1/proxy.mp4", bytes = randomBytes(64 * 1024))),
        )
        val required = BackupArchive.importRequiredBytes(archive.size.toLong())
        val usedBefore = usedBytes(root)

        val failure = archiveException("INSUFFICIENT_STORAGE") {
            BackupArchive.importFromStream(
                custodyRoot = root,
                source = ByteArrayInputStream(archive),
                storage = constantCapacity(required - 1L),
                estimatedArchiveBytes = archive.size.toLong(),
            )
        }

        assertTrue(failure.message!!.contains("MB available"))
        assertTrue(failure.message!!.contains("MB needed"))
        assertTrue(failure.message!!.contains("Free some space and try again."))
        assertFalse("no staging directory may be created before storage is admitted", File(root, "restore-staging").exists())
        assertEquals("refusal must not write a single byte", usedBefore, usedBytes(root))
        assertExistingIntact(existing)
        assertEquals(listOf("existing-project.mp4"), File(root, "media").list()!!.toList())
    }

    @Test
    fun exact_threshold_is_allowed_and_one_byte_less_is_refused() {
        val archive = buildArchive(
            listOf(MediaEntry("data/proj-1/media/a1/proxy.mp4", bytes = randomBytes(32 * 1024))),
        )
        val required = BackupArchive.importRequiredBytes(archive.size.toLong())

        // One byte below: refused by the preflight.
        val refusedRoot = temp.newFolder("threshold-refused")
        archiveException("INSUFFICIENT_STORAGE") {
            BackupArchive.importFromStream(
                custodyRoot = refusedRoot,
                source = ByteArrayInputStream(archive),
                storage = constantCapacity(required - 1L),
                estimatedArchiveBytes = archive.size.toLong(),
            )
        }
        assertEquals(0L, usedBytes(refusedRoot))

        // Exactly at the threshold: admitted. The per-chunk gate also never
        // lets free space fall below the reserve while the real bytes are written.
        val allowedRoot = temp.newFolder("threshold-allowed")
        val result = BackupArchive.importFromStream(
            custodyRoot = allowedRoot,
            source = ByteArrayInputStream(archive),
            storage = constantCapacity(required),
            estimatedArchiveBytes = archive.size.toLong(),
        )
        assertEquals(1, result.restoredFiles.size)
        assertTrue(stagingLeftovers(allowedRoot).isEmpty())
    }

    @Test
    fun unknown_archive_size_falls_back_to_the_live_reserve_guard() {
        val root = temp.newFolder("unknown-size")
        val existing = seedExistingProject(root)
        val archive = buildArchive(
            listOf(MediaEntry("data/proj-1/media/a1/proxy.mp4", bytes = randomBytes(32 * 1024))),
        )

        // Provider would not report a size: preflight only knows the reserve,
        // and the live gate refuses the very first write because nothing is
        // safe to write above the reserve.
        val failure = archiveException("INSUFFICIENT_STORAGE") {
            BackupArchive.importFromStream(
                custodyRoot = root,
                source = ByteArrayInputStream(archive),
                storage = constantCapacity(BackupArchive.IMPORT_RESERVE_BYTES),
                estimatedArchiveBytes = 0L,
            )
        }
        assertTrue(failure.message!!.contains("safety margin"))
        assertTrue("staging must be cleaned after a live refusal", stagingLeftovers(root).isEmpty())
        assertExistingIntact(existing)
    }

    @Test
    fun highly_compressed_archive_aborts_mid_extraction_within_the_reserve_and_cleans_up() {
        val root = temp.newFolder("zip-bomb")
        val existing = seedExistingProject(root)
        val baselineUsed = usedBytes(root)
        // 12 MiB of zeros deflates to a few KiB: the opening estimate based on
        // the archive's compressed size is nowhere near the extracted size.
        val archive = buildArchive(
            listOf(MediaEntry("data/proj-1/media/a1/proxy.mp4", bytes = ByteArray(12 * 1024 * 1024))),
        )
        assertTrue("precondition: archive must be small compressed", archive.size < 256 * 1024)
        val totalFree = 20 * mib

        val failure = archiveException("INSUFFICIENT_STORAGE") {
            BackupArchive.importFromStream(
                custodyRoot = root,
                source = ByteArrayInputStream(archive),
                storage = diskCapacity(root, totalFree),
                estimatedArchiveBytes = archive.size.toLong(),
            )
        }

        assertTrue(failure.message!!.contains("safety margin"))
        assertTrue(failure.message!!.contains("MB available"))
        assertTrue(failure.message!!.endsWith("Free some space and try again."))
        // Every staged byte is reclaimed; existing projects are untouched and
        // nothing from the failed archive was committed into media/.
        assertTrue(stagingLeftovers(root).isEmpty())
        assertEquals(baselineUsed, usedBytes(root))
        assertExistingIntact(existing)
        assertEquals(listOf("existing-project.mp4"), File(root, "media").list()!!.toList())
    }

    @Test
    fun storage_taken_by_another_process_during_extraction_aborts_safely() {
        val root = temp.newFolder("external-pressure")
        val existing = seedExistingProject(root)
        val baselineUsed = usedBytes(root)
        val archive = buildArchive(
            listOf(MediaEntry("data/proj-1/media/a1/proxy.mp4", bytes = randomBytes(12 * 1024 * 1024))),
        )
        // Call 1 is the preflight (100 MiB free -> admitted). Every later probe
        // sees another 30 MiB taken by an unrelated process; after the first
        // 4 MiB authorized chunk free space is under the reserve on the next
        // probe and extraction must stop before the 12 MiB entry completes.
        val probes = AtomicInteger(0)
        val capacity = BackupArchive.StorageCapacity {
            val call = probes.incrementAndGet()
            val externalUse = if (call <= 1) 0L else 30L * mib * (call - 1)
            (100L * mib - externalUse - (usedBytes(root) - baselineUsed)).coerceAtLeast(-1L)
        }

        archiveException("INSUFFICIENT_STORAGE") {
            BackupArchive.importFromStream(
                custodyRoot = root,
                source = ByteArrayInputStream(archive),
                storage = capacity,
                estimatedArchiveBytes = archive.size.toLong(),
            )
        }

        assertTrue("capacity must have been probed live during extraction", probes.get() >= 2)
        assertTrue(stagingLeftovers(root).isEmpty())
        assertEquals(baselineUsed, usedBytes(root))
        assertExistingIntact(existing)
    }

    @Test
    fun tampered_entry_never_commits_and_leaves_no_orphan_media_or_staging() {
        val root = temp.newFolder("tampered")
        val existing = seedExistingProject(root)
        val baselineUsed = usedBytes(root)
        val good = randomBytes(16 * 1024, seed = 1)
        val bad = randomBytes(16 * 1024, seed = 2)
        val archive = buildArchive(
            media = listOf(
                MediaEntry("data/proj-1/media/a1/proxy.mp4", bytes = good),
                MediaEntry("data/proj-1/media/a1/thumbnail.jpg", role = "thumbnail", extension = ".jpg", bytes = bad),
            ),
            corruptPaths = setOf("data/proj-1/media/a1/thumbnail.jpg"),
        )

        archiveException("CORRUPT_ARCHIVE") {
            BackupArchive.importFromStream(
                custodyRoot = root,
                source = ByteArrayInputStream(archive),
                storage = constantCapacity(1024 * mib),
                estimatedArchiveBytes = archive.size.toLong(),
            )
        }

        assertTrue(stagingLeftovers(root).isEmpty())
        assertEquals(baselineUsed, usedBytes(root))
        assertExistingIntact(existing)
        assertEquals(listOf("existing-project.mp4"), File(root, "media").list()!!.toList())
    }

    @Test
    fun interrupted_stream_cleans_up_staging_and_preserves_existing_projects() {
        val root = temp.newFolder("interrupted")
        val existing = seedExistingProject(root)
        val baselineUsed = usedBytes(root)
        val archive = buildArchive(
            listOf(MediaEntry("data/proj-1/media/a1/proxy.mp4", bytes = randomBytes(512 * 1024))),
        )
        val exploding = object : FilterInputStream(ByteArrayInputStream(archive)) {
            private var seen = 0
            override fun read(b: ByteArray, off: Int, len: Int): Int {
                if (seen > 16 * 1024) throw InterruptedIOException("restore interrupted")
                val n = super.read(b, off, len)
                if (n > 0) seen += n
                return n
            }
        }

        archiveException("IO_ERROR") {
            BackupArchive.importFromStream(
                custodyRoot = root,
                source = exploding,
                storage = constantCapacity(1024 * mib),
                estimatedArchiveBytes = archive.size.toLong(),
            )
        }

        assertTrue(stagingLeftovers(root).isEmpty())
        assertEquals(baselineUsed, usedBytes(root))
        assertExistingIntact(existing)
    }

    @Test
    fun cancelled_worker_is_refused_before_creating_staging() {
        val root = temp.newFolder("cancelled-before")
        val existing = seedExistingProject(root)
        val baselineUsed = usedBytes(root)
        val archive = buildArchive(
            listOf(MediaEntry("data/proj-1/media/a1/proxy.mp4", bytes = randomBytes(64 * 1024))),
        )
        var failure: BackupArchive.ArchiveException? = null
        val worker = Thread {
            Thread.currentThread().interrupt()
            try {
                BackupArchive.importFromStream(
                    custodyRoot = root,
                    source = ByteArrayInputStream(archive),
                    storage = constantCapacity(1024 * mib),
                    estimatedArchiveBytes = archive.size.toLong(),
                )
            } catch (e: BackupArchive.ArchiveException) {
                failure = e
            }
        }
        worker.start()
        worker.join(30_000)
        assertFalse("worker must finish", worker.isAlive)
        assertNotNull("a cancelled import must be rejected", failure)
        assertEquals("IO_ERROR", failure!!.code)
        assertTrue(failure!!.message!!.contains("cancelled"))
        assertFalse("nothing may be staged for a cancelled import", File(root, "restore-staging").exists())
        assertEquals(baselineUsed, usedBytes(root))
        assertExistingIntact(existing)
    }

    @Test
    fun interrupted_extraction_aborts_cleanly_and_removes_staging() {
        val root = temp.newFolder("interrupted-thread")
        val existing = seedExistingProject(root)
        val baselineUsed = usedBytes(root)
        val archive = buildArchive(
            listOf(MediaEntry("data/proj-1/media/a1/proxy.mp4", bytes = randomBytes(768 * 1024))),
        )
        val interrupting = object : FilterInputStream(ByteArrayInputStream(archive)) {
            private var seen = 0
            override fun read(b: ByteArray, off: Int, len: Int): Int {
                val n = super.read(b, off, len)
                if (n > 0) {
                    seen += n
                    if (seen > 8 * 1024) Thread.currentThread().interrupt()
                }
                return n
            }
        }
        var failure: BackupArchive.ArchiveException? = null
        val worker = Thread {
            try {
                BackupArchive.importFromStream(
                    custodyRoot = root,
                    source = interrupting,
                    storage = constantCapacity(1024 * mib),
                    estimatedArchiveBytes = archive.size.toLong(),
                )
            } catch (e: BackupArchive.ArchiveException) {
                failure = e
            }
        }
        worker.start()
        worker.join(30_000)
        assertFalse("worker must stop soon after interruption", worker.isAlive)
        assertNotNull("interrupted extraction must fail", failure)
        assertEquals("IO_ERROR", failure!!.code)
        assertTrue(failure!!.cause is InterruptedIOException)
        assertTrue("staging must be cleaned after interruption", stagingLeftovers(root).isEmpty())
        assertEquals(baselineUsed, usedBytes(root))
        assertExistingIntact(existing)
        assertEquals(listOf("existing-project.mp4"), File(root, "media").list()!!.toList())
    }

    @Test
    fun enospc_and_low_disk_io_failures_map_to_insufficient_storage() {
        val archive = buildArchive(
            listOf(MediaEntry("data/proj-1/media/a1/proxy.mp4", bytes = randomBytes(256 * 1024))),
        )

        // 1) A low-level ENOSPC exception (even with a healthy capacity probe).
        val enospcRoot = temp.newFolder("enospc")
        val enospc = object : FilterInputStream(ByteArrayInputStream(archive)) {
            private var seen = 0
            override fun read(b: ByteArray, off: Int, len: Int): Int {
                if (seen > 16 * 1024) throw IOException("write failed: ENOSPC (No space left on device)")
                val n = super.read(b, off, len)
                if (n > 0) seen += n
                return n
            }
        }
        val failure = archiveException("INSUFFICIENT_STORAGE") {
            BackupArchive.importFromStream(
                custodyRoot = enospcRoot,
                source = enospc,
                storage = constantCapacity(1024 * mib),
                estimatedArchiveBytes = archive.size.toLong(),
            )
        }
        assertTrue(failure.cause is IOException)
        assertTrue(stagingLeftovers(enospcRoot).isEmpty())

        // 2) A generic I/O failure while the partition is below the reserve is
        //    also reported as a storage error, because that is the real cause.
        val lowRoot = temp.newFolder("low-disk-io")
        val generic = object : FilterInputStream(ByteArrayInputStream(archive)) {
            private var seen = 0
            override fun read(b: ByteArray, off: Int, len: Int): Int {
                if (seen > 16 * 1024) throw IOException("I/O failure")
                val n = super.read(b, off, len)
                if (n > 0) seen += n
                return n
            }
        }
        // Abundant for the preflight and the first gate probe, then the
        // partition is below the reserve by the time the I/O failure is
        // classified.
        val probe = AtomicInteger(0)
        val dropping = BackupArchive.StorageCapacity {
            if (probe.incrementAndGet() <= 2) 1024 * mib else 0L
        }
        archiveException("INSUFFICIENT_STORAGE") {
            BackupArchive.importFromStream(
                custodyRoot = lowRoot,
                source = generic,
                storage = dropping,
                estimatedArchiveBytes = archive.size.toLong(),
            )
        }
        assertTrue(stagingLeftovers(lowRoot).isEmpty())

        // 3) The same generic I/O failure on a healthy partition stays IO_ERROR.
        val healthyRoot = temp.newFolder("healthy-io")
        val genericHealthy = object : FilterInputStream(ByteArrayInputStream(archive)) {
            private var seen = 0
            override fun read(b: ByteArray, off: Int, len: Int): Int {
                if (seen > 16 * 1024) throw IOException("I/O failure")
                val n = super.read(b, off, len)
                if (n > 0) seen += n
                return n
            }
        }
        archiveException("IO_ERROR") {
            BackupArchive.importFromStream(
                custodyRoot = healthyRoot,
                source = genericHealthy,
                storage = constantCapacity(1024 * mib),
                estimatedArchiveBytes = archive.size.toLong(),
            )
        }
        assertTrue(stagingLeftovers(healthyRoot).isEmpty())
    }

    @Test
    fun crash_orphan_staging_is_reclaimed_on_the_next_import() {
        val root = temp.newFolder("orphan")
        val existing = seedExistingProject(root)
        val orphan = File(root, "restore-staging/orphan-from-dead-process")
        orphan.mkdirs()
        File(orphan, "entry-1").writeBytes(randomBytes(4096, seed = 42))
        val archive = buildArchive(
            listOf(MediaEntry("data/proj-1/media/a1/proxy.mp4", bytes = randomBytes(32 * 1024))),
        )

        val result = BackupArchive.importFromStream(
            custodyRoot = root,
            source = ByteArrayInputStream(archive),
            storage = constantCapacity(1024 * mib),
            estimatedArchiveBytes = archive.size.toLong(),
        )

        assertFalse("orphan staging from an interrupted process must be reclaimed", orphan.exists())
        assertTrue(stagingLeftovers(root).isEmpty())
        assertExistingIntact(existing)
        assertTrue(File(root, result.restoredFiles.single().newPath).isFile)
    }

    @Test
    fun failed_commit_rolls_back_fresh_gif_directories_only() {
        val root = temp.newFolder("rollback")
        val existing = seedExistingProject(root)
        // A regular file named `media` makes the commit step fail after the GIF
        // directory for this attempt has already been created.
        val mediaBlocker = File(root, "media")
        assertTrue(mediaBlocker.deleteRecursively())
        mediaBlocker.writeBytes(byteArrayOf(1, 2, 3))
        val gifDir = File(root, "gif/existing-gif")
        val gifBytes = randomBytes(1024, seed = 5)
        val media = randomBytes(64 * 1024, seed = 6)
        val archive = buildArchive(
            media = listOf(
                MediaEntry("data/proj-1/media/a1/gif/frame-000.png", role = "gif", extension = ".png", bytes = gifBytes, frameIndex = 0),
                MediaEntry("data/proj-1/media/a1/proxy.mp4", bytes = media),
            ),
        )

        archiveException("IO_ERROR") {
            BackupArchive.importFromStream(
                custodyRoot = root,
                source = ByteArrayInputStream(archive),
                storage = constantCapacity(1024 * mib),
                estimatedArchiveBytes = archive.size.toLong(),
            )
        }

        assertArrayEquals(byteArrayOf(1, 2, 3), mediaBlocker.readBytes())
        assertTrue("pre-existing gif directory must be preserved", gifDir.isDirectory)
        assertTrue(File(gifDir, "frame-000.png").isFile)
        assertEquals("only the pre-existing gif dir may remain", listOf("existing-gif"), File(root, "gif").list()!!.toList())
        assertTrue(stagingLeftovers(root).isEmpty())
    }

    @Test
    fun gif_frames_commit_into_a_fresh_directory_after_verification() {
        val root = temp.newFolder("gif-ok")
        val frame = randomBytes(2048, seed = 11)
        val media = randomBytes(32 * 1024, seed = 12)
        val archive = buildArchive(
            media = listOf(
                MediaEntry("data/proj-1/media/a1/gif/frame-000.png", role = "gif", extension = ".png", bytes = frame, frameIndex = 0),
                MediaEntry("data/proj-1/media/a1/proxy.mp4", bytes = media),
            ),
        )

        val result = BackupArchive.importFromStream(
            custodyRoot = root,
            source = ByteArrayInputStream(archive),
            storage = constantCapacity(1024 * mib),
            estimatedArchiveBytes = archive.size.toLong(),
        )

        assertEquals(2, result.restoredFiles.size)
        val gif = result.restoredFiles.single { it.role == "gif" }
        assertEquals(0, gif.frameIndex)
        assertTrue(gif.newPath.startsWith("gif/"))
        assertArrayEquals(frame, File(root, gif.newPath).readBytes())
        val proxy = result.restoredFiles.single { it.role == "proxy" }
        assertArrayEquals(media, File(root, proxy.newPath).readBytes())
        assertTrue(stagingLeftovers(root).isEmpty())
    }

    @Test
    fun concurrent_imports_do_not_delete_each_others_staging_files() {
        val root = temp.newFolder("concurrent")
        val archiveA = buildArchive(
            listOf(MediaEntry("data/proj-1/media/a1/proxy.mp4", bytes = randomBytes(1024 * 1024, seed = 21))),
        )
        val archiveB = buildArchive(
            listOf(MediaEntry("data/proj-1/media/a1/proxy.mp4", bytes = randomBytes(1024 * 1024, seed = 22))),
        )
        val bothOpened = CountDownLatch(2)
        fun overlappingStream(bytes: ByteArray): InputStream = object : FilterInputStream(ByteArrayInputStream(bytes)) {
            private var seen = 0
            private var announced = false
            override fun read(b: ByteArray, off: Int, len: Int): Int {
                val n = super.read(b, off, len)
                if (n > 0) {
                    seen += n
                    if (!announced && seen >= 8 * 1024) {
                        announced = true
                        bothOpened.countDown()
                        bothOpened.await(15, TimeUnit.SECONDS)
                    }
                }
                return n
            }
        }
        val pool = Executors.newFixedThreadPool(2)
        try {
            val futures = listOf(
                pool.submit<BackupArchive.ImportResult> {
                    BackupArchive.importFromStream(
                        custodyRoot = root,
                        source = overlappingStream(archiveA),
                        storage = constantCapacity(1024 * mib),
                        estimatedArchiveBytes = archiveA.size.toLong(),
                    )
                },
                pool.submit<BackupArchive.ImportResult> {
                    BackupArchive.importFromStream(
                        custodyRoot = root,
                        source = overlappingStream(archiveB),
                        storage = constantCapacity(1024 * mib),
                        estimatedArchiveBytes = archiveB.size.toLong(),
                    )
                },
            )
            val results = futures.map { it.get(30, TimeUnit.SECONDS) }
            val paths = results.map { it.restoredFiles.single().newPath }.toSet()
            assertEquals("each import must receive its own fresh custody path", 2, paths.size)
            for (r in results) {
                val file = File(root, r.restoredFiles.single().newPath)
                assertTrue(file.isFile)
                assertEquals(1024 * 1024L, file.length())
            }
            assertTrue("no staging may remain after both imports finish", stagingLeftovers(root).isEmpty())
        } finally {
            pool.shutdownNow()
        }
    }
}
