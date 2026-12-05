package app.cutlyra.editor.edl

/**
 * EDL v1 — the Kotlin mirror of the frozen bridge contract
 * (`packages/editor-core/src/edl/types.ts`, plan §2.3). M9 (this file's
 * consumer is `export/EdlToComposition.kt`).
 *
 * THE ONE RULE THAT MATTERS (plan §2.2 / §2.3 rule 1, restated here because
 * it is the single easiest thing for a native mapper to get wrong): every
 * time value is an INTEGER TICK COUNT — `Long`, never `Double` — and every
 * rate is a rational pair of integers. `EdlParser` enforces this by reading
 * every `*Ticks` field with `JSONObject.getLong`, never `getDouble`; there is
 * no float-seconds conversion anywhere in this package.
 *
 * Deliberately NOT a 1:1 Kotlin data-class port of every TS field — v1's
 * exit criteria for M9 is filters/transform/opacity/crossfade+wipe-slide
 * transitions/text+sticker overlays/speed (plan §2.3 rule 4). Masks are now
 * consumed in full (`EdlClip.masks`, `export/MaskMath.kt`, `EdlMaskEffect`)
 * for rectangle/circle/ellipse/linear; unsupported shapes and preview-only
 * strokes are refused loudly rather than dropped. Keyframe animations ARE
 * consumed since round 47 (`EdlClip.animations`, `KeyframeEvaluator`).
 */

data class EdlRational(val numerator: Long, val denominator: Long) {
    init {
        require(denominator > 0) { "EdlRational.denominator must be > 0, got $denominator" }
    }

    /** Only ever used for logging/estimation — never for a value that
     * crosses back into ticks. */
    fun toDouble(): Double = numerator.toDouble() / denominator.toDouble()
}

/**
 * `meta.background` (TS `EdlBackground`). Additive to v1: an EDL without a
 * `background` object decodes to the historical black colour background.
 * `blurIntensity` is the unitless value from `background/blur.ts` (0..500);
 * the exporter converts it with `BackgroundBlurMath`, the same formula the
 * preview uses.
 */
data class EdlBackground(
    /** "color" | "blur". */
    val type: String = "color",
    val color: String = "#000000",
    val blurIntensity: Double = 0.0,
) {
    val isBlur: Boolean get() = type == "blur"
}

data class EdlMeta(
    val edlVersion: Int,
    val generator: String,
    val ticksPerSecond: Long,
    val frameRate: EdlRational,
    val canvasWidth: Int,
    val canvasHeight: Int,
    val projectId: String,
    val projectName: String,
    val sceneId: String,
    val sceneName: String,
    val durationTicks: Long,
    /** Additive v1 field; defaults preserve every older document. */
    val background: EdlBackground = EdlBackground(),
)

enum class EdlAssetKind { VIDEO, IMAGE, AUDIO }

/**
 * One pre-decoded animated-GIF frame (TS `EdlGifFrame`). `uri` is a native
 * file handle for a PNG the importer wrote into media custody; `durationTicks`
 * is the frame's own delay. Additive to EDL v1: an asset without a `gif`
 * object is an ordinary still and every existing mapper keeps working.
 */
data class EdlGifFrame(
    val uri: String,
    val durationTicks: Long,
)

data class EdlGifAsset(
    /** 0 = loop forever. */
    val loopCount: Int,
    val frames: List<EdlGifFrame>,
)

data class EdlAsset(
    val assetId: String,
    val kind: EdlAssetKind,
    val name: String,
    /** Native file handle. `null` until M4 wires media custody for this
     * asset — an export referencing a null `sourceUri` is a hard error,
     * not a skip (see `EdlToComposition`). */
    val sourceUri: String?,
    val codec: String?,
    val width: Int?,
    val height: Int?,
    val durationTicks: Long?,
    val rotationDegrees: Int,
    val hasAudio: Boolean,
    /** Present only for animated GIFs whose frames the native importer
     *  decoded. Absent = ordinary still image. */
    val gif: EdlGifAsset? = null,
)

enum class EdlTrackKind { MAIN, OVERLAY, AUDIO }
// CAPTION is a first-class track type on the wire (`EdlTrackType` in
// editor-core/src/edl/types.ts) — a project with generated captions failed to
// export at all on Android until this existed, because the parser rejected the
// whole EDL. Like TEXT, its pixels come from the preview's prerendered overlay
// frames, so no native builder consumes it beyond parsing.
enum class EdlTrackType { VIDEO, TEXT, AUDIO, GRAPHIC, EFFECT, CAPTION }

/**
 * Normalised source-space crop rectangle (top-left origin, 0..1). `width` and
 * `height` are the kept region's size, not its far edge. The default is the
 * full frame, which is what pre-crop EDL documents decode to.
 */
