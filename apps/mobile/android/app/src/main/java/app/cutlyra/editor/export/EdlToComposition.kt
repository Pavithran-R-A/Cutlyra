package app.cutlyra.editor.export

import androidx.media3.common.C
import androidx.media3.common.Effect
import androidx.media3.common.MediaItem
import androidx.media3.common.SpeedParameters
import androidx.media3.common.util.Size
import androidx.media3.effect.AlphaScale
import androidx.media3.effect.OverlayEffect
import androidx.media3.effect.Presentation
import androidx.media3.effect.StaticOverlaySettings
import androidx.media3.transformer.Composition
import com.google.common.collect.ImmutableList
import androidx.media3.transformer.EditedMediaItem
import androidx.media3.transformer.EditedMediaItemSequence
import app.cutlyra.editor.media.gif.GifFrameTimeline
import app.cutlyra.editor.media.gif.GifFrameTimelineArgs
import androidx.media3.transformer.Effects
import android.net.Uri
import app.cutlyra.editor.edl.Edl
import app.cutlyra.editor.edl.EdlAnimationChannel
import app.cutlyra.editor.edl.EdlAsset
import app.cutlyra.editor.edl.EdlAssetKind
import app.cutlyra.editor.edl.EdlClip
import app.cutlyra.editor.edl.EdlOverlayKind
import app.cutlyra.editor.edl.EdlRational
import app.cutlyra.editor.edl.EdlTrack
import app.cutlyra.editor.edl.EdlTrackKind
import app.cutlyra.editor.edl.EdlTrackType
import app.cutlyra.editor.export.audio.ProcessedAudioExport

/**
 * EDL v1 -> Media3 `Composition` (plan M9). THE deliverable of the
 * "build the cross-fade compositor first" risk item (plan risk #4,
 * `08` §8): see `TransitionAlphaMath`/`CrossfadeCompositorSettings` for the
 * mechanism this class wires up.
 *
 * Sequence-index layout of the returned `Composition` (also documented on
 * `CrossfadeCompositorSettings`):
 *   0                    -> base sequence: every main-track video/image clip,
 *                           hard-cut, in order, on the COMPRESSED timeline
 *                           (`MainTrackPlacements` — preview parity, Stage 18).
 *                           Fades out inside a transition window: media3
 *                           paints the primary last (on top), so the base's
 *                           own alpha is what makes the cross-fade visible.
 *   heads-above, base, heads-below
 *                        -> one sequence per transition carrying the incoming
 *                           clip's head. Kinds whose definition says
 *                           `incoming-above` (slide/push) are registered
 *                           BEFORE the base (painted over it, both opaque)
 *                           and padded with gaps to the project end, because
 *                           being first also makes them the primary sequence
 *                           media3 takes the export clock from;
 *                           alpha kinds (crossfade/zoom) after it, beneath,
 *                           with the base's alpha ramping 1 -> 0. A kind the
 *                           compositor does not implement contributes no
 *                           sequence (hard cut, plan §2.3 rule 3/4).
 *   next..               -> one sequence per clip on an `overlay` track of
 *                           `trackType` video/graphic (PiP-style layers).
 *   last N                -> one sequence per `audio`-kind track
 *                           (video removed on every item).
 *
 * Text/caption overlays do NOT get their own sequence — they are collected
 * into a single composition-level `OverlayEffect` (see `EdlTextOverlay`).
 *
 * WHAT THIS CLASS DELIBERATELY REFUSES (throws `ExportUnsupportedException`
 * rather than silently degrading — plan §2.3 rule 3's "cut, don't ship
 * inconsistent"): mask shapes the shader cannot represent, keyframes on
 * anything but `transform.*`/`opacity`
 * (round 47 made those real — `KeyframeEvaluator`), and effect types native
 * export does not implement. Adjust/filter effects are fully mapped now:
 * each effect emits its own `sharpen` -> `RgbMatrix` -> `vignette` passes in
 * EDL order, so stacked Adjust + Filter grades match the preview (GitHub #48).
 * An asset with `sourceUri == null` is
 * also a hard error: it means M4's media-custody import never ran for that
 * asset, which is a producer bug the exporter should surface immediately, not
 * paper over.
 */
object EdlToComposition {

    /**
     * Channels the incoming clip's transition head plays: its authored
     * keyframes plus the transition's derived ones (which reference the same
     * head-local clock). Alpha kinds (crossfade/zoom) drop the derived opacity
     * channel: their blend comes from the base's compositor alpha ramp, and a
     * second ramp on the head would double-fade (`out = a(1-t) + b·t` becomes
     * `a(1-t) + b·t²`).
     */
    private fun headAnimations(
        window: MainTrackPlacements.TransitionWindow,
        incoming: EdlClip,
    ): List<EdlAnimationChannel> {
        if (window.incomingAnimations.isEmpty()) return incoming.animations
        val authored = incoming.animations
            .map { it.propertyPath to it.componentKey }
            .toSet()
        val derived = window.incomingAnimations.filter { channel ->
            val shadowed = (channel.propertyPath to channel.componentKey) in authored
            val alphaKindOpacity =
                channel.propertyPath == "opacity" && TransitionAlphaMath.usesAlpha(window.kind)
            !shadowed && !alphaKindOpacity
        }
        return incoming.animations + derived
    }

    /** One transition's incoming "head" sequence plus where it paints. */
    private data class TransitionHead(
        val sequence: EditedMediaItemSequence,
        val window: TransitionAlphaMath.Window,
        val aboveBase: Boolean,
    )
    /** Element kinds drawn by the webview into overlay PNGs. */
    private val PRERENDERED_OVERLAY_KINDS = setOf("sticker", "graphic", "text", "caption")

    /** Masks `EdlMaskEffect` can evaluate. Mirrors `EDL_V1_SUPPORTED_MASK_TYPES`. */
    private val SUPPORTED_MASK_TYPES = setOf("rectangle", "circle", "ellipse", "split", "linear")

