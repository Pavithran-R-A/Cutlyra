package app.cutlyra.editor.edl

import org.json.JSONArray
import org.json.JSONObject

/**
 * `Edl` JSON -> Kotlin, for `NativeBridgePlugin.exportProject`. Deliberately
 * pure `org.json` + plain Kotlin — no Android framework types touched here,
 * so `EdlParserTest` runs as a plain JVM unit test (see
 * `app/src/test/java/.../edl/EdlParserTest.kt`), same posture as M4's
 * `MediaMathTest`.
 *
 * Every `*Ticks` field is read with `getLong`, never `getDouble` — plan
 * §2.2/§2.3 rule 1 ("no floats cross the bridge") is a parse-time invariant
 * here, not just a TS-side convention. A malformed EDL (wrong type, missing
 * field) throws `EdlParseException` with a field path in the message rather
 * than a bare `JSONException`, so a bad export request fails loud and
 * specific instead of a generic native-side crash.
 */
class EdlParseException(message: String) : Exception(message)

object EdlParser {
    fun parse(root: JSONObject): Edl {
        return try {
            parseUnsafe(root)
        } catch (e: EdlParseException) {
            throw e
        } catch (e: Exception) {
            throw EdlParseException("EDL parse failed: ${e.message}")
        }
    }

    private fun parseUnsafe(root: JSONObject): Edl {
        val meta = parseMeta(root.getJSONObject("meta"))
        val assets = root.getJSONArray("assets").map(::parseAsset)
        val tracks = root.getJSONArray("tracks").map(::parseTrack)
        val transitions = root.getJSONArray("transitions").map(::parseTransition)
        val overlays = root.getJSONArray("overlays").map(::parseOverlay)
        val output = parseOutput(root.getJSONObject("output"))
        return Edl(meta, assets, tracks, transitions, overlays, output)
    }

    private fun parseMeta(o: JSONObject): EdlMeta {
        val canvas = o.getJSONObject("canvas")
        return EdlMeta(
            edlVersion = o.getInt("edlVersion"),
            generator = o.getString("generator"),
            ticksPerSecond = o.getLong("ticksPerSecond"),
            frameRate = parseRational(o.getJSONObject("frameRate")),
            canvasWidth = canvas.getInt("width"),
            canvasHeight = canvas.getInt("height"),
            projectId = o.getString("projectId"),
            projectName = o.getString("projectName"),
            sceneId = o.getString("sceneId"),
            sceneName = o.getString("sceneName"),
            durationTicks = o.getLong("durationTicks"),
            background = parseBackground(o.optJSONObject("background")),
        )
    }

    private fun parseBackground(o: JSONObject?): EdlBackground {
        if (o == null) return EdlBackground()
        val type = o.optString("type", "color")
        return EdlBackground(
            type = type,
            color = o.optString("color", "#000000"),
            blurIntensity = if (o.has("blurIntensity")) o.optDouble("blurIntensity", 0.0) else 0.0,
        )
    }

    private fun parseRational(o: JSONObject): EdlRational =
        EdlRational(o.getLong("numerator"), o.getLong("denominator"))

    private fun parseAsset(o: JSONObject): EdlAsset =
        EdlAsset(
            assetId = o.getString("assetId"),
            kind = parseAssetKind(o.getString("kind")),
            name = o.getString("name"),
            sourceUri = o.optStringOrNull("sourceUri"),
            codec = o.optStringOrNull("codec"),
            width = o.optIntOrNull("width"),
            height = o.optIntOrNull("height"),
            durationTicks = o.optLongOrNull("durationTicks"),
            rotationDegrees = o.getInt("rotationDegrees"),
            hasAudio = o.getBoolean("hasAudio"),
            gif = o.optJSONObject("gif")?.let(::parseGifAsset),
        )

    private fun parseGifAsset(o: JSONObject): EdlGifAsset {
        val frames = o.getJSONArray("frames").map { frame ->
            val uri = frame.optStringOrNull("uri")
                ?: throw EdlParseException("gif frame missing uri")
            EdlGifFrame(
                uri = uri,
                durationTicks = frame.getLong("durationTicks"),
            )
        }
        if (frames.isEmpty()) throw EdlParseException("gif.frames must not be empty")
        return EdlGifAsset(
            loopCount = o.optInt("loopCount", 0).coerceAtLeast(0),
            frames = frames,
        )
    }