data class EdlCrop(
    val x: Double = 0.0,
    val y: Double = 0.0,
    val width: Double = 1.0,
    val height: Double = 1.0,
)

/**
 * Optional per-clip audio gain envelope (TS `EdlAudioFade`): a linear ramp up
 * from silence over `inTicks`, then a linear ramp back down over `outTicks`,
 * both in TICKS OF THE CLIP'S TIMELINE SPAN (`EdlClip.durationTicks`). Absent
 * (`EdlClip.audioFade == null`) means no fade, which is every project saved
 * before fades existed.
 */
data class EdlAudioFade(
    val inTicks: Long = 0,
    val outTicks: Long = 0,
)

data class EdlEq(
    val bass: Double = 0.0,
    val mid: Double = 0.0,
    val treble: Double = 0.0,
    val bypass: Boolean = false,
)

/**
 * Offline noise reduction for the clip's own audio (TS `EdlNoiseReduction`).
 * `null` on the clip means off: the original audio plays untouched.
 *
 * `strengthDb` is a PROCESSING STRENGTH (0..24), not a guaranteed reduction —
 * it sets how far the estimated noise floor is over-subtracted and how low the
 * spectral floor sits. The renderer is `NoiseReduction`, which must stay
 * sample-compatible with `packages/editor-core/src/audio/noise-reduction.ts`
 * so preview and export agree.
 */
data class EdlNoiseReduction(
    val enabled: Boolean = true,
    val strengthDb: Double = 12.0,
) {
    companion object {
        const val MIN_STRENGTH_DB = 0.0
        const val MAX_STRENGTH_DB = 24.0
        const val DEFAULT_STRENGTH_DB = 12.0
    }
}

data class EdlTransform(
    val positionX: Double,
    val positionY: Double,
    val scaleX: Double,
    val scaleY: Double,
    val rotateDegrees: Double,
)

/**
 * A clip mask, carried in the engine's own parameter units (normalised
 * position/size fractions, degrees, feather in element pixels). The preview
 * and the native exporter both read these values; see `EdlMaskEffect`.
 */
data class EdlMask(
    val maskId: String,
    val type: String,
    val params: Map<String, Any?>,
)

/**
 * One authored speed point (`EdlSpeedPoint` in
 * `packages/editor-core/src/edl/types.ts`). `atTicks` is an offset into the
 * clip's own timeline span; `rate` is source ticks per timeline tick.
 */
data class EdlSpeedPoint(
    val atTicks: Long,
    val rate: EdlRational,
)

/**
 * Multi-point speed ramp, additive to EDL v1. When present it is NORMATIVE for
 * frame timing and `EdlClip.speed` carries the ramp's mean rate for duration
 * bookkeeping only. `easing` is "linear" or "smooth" (cubic smoothstep).
 * `RampSpeedProvider` reproduces the shared engine's integral from these
 * points, and every ramped clip is pitch-changing in export as in preview.
 */
data class EdlSpeedRamp(
    val easing: String,
    val points: List<EdlSpeedPoint>,
)

data class EdlClip(
    val clipId: String,
    val kind: String,
    val assetId: String?,
    val name: String,
    val startTicks: Long,
    val durationTicks: Long,
    val sourceStartTicks: Long,
    val sourceEndTicks: Long,
    val speed: EdlRational,
    val maintainPitch: Boolean,
    val volumeDb: Double,
    val muted: Boolean,
    val hidden: Boolean,
    val transform: EdlTransform,
    val opacity: Double,
    /** `fit` (default, preserve whole frame) or `fill` (cover + crop). */
    val framing: String = "fit",
    /** Source region kept by Crop; full-frame by default (additive v1 field). */
    val crop: EdlCrop = EdlCrop(),
    /** Optional fade envelope; `null` means no fade (additive v1 field). */
    val audioFade: EdlAudioFade? = null,
    /** Optional three-band EQ; `null` means flat. */
    val eq: EdlEq? = null,
    /** Optional offline noise reduction; `null` means off (original audio). */
    val noiseReduction: EdlNoiseReduction? = null,
    /**
     * Explicit audio role, additive to v1: `"dialogue"` triggers automatic
     * ducking and is never attenuated, `"music"` is a bed that ducks while
     * dialogue plays. `null` means unassigned — neither a trigger nor ducked,
     * which is every clip saved before this field existed.
     */
    val audioRole: String? = null,
    /** Optional multi-point speed ramp; `null` is a constant-rate clip. */
    val speedRamp: EdlSpeedRamp? = null,
    val effects: List<EdlEffect>,
    val hasMasks: Boolean,
    /** Parsed mask data; `hasMasks` is the cheap presence flag kept for
     *  callers that only need to know whether one exists. */
    val masks: List<EdlMask> = emptyList(),
    /** Keyframe channels, `EdlAnimationChannel` per (propertyPath,
     *  componentKey) — parsed in full since round 47, when native export
     *  started evaluating transform/opacity keyframes per frame
     *  (`KeyframeEvaluator`). */
    val animations: List<EdlAnimationChannel>,
    val params: Map<String, Any?>,
) {
    val hasAnimations: Boolean get() = animations.isNotEmpty()
}

