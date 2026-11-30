package app.cutlyra.editor.export

import androidx.media3.common.C
import androidx.media3.common.util.SpeedProviderUtil
import app.cutlyra.editor.edl.EdlParseException
import app.cutlyra.editor.edl.EdlParser
import app.cutlyra.editor.edl.EdlRational
import app.cutlyra.editor.edl.EdlSpeedPoint
import app.cutlyra.editor.edl.EdlSpeedRamp
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.abs
import kotlin.math.roundToLong

/**
 * JVM coverage for the Media3 ramp mapper.
 *
 * The interesting property is not "getSpeed returns 2 somewhere"; it is that
 * media3's OWN duration model
 * (`SpeedProviderUtil.getDurationAfterSpeedProviderApplied`) turns the emitted
 * source-time steps back into exactly the clip's timeline duration. That is
 * the arithmetic `EditedMediaItem` uses to size the output, so if it holds for
 * every shape here, the export cannot fall back to a constant mean.
 */
class RampSpeedProviderTest {
    private val tps = 120_000L

    private fun ticks(seconds: Double): Long = (seconds * tps).roundToLong()

    private fun rate(value: Double): EdlRational {
        val scaled = (value * 1000).roundToLong()
        return EdlRational(scaled, 1000)
    }

    private fun ramp(
        easing: String = "linear",
        vararg points: Pair<Long, Double>,
    ): EdlSpeedRamp = EdlSpeedRamp(
        easing = easing,
        points = points.map { (atTicks, speed) ->
            EdlSpeedPoint(atTicks = atTicks, rate = rate(speed))
        },
    )

    private fun spanTicksFor(durationTicks: Long, ramp: EdlSpeedRamp): Long =
        (RampSpeedProvider.authoredSourceFractionAt(ramp, durationTicks, 1.0) * durationTicks)
            .roundToLong()

    private fun sourceSpanUs(ticks: Long): Long = ticks * 1_000_000L / tps

    private fun providerFor(
        ramp: EdlSpeedRamp,
        durationTicks: Long,
        sourceSpanTicks: Long = spanTicksFor(durationTicks, ramp),
    ): RampSpeedProvider = RampSpeedProvider.create(
        ramp = ramp,
        clipDurationTicks = durationTicks,
        sourceSpanTicks = sourceSpanTicks,
        ticksPerSecond = tps,
    )

    private fun assertMedia3Duration(
        provider: RampSpeedProvider,
        sourceSpanTicks: Long,
        expectedUs: Long,
        toleranceUs: Long = 2_000,
    ) {
        val actual = SpeedProviderUtil.getDurationAfterSpeedProviderApplied(
            provider,
            sourceSpanUs(sourceSpanTicks),
        )
        assertTrue(
            "media3 duration $actual us should be $expectedUs +/- $toleranceUs",
            abs(actual - expectedUs) <= toleranceUs,
        )
    }

    @Test
    fun `constant 2x, 1x, 0_5x and 4x all produce the clip duration`() {
        for ((speed, seconds) in listOf(2.0 to 4.0, 1.0 to 3.0, 0.5 to 4.0, 4.0 to 2.0)) {
            val durationTicks = ticks(seconds)
            val curve = ramp("linear", 0L to speed, durationTicks to speed)
            val spanTicks = (durationTicks * speed).roundToLong()
            val provider = providerFor(curve, durationTicks, spanTicks)
            			assertMedia3Duration(provider, spanTicks, (seconds * 1_000_000).toLong())
            assertEquals(speed.toFloat(), provider.getSpeed(0L), 1e-4f)
            assertEquals(
                speed.toFloat(),
                provider.getSpeed(sourceSpanUs(spanTicks) / 2),
                1e-4f,
            )
        }
    }

    @Test
    fun `a linear 0_5x to 2x curve keeps the ten-second duration`() {
        val durationTicks = ticks(10.0)
        val curve = ramp("linear", 0L to 0.5, durationTicks to 2.0)
        val spanTicks = spanTicksFor(durationTicks, curve)
        val provider = providerFor(curve, durationTicks, spanTicks)
        // mean = 1.25 -> 12.5 s consumed, 10 s of timeline.
        assertEquals(1.25, spanTicks.toDouble() / durationTicks, 1e-3)
        assertMedia3Duration(provider, spanTicks, 10_000_000L)
        val speeds = provider.stepSpeeds()
        assertTrue(speeds.isNotEmpty())
        speeds.forEach {
            assertTrue("every step speed must be > 0, got $it", it > 0f)
            assertTrue("every step speed must stay within the curve, got $it", it in 0.49f..2.01f)
        }
    }

