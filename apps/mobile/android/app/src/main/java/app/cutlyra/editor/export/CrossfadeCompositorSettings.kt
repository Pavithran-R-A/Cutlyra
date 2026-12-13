package app.cutlyra.editor.export

import androidx.media3.common.OverlaySettings
import androidx.media3.common.VideoCompositorSettings
import androidx.media3.common.util.Size
import androidx.media3.effect.StaticOverlaySettings
import app.cutlyra.editor.edl.EdlClip

/**
 * The Media3 half of the cross-fade compositor (plan M9 risk #4). Thin by
 * design: the actual math lives in framework-free `TransitionAlphaMath` and
 * `MainTrackPlacements` (both unit-tested); this class adapts it to the two
 * methods `androidx.media3.common.VideoCompositorSettings` requires.
 *
 * PAINT MODEL (Stage 18 POCO regression, 2026-10-12 — verified against
 * media3 1.11.0's `DefaultVideoCompositor`/`DefaultCompositorGlProgram`
 * source AND reproduced on the emulator): media3 draws the composited frames
 * "back to front" ending with the PRIMARY input last, i.e. **the first
 * registered input is the TOP layer** ("the first registered source is on
 * the very top", `DefaultVideoCompositor`'s class doc). The original model
 * here assumed the opposite — index 0 as an opaque BACKGROUND with the
 * transition head alpha-blended ON TOP of it — so the opaque base covered
 * the transition overlay every single frame and the export rendered a hard
 * cut while every structural test still passed.
 *
 * The correct assignment, implemented below:
 *   baseInputIndex    -> the base sequence. Its alpha is ramped DOWN inside a
 *                        transition window so the incoming clip's head,
 *                        painted beneath it, shows through:
 *                        out = (1-a)*head + a*base, a: 1 -> 0 across the
 *                        window. Fully opaque outside any window.
 *   after the base     -> one short overlay sequence per `EdlTransition`
 *                        (the incoming clip's head). Painted beneath the
 *                        base at FULL opacity; `windowsByInputIndex[i]`
 *                        holds that sequence's window (used above).
 *   before the base    -> overlay/graphic tracks (PiP-style), painted ABOVE
 *                        the base, driven by a clip's static
 *                        `transform`/`opacity` — see
 *                        `overlayTrackSettingsByInputIndex`. `EdlToComposition`
 *                        registers these first (highest z first) so a PiP or
 *                        masked overlay is actually visible over the main
 *                        video, and its transparent pixels reveal the base.
 *   after the base     -> alpha heads (crossfade/zoom), beneath the base.
 *   before the base    -> motion heads (slide/push), above it; opaque inside
 *                        their window, transparent outside it (their sequence
 *                        is the PRIMARY, so it is also padded with gaps to the
 *                        project end — see `aboveBaseWindowsByInputIndex`).
 *                        `usesAlpha` gates each window, so a motion window
 *                        never dips the base.
 *   before the base    -> overlay/PiP visual clips, painted ABOVE the base.
 *                        Their sequence can equally become the PRIMARY
 *                        (first registered input), so each one is padded
 *                        with a trailing gap to the project end and gated
 *                        to its own clip span — see
 *                        `overlaySpansByInputIndex`. Without the pad the
 *                        export's video stream ends at the first/short
 *                        overlay clip's end while the audio runs on (POCO
 *                        B3: video 20.46s, audio/format 41.01s —
 *                        `EdlToComposition` doc). Leading gaps composite
 *                        black, so the gate is needed on BOTH sides; inside
 *                        the span the clip keeps its static transform/
 *                        opacity or its keyframed alpha.
 */