data class EdlCurveHandle(val dtTicks: Long, val dv: Double)

data class EdlKeyframe(
    val keyframeId: String,
    val timeTicks: Long,
    /** Null for a discrete (string/boolean) key — never on a visual path. */
    val value: Double?,
    /** "linear" | "hold" | "bezier": the SEGMENT leaving this key. */
    val interpolation: String,
    val leftHandle: EdlCurveHandle?,
    val rightHandle: EdlCurveHandle?,
)

data class EdlAnimationChannel(
    val propertyPath: String,
    val componentKey: String?,
    val extrapolationBefore: String,
    val extrapolationAfter: String,
    val keyframes: List<EdlKeyframe>,
)

data class EdlEffect(
    val effectId: String,
    val type: String,
    val enabled: Boolean,
    val params: Map<String, Any?>,
)

data class EdlTrack(
    val trackId: String,
    val kind: EdlTrackKind,
    val trackType: EdlTrackType,
    val name: String,
    val zIndex: Int?,
    val muted: Boolean,
    val hidden: Boolean,
    val clips: List<EdlClip>,
)

/**
 * `kind` is carried as a raw string (not an enum) deliberately: v1's
 * producer status for `transitions[]` is "always `[]`" (`types.ts`'s own
 * doc comment) so no real project has ever emitted a value here yet.
 * `TransitionKind.from(raw)` below is where the v1-supported-vs-unsupported
 * line actually gets drawn, one call site, rather than an enum forcing that
 * decision into the parser.
 */
data class EdlTransition(
    val transitionId: String,
    val afterClipId: String,
    val kind: String,
    val durationTicks: Long,
    /**
     * Channels for the incoming clip's transition HEAD, anchored at 0 = the
     * window start (same clock the preview's compressed element uses). The
     * base sequence's copy of the clip starts at the window end and must NOT
     * inherit them, which is why they live on the transition, not the clip.
     */
    val incomingAnimations: List<EdlAnimationChannel> = emptyList(),
    /**
     * Travel direction of a directional kind (`slide`/`push`): `left`,
     * `right`, `up` or `down`. Null for kinds that do not take one. The export
     * itself rides on [incomingAnimations]; this is kept so the exporter can
     * cross-check the derived channels against the authored intent and so a
     * future native transition does not have to re-derive it.
     */
    val direction: String? = null,
)

enum class EdlOverlayKind { TEXT, STICKER, GRAPHIC, CAPTION }

data class EdlOverlay(
    val overlayId: String,
    val kind: EdlOverlayKind,
    val trackId: String,
    val clipId: String,
    val zIndex: Int,
    val startTicks: Long,
    val durationTicks: Long,
)

data class EdlOutput(
    val container: String,
    val videoCodec: String,
    val audioCodec: String,
    val bitrate: Int,
    val fps: EdlRational,
    val resolutionWidth: Int,
    val resolutionHeight: Int,
    val includeAudio: Boolean,
    /** Additive v1 field: automatic music-bed ducking. `null` = off/absent. */
    val audioDucking: EdlAudioDucking? = null,
)

/**
 * Project-level ducking settings (`output.audioDucking`). `reductionDb` is a
 * positive magnitude: 12 means the bed drops to -12 dB while dialogue plays.
 * The envelope itself lives in `export/VoiceoverDucking.kt`, the Kotlin port of
 * `packages/editor-core/src/timeline/audio-ducking.ts`.
 */
data class EdlAudioDucking(
    val enabled: Boolean = true,
    val reductionDb: Double = 12.0,
    val attackMs: Double = 150.0,
    val releaseMs: Double = 400.0,
)

data class Edl(
    val meta: EdlMeta,
    val assets: List<EdlAsset>,
    val tracks: List<EdlTrack>,
    val transitions: List<EdlTransition>,
    val overlays: List<EdlOverlay>,
    val output: EdlOutput,
) {
    fun assetById(id: String): EdlAsset? = assets.firstOrNull { it.assetId == id }

    /** The single `kind == MAIN` track, per plan §2.3's `tracks[]` shape
     * ("main | overlay[] | audio[]") and §2.3 rule on `transitions[]`
     * ("main track only, per CapCut"). `EdlToComposition` treats more than
     * one as a hard error rather than guessing which one is real. */
    fun mainTrack(): EdlTrack? = tracks.firstOrNull { it.kind == EdlTrackKind.MAIN }
}