    fun buildComposition(
        edl: Edl,
        /** Preview-rendered text/caption images (round 37). When non-empty
         *  these REPLACE `EdlTextOverlay`, so the exported overlay layer is
         *  the editor's own drawing rather than a second implementation of
         *  it — see `PrerenderedOverlay`. */
        overlayFrames: List<PrerenderedOverlay.Frame> = emptyList(),
        /** Already-rendered denoised WAVs, keyed by clip id, covering each
         *  clip's SOURCE span (`ProcessedAudioExport`). A clip with noise
         *  reduction enabled but no entry here fails the export rather than
         *  exporting its untreated audio. */
        processedAudio: Map<String, ProcessedAudioExport.Artifact> = emptyMap(),
        /** The attempt's own [PrerenderedOverlay], when the caller already
         *  created one so it can retire and release that exact instance
         *  (per-attempt overlay ownership, `ExportResources`). */
        prerenderedOverlay: PrerenderedOverlay? = null,
    ): Composition {
        val tps = edl.meta.ticksPerSecond
        fun us(ticks: Long): Long = ticksToUs(ticks, tps)

        val mainTrack = edl.mainTrack()
            ?: throw ExportUnsupportedException("EDL has no main track")
        val mainClips = mainTrack.clips
            .filter { it.kind == "video" || it.kind == "image" }
            .sortedBy { it.startTicks }
        if (mainClips.isEmpty()) {
            throw ExportUnsupportedException("main track has no video/image clips")
        }

        // Cross-fade placements: reproduce the preview's compressed timeline
        // (Stage 18 POCO regression) — an overlap window per cross-fade to
        // blend in, base clips front-trimmed by their overlap so no head is
        // played twice, and a start-remap for everything outside the main
        // track. Dormant/non-crossfade transitions are dropped inside
        // `build()`; a cross-fade that cannot fit inside BOTH neighbours is a
        // hard error (plan §2.3 rule 3: fail loudly, never degrade).
        val placements = MainTrackPlacements.build(mainClips, edl.transitions)
        for (window in placements.windows) {
            val afterClip = mainClips.first { it.clipId == window.afterClipId }
            val incomingClip = window.incomingClip
            if (window.durationTicks <= 0 ||
                window.durationTicks > afterClip.durationTicks ||
                window.durationTicks > incomingClip.durationTicks
            ) {
                throw ExportUnsupportedException(
                    "transition ${window.transitionId} durationTicks=${window.durationTicks} " +
                        "does not fit within both adjacent clips (${afterClip.clipId}=${afterClip.durationTicks}, " +
                        "${incomingClip.clipId}=${incomingClip.durationTicks})",
                )
            }
        }

        // Whole frames per second of the OUTPUT stream, from `edl.output.fps`
        // (the export sheet's selection; see export-sheet.tsx's FPS_OPTIONS).
        // Declared per visual item via `setFrameRate` in
        // `buildEditedMediaItem` — stills are synthesized at exactly this
        // rate, video is CAPPED at this rate (GitHub #21 / PAV-71; the full
        // contract, including media3's no-upsample limit, is documented
        // there).
        val outputFrameRate = Math.round(
            edl.output.fps.numerator.toDouble() / edl.output.fps.denominator.toDouble(),
        ).toInt().coerceAtLeast(1)

        val sequences = mutableListOf<EditedMediaItemSequence>()
        // Media3 paints the FIRST registered input on top and the LAST at the
        // bottom (see `CrossfadeCompositorSettings`' paint-model note). The
        // original layout registered the opaque base first, which put every
        // PiP/video overlay UNDERNEATH it and made video overlays invisible in
        // every export — a masked overlay could never reveal a lower layer.
        // These three lists are assembled into `sequences` in paint order:
        // overlay visuals (top), base, transition heads (bottom).
        val overlaySequences = mutableListOf<EditedMediaItemSequence>()
        // One head per transition window. `aboveBase` comes from the kind's
        // definition: slide/push reveal by motion and must paint OVER the
        // opaque base (exactly like the preview's painter order), everything
        // else nests UNDER it while the base's alpha dips.
        val headSequences = mutableListOf<TransitionHead>()
        val overlaySettingsBySequence = mutableListOf<StaticOverlaySettings?>()
        val overlayAlphaBySequence = mutableListOf<CrossfadeCompositorSettings.AnimatedOverlayAlpha?>()
        // Output-timeline [startUs, endUs) of each overlay visual sequence's
        // own clip span, parallel to `overlaySequences`. Feeds the span gate
        // in `CrossfadeCompositorSettings` (see the trailing pad below).
        val overlaySpansBySequence = mutableListOf<TransitionAlphaMath.Span>()
        // A VIDEO export ends at the last VISUAL thing, not at the last audio
        // sample. Stage 14 POCO QA caught an ordinary 8 s video + 15 s MP3
        // exporting as 15 s with a 7 s black tail because meta.durationTicks
        // includes audio-only clips. Preserve intentional visual tails
        // (PiP/graphics layers can outlive the main track), but never let
        // audio alone extend the video canvas.
        //
        // Stage 18 P2 (POCO): text/caption overlays must NOT extend it
        // either. Captions are generated on the AUDIO clock, so a caption
        // track routinely outlives an 8 s video under 15 s of speech —
        // counting `textOverlayEndTicks` here re-opened exactly the
        // Stage-15 loophole it was written to close: the same project
        // exported 8.05 s without captions and 15.03 s (7 s of black) with
        // them. The speech those trailing captions belong to is itself
        // trimmed to the visual end below (see `addAudioSequence`), so
        // keeping the captions would burn text describing audio that is no
        // longer in the file. Captions over real video still render — only
        // the black-tail extension is gone.
        val mainEndTicks = placements.placedClips.maxOf { it.clip.startTicks + it.clip.durationTicks }
        val overlayVisualEndTicks = edl.tracks
            .asSequence()
            .filter {
                it.kind == EdlTrackKind.OVERLAY &&
                    (it.trackType == EdlTrackType.VIDEO || it.trackType == EdlTrackType.GRAPHIC)
            }
            .flatMap { it.clips.asSequence() }
            .maxOfOrNull { placements.remapNominalTick(it.startTicks) + it.durationTicks }
            ?: 0L
        val projectEndTicks = maxOf(mainEndTicks, overlayVisualEndTicks)
        val transitionWindows = mutableMapOf<Int, TransitionAlphaMath.Window>()
        val overlaySettingsByIndex = mutableMapOf<Int, StaticOverlaySettings>()
        val animatedOverlayAlphaByIndex = mutableMapOf<Int, CrossfadeCompositorSettings.AnimatedOverlayAlpha>()
        val overlaySpansByIndex = mutableMapOf<Int, TransitionAlphaMath.Span>()

        // -- index 0: base sequence, hard-cut, always opaque -----------------
        // DECLARED track types, not inferred. media3 1.11.0 replaced the
        // (now-deprecated) experimentalSetForce{Audio,Video}Track flags with
        // this constructor, and declaring them is what lets a sequence contain
        // a leading gap, an item with no audio (a still), or an item with no
        // video (a music clip) — media3 synthesizes silence/blank frames for
        // the declared-but-absent track instead of failing. Leaving it to be
        // inferred is what produced, in order on the emulator: the gap
        // exception, then a released-audio-input crash at 54%.
        // Project background blur (unitless 0..500). The base sequence — and a
        // cross-fade's incoming head, which is also full-frame — renders it as
        // a real blurred backdrop behind the sharp fitted foreground. PiP /
        // sticker overlay sequences must NOT, or their opaque backdrop would
        // hide the video underneath.
        val backgroundBlurIntensity: Float =
            if (edl.meta.background.isBlur) {
                edl.meta.background.blurIntensity.toFloat().coerceAtLeast(0f)
            } else {
                0f
            }
        // Dip transitions recolour the OUTGOING base clip during the first
        // half of the window; the incoming head gets the mirror ramp below.
        val windowsByAfterClipId = placements.windows.associateBy { it.afterClipId }
        var baseSeqBuilder = EditedMediaItemSequence.Builder(setOf(C.TRACK_TYPE_VIDEO))
        for (placed in placements.placedClips) {
            // An animated GIF expands into one image item per displayed frame;
            // everything else stays a single item. See `buildTimelineItems`.
            for (item in buildTimelineItems(
                clip = placed.clip,
                asset = requireAsset(edl, placed.clip),
                us = ::us,
                ticksPerSecond = tps,
                canvasWidth = edl.meta.canvasWidth,
                canvasHeight = edl.meta.canvasHeight,
                frameRate = outputFrameRate,
                outputWidth = edl.output.resolutionWidth,
                outputHeight = edl.output.resolutionHeight,
                // Keyframes/animations run on the preview's own
                // element-local clock, not the sequence position.
                itemStartTicks = placed.insertStartTicks,
                // Video only — the main track's audio rides its own
                // sequence (see "audio sequences" below).
                removeAudio = true,
                backgroundBlurIntensity = backgroundBlurIntensity,
                transitionEffects = windowsByAfterClipId[placed.clip.clipId]
                    ?.let { window ->
                        val startUs = us(window.startTicks)
                        val endUs = us(window.startTicks + window.durationTicks)
                        when {
                            TransitionAlphaMath.dipColour(window.kind) != null ->
                                listOf(
                                    EdlDipEffect(
                                        colour = requireNotNull(
                                            TransitionAlphaMath.dipColour(window.kind),
                                        ),
                                        windowStartUs = startUs,
                                        windowEndUs = endUs,
                                        incoming = false,
                                    ),
                                )
                            TransitionAlphaMath.classify(window.kind) ==
                                TransitionAlphaMath.TransitionKind.BLUR ->
                                listOf(
                                    EdlBlurEffect(
                                        windowStartUs = startUs,
                                        windowEndUs = endUs,
                                        incoming = false,
                                        horizontal = true,
                                    ),
                                    EdlBlurEffect(
                                        windowStartUs = startUs,
                                        windowEndUs = endUs,
                                        incoming = false,
                                        horizontal = false,
                                    ),
                                )
                            else -> emptyList()
                        }
                    }
                    ?: emptyList(),
            )) {
                baseSeqBuilder = baseSeqBuilder.addItem(item)
            }
        }
        // Black tail. Without it the video stream simply STOPS at the last
        // main clip while a PiP/graphic overlay (and the audio) runs on — a
        // torn file whose video track is shorter than the rest. A gap in a
        // video-declared sequence is exactly the blank-frame filler iOS gets
        // from its pacer lane. Note this gap is now keyed only to VISUAL
        // overlays: text/caption tails no longer reach `projectEndTicks`
        // (Stage 18 P2), so captions past the last clip are trimmed with the
        // audio they belong to instead of drawing onto 7 s of black.
        if (mainEndTicks < projectEndTicks) {
            baseSeqBuilder = baseSeqBuilder.addGap(us(projectEndTicks - mainEndTicks))
        }
        val baseSequence = baseSeqBuilder.build()

        // -- transition heads: one per cross-fade, painted BENEATH the base ---
        // Windows come from `placements` (validated above): they sit on the
        // COMPRESSED output timeline, at the tail of the OUTGOING clip's
        // rendered span — exactly where the base's alpha dips and the head
        // beneath it must play.
        for (window in placements.windows) {
            val incomingClip = window.incomingClip
            val windowStartTicks = window.startTicks
            val windowStartUs = us(windowStartTicks)
            val windowEndUs = us(window.startTicks + window.durationTicks)

            val headClip = incomingClip.copy(
                durationTicks = window.durationTicks,
                sourceEndTicks = incomingClip.sourceStartTicks +
                    Math.round(window.durationTicks * incomingClip.speed.toDouble()),
                // The transition's own channels ride the HEAD (its clock starts
                // at the window, like the preview's compressed element). The
                // base sequence's copy of this clip starts at the window END
                // and deliberately carries none of them.
                animations = headAnimations(window = window, incoming = incomingClip),
            )
            val overlayItems = buildTimelineItems(
                clip = headClip,
                asset = requireAsset(edl, headClip),
                us = ::us,
                ticksPerSecond = tps,
                // The head plays the incoming clip's first `d` ticks starting
                // at the window, so that is its keyframe-local zero.
                itemStartTicks = windowStartTicks,
                canvasWidth = edl.meta.canvasWidth,
                canvasHeight = edl.meta.canvasHeight,
                frameRate = outputFrameRate,
                // GitHub #20 / PAV-70 (Stage 7): the head MUST be normalized to
                // the export resolution exactly like every other visual item.
                // media3's compositor draws each input scaled by
                // `textureSize / outputSize` (OverlayMatrixProvider, verified in
                // the 1.11.0 sources): an item with no Presentation reaches the
                // compositor at its NATIVE texture size and is painted as a
                // small centered rectangle instead of filling the frame. Stage-6's
                // export measured the incoming layer at exactly 960x540 centered
                // (coverage 0.2500) because the head alone skipped this pass.
                outputWidth = edl.output.resolutionWidth,
                outputHeight = edl.output.resolutionHeight,
                // Audio is a hard cut under a video cross-fade — Media3 has
                // no mixer-gain-ramp API to crossfade audio the same way
                // (see TransitionAlphaMath's doc comment); the base
                // sequence's own copy of `incomingClip` already carries its
                // audio starting exactly at `windowEndUs`, so including audio
                // here too would double it up during the transition window.
                removeAudio = true,
                // The head is a full-frame main-track item, so it gets the
                // same blurred backdrop as the base sequence.
                backgroundBlurIntensity = backgroundBlurIntensity,
                // Those kinds whose reveal is not a plain animation ramp get
                // their derived pass on the head: wipe discards the unrevealed
                // side (head painted above the base), dip recolours it, blur
                // softens it while the base cross-fades out.
                transitionEffects = buildList {
                    when (TransitionAlphaMath.classify(window.kind)) {
                        TransitionAlphaMath.TransitionKind.WIPE ->
                            add(
                                EdlWipeEffect(
                                    direction = window.direction ?: "left",
                                    windowStartUs = windowStartUs,
                                    windowEndUs = windowEndUs,
                                ),
                            )
                        TransitionAlphaMath.TransitionKind.DIP_BLACK,
                        TransitionAlphaMath.TransitionKind.DIP_WHITE,
                        -> {
                            val colour = requireNotNull(
                                TransitionAlphaMath.dipColour(window.kind),
                            )
                            add(
                                EdlDipEffect(
                                    colour = colour,
                                    windowStartUs = windowStartUs,
                                    windowEndUs = windowEndUs,
                                    incoming = true,
                                ),
                            )
                        }
                        TransitionAlphaMath.TransitionKind.BLUR -> {
                            add(
                                EdlBlurEffect(
                                    windowStartUs = windowStartUs,
                                    windowEndUs = windowEndUs,
                                    incoming = true,
                                    horizontal = true,
                                ),
                            )
                            add(
                                EdlBlurEffect(
                                    windowStartUs = windowStartUs,
                                    windowEndUs = windowEndUs,
                                    incoming = true,
                                    horizontal = false,
                                ),
                            )
                        }
                        else -> Unit
                    }
                },
            )
            // Known media3 1.11.0 artifact (Stage 5 defect #20 investigation,
            // characterized by ExportCrossfadeLuminanceInstrumentedTest): with
            // a caption overlay pass in the composition, ONE frame near this
            // sequence's start can composite as the un-faded incoming clip.
            // Per-frame instrumentation proved this class's settings correct
            // at every queried PTS, so the artifact is inside Media3's
            // multi-input handling at secondary-stream start. A leading
            // FILLER item (stream alive from t=0) was tried as a fix and
            // measured WORSE on the 400 ms geometry (two glitch frames
            // instead of one) while fixing the 800 ms one — the timing
            // sensitivity is not reliably tunable from outside media3, so
            // the structure is kept as-is and the artifact is characterized,
            // gated and reported upstream rather than papered over.
            val overlaySeqBuilder = EditedMediaItemSequence.Builder(setOf(C.TRACK_TYPE_VIDEO))
            if (windowStartUs > 0) {
                overlaySeqBuilder.addGap(windowStartUs)
            }
            for (item in overlayItems) {
                overlaySeqBuilder.addItem(item)
            }
            // Media3 takes the export's CLOCK and output format from the
            // lowest-indexed video sequence ("primary", see
            // `AssetLoaderInputTracker.getIndexForPrimarySequence`). Motion
            // heads are registered before the base so they paint above it —
            // which makes them primary, so without this tail gap the file
            // ended when the head did (a 1.5 s timeline exported as 1.0 s).
            // The gap composites black; `CrossfadeCompositorSettings` keeps
            // the whole motion head transparent outside its window.
            if (TransitionAlphaMath.paintsHeadAboveBase(window.kind)) {
                val tailTicks = projectEndTicks - (window.startTicks + window.durationTicks)
                if (tailTicks > 0) {
                    overlaySeqBuilder.addGap(us(tailTicks))
                }
            }
            val overlaySeq = overlaySeqBuilder.build()
            headSequences.add(
                TransitionHead(
                    sequence = overlaySeq,
                    window = TransitionAlphaMath.Window(windowStartUs, windowEndUs, window.kind),
                    aboveBase = TransitionAlphaMath.paintsHeadAboveBase(window.kind),
                ),
            )
        }

        // -- next..: overlay video/graphic tracks (PiP-style layers) ---------
        val overlayVisualTracks = overlayVisualTracksOf(edl)
        for (track in overlayVisualTracks) {
            for (rawClip in track.clips.sortedBy { it.startTicks }) {
                // Stickers and graphics are GENERATED content: the webview
                // prerenders them into the overlay bitmaps (overlay-frames.ts)
                // and they carry no media asset. Treating them as PiP layers
                // made `requireAsset` throw ExportUnsupportedException, so a
                // project with a single sticker failed to export at all.
                if (isPrerenderedOverlayClip(rawClip)) continue
                // Nominal -> output clock (cumulative cross-fade shift ahead
                // of this clip) — same start-only remap as the preview.
                val clip = rawClip.copy(startTicks = placements.remapNominalTick(rawClip.startTicks))
                val asset = requireAsset(edl, clip)
                val animated = KeyframeEvaluator.hasVisualAnimations(clip)
                val items = buildTimelineItems(
                    clip = clip,
                    asset = asset,
                    us = ::us,
                    ticksPerSecond = tps,
                    canvasWidth = edl.meta.canvasWidth,
                    canvasHeight = edl.meta.canvasHeight,
                    frameRate = outputFrameRate,
                    outputWidth = edl.output.resolutionWidth,
                    outputHeight = edl.output.resolutionHeight,
                    removeAudio = true, // PiP/overlay visual layers are silent in v1.
                    // A keyframed PiP clip gets its per-frame alpha from the
                    // compositor (it composites over video, so real alpha is
                    // needed); the item itself carries no opacity effect.
                    applyOpacity = !animated,
                )
                // Gap-first sequence, video-only — same rule as the
                // transition sequence above.
                val seqBuilder = EditedMediaItemSequence.Builder(setOf(C.TRACK_TYPE_VIDEO))
                if (clip.startTicks > 0) {
                    seqBuilder.addGap(us(clip.startTicks))
                }
                for (item in items) {
                    seqBuilder.addItem(item)
                }
                // Same primary-clock rule as the motion heads above: overlay
                // sequences are registered BEFORE the base, so the first one
                // is the sequence Media3 takes the export clock and output
                // format from (`AssetLoaderInputTracker
                // .getIndexForPrimarySequence`). Without this trailing gap the
                // video stream ended when the first/short overlay clip ended
                // while the audio ran to the project end — reproduced twice
                // on the POCO (Gate B3: 592 frames / 20.46s video against a
                // 41.01s file). The gap composites black;
                // `CrossfadeCompositorSettings` keeps the whole input
                // transparent outside the clip's span (see
                // `overlaySpansBySequence`).
                val tailTicks = projectEndTicks - (clip.startTicks + clip.durationTicks)
                if (tailTicks > 0) {
                    seqBuilder.addGap(us(tailTicks))
                }
                val seq = seqBuilder.build()
                val overlayIndex = overlaySequences.size
                overlaySequences.add(seq)
                overlaySettingsBySequence.add(null)
                overlayAlphaBySequence.add(null)
                overlaySpansBySequence.add(
                    TransitionAlphaMath.Span(
                        startUs = us(clip.startTicks),
                        endUs = us(clip.startTicks + clip.durationTicks),
                    ),
                )
                if (animated) {
                    // Round 47: geometry (position/scale/rotation, keyframed)
                    // is applied ONCE, by the item's animated
                    // `EdlTransformEffect`; the compositor only supplies the
                    // evaluated alpha. NOTE the static path below applies
                    // scale/rotation here AND (when non-identity) in the item
                    // effect — that pre-existing double application is left
                    // as-is for static clips and needs the emulator golden
                    // frame to settle; animated clips deliberately do not
                    // inherit it.
                    overlayAlphaBySequence[overlayIndex] =
                        CrossfadeCompositorSettings.AnimatedOverlayAlpha(clip, us(clip.startTicks), tps)
                } else {
                    overlaySettingsBySequence[overlayIndex] = StaticOverlaySettings.Builder()
                        .setAlphaScale(clip.opacity.toFloat())
                        .setScale(clip.transform.scaleX.toFloat(), clip.transform.scaleY.toFloat())
                        .setRotationDegrees(clip.transform.rotateDegrees.toFloat())
                        .build()
                }
            }
        }

        // Assemble in Media3 paint order (first registered paints on TOP):
        // motion heads (slide/push, above the base), overlay visuals, base,
        // alpha heads (crossfade/zoom, beneath the base). Re-key the compositor
        // maps to the final input indices.
        val aboveBaseWindows = mutableMapOf<Int, TransitionAlphaMath.Window>()
        headSequences.filter { it.aboveBase }.forEach {
            aboveBaseWindows[sequences.size] = it.window
            sequences.add(it.sequence)
        }
        overlaySequences.forEachIndexed { index, seq ->
            sequences.add(seq)
            overlaySettingsBySequence[index]?.let { overlaySettingsByIndex[index] = it }
            overlayAlphaBySequence[index]?.let { animatedOverlayAlphaByIndex[index] = it }
            overlaySpansByIndex[index] = overlaySpansBySequence[index]
        }
        sequences.add(baseSequence)
        val baseInputIndex = sequences.size - 1
        headSequences.filterNot { it.aboveBase }.forEach { head ->
            sequences.add(head.sequence)
            transitionWindows[sequences.size - 1] = head.window
        }
        var nextIndex = sequences.size

        // -- audio sequences ---------------------------------------------------
        // ALL audio — the main track's own clip audio included — travels in
        // dedicated audio-only sequences, gap-padded across the project's full
        // length. The base sequence above is video-only for a reason: a
        // sequence that declares an audio track but contains an item with no
        // audio (a still, which is normal on a main track) had its audio input
        // released the moment that item started, while the previous item's
        // renderer was still feeding it — media3 then failed the whole export
        // with a bare "Asset loader error" at exactly the video->image
        // boundary (reproduced on the emulator at ~50% of a 6s-video +
        // 6s-image timeline). Splitting audio out means every audio sequence
        // holds audio for its entire length, and silence is expressed as a gap
        // (which media3 fills), not as a silent item.
        /** The clips of one audio-only sequence: audible, in time order. */
        fun audibleClips(clips: List<EdlClip>, trackMuted: Boolean): List<EdlClip> =
            clips
                .filter { clip ->
                    if (trackMuted || clip.muted || !edl.output.includeAudio || clip.assetId == null) {
                        false
                    } else {
                        // Only assets that ACTUALLY carry audio may enter an
                        // audio-only Media3 sequence. Stage 13 POCO QA found a
                        // release-blocking crash for ordinary video-only MP4s:
                        // this filter admitted them, addAudioSequence then set
                        // removeVideo=true, while buildEditedMediaItem also
                        // inferred removeAudio=true from asset.hasAudio=false.
                        // Media3 correctly rejects an EditedMediaItem with
                        // BOTH streams removed. Omitting the clip here makes
                        // its time range silence in the dedicated audio lane.
                        //						// Assetless clips are still skipped above (e.g. generated
						// content with no media row); bundled library sounds since
						// stay null-free once materialized into a real asset at
						// insert/export time (GitHub #63). Images are silent by
						// definition.
                        val asset = requireAsset(edl, clip)
                        asset.kind != EdlAssetKind.IMAGE && asset.hasAudio
                    }
                }
                .sortedBy { it.startTicks }

        // The summed mix is limited by `LimitingAudioMixer` (installed on the
        // Transformer), so nothing here needs to reserve headroom.
        val audioSources = buildList {
            add(audibleClips(placements.placedClips.map { it.clip }, mainTrack.muted))
            for (track in edl.tracks.filter { it.kind == EdlTrackKind.AUDIO }) {
                // Non-main audio rides the nominal clock; shift its start by
                // the cumulative overlaps ahead of it (preview parity).
                add(
                    audibleClips(
                        track.clips.map { it.copy(startTicks = placements.remapNominalTick(it.startTicks)) },
                        track.muted,
                    ),
                )
            }
        }.filter { it.isNotEmpty() }

        // Automatic ducking: ONE envelope for the whole export, built from the
        // dialogue clips actually placed (already remapped to the output
        // timeline and already muted-filtered by `audibleClips`). Only
        // `music`-role clips are attenuated; nothing else is touched. Null
        // when the document has no ducking settings or no dialogue, which is
        // every project saved before this feature.
        val duckingEnvelope = VoiceoverDucking.from(
            settings = edl.output.audioDucking,
            dialogueClips = audioSources.flatten(),
            ticksPerSecond = tps,
        )

        fun addAudioSequence(audible: List<EdlClip>) {
            var seqBuilder = EditedMediaItemSequence.Builder(setOf(C.TRACK_TYPE_AUDIO))
            var cursorTicks = 0L
            for (originalClip in audible) {
                // Audio clips that start beyond the visual output are not
                // part of a video export. If one straddles the visual end,
                // trim it exactly to that boundary so Media3 cannot extend the
                // composition into black frames just to finish the audio.
                if (originalClip.startTicks >= projectEndTicks) continue

                val remainingTicks = projectEndTicks - originalClip.startTicks
                val clip =
                    if (originalClip.durationTicks <= remainingTicks) {
                        originalClip
                    } else {
                        originalClip.copy(
                            durationTicks = remainingTicks,
                            sourceEndTicks = originalClip.sourceStartTicks +
                                Math.round(remainingTicks * originalClip.speed.toDouble()),
                        )
                    }

                if (clip.startTicks > cursorTicks) {
                    seqBuilder = seqBuilder.addGap(us(clip.startTicks - cursorTicks))
                }
                val processed = processedAudio[clip.clipId]
                seqBuilder = seqBuilder.addItem(
                    if (processed != null) {
                        // The denoised WAV replaces this clip's audio wholesale:
                        // it already covers the source span (trim, reverse and
                        // any generated-reverse media included), so the item
                        // plays it unclipped and the SAME speed/fade/EQ/volume/
                        // ducking chain as the untreated path rides on top.
                        buildProcessedAudioItem(
                            clip = clip,
                            artifact = processed,
                            us = ::us,
                            ticksPerSecond = tps,
                            ducking = if (clip.audioRole == "music") duckingEnvelope else null,
                        )
                    } else {
                        buildEditedMediaItem(
                            clip = clip,
                            asset = requireAsset(edl, clip),
                            us = ::us,
                            ticksPerSecond = tps,
                            canvasWidth = edl.meta.canvasWidth,
                            canvasHeight = edl.meta.canvasHeight,
                            frameRate = outputFrameRate,
                            outputWidth = edl.output.resolutionWidth,
                            outputHeight = edl.output.resolutionHeight,
                            removeAudio = false,
                            removeVideo = true,
                            ducking = if (clip.audioRole == "music") duckingEnvelope else null,
                        )
                    },
                )
                cursorTicks = clip.startTicks + clip.durationTicks
            }
            // Trailing silence: a music clip is routinely shorter than the
            // visual timeline under it, and a sequence that just ENDS is torn
            // down while the composition still runs — the same released-input
            // failure. Silence may pad audio TO the visual end, never beyond it.
            if (cursorTicks < projectEndTicks) {
                seqBuilder = seqBuilder.addGap(us(projectEndTicks - cursorTicks))
            }
            sequences.add(seqBuilder.build())
        }

        for (source in audioSources) addAudioSequence(source)

        // -- text/caption overlays: one composition-level OverlayEffect -----
        // Preview-rendered frames win when supplied; the native Spannable
        // renderer below stays as the fallback for callers that send none.
        val prerendered = prerenderedOverlay
            ?: if (overlayFrames.isNotEmpty()) PrerenderedOverlay(overlayFrames) else null
        val textOverlays: List<androidx.media3.effect.TextureOverlay> =
            if (prerendered != null) {
                listOf(prerendered)
            } else edl.overlays
            .filter { it.kind == EdlOverlayKind.TEXT || it.kind == EdlOverlayKind.CAPTION }
            .sortedBy { it.zIndex }
            .mapNotNull { overlay ->
                val clip = findClip(edl, overlay.trackId, overlay.clipId) ?: return@mapNotNull null
                // Nominal -> output clock (start-only remap, preview parity).
                val startTicks = placements.remapNominalTick(overlay.startTicks)
                EdlTextOverlay(
                    clip = clip,
                    startUs = us(startTicks),
                    endUs = us(startTicks + overlay.durationTicks),
                    canvasWidth = edl.meta.canvasWidth,
                    canvasHeight = edl.meta.canvasHeight,
                )
            }

        val compositionVideoEffects = mutableListOf<Effect>()
        if (edl.output.resolutionWidth > 0 && edl.output.resolutionHeight > 0) {
            // GitHub #29 / PAV-82 — final output-size pass, CROP not FIT.
            //
            // Two measured constraints pin this effect's shape (isolated API-35-
            // class emulator, 2026-10-22, ExportCrossfadeLuminanceInstrumentedTest
            // + ExportCrossfadeGeometryProbeInstrumentedTest across three builds):
            //
            //  1. It MUST exist. Without any composition-level Presentation, the
            //     caption/prerendered-overlay crossfades composite the incoming
            //     clip at FULL opacity across nearly the whole transition window
            //     (measured = baselineB exactly at a=0.50 and a=0.75 on the
            //     per-item-only build) — the alpha ramp is lost. With this pass
            //     present the same fixtures blend pixel-exactly except the one
            //     characterized media3 frame at window start+100 ms.
            //  2. It must NOT shrink an already-normalized frame. The per-item
            //     SCALE_TO_FIT below (GitHub #20/#32) is what fills the frame;
            //     a second composition-level SCALE_TO_FIT re-fits the
            //     compositor's macroblock-aligned working frame (1080->1088 on
            //     the POCO) back into the output box, shrinking the picture
            //     ~0.7% and leaving the black border #29 was filed about.
            //
            // LAYOUT_SCALE_TO_FIT_WITH_CROP satisfies both: when the incoming
            // frame is already exactly output-sized it is a no-op (`isNoOp`
            // returns true for equal dimensions), so the picture keeps full
            // edge coverage; when a device hands the compositor a slightly
            // larger macroblock-aligned frame (1920x1088 on the POCO) it is
            // cropped DOWN to the output box instead of letterboxed into it,
            // so the encoder still receives the exact requested geometry with
            // no introduced border and no picture shrink. Aspect-ratio
            // mismatch cannot occur here: every visual item was already fitted
            // to this exact output size per-item, so crop-vs-fit only ever
            // differ on the alignment padding, never on content aspect — the
            // crop removes padding, not picture.
            //
            // The output canvas is the PROJECT canvas (`edl.output.*`) and does
            // not depend on clip rotation: rotating a clip re-frames its pixels
            // inside that canvas (see EdlTransformEffect) and must never swap
            // the declared portrait/landscape shape of the project.
            compositionVideoEffects.add(
                Presentation.createForWidthAndHeight(
                    edl.output.resolutionWidth,
                    edl.output.resolutionHeight,
                    Presentation.LAYOUT_SCALE_TO_FIT_WITH_CROP,
                ),
            )
        }
        if (textOverlays.isNotEmpty()) {
            compositionVideoEffects.add(OverlayEffect(ImmutableList.copyOf(textOverlays)))
        }

        val compositorSettings = CrossfadeCompositorSettings(
            baseInputIndex = baseInputIndex,
            windowsByInputIndex = transitionWindows,
            overlayTrackSettingsByInputIndex = overlaySettingsByIndex,
            animatedOverlayAlphaByInputIndex = animatedOverlayAlphaByIndex,
            aboveBaseWindowsByInputIndex = aboveBaseWindows,
            overlaySpansByInputIndex = overlaySpansByIndex,
            outputSize = Size(edl.output.resolutionWidth, edl.output.resolutionHeight),
        )

        // `nextIndex` ended as the count of VIDEO-producing sequences (index 0
        // is the base track; each cross-fade window and each PiP overlay clip
        // added one more). Media3 builds a SingleInputVideoGraph when there is
        // only one of them, and that graph throws
        // "SingleInputVideoGraph does not use VideoCompositor, and therefore
        // cannot apply VideoCompositorSettings" from its constructor — so a
        // plain project with no transition and no overlay clip could never
        // export at all (caught on the emulator; the audio-only sequences
        // appended after this counter do not make the graph multi-input).
        val builder = Composition.Builder(sequences)
        if (nextIndex > 1) {
            builder.setVideoCompositorSettings(compositorSettings)
        }
        return builder
            .setEffects(
                Effects(
                    emptyList(),
                    compositionVideoEffects,
                ),
            )
            .build()
    }

