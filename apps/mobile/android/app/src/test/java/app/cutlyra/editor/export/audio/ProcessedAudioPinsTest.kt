package app.cutlyra.editor.export.audio

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

/**
 * An export's denoised WAVs are read by Media3 after the render returns, while
 * the disk-budget pass can run again from the next export. These tests pin the
 * two guarantees that keeps: a pinned artifact is never evicted, and a cache
 * hit is only a hit when the payload still hashes to what was published.
 */
class ProcessedAudioPinsTest {
    @get:Rule
    val folder = TemporaryFolder()

    private fun artifact(name: String, bytes: Int): File =
        folder.newFile(name).apply { writeBytes(ByteArray(bytes)) }

    private fun digestOf(artifact: File): File =
        File(artifact.parentFile, artifact.name + ".sha256")

    @Test
    fun pinsAreReferenceCountedPerPath() {
        val file = artifact("counted.wav", 8)
        ProcessedAudioPins.pin(listOf(file))
        ProcessedAudioPins.pin(listOf(file))
        assertTrue(ProcessedAudioPins.isPinned(file))

        ProcessedAudioPins.release(listOf(file))
        assertTrue("one export still holds the artifact", ProcessedAudioPins.isPinned(file))

        ProcessedAudioPins.release(listOf(file))
        assertFalse(ProcessedAudioPins.isPinned(file))
    }

    @Test
    fun releasingMoreOftenThanPinnedIsHarmless() {
        val file = artifact("unpinned.wav", 8)
        ProcessedAudioPins.release(listOf(file))
        ProcessedAudioPins.release(listOf(file))
        assertFalse(ProcessedAudioPins.isPinned(file))
    }

    @Test
    fun evictionKeepsTheArtifactsALiveExportHolds() {
        val stale = artifact("stale.wav", 4096).apply { setLastModified(1_000L) }
        val live = artifact("live.wav", 4096).apply { setLastModified(2_000L) }
        ProcessedAudioExport.recordDigest(live)
        val liveDigest = digestOf(live)
        assertTrue("the digest sidecar is published with the artifact", liveDigest.exists())

        ProcessedAudioPins.pin(listOf(live))
        try {
            ProcessedAudioExport.enforceDiskBudget(folder.root, budgetBytes = 4096)
            assertTrue("an artifact an export is reading must survive", live.exists())
            assertTrue("its digest must survive with it", liveDigest.exists())
            assertFalse("an unpinned artifact must still be evicted", stale.exists())
        } finally {
            ProcessedAudioPins.release(listOf(live))
        }

        // Once nothing holds it, the same artifact is evictable again.
        ProcessedAudioExport.enforceDiskBudget(folder.root, budgetBytes = 0)
        assertFalse("the released artifact must be evictable", live.exists())
        assertFalse("its digest must go with it", liveDigest.exists())
    }

    @Test
    fun aCacheHitRequiresThePublishedDigest() {
        val file = artifact("cache.wav", 256)
        assertFalse("an artifact with no recorded digest is not a cache hit", ProcessedAudioExport.artifactPayloadIntact(file))

        ProcessedAudioExport.recordDigest(file)
        assertTrue(ProcessedAudioExport.artifactPayloadIntact(file))

        // Same length, different bytes: length alone must not authenticate it.
        val bytes = file.readBytes()
        bytes[10] = (bytes[10].toInt() + 1).toByte()
        file.writeBytes(bytes)
        assertFalse(
            "a corrupted payload must invalidate the cache hit",
            ProcessedAudioExport.artifactPayloadIntact(file),
        )
    }
}