    private fun parseAssetKind(raw: String): EdlAssetKind = when (raw) {
        "video" -> EdlAssetKind.VIDEO
        "image" -> EdlAssetKind.IMAGE
        "audio" -> EdlAssetKind.AUDIO
        else -> throw EdlParseException("unknown asset kind '$raw'")
    }

    private fun parseTrack(o: JSONObject): EdlTrack =
        EdlTrack(
            trackId = o.getString("trackId"),
            kind = parseTrackKind(o.getString("kind")),
            trackType = parseTrackType(o.getString("trackType")),
            name = o.getString("name"),
            zIndex = o.optIntOrNull("zIndex"),
            muted = o.getBoolean("muted"),
            hidden = o.getBoolean("hidden"),
            clips = o.getJSONArray("clips").map(::parseClip),
        )

    private fun parseTrackKind(raw: String): EdlTrackKind = when (raw) {
        "main" -> EdlTrackKind.MAIN
        "overlay" -> EdlTrackKind.OVERLAY
        "audio" -> EdlTrackKind.AUDIO
        else -> throw EdlParseException("unknown track kind '$raw'")
    }

    private fun parseTrackType(raw: String): EdlTrackType = when (raw) {
        "video" -> EdlTrackType.VIDEO
        "text" -> EdlTrackType.TEXT
        "audio" -> EdlTrackType.AUDIO
        "graphic" -> EdlTrackType.GRAPHIC
        "effect" -> EdlTrackType.EFFECT
        "caption" -> EdlTrackType.CAPTION
        else -> throw EdlParseException("unknown track type '$raw'")
    }

    private fun parseClip(o: JSONObject): EdlClip {
        val transformObj = o.getJSONObject("transform")
        val masks = o.optJSONArray("masks")
        val animations = o.optJSONArray("animations")
        val durationTicks = o.getLong("durationTicks")
        return EdlClip(
            clipId = o.getString("clipId"),
            kind = o.getString("kind"),
            assetId = o.optStringOrNull("assetId"),
            name = o.getString("name"),
            startTicks = o.getLong("startTicks"),
            durationTicks = o.getLong("durationTicks"),
            sourceStartTicks = o.getLong("sourceStartTicks"),
            sourceEndTicks = o.getLong("sourceEndTicks"),
            speed = parseRational(o.getJSONObject("speed")),
            maintainPitch = o.getBoolean("maintainPitch"),
            volumeDb = o.getDouble("volumeDb"),
            muted = o.getBoolean("muted"),
            hidden = o.getBoolean("hidden"),
            transform = EdlTransform(
                positionX = transformObj.getDouble("positionX"),
                positionY = transformObj.getDouble("positionY"),
                scaleX = transformObj.getDouble("scaleX"),
                scaleY = transformObj.getDouble("scaleY"),
                rotateDegrees = transformObj.getDouble("rotateDegrees"),
            ),
            opacity = o.getDouble("opacity"),
            framing = o.optString("framing", "fit"),
            crop = o.optJSONObject("crop")?.let { cropObj ->
                EdlCrop(
                    x = cropObj.getDouble("x"),
                    y = cropObj.getDouble("y"),
                    width = cropObj.getDouble("width"),
                    height = cropObj.getDouble("height"),
                )
            } ?: EdlCrop(),
            audioFade = o.optJSONObject("audioFade")?.let { fade ->
                EdlAudioFade(
                    inTicks = fade.getLong("inTicks"),
                    outTicks = fade.getLong("outTicks"),
                )
            },
            eq = o.optJSONObject("eq")?.let { e ->
                EdlEq(
                    bass = e.optDouble("bass", 0.0),
                    mid = e.optDouble("mid", 0.0),
                    treble = e.optDouble("treble", 0.0),
                    bypass = e.optBoolean("bypass", false),
                )
            },
            noiseReduction = o.optJSONObject("noiseReduction")?.let { nr ->
                val strength = nr.optDouble("strengthDb", EdlNoiseReduction.DEFAULT_STRENGTH_DB)
                // A strength outside the shared model's range would be clamped
                // by preview and refused here (or vice versa), so the two
                // renderers would disagree. Refuse it at parse time instead.
                if (!strength.isFinite() ||
                    strength < EdlNoiseReduction.MIN_STRENGTH_DB ||
                    strength > EdlNoiseReduction.MAX_STRENGTH_DB
                ) {
                    throw EdlParseException(
                        "clip ${o.getString("clipId")} has noiseReduction.strengthDb $strength; " +
                            "expected ${EdlNoiseReduction.MIN_STRENGTH_DB}..${EdlNoiseReduction.MAX_STRENGTH_DB}",
                    )
                }
                EdlNoiseReduction(
                    enabled = nr.optBoolean("enabled", true),
                    strengthDb = strength,
                )
            },
            audioRole = o.optStringOrNull("audioRole")?.also { role ->
                if (role != "dialogue" && role != "music") {
                    throw EdlParseException(
                        "clip ${o.getString("clipId")} has audioRole '$role'; expected 'dialogue' or 'music'",
                    )
                }
            },
            speedRamp = o.optJSONObject("speedRamp")?.let { ramp ->
                parseSpeedRamp(ramp, durationTicks)
            },
            effects = (o.optJSONArray("effects") ?: JSONArray()).map(::parseEffect),
            hasMasks = masks != null && masks.length() > 0,
            masks = (masks ?: JSONArray()).map(::parseMask),
            animations = (animations ?: JSONArray()).map(::parseAnimationChannel),
            params = jsonObjectToMap(o.optJSONObject("params") ?: JSONObject()),
        )
    }