    // GitHub #55 / PAV-148: these messages used to name only a clip UUID
    // ("clip 71a7d579-… has no assetId"), which is what reached the user and
    // told them nothing. Every refusal now carries the clip's own name and
    // kind so the offending clip can be identified in the timeline. The sheet
    // pre-flights the same conditions (`assertMediaReferencesResolved`), so
    // this text is the last line of defence, not the first thing users read.
    /**
     * Clips whose pixels arrive as prerendered overlay frames rather than from
     * a decoded media asset. They belong to a visual overlay track (stickers
     * and graphics share `EdlTrackType.GRAPHIC`) but must not be built as PiP
     * media items. Text and captions already bypass this loop by track type;
     * listed here too so the predicate stands on its own.
     */
    internal fun isPrerenderedOverlayClip(clip: EdlClip): Boolean =
        clip.assetId == null && clip.kind in PRERENDERED_OVERLAY_KINDS

    /** Overlay video/graphic tracks that become their own video input,
     *  highest z first (the first registered sequence is painted on top). */
    private fun overlayVisualTracksOf(edl: Edl): List<EdlTrack> = edl.tracks
        .filter {
            it.kind == EdlTrackKind.OVERLAY &&
                (it.trackType == EdlTrackType.VIDEO || it.trackType == EdlTrackType.GRAPHIC)
        }
        .sortedByDescending { it.zIndex }