    @Test
    fun `a smooth multi-point curve is bounded and duration-exact`() {
        val durationTicks = ticks(6.0)
        val curve = ramp(
            "smooth",
            0L to 0.5,
            ticks(1.5) to 1.0,
            ticks(3.6) to 3.0,
            durationTicks to 1.0,
        )
        val spanTicks = spanTicksFor(durationTicks, curve)
        val provider = providerFor(curve, durationTicks, spanTicks)
        assertTrue(
            "step count must stay bounded, got ${provider.stepSpeeds().size}",
            provider.stepSpeeds().size <= RampSpeedProvider.MAX_SEGMENTS,
        )
        assertMedia3Duration(provider, spanTicks, 6_000_000L)
        		assertTrue(
			"step count must not exceed the declared bound",
			provider.stepSpeeds().size <= RampSpeedProvider.segmentCountFor(curve),
		)
    }

    @Test
    fun `change times strictly increase and terminate with TIME_UNSET`() {
        val durationTicks = ticks(8.0)
        val curve = ramp(
            "linear",
            0L to 0.5,
            ticks(3.2) to 2.5,
            durationTicks to 0.75,
        )
        val provider = providerFor(curve, durationTicks)
        		val changes = provider.stepChangeTimesUs()
		for (index in 0 until changes.size - 1) {
			assertTrue(
				"change times must strictly increase: ${changes[index]} -> ${changes[index + 1]}",
				changes[index + 1] > changes[index],
			)
		}
        assertEquals(0L, changes.first())

        var cursor = 0L
        var visited = 0
        while (true) {
            val next = provider.getNextSpeedChangeTimeUs(cursor)
            if (next == C.TIME_UNSET) break
            assertTrue("next ($next) must be > cursor ($cursor)", next > cursor)
            assertEquals(provider.getSpeed(next), provider.getSpeed(next + 1), 0f)
            cursor = next
            visited++
            if (visited > RampSpeedProvider.MAX_SEGMENTS + 1) break
        }
        		// changeTimes[0] == 0 is the start, not a transition, so the walk visits
		// every remaining change.
		assertEquals(changes.size - 1, visited)
		assertEquals(changes.size, provider.stepSpeeds().size)
    }

    @Test
    fun `a trimmed span is what the provider consumes, not the whole source`() {
        val durationTicks = ticks(5.0)
        val curve = ramp("linear", 0L to 1.0, durationTicks to 2.0)
        val spanTicks = spanTicksFor(durationTicks, curve)
        val provider = providerFor(curve, durationTicks, spanTicks)
        assertMedia3Duration(provider, spanTicks, 5_000_000L)
        // The table's last change is strictly inside the consumed span.
        assertTrue(provider.stepChangeTimesUs().last() < sourceSpanUs(spanTicks))
    }

    @Test
    fun `rejects an invalid or degenerate ramp instead of silently flattening it`() {
        val durationTicks = ticks(2.0)
        // Only one point.
        assertThrows(IllegalArgumentException::class.java) {
            RampSpeedProvider.create(
                ramp = ramp("linear", 0L to 2.0),
                clipDurationTicks = durationTicks,
                sourceSpanTicks = ticks(4.0),
                ticksPerSecond = tps,
            )
        }
        // Zero rate.
        assertThrows(IllegalArgumentException::class.java) {
            RampSpeedProvider.create(
                ramp = EdlSpeedRamp(
                    easing = "linear",
                    points = listOf(
                        EdlSpeedPoint(0L, EdlRational(0, 1000)),
                        EdlSpeedPoint(durationTicks, EdlRational(1, 1000)),
                    ),
                ),
                clipDurationTicks = durationTicks,
                sourceSpanTicks = ticks(4.0),
                ticksPerSecond = tps,
            )
        }
        // Zero-length clip.
        assertThrows(IllegalArgumentException::class.java) {
            RampSpeedProvider.create(
                ramp = ramp("linear", 0L to 1.0, durationTicks to 1.0),
                clipDurationTicks = 0L,
                sourceSpanTicks = ticks(2.0),
                ticksPerSecond = tps,
            )
        }
    }

    // --- parser -----------------------------------------------------------------

    private fun clipJson(durationTicks: Long, ramp: JSONObject?): JSONObject {
        val clip = JSONObject()
            .put("clipId", "c1")
            .put("kind", "video")
            .put("assetId", "a1")
            .put("name", "clip")
            .put("startTicks", 0L)
            .put("durationTicks", durationTicks)
            .put("sourceStartTicks", 0L)
            .put("sourceEndTicks", durationTicks)
            .put("trimEndTicks", 0L)
            .put("speed", JSONObject().put("numerator", 1).put("denominator", 1))
            .put("maintainPitch", false)
            .put("volumeDb", 0.0)
            .put("muted", false)
            .put("hidden", false)
            .put(
                "transform",
                JSONObject()
                    .put("positionX", 0.0)
                    .put("positionY", 0.0)
                    .put("scaleX", 1.0)
                    .put("scaleY", 1.0)
                    .put("rotateDegrees", 0.0),
            )
            .put("opacity", 1.0)
            .put("blendMode", "normal")
            .put("effects", JSONArray())
            .put("masks", JSONArray())
            .put("animations", JSONArray())
            .put("captionWords", JSONArray())
            .put("params", JSONObject())
        if (ramp != null) clip.put("speedRamp", ramp)
        return clip
    }