    /**
     * A ramp is validated against the polish rules the TS engine enforces
     * before it is ever accepted: 2..32 points, strictly increasing, covering
     * `0..durationTicks` exactly, in-range rates, known easing. A malformed
     * ramp is a parse error (the export refuses), never a silent constant
     * fallback.
     */
    private fun parseSpeedRamp(o: JSONObject, durationTicks: Long): EdlSpeedRamp {
        val easing = o.optString("easing", "linear")
        if (easing != "linear" && easing != "smooth") {
            throw EdlParseException("unknown speed-ramp easing '$easing'")
        }
        val array = o.optJSONArray("points")
            ?: throw EdlParseException("speedRamp is missing points")
        if (array.length() < 2 || array.length() > 32) {
            throw EdlParseException(
                "speedRamp must have 2..32 points, got ${array.length()}",
            )
        }
        var previousAt = -1L
        val points = (0 until array.length()).map { index ->
            val point = array.getJSONObject(index)
            val atTicks = point.getLong("atTicks")
            if (atTicks <= previousAt) {
                throw EdlParseException(
                    "speedRamp points must be strictly increasing: $atTicks after $previousAt",
                )
            }
            if (atTicks < 0 || atTicks > durationTicks) {
                throw EdlParseException(
                    "speedRamp point $atTicks is outside the clip (0..$durationTicks)",
                )
            }
            previousAt = atTicks
            val rate = parseRational(point.getJSONObject("rate"))
            val value = rate.toDouble()
            if (!value.isFinite() || value < 0.01 || value > 5.0) {
                throw EdlParseException("speedRamp rate $value is outside 0.01..5.0")
            }
            EdlSpeedPoint(atTicks = atTicks, rate = rate)
        }
        if (points.first().atTicks != 0L) {
            throw EdlParseException("speedRamp must start at atTicks 0")
        }
        if (points.last().atTicks != durationTicks) {
            throw EdlParseException(
                "speedRamp must end at durationTicks ($durationTicks), got ${points.last().atTicks}",
            )
        }
        return EdlSpeedRamp(easing = easing, points = points)
    }

    private fun parseMask(o: JSONObject): EdlMask = EdlMask(
        maskId = o.getString("maskId"),
        type = o.getString("type"),
        params = jsonObjectToMap(o.optJSONObject("params") ?: JSONObject()),
    )

    /** Public so `KeyframeEvaluatorTest` can feed the cross-language parity
     *  fixture through the exact decoder the exporter uses. */
    fun parseAnimationChannel(o: JSONObject): EdlAnimationChannel =
        EdlAnimationChannel(
            propertyPath = o.getString("propertyPath"),
            componentKey = o.optStringOrNull("componentKey"),
            extrapolationBefore = o.optString("extrapolationBefore", "hold"),
            extrapolationAfter = o.optString("extrapolationAfter", "hold"),
            keyframes = (o.optJSONArray("keyframes") ?: JSONArray()).map(::parseKeyframe),
        )