    /**
     * True when [buildComposition] will give media3 MORE THAN ONE video input
     * — a transition head, or a PiP/overlay visual clip — so the export runs
     * through a `VideoCompositor` instead of media3's single-input graph.
     *
     * `Media3Exporter` uses this to decide whether the encoder frame bound is
     * safe. media3 1.11.0 enforces
     * `experimentalSetMaxFramesInEncoder` by rendering every output frame
     * explicitly with its presentation time
     * (`VideoSampleExporter.renderFramesAutomatically = false`), and on the
     * API 35 emulator that path composites the transition window WITHOUT the
     * incoming head: four motion-transition pixel gates then measure the base
     * clip alone ("incoming clip must cover ~84% of the frame, was 0%"),
     * while the unbounded automatic path renders them correctly. The frame
     * bound therefore applies only to single-input compositions, which is
     * exactly the shape the POCO export death was reproduced on (plain
     * multi-clip timeline, no transitions, no overlays).
     */
    fun usesVideoCompositor(edl: Edl): Boolean {
        val mainClips = edl.mainTrack()?.clips
            ?.filter { it.kind == "video" || it.kind == "image" }
            ?.sortedBy { it.startTicks }
            ?: emptyList()
        if (MainTrackPlacements.build(mainClips, edl.transitions).windows.isNotEmpty()) return true
        return overlayVisualTracksOf(edl).any { track: EdlTrack ->
            track.clips.any { clip: EdlClip -> !isPrerenderedOverlayClip(clip) }
        }
    }

