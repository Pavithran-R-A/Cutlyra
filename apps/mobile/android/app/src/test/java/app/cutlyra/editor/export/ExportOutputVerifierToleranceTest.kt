package app.cutlyra.editor.export

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * D-037: the end-coverage tolerance must follow the frame spacing the exporter
 * actually produced, not only the output frame rate.
 *
 * Cutlyra does not duplicate frames, so a source slower than the output keeps
 * its own spacing. A 1200 s clip from 5 fps footage encoded to 1199.8 s - one
 * source frame short - and the old allowance (one 24 fps interval + 120 ms =
 * 161.7 ms) rejected the finished file as "truncated" and deleted it.
 *
 * The fix may not simply widen the window: a genuinely truncated export must
 * still fail. Both directions are asserted here.
 */
class ExportOutputVerifierToleranceTest {

    private fun expected(
        endUs: Long,
        fpsNumerator: Int = 24,
        fpsDenominator: Int = 1,
    ) = ExportOutputVerifier.ExpectedOutput(
        visualEndUs = endUs,
        audioEndUs = endUs,
        requireAudio = false,
        width = 720,
        height = 720,
        fpsNumerator = fpsNumerator,
        fpsDenominator = fpsDenominator,
    )

    private val twentyMinutes = 1_200_000_000L

    /** One frame at 5 fps. */
    private val fiveFpsGap = 200_000L

    /** One frame at 30 fps. */
    private val thirtyFpsGap = 33_333L

    @Test
    fun a_5fps_source_ending_one_source_frame_early_passes() {
        // Exactly the POCO export: 1200 s timeline, last sample at 1199.8 s.
        assertNull(
            ExportOutputVerifier.endCoverageFailure(
                observedMaxUs = 1_199_800_000L,
                expected = expected(twentyMinutes),
                typicalSampleGapUs = fiveFpsGap,
            ),
        )
    }

    @Test
    fun a_30fps_source_ending_one_frame_early_still_passes() {
        // 24 fps allowance (41.6 ms) dominates a 33.3 ms observed gap.
        assertNull(
            ExportOutputVerifier.endCoverageFailure(
                observedMaxUs = twentyMinutes - thirtyFpsGap,
                expected = expected(twentyMinutes),
                typicalSampleGapUs = thirtyFpsGap,
            ),
        )
    }

    @Test
    fun a_genuinely_truncated_export_still_fails_even_from_a_slow_source() {
        val failure = ExportOutputVerifier.endCoverageFailure(
            observedMaxUs = twentyMinutes - 20_000_000L, // 20 s short
            expected = expected(twentyMinutes),
            typicalSampleGapUs = fiveFpsGap,
        )

        assertNotNull("a 20 s shortfall must still be caught", failure)
        assertTrue(failure!!.contains("truncated"))
    }

    @Test
    fun a_truncated_fast_source_fails_at_the_same_threshold_as_before() {
        // 30 fps: allowance is still one output interval plus the constant.
        val allowance = ExportOutputVerifier.endAllowanceUs(expected(twentyMinutes), thirtyFpsGap)
        assertEquals(41_666L + ExportOutputVerifier.END_TOLERANCE_US, allowance)

        assertNull(
            ExportOutputVerifier.endCoverageFailure(
                twentyMinutes - allowance,
                expected(twentyMinutes),
                thirtyFpsGap,
            ),
        )
        assertNotNull(
            ExportOutputVerifier.endCoverageFailure(
                twentyMinutes - allowance - 1L,
                expected(twentyMinutes),
                thirtyFpsGap,
            ),
        )
    }

    @Test
    fun a_file_running_long_is_still_rejected() {
        val failure = ExportOutputVerifier.endCoverageFailure(
            observedMaxUs = twentyMinutes + 5_000_000L,
            expected = expected(twentyMinutes),
            typicalSampleGapUs = thirtyFpsGap,
        )

        assertNotNull(failure)
        assertTrue(failure!!.contains("runs long"))
    }

    @Test
    fun a_pathological_gap_is_capped_so_truncation_cannot_hide() {
        // A still-image-heavy file reports a multi-second gap; the derived
        // allowance is capped at MAX_DERIVED_FRAME_GAP_US.
        val allowance = ExportOutputVerifier.endAllowanceUs(
            expected = expected(twentyMinutes),
            typicalSampleGapUs = 8_000_000L,
        )
        assertEquals(
            ExportOutputVerifier.MAX_DERIVED_FRAME_GAP_US + ExportOutputVerifier.END_TOLERANCE_US,
            allowance,
        )
        assertNotNull(
            ExportOutputVerifier.endCoverageFailure(
                observedMaxUs = twentyMinutes - 5_000_000L, // 5 s short, cap is 1 s
                expected = expected(twentyMinutes),
                typicalSampleGapUs = 8_000_000L,
            ),
        )
    }

    @Test
    fun a_single_sample_track_falls_back_to_the_output_frame_interval() {
        val allowance = ExportOutputVerifier.endAllowanceUs(expected(twentyMinutes), 0L)
        assertEquals(41_666L + ExportOutputVerifier.END_TOLERANCE_US, allowance)
    }
}