    private fun parseKeyframe(o: JSONObject): EdlKeyframe =
        EdlKeyframe(
            keyframeId = o.getString("keyframeId"),
            timeTicks = o.getLong("timeTicks"),
            value = if (o.isNull("value")) null else (o.opt("value") as? Number)?.toDouble(),
            interpolation = o.optString("interpolation", "linear"),
            leftHandle = parseCurveHandle(o.optJSONObject("leftHandle")),
            rightHandle = parseCurveHandle(o.optJSONObject("rightHandle")),
        )

    private fun parseCurveHandle(o: JSONObject?): EdlCurveHandle? =
        o?.let { EdlCurveHandle(dtTicks = it.getLong("dtTicks"), dv = it.getDouble("dv")) }

    private fun parseEffect(o: JSONObject): EdlEffect =
        EdlEffect(
            effectId = o.getString("effectId"),
            type = o.getString("type"),
            enabled = o.getBoolean("enabled"),
            params = jsonObjectToMap(o.optJSONObject("params") ?: JSONObject()),
        )

    private fun parseTransition(o: JSONObject): EdlTransition =
        EdlTransition(
            transitionId = o.getString("transitionId"),
            afterClipId = o.getString("afterClipId"),
            kind = o.getString("kind"),
            durationTicks = o.getLong("durationTicks"),
            incomingAnimations = (o.optJSONArray("incomingAnimations") ?: JSONArray())
                .map(::parseAnimationChannel),
            direction = o.optString("direction", "").takeIf { it.isNotEmpty() },
        )

    private fun parseOverlay(o: JSONObject): EdlOverlay =
        EdlOverlay(
            overlayId = o.getString("overlayId"),
            kind = parseOverlayKind(o.getString("kind")),
            trackId = o.getString("trackId"),
            clipId = o.getString("clipId"),
            zIndex = o.getInt("zIndex"),
            startTicks = o.getLong("startTicks"),
            durationTicks = o.getLong("durationTicks"),
        )

    private fun parseOverlayKind(raw: String): EdlOverlayKind = when (raw) {
        "text" -> EdlOverlayKind.TEXT
        "sticker" -> EdlOverlayKind.STICKER
        "graphic" -> EdlOverlayKind.GRAPHIC
        "caption" -> EdlOverlayKind.CAPTION
        else -> throw EdlParseException("unknown overlay kind '$raw'")
    }

    private fun parseOutput(o: JSONObject): EdlOutput =
        EdlOutput(
            container = o.getString("container"),
            videoCodec = o.getString("videoCodec"),
            audioCodec = o.getString("audioCodec"),
            bitrate = o.getInt("bitrate"),
            fps = parseRational(o.getJSONObject("fps")),
            resolutionWidth = o.getJSONObject("resolution").getInt("width"),
            resolutionHeight = o.getJSONObject("resolution").getInt("height"),
            includeAudio = o.getBoolean("includeAudio"),
            audioDucking = o.optJSONObject("audioDucking")?.let { ducking ->
                EdlAudioDucking(
                    enabled = ducking.optBoolean("enabled", true),
                    reductionDb = ducking.optDouble("reductionDb", 12.0),
                    attackMs = ducking.optDouble("attackMs", 150.0),
                    releaseMs = ducking.optDouble("releaseMs", 400.0),
                )
            },
        )

    private fun jsonObjectToMap(o: JSONObject): Map<String, Any?> {
        val map = LinkedHashMap<String, Any?>()
        val keys = o.keys()
        while (keys.hasNext()) {
            val key = keys.next()
            map[key] = if (o.isNull(key)) null else o.get(key)
        }
        return map
    }

    private fun <T> JSONArray.map(transform: (JSONObject) -> T): List<T> =
        (0 until length()).map { transform(getJSONObject(it)) }

    private fun JSONObject.optStringOrNull(key: String): String? =
        if (has(key) && !isNull(key)) getString(key) else null

    private fun JSONObject.optIntOrNull(key: String): Int? =
        if (has(key) && !isNull(key)) getInt(key) else null

    private fun JSONObject.optLongOrNull(key: String): Long? =
        if (has(key) && !isNull(key)) getLong(key) else null
}