    private fun requireAsset(edl: Edl, clip: EdlClip): EdlAsset {
        val label = "clip \"${clip.name}\" (${clip.kind}, ${clip.clipId})"
        val assetId = clip.assetId
            ?: throw ExportUnsupportedException(
                "$label has no assetId — this clip lost its media reference; replace or delete it, then export again",
            )
        val asset = edl.assetById(assetId)
            ?: throw ExportUnsupportedException(
                "$label references assetId $assetId, which is not in this project's asset list",
            )
        if (asset.sourceUri == null) {
            throw ExportUnsupportedException(
                "asset ${asset.assetId} (${asset.name}) for $label has no sourceUri — media import (M4) has not run for this asset",
            )
        }
        return asset
    }

    private fun findClip(edl: Edl, trackId: String, clipId: String): EdlClip? =
        edl.tracks.firstOrNull { it.trackId == trackId }
            ?.clips?.firstOrNull { it.clipId == clipId }

    /**
     * Expands one clip into the [EditedMediaItem]s that cover it. A plain clip
     * is one item; an animated GIF asset becomes one still item per DISPLAYED
     * frame, each holding for that frame's own delay. Spans come from
     * `GifFrameTimeline` — the same trim, loop/ hold and speed mapping the
     * shared renderer uses — and each frame is built through
     * `buildEditedMediaItem`, so crop, framing, transform, keyframes, opacity
     * and colour effects apply per frame exactly as they do to a still.
     */
    private fun buildTimelineItems(
        clip: EdlClip,
        asset: EdlAsset,
        us: (Long) -> Long,
        ticksPerSecond: Long,
        canvasWidth: Int,
        canvasHeight: Int,
        frameRate: Int,
        outputWidth: Int,
        outputHeight: Int,
        itemStartTicks: Long = clip.startTicks,
        removeAudio: Boolean,
        applyOpacity: Boolean = true,
        /** Unitless 0..500 project background blur; 0 = no blur backdrop. */
        backgroundBlurIntensity: Float = 0f,
        /** Derived transition passes applied to every item of this clip. */
        transitionEffects: List<Effect> = emptyList(),
    ): List<EditedMediaItem> {
        val gif = asset.gif
        val isImageClip = isStillImageClip(clip, asset)
        if (gif != null && gif.frames.isNotEmpty() && isImageClip) {
            val spans = GifFrameTimeline.spans(
                GifFrameTimelineArgs(
                    frameDurationTicks = gif.frames.map { it.durationTicks },
                    loopCount = gif.loopCount,
                    sourceStartTicks = clip.sourceStartTicks,
                    sourceEndTicks = clip.sourceEndTicks,
                    timelineDurationTicks = clip.durationTicks,
                    speedNumerator = clip.speed.numerator,
                    speedDenominator = clip.speed.denominator,
                ),
            )
            if (spans.isEmpty()) {
                throw ExportUnsupportedException(
                    "GIF clip ${clip.clipId} (${asset.name}) produced no frame spans " +
                        "(durationTicks=${clip.durationTicks}, source=${clip.sourceStartTicks}..${clip.sourceEndTicks})",
                )
            }
            var elapsedTicks = 0L
            return spans.map { span ->
                val frame = gif.frames[span.frameIndex]
                val frameAsset = asset.copy(sourceUri = frame.uri)
                // The span length already IS timeline ticks — the frame is a
                // still, so no retiming is applied twice.
                val frameClip = clip.copy(
                    durationTicks = span.timelineTicks,
                    speed = EdlRational(1, 1),
                )
                val item = buildEditedMediaItem(
                    clip = frameClip,
                    asset = frameAsset,
                    us = us,
                    ticksPerSecond = ticksPerSecond,
                    canvasWidth = canvasWidth,
                    canvasHeight = canvasHeight,
                    frameRate = frameRate,
                    outputWidth = outputWidth,
                    outputHeight = outputHeight,
                    itemStartTicks = itemStartTicks + elapsedTicks,
                    removeAudio = removeAudio,
                    applyOpacity = applyOpacity,
                    backgroundBlurIntensity = backgroundBlurIntensity,
                    transitionEffects = transitionEffects,
                )
                elapsedTicks += span.timelineTicks
                item
            }
        }

        return listOf(
            buildEditedMediaItem(
                clip = clip,
                asset = asset,
                us = us,
                ticksPerSecond = ticksPerSecond,
                canvasWidth = canvasWidth,
                canvasHeight = canvasHeight,
                frameRate = frameRate,
                outputWidth = outputWidth,
                outputHeight = outputHeight,
                itemStartTicks = itemStartTicks,
                removeAudio = removeAudio,
                applyOpacity = applyOpacity,
                backgroundBlurIntensity = backgroundBlurIntensity,
                transitionEffects = transitionEffects,
            ),
        )
    }

