package app.cutlyra.editor.export

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The encoder in-flight bound must stay inside media3's accepted range
 * (positive, and within the 4..16 window androidx/media#2342 measured) and
 * must tighten, never loosen, as the output grows.
 */
class EncoderFrameBudgetTest {

    @Test
    fun hdOutputs_use_the_measured_least_budget() {
        assertEquals(EncoderFrameBudget.HD_FRAMES, EncoderFrameBudget.framesFor(1600, 720))
        assertEquals(EncoderFrameBudget.HD_FRAMES, EncoderFrameBudget.framesFor(1920, 1080))
        assertEquals(EncoderFrameBudget.HD_FRAMES, EncoderFrameBudget.framesFor(1080, 1920))
        assertEquals(EncoderFrameBudget.HD_FRAMES, EncoderFrameBudget.framesFor(3840, 2160))
    }

    @Test
    fun sdOutputs_may_keep_more_frames_in_flight() {
        assertEquals(EncoderFrameBudget.SD_FRAMES, EncoderFrameBudget.framesFor(854, 480))
        assertEquals(EncoderFrameBudget.SD_FRAMES, EncoderFrameBudget.framesFor(960, 540))
        assertEquals(EncoderFrameBudget.SD_FRAMES, EncoderFrameBudget.framesFor(540, 960))
    }

    @Test
    fun just_above_sd_switches_to_the_hd_bound() {
        assertEquals(EncoderFrameBudget.HD_FRAMES, EncoderFrameBudget.framesFor(1000, 562))
        assertEquals(EncoderFrameBudget.HD_FRAMES, EncoderFrameBudget.framesFor(1280, 720))
    }

    @Test
    fun zero_or_negative_geometry_stays_bounded() {
        assertEquals(EncoderFrameBudget.HD_FRAMES, EncoderFrameBudget.framesFor(0, 0))
        assertEquals(EncoderFrameBudget.HD_FRAMES, EncoderFrameBudget.framesFor(-1, 720))
    }

    @Test
    fun every_budget_is_inside_the_supported_range() {
        val sizes = listOf(
            1 to 1,
            640 to 360,
            854 to 480,
            960 to 540,
            1280 to 720,
            1600 to 720,
            1920 to 1080,
            2400 to 1080,
            3840 to 2160,
            2160 to 3840,
        )
        for ((width, height) in sizes) {
            val frames = EncoderFrameBudget.framesFor(width, height)
            // media3 throws IllegalArgumentException for non-positive values;
            // it also must not be C.INDEX_UNSET (-1), which means "unbounded".
            assertTrue("${width}x$height produced $frames", frames >= EncoderFrameBudget.MIN_FRAMES)
            assertTrue("${width}x$height produced $frames", frames <= EncoderFrameBudget.MAX_FRAMES)
        }
    }

    @Test
    fun budget_never_grows_with_output_size() {
        val ordered = listOf(
            854 to 480,
            960 to 540,
            1280 to 720,
            1600 to 720,
            1920 to 1080,
            3840 to 2160,
        )
        val budgets = ordered.map { (width, height) -> EncoderFrameBudget.framesFor(width, height) }
        assertEquals(budgets.sortedDescending(), budgets)
    }
}