class CrossfadeCompositorSettings(
    /** Final input index of the opaque main-track sequence. Overlay visuals
     *  are registered before it (painted above), transition heads after it
     *  (painted beneath). */
    private val baseInputIndex: Int = 0,
    private val windowsByInputIndex: Map<Int, TransitionAlphaMath.Window>,
    private val overlayTrackSettingsByInputIndex: Map<Int, StaticOverlaySettings> = emptyMap(),
    /** Round 47: PiP clips with keyframes — per-frame alpha from the
     *  evaluated opacity; geometry rides the item's own animated
     *  `EdlTransformEffect`, so no scale/rotation is applied here. */
    private val animatedOverlayAlphaByInputIndex: Map<Int, AnimatedOverlayAlpha> = emptyMap(),
    /** Motion heads (slide/push) painted ABOVE the base: opaque strictly
     *  INSIDE their window and fully transparent outside it. */
    private val aboveBaseWindowsByInputIndex: Map<Int, TransitionAlphaMath.Window> = emptyMap(),
    /** Overlay/PiP clips painted above the base: [startUs, endUs) is the
     *  clip's own span on the output timeline. Outside it the input is
     *  fully transparent (its padding gaps composite black); inside it the
     *  clip's static settings / animated alpha apply unchanged. */
    private val overlaySpansByInputIndex: Map<Int, LongRange> = emptyMap(),
    private val outputSize: Size,
) : VideoCompositorSettings {

    /** Keyframed opacity of one PiP clip, sampled at composition time. */
    class AnimatedOverlayAlpha(private val clip: EdlClip, private val itemStartUs: Long, private val ticksPerSecond: Long) {
        private val channels = KeyframeEvaluator.visualChannels(clip)

        fun alphaAt(presentationTimeUs: Long): Float {
            val localTicks = KeyframeEvaluator.localTicks(presentationTimeUs, itemStartUs, ticksPerSecond, clip.durationTicks)
            return KeyframeEvaluator.resolveOpacity(clip.opacity, channels, localTicks).coerceIn(0.0, 1.0).toFloat()
        }
    }

    override fun getOutputSize(inputSizes: MutableList<Size>): Size = outputSize

    override fun getOverlaySettings(inputIndex: Int, presentationTimeUs: Long): OverlaySettings {
        if (inputIndex == baseInputIndex) {
            // The primary is painted LAST (on top). Fade it out — strictly
            // inside each transition window, so the head beneath shows
            // through; fully opaque everywhere else (including at/after a
            // window's end, where the base already hard-cut to the incoming
            // clip and the head sequence has ended).
            var alphaScale = 1f
            for (window in windowsByInputIndex.values) {
                // Only alpha kinds (crossfade/zoom) dip the base. Slide/push
                // heads are painted ABOVE the base and reveal by motion, so
                // their windows must not touch the base's alpha at all.
                if (!TransitionAlphaMath.usesAlpha(window.kind)) continue
                if (presentationTimeUs >= window.startUs && presentationTimeUs < window.endUs) {
                    val faded = 1f - TransitionAlphaMath.alphaAt(window, presentationTimeUs)
                    if (faded < alphaScale) alphaScale = faded
                }
            }
            return StaticOverlaySettings.Builder().setAlphaScale(alphaScale).build()
        }
        // A motion head is the PRIMARY sequence (the export's clock comes
        // from the lowest-indexed video sequence, and it must paint on top of
        // the base) yet its sequence also carries the padding gaps that reach
        // the project end — the leading one before the window and the trailing
        // one after it. Gaps composite as opaque black, so the head input must
        // be transparent outside its window or it would black out the footage
        // either side of the transition.
        aboveBaseWindowsByInputIndex[inputIndex]?.let { window ->
            val inside = presentationTimeUs >= window.startUs && presentationTimeUs < window.endUs
            return StaticOverlaySettings.Builder()
                .setAlphaScale(if (inside) 1f else 0f)
                .build()
        }
        // An overlay/PiP sequence is padded with leading/trailing gaps to
        // the project end (it can be the PRIMARY sequence, so its duration
        // sets the export clock), and gaps composite as opaque black. It
        // must therefore be transparent outside its own clip span — but
        // INSIDE the span it keeps exactly its previous settings: the
        // keyframed alpha for animated clips, the static
        // transform/opacity otherwise. Returning 0f outside the span and
        // falling through inside it preserves both bit-for-bit.
        val overlayInsideSpan =
            overlaySpansByInputIndex[inputIndex]?.let { span ->
                presentationTimeUs >= span.first && presentationTimeUs < span.last
            }
        if (overlayInsideSpan == false) {
            return StaticOverlaySettings.Builder().setAlphaScale(0f).build()
        }
        // Secondary inputs paint BENEATH the primary: transition heads must be
        // fully opaque (the primary's ramp does the blending), PiP/animated
        // clips keep their own settings.
        animatedOverlayAlphaByInputIndex[inputIndex]?.let {
            return StaticOverlaySettings.Builder().setAlphaScale(it.alphaAt(presentationTimeUs)).build()
        }
        overlayTrackSettingsByInputIndex[inputIndex]?.let { return it }
        // Default (`OverlaySettings`'s documented defaults: alpha 1,
        // untransformed) — also what `VideoCompositorSettings.DEFAULT`
        // returns for every input.
        return StaticOverlaySettings.Builder().build()
    }
}