    /**
     * True when this clip is a positively identified still image.
     *
     * Positive kind evidence (clip/asset kind says image) is sufficient.
     * The fallback is deliberately narrow: a still whose asset NAME ends in
     * a still-image extension. It exists for custody where the importer
     * stored the still as a one-frame VIDEO proxy (asset kind VIDEO, clip
     * kind "video", e.g. `1000219261.png` on the Product Ad device project):
     * Media3 decodes that proxy at its single 0-duration sample and the
     * base sequence ends at the fade window's start, truncating every
     * following clip (POCO 2026-12-14; emulator `ExportStillFirstCrossfade-
     * InstrumentedTest`: last sample 1.6 s of 3.6 s). Routing it through
     * the image pipeline synthesises frames for the clip's full duration at
     * the export frame rate — same bitmap, zero unbounded frame buffers.
     *
     * NAME-ONLY EVIDENCE IS A CANDIDATE, NOT A VERDICT (hardened
     * 2026-12-15). A file name is user data, not proof of content: a real
     * video renamed `clip.png` must never be flattened to a PNG, and an
     * animated GIF/WebP must never lose its frames. So the name test alone
     * only makes an asset a CANDIDATE for `StillProxyMaterializer`, which
     * then reads the container itself (`StillSourceProbe`) and materializes
     * ONLY a genuine one-frame, ~zero-duration still proxy. This
     * composition-side predicate stays the AUTHORITATIVE one: it routes a
     * clip to the image pipeline when the clip or asset kind says image —
     * which, after materialization rewrites the asset to kind IMAGE with a
     * real PNG uri, is exactly the assets this path produced. An asset the
     * materializer deliberately left as a genuine video (kind VIDEO, a
     * `.mp4` uri) is NOT a still here even if its name ends in `.png`, so
     * its real samples still decode as video. `isStillImageClipCandidate`
     * is the wider, name-inclusive test used ONLY to select candidates for
     * the container probe.
     */
    internal fun isStillImageClip(
        clip: EdlClip,
        asset: EdlAsset,
    ): Boolean =
        clip.kind == "image" || asset.kind == EdlAssetKind.IMAGE

    /**
     * Wider still CANDIDATE test (see [isStillImageClip]): authoritative
     * kinds, plus a still-image file name. Used by `StillProxyMaterializer`
     * to select assets worth probing; the container probe there decides.
     */
    internal fun isStillImageClipCandidate(
        clip: EdlClip,
        asset: EdlAsset,
    ): Boolean {
        if (isStillImageClip(clip, asset)) return true
        return TransformerImageUtil.nameExtension(asset.name) in STILL_IMAGE_EXTENSIONS
    }

    /**
     * File extensions that positively identify a still image. A video
     * file never ends in one of these, so this cannot misclassify a
     * legitimate short or VFR video (see `isStillImageClip`).
     */
    private val STILL_IMAGE_EXTENSIONS: Set<String> = setOf(
        "png", "jpg", "jpeg", "webp", "bmp", "gif", "avif", "heic", "heif",
    )

    /**
     * An audio-only item that plays an already-rendered denoised WAV.
     *
     * The artifact covers exactly the clip's SOURCE span, so the item needs no
     * source trim of its own — trim, reverse and generated-reverse media are
     * already inside it. Everything downstream of the samples is unchanged:
     * the same `ClipGainAudioProcessor` (volume, keyframed volume, fades, EQ,
     * ducking, limiter) and the same speed/ramp parameters as the untreated
     * path, applied exactly once. When the clip was shortened to the project's
     * visual end, the artifact is clipped to that same span.
     */
    private fun buildProcessedAudioItem(
        clip: EdlClip,
        artifact: ProcessedAudioExport.Artifact,
        us: (Long) -> Long,
        ticksPerSecond: Long,
        ducking: VoiceoverDucking?,
    ): EditedMediaItem {
        val unsupportedKeyframes = KeyframeEvaluator.unsupportedAnimationPaths(clip)
        if (unsupportedKeyframes.isNotEmpty()) {
            throw ExportUnsupportedException(
                "clip ${clip.clipId} has keyframes on ${unsupportedKeyframes.joinToString()}; native export " +
                    "supports keyframes on transform.*, opacity and volume only",
            )
        }
        val spanUs = us(clip.sourceEndTicks - clip.sourceStartTicks)
        val endUs = if (spanUs > 0) minOf(artifact.durationUs, spanUs) else artifact.durationUs
        if (endUs <= 0) {
            throw ExportUnsupportedException(
                "clip \"${clip.name}\" (${clip.clipId}): the denoised audio is empty",
            )
        }
        val mediaItem = MediaItem.Builder()
            .setUri(Uri.fromFile(artifact.file))
            .setClippingConfiguration(
                MediaItem.ClippingConfiguration.Builder()
                    .setStartPositionUs(0)
                    .setEndPositionUs(endUs)
                    .build(),
            )
            .build()
        val builder = EditedMediaItem.Builder(mediaItem)
            .setRemoveAudio(false)
            .setRemoveVideo(true)
            .setEffects(
                Effects(
                    listOf(
                        ClipGainAudioProcessor(
                            volumeDb = clip.volumeDb,
                            audioFade = clip.audioFade,
                            eq = clip.eq,
                            ticksPerSecond = ticksPerSecond,
                            speed = clip.speed,
                            sourceDurationTicks = clip.sourceEndTicks - clip.sourceStartTicks,
                            volumeChannel = KeyframeEvaluator.volumeChannel(clip),
                            ducking = ducking,
                            clipStartTicks = clip.startTicks,
                        ),
                    ),
                    emptyList(),
                ),
            )
        val ramp = clip.speedRamp
        if (ramp != null) {
            if (clip.maintainPitch) {
                throw ExportUnsupportedException(
                    "clip \"${clip.name}\" (${clip.clipId}) asks for pitch preservation on a speed ramp; " +
                        "ramped speed is pitch-changing in both the preview and this exporter",
                )
            }
            builder.setSpeed(
                SpeedParameters(
                    RampSpeedProvider.create(
                        ramp = ramp,
                        clipDurationTicks = clip.durationTicks,
                        sourceSpanTicks = clip.sourceEndTicks - clip.sourceStartTicks,
                        ticksPerSecond = ticksPerSecond,
                    ),
                    /* shouldMaintainPitch= */ false,
                ),
            )
        } else if (clip.speed.numerator != clip.speed.denominator) {
            builder.setSpeed(
                SpeedParameters(
                    ConstantSpeedProvider(clip.speed.toDouble().toFloat()),
                    clip.maintainPitch,
                ),
            )
        }
        return builder.build()
    }

