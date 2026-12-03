package app.cutlyra.editor.media.reverse

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The block order reversed PCM is read in. Frame blocks must be walked from
 * the END, and the partial block is the FIRST one in the file, so it is written
 * LAST — otherwise a clip whose length is not a block multiple would shift by
 * the remainder.
 */
class ReversedAudioTest {
    @Test
    fun emptyPcmHasNoBlocks() {
        assertEquals(emptyList<Long>(), ReversedAudio.reversedBlockStarts(0, 1024))
    }

    @Test
    fun a_single_partial_block_is_one_block_at_zero() {
        assertEquals(listOf(0L), ReversedAudio.reversedBlockStarts(1, 1024))
        assertEquals(listOf(0L), ReversedAudio.reversedBlockStarts(1024, 1024))
    }

    @Test
    fun blocks_are_read_from_the_end_and_cover_every_frame_exactly_once() {
        val starts = ReversedAudio.reversedBlockStarts(1025, 1024)
        assertEquals(listOf(1L, 0L), starts)

        val bigger = ReversedAudio.reversedBlockStarts(3000, 1024)
        assertEquals(listOf(1976L, 952L, 0L), bigger)
        // Blocks are strictly descending, and re-sorted they tile the PCM
        // exactly: 0..952, 952..1976, 1976..3000.
        assertTrue(bigger.zipWithNext().all { (a, b) -> a > b })
        val ascending = bigger.sorted()
        assertEquals(listOf(0L, 952L, 1976L), ascending)
        assertEquals(952L, ascending[1] - ascending[0])
        assertEquals(1024L, ascending[2] - ascending[1])
        assertEquals(3000L, 1976L + 1024L)
    }
}