    private fun edlJson(clip: JSONObject): JSONObject = JSONObject()
        .put("\$schema", "https://cutlyra.dev/schema/edl-v1.json")
        .put(
            "meta",
            JSONObject()
                .put("edlVersion", 1)
                .put("generator", "test")
                .put("ticksPerSecond", tps)
                .put("frameRate", JSONObject().put("numerator", 30).put("denominator", 1))
                .put("canvas", JSONObject().put("width", 1080).put("height", 1920))
                .put("projectId", "p")
                .put("projectName", "project")
                .put("sceneId", "s")
                .put("sceneName", "scene")
                .put("durationTicks", clip.getLong("durationTicks")),
        )
        .put(
            "assets",
            JSONArray().put(
                JSONObject()
                    .put("assetId", "a1")
                    .put("kind", "video")
                    .put("name", "clip.mp4")
                    .put("sourceUri", "/tmp/clip.mp4")
                    .put("proxyUri", JSONObject.NULL)
                    .put("codec", JSONObject.NULL)
                    .put("width", 1080)
                    .put("height", 1920)
                    .put("durationTicks", clip.getLong("durationTicks"))
                    .put("rotationDegrees", 0)
                    .put("hasAudio", true),
            ),
        )
        .put(
            "tracks",
            JSONArray().put(
                JSONObject()
                    .put("trackId", "t1")
                    .put("kind", "main")
                    .put("trackType", "video")
                    .put("name", "Main")
                    .put("zIndex", 0)
                    .put("muted", false)
                    .put("hidden", false)
                    .put("clips", JSONArray().put(clip)),
            ),
        )
        .put("transitions", JSONArray())
        .put("overlays", JSONArray())
        .put(
            "output",
            JSONObject()
                .put("container", "mp4")
                .put("videoCodec", "h264")
                .put("audioCodec", "aac")
                .put("bitrate", 8_000_000)
                .put("fps", JSONObject().put("numerator", 30).put("denominator", 1))
                .put("resolution", JSONObject().put("width", 1080).put("height", 1920))
                .put("includeAudio", true),
        )

    private fun rampJson(points: List<Pair<Long, Double>>): JSONObject {
        val array = JSONArray()
        points.forEach { (atTicks, speed) ->
            array.put(
                JSONObject()
                    .put("atTicks", atTicks)
                    .put(
                        "rate",
                        JSONObject()
                            .put("numerator", (speed * 1000).roundToLong())
                            .put("denominator", 1000),
                    ),
            )
        }
        return JSONObject().put("easing", "linear").put("points", array)
    }

    @Test
    fun `parser accepts a well-formed ramp and feeds the provider`() {
        val duration = ticks(4.0)
        val edl = EdlParser.parse(
            edlJson(
                clipJson(duration, rampJson(listOf(0L to 0.5, duration to 2.0))),
            ),
        )
        val clip = edl.tracks.first().clips.first()
        val parsed = clip.speedRamp!!
        assertEquals(2, parsed.points.size)
        		assertEquals(500L, parsed.points.first().rate.numerator)
		assertEquals(1000L, parsed.points.first().rate.denominator)
        val spanTicks = (duration * 1.25).roundToLong()
        val provider = RampSpeedProvider.create(
            ramp = parsed,
            clipDurationTicks = clip.durationTicks,
            sourceSpanTicks = spanTicks,
            ticksPerSecond = tps,
        )
        assertMedia3Duration(provider, spanTicks, 4_000_000L)
    }

    @Test
    fun `parser rejects ramps that do not cover the clip exactly`() {
        val duration = ticks(4.0)
        assertThrows(EdlParseException::class.java) {
            EdlParser.parse(
                edlJson(clipJson(duration, rampJson(listOf(0L to 0.5, duration - 1 to 2.0)))),
            )
        }
        assertThrows(EdlParseException::class.java) {
            EdlParser.parse(
                edlJson(clipJson(duration, rampJson(listOf(1L to 0.5, duration to 2.0)))),
            )
        }
        assertThrows(EdlParseException::class.java) {
            EdlParser.parse(
                edlJson(
                    clipJson(
                        duration,
                        rampJson(listOf(0L to 1.0, duration to 1.0, duration / 2 to 2.0)),
                    ),
                ),
            )
        }
        assertThrows(EdlParseException::class.java) {
            EdlParser.parse(
                edlJson(clipJson(duration, rampJson(listOf(0L to 20.0, duration to 1.0)))),
            )
        }
    }
}