    private fun buildEditedMediaItem(
        clip: EdlClip,
        asset: EdlAsset,
        us: (Long) -> Long,
        ticksPerSecond: Long,
        canvasWidth: Int,
        canvasHeight: Int,
        removeAudio: Boolean,
        removeVideo: Boolean = false,
        /** Output frame rate this item must honour (whole fps). See the
         *  `setFrameRate` contract comment below. */
        frameRate: Int = 30,
        outputWidth: Int = 0,
        outputHeight: Int = 0,
        /** Composition-time start of this item = keyframe-local tick 0.
         *  Every sequence is gap-padded from 0, so it is the clip's own
         *  startTicks except for a transition head (see the caller). */
        itemStartTicks: Long = clip.startTicks,
        /** False when the compositor owns this item's opacity (animated PiP). */
        applyOpacity: Boolean = true,
        /** Unitless 0..500; > 0 replaces the framing Presentation with the
         *  background-blur composite (blurred fill backdrop + sharp fit
         *  foreground). Overlay sequences pass 0. */
        backgroundBlurIntensity: Float = 0f,
        /** Derived transition passes (wipe/dip/blur) for this item. */
        transitionEffects: List<Effect> = emptyList(),
        /** Automatic ducking envelope for this item, or `null` when it is not
         *  a designated music bed (see `VoiceoverDucking`). Only audio-only
         *  sequence items ever get one. */
        ducking: VoiceoverDucking? = null,
    ): EditedMediaItem {
        val unsupportedKeyframes = KeyframeEvaluator.unsupportedAnimationPaths(clip)
        if (unsupportedKeyframes.isNotEmpty()) {
            throw ExportUnsupportedException(
                "clip ${clip.clipId} has keyframes on ${unsupportedKeyframes.joinToString()}; native export " +
                    "supports keyframes on transform.*, opacity and volume only",
            )
        }
        // GitHub #48 / PAV-142: effects are MAPPED, not refused. This used
        // to throw for any non-empty `clip.effects`, which made every export
        // of a project with a single Adjust slider change fail (the Adjust and
        // Filters panels write exactly these effects). `ColorGrade` still
        // throws for effect types or params it cannot express, so an
        // unsupported edit fails loudly instead of vanishing from the file.
        // `sharpen`/`vignette` are spatial, so they are separate passes rather
        // than matrix entries.
        //
        // EFFECT ORDER IS EDL ORDER, one effect at a time. The preview's
        // `resolveEffectPassGroups` walks `element.effects` in the same order,
        // so a chroma key added between an Adjust and a Filter keys the ADJUSTED
        // frame and is then itself graded — not "all grades, then all keys".
        val sourceUri = requireNotNull(asset.sourceUri) // requireAsset() already guaranteed non-null.
        val isImage = isStillImageClip(clip, asset)
        val mediaItemBuilder = MediaItem.Builder().setUri(sourceUri)
        if (isImage) {
            // A still has no track of its own to decode, so media3 asks the
            // MediaItem how long to synthesize one for. Without this the image
            // asset loader reports no output track and the export dies partway
            // with "The asset loader has no audio or video track to output" —
            // reported only as a generic "Asset loader error" (this is the one
            // that survived three earlier fixes on the emulator). The
            // EditedMediaItem's own `setDurationUs` below is NOT a substitute;
            // both are required, and `setFrameRate` tells it how many frames
            // to emit across that span.
            mediaItemBuilder.setImageDurationMs(us(clip.durationTicks) / 1_000)
        } else {
            mediaItemBuilder.setClippingConfiguration(
                MediaItem.ClippingConfiguration.Builder()
                    .setStartPositionUs(us(clip.sourceStartTicks))
                    .setEndPositionUs(us(clip.sourceEndTicks))
                    .build(),
            )
        }

        val videoEffects = mutableListOf<Effect>()
        val itemStartUs = us(itemStartTicks)
        // Crop FIRST: it is a vertex-shader MatrixTransformation whose output
        // frame is the cropped region (`Crop.configure`), so every following
        // effect — transform, opacity, colour grade, framing Presentation —
        // sees the cropped frame exactly like the preview compositor, which
        // samples `sourceRect` out of the full texture.
        if (!removeVideo) {
            EdlCropEffect.create(clip.crop)?.let { videoEffects.add(it) }
            // Masks are a fragment pass, and the order matters in exactly the
            // way the preview's does. `Crop` changes the frame size, so Media3
            // runs it inline and this pass sees the CROPPED frame — the same
            // canvas the preview draws its mask texture on. `EdlTransformEffect`
            // (scale/rotate/position/flip) and the Presentation are
            // size-preserving matrices that Media3 applies to the finished
            // chain, so the mask must be evaluated BEFORE them: placed after
            // `EdlTransformEffect`, an overlay offset by (-80,-80) kept its
            // bright region fixed on the canvas while the clip slid underneath
            // (measured on decoded frames).
            if (clip.masks.isNotEmpty()) {
                for (mask in clip.masks) {
                    if (mask.type !in SUPPORTED_MASK_TYPES) {
                        throw ExportUnsupportedException(
                            "clip \"${clip.name}\" (${clip.clipId}) uses mask type \"${mask.type}\"; " +
                                "native export maps ${SUPPORTED_MASK_TYPES.joinToString()} and refuses the rest " +
                                "rather than silently dropping a visible mask",
                        )
                    }
                    videoEffects.add(
                        EdlMaskEffect(
                            clip = clip,
                            mask = mask,
                            canvasWidth = canvasWidth,
                            canvasHeight = canvasHeight,
                            itemStartUs = itemStartUs,
                            ticksPerSecond = ticksPerSecond,
                        ),
                    )
                }
            }
        }
        val animated = KeyframeEvaluator.hasVisualAnimations(clip)
        if (animated || !EdlTransformEffect.isIdentity(clip.transform)) {
            videoEffects.add(
                EdlTransformEffect(
                    clip,
                    canvasWidth,
                    canvasHeight,
                    itemStartUs,
                    ticksPerSecond,
                    fillFraming = clip.framing == "fill",
                ),
            )
        }
        if (applyOpacity) {
            if (KeyframeEvaluator.hasOpacityAnimation(clip)) {
                // Round 47: per-frame opacity over the black base — see the class doc.
                videoEffects.add(AnimatedOpacityRgbMatrix(clip, itemStartUs, ticksPerSecond))
            } else if (clip.opacity != 1.0) {
                videoEffects.add(AlphaScale(clip.opacity.toFloat()))
            }
        }
        // EFFECT ORDER IS EDL ORDER, one effect at a time. The preview's
        // `resolveEffectPassGroups` walks `element.effects` in the same order,
        // so a chroma key added between an Adjust and a Filter keys the ADJUSTED
        // frame and is then itself graded — not "all grades, then all keys".
        for (effect in clip.effects) {
            if (!effect.enabled) continue
            if (effect.type == ChromaKeyMath.CHROMA_KEY_TYPE) {
                val unread = effect.params.keys.filterNot { it in ChromaKeyMath.SUPPORTED_PARAMS }
                if (unread.isNotEmpty()) {
                    throw ExportUnsupportedException(
                        "clip ${clip.clipId} has ${unread.joinToString()} on its \"${effect.type}\" " +
                            "effect; native export does not read those params and refuses them " +
                            "rather than silently dropping a visual edit",
                    )
                }
                videoEffects.add(EdlChromaKeyEffect(clip = clip, effect = effect))
                continue
            }
            for (pass in ColorGrade.passesForEffect(clip, effect)) {
                when (pass.kind) {
                    ColorGradePassKind.SHARPEN ->
                        videoEffects.add(ColorGradeSpatialEffect(pass.amount, 0f))
                    ColorGradePassKind.MATRIX ->
                        videoEffects.add(ColorGradeMatrixEffect(checkNotNull(pass.matrix)))
                    ColorGradePassKind.VIGNETTE ->
                        videoEffects.add(ColorGradeSpatialEffect(0f, pass.amount))
                }
            }
        }

        // Derived transition passes run on the FINAL frame, after the user's
        // own effects (a wipe/dip/blur applies to the graded picture).
        videoEffects.addAll(transitionEffects)

        // Normalize every visual item to the export resolution HERE, per
        // item, not only through the composition-level Presentation: media3
        // pulls a trailing composition Presentation out of the effect chain to
        // size the encoder, so it runs AFTER the composition's OverlayEffect.
        // That left the preview-rendered overlays compositing onto
        // proxy-sized frames and coming out magnified and edge-cropped in the
        // exported file, while being pixel-correct in the preview. With this,
        // frames reaching the overlay stage are already at output size and the
        // overlay is a true 1:1 blit.
        if (!removeVideo && outputWidth > 0 && outputHeight > 0) {
            if (backgroundBlurIntensity > 0f) {
                // A background-blurred canvas already covers every pixel, so
                // the fit/fill layout is expressed inside the effect: the
                // backdrop is fill-cropped and blurred, the foreground is
                // fit-preserved and sharp (`BackgroundBlurEffect`).
                videoEffects.add(
                    BackgroundBlurEffect(
                        outputWidth = outputWidth,
                        outputHeight = outputHeight,
                        intensity = backgroundBlurIntensity,
                    ),
                )
            } else {
                val layout = if (clip.framing == "fill") {
                    Presentation.LAYOUT_SCALE_TO_FIT_WITH_CROP
                } else {
                    Presentation.LAYOUT_SCALE_TO_FIT
                }
                videoEffects.add(
                    Presentation.createForWidthAndHeight(
                        outputWidth,
                        outputHeight,
                        layout,
                    ),
                )
            }
        }

        val effectiveRemoveAudio = removeAudio || !asset.hasAudio
        // Noise reduction is a whole-clip spectral pass, so it cannot be a
        // streaming AudioProcessor in this pipeline: it needs the clip's decoded
        // PCM before it can estimate a profile. Until the export renders that
        // PCM and substitutes it as this item's audio, an enabled setting must
        // FAIL LOUDLY. Dropping it would export untreated audio while the
        // project, the EDL and the preview all claim the clip is denoised, and
        // nothing in the file would tell the user (the mission's explicit
        // "never silently export untreated audio" rule).
        // Noise reduction is a whole-clip spectral pass, so it is applied by
        // `ProcessedAudioExport` BEFORE the composition is built and the result
        // is substituted here as the item's audio. Reaching this with the
        // setting on means no artifact was produced for this clip (the render
        // failed, or a caller built a composition without it): exporting the
        // untreated audio while the project, the EDL and the preview all claim
        // the clip is denoised is never acceptable, so this stays fail-closed.
        if (!effectiveRemoveAudio && clip.noiseReduction?.enabled == true) {
            throw ExportUnsupportedException(
                "clip \"${clip.name}\" (${clip.clipId}) has noise reduction enabled, but no denoised " +
                    "audio was rendered for it. Export again; if it keeps failing, the clip's media " +
                    "could not be decoded or processed, and exporting the untreated audio would " +
                    "misrepresent the project.",
            )
        }
        if (effectiveRemoveAudio && removeVideo) {
            // Never hand Media3 the impossible "remove both tracks" shape.
            // Callers that want an audio-only lane must first exclude assets
            // with hasAudio=false (see audibleClips above). Keep this guard so
            // any future regression fails with a Cutlyra diagnostic instead
            // of Media3's IllegalStateException.
                            throw ExportUnsupportedException(
                    "clip ${clip.clipId} (${asset.name}) has no audio stream and cannot be used in an audio-only export sequence",
                )
            }
        // Keyframed volume on a clip whose audio is dropped is not a mismatch
        // to refuse: a muted clip, a video-only asset and an export without
        // audio all have nothing for the envelope to shape, in the preview as
        // much as here. The processor is skipped below, which is exactly what
        // the preview plays. This used to throw, so a muted clip that still
        // carried volume keys failed the whole export.

        val builder = EditedMediaItem.Builder(mediaItemBuilder.build())
            .setRemoveAudio(effectiveRemoveAudio)
            .setRemoveVideo(removeVideo)
            // Per-clip volume. Parsed since M9 but never applied on Android —
            // the slider was a no-op in every Android export until now.
            .setEffects(
                Effects(
                    if (removeAudio) {
                        emptyList()
                    } else {
                        listOf(
                            ClipGainAudioProcessor(
                                volumeDb = clip.volumeDb,
                                audioFade = clip.audioFade,
                                eq = clip.eq,
                                ticksPerSecond = ticksPerSecond,
                                speed = clip.speed,
                                sourceDurationTicks = clip.sourceEndTicks - clip.sourceStartTicks,
                                volumeChannel = KeyframeEvaluator.volumeChannel(clip),
                                ducking = ducking,
                                clipStartTicks = clip.startTicks,
                            ),
                        )
                    },
                    videoEffects,
                ),
            )

        if (isImage) {
            builder.setDurationUs(us(clip.durationTicks))
        }
        // Output frame-rate contract (GitHub #21 / Linear PAV-71). Declare
        // `setFrameRate` for EVERY visual item, not only stills:
        //
        //  - IMAGE: media3 synthesizes the still's frames at exactly this rate
        //    (ImageAssetLoader rejects RATE_UNSET with `checkState`), and the
        //    frame count across the clip's duration is derived from it. Same
        //    as before — but no longer the only caller.
        //  - VIDEO: media3 1.11.0 treats this as a MAXIMUM. Verified in its
        //    source at tag 1.11.0 (`SequenceRenderersFactory.TargetFrameRate-
        //    Helper`): decoder OUTPUT frames are dropped down to
        //    `1_000_000 / frameRate` on every API level we support (the SDK 34
        //    gate there covers only the decoder-INPUT pre-drop optimization,
        //    not the output drop), so a 60 fps source exported at 24 genuinely
        //    emits ~24 fps timestamps. The same helper's own comment states
        //    the other half verbatim: "This algorithm has no impact if the
        //    target frame rate is greater [than] input frame rate" — media3
        //    1.11.0 has no frame-DUPLICATION primitive, so 60 selected over
        //    30 fps footage stays 30 fps. That direction is an honest
        //    capability limit, disclosed in the export sheet BEFORE the
        //    export runs (the issue's "warn accurately before export and use
        //    an explicit supported fallback (not silent 30 FPS)"), not
        //    something this call can provide.
        //
        //  Leaving video items at RATE_UNSET was the PAV-71 defect: the sheet
        //  and EDL said 24/60 while media3 emitted the source cadence
        //  untouched. Audio-only items (removeVideo) have no video stream —
        //  the rate is meaningless there and intentionally not declared.
        if (!removeVideo) {
            builder.setFrameRate(frameRate)
        }
        val ramp = clip.speedRamp
        if (ramp != null) {
            // Ramped audio is pitch-changing in the preview AND here; claiming
            // pitch preservation would make the two renderers disagree.
            if (clip.maintainPitch) {
                throw ExportUnsupportedException(
                    "clip \"${clip.name}\" (${clip.clipId}) asks for pitch preservation on a speed ramp; " +
                        "ramped speed is pitch-changing in both the preview and this exporter",
                )
            }
            if (isImage) {
                throw ExportUnsupportedException(
                    "clip \"${clip.name}\" (${clip.clipId}) is a still with a speed ramp; " +
                        "a still has no source timeline to retime",
                )
            }
            val provider = RampSpeedProvider.create(
                ramp = ramp,
                clipDurationTicks = clip.durationTicks,
                sourceSpanTicks = clip.sourceEndTicks - clip.sourceStartTicks,
                ticksPerSecond = ticksPerSecond,
            )
            builder.setSpeed(SpeedParameters(provider, /* shouldMaintainPitch= */ false))
        } else if (clip.speed.numerator != clip.speed.denominator) {
            builder.setSpeed(
                SpeedParameters(ConstantSpeedProvider(clip.speed.toDouble().toFloat()), clip.maintainPitch),
            )
        }
        return builder.build()
    }
}
