package app.cutlyra.editor.export

import android.content.Context
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMuxer
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import app.cutlyra.editor.edl.Edl
import app.cutlyra.editor.edl.EdlAnimationChannel
import app.cutlyra.editor.edl.EdlAsset
import app.cutlyra.editor.edl.EdlAssetKind
import app.cutlyra.editor.edl.EdlAudioDucking
import app.cutlyra.editor.edl.EdlAudioFade
import app.cutlyra.editor.edl.EdlClip
import app.cutlyra.editor.edl.EdlEq
import app.cutlyra.editor.edl.EdlKeyframe
import app.cutlyra.editor.edl.EdlMeta
import app.cutlyra.editor.edl.EdlOutput
import app.cutlyra.editor.edl.EdlRational
import app.cutlyra.editor.edl.EdlSpeedPoint
import app.cutlyra.editor.edl.EdlSpeedRamp
import app.cutlyra.editor.edl.EdlTrack
import app.cutlyra.editor.edl.EdlTrackKind
import app.cutlyra.editor.edl.EdlTrackType
import app.cutlyra.editor.edl.EdlTransform
import app.cutlyra.editor.test.R
import org.junit.After
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.io.DataOutputStream
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.sin
import kotlin.math.sqrt

@RunWith(AndroidJUnit4::class)
class ExportEqInstrumentedTest {
    private lateinit var context: Context
    private lateinit var testContext: Context
    private lateinit var sourceClip: File
    private val ticksPerSecond = 120_000L
    private val tempFiles = mutableListOf<File>()

    @Before
    fun setUp() {
        context = ApplicationProvider.getApplicationContext()
        testContext = InstrumentationRegistry.getInstrumentation().context
        sourceClip = File(context.cacheDir, "eq_source_${System.nanoTime()}.mp4")
        testContext.resources.openRawResource(R.raw.test_clip).use { input ->
            sourceClip.outputStream().use { output -> input.copyTo(output) }
        }
    }

    @After
    fun tearDown() {
        sourceClip.delete()
        tempFiles.forEach { runCatching { it.delete() } }
    }

    private fun tmp(name: String): File =
        File(context.cacheDir, "eq_${name}_${System.nanoTime()}.mp4").also { tempFiles += it }

    private fun identityTransform() = EdlTransform(0.0, 0.0, 1.0, 1.0, 0.0)

    /**
     * Deterministic sine fixture. `amplitude` is a fraction of full scale, so
     * frequency-response measurements stay well below the limiter and a
     * separate high-amplitude fixture can exercise limiting without the two
     * concerns contaminating each other.
     */
    private fun synthesizeWav(
        toneHz: Double,
        rightToneHz: Double = toneHz,
        toneSeconds: Double = 2.0,
        sampleRate: Int = 44100,
        amplitude: Double = 0.1,
        stereo: Boolean = false,
    ): File {
        val file = File(context.cacheDir, "eq_tone_${System.nanoTime()}.wav")
        tempFiles += file
        val frames = (sampleRate * toneSeconds).toInt()
        val channels = if (stereo) 2 else 1
        val dataBytes = frames * channels * 2
        val out = DataOutputStream(file.outputStream().buffered())
        fun le16(value: Int) {
            out.write(value and 0xFF)
            out.write((value shr 8) and 0xFF)
        }
        fun le32(value: Int) {
            out.write(value and 0xFF)
            out.write((value shr 8) and 0xFF)
            out.write((value shr 16) and 0xFF)
            out.write((value shr 24) and 0xFF)
        }
        out.writeBytes("RIFF")
        le32(36 + dataBytes)
        out.writeBytes("WAVEfmt ")
        le32(16)
        le16(1)
        le16(channels)
        le32(sampleRate)
        le32(sampleRate * channels * 2)
        le16(channels * 2)
        le16(16)
        out.writeBytes("data")
        le32(dataBytes)
        val peak = amplitude * Short.MAX_VALUE
        for (index in 0 until frames) {
            val t = index.toDouble() / sampleRate
            le16((peak * sin(2 * PI * toneHz * t)).toInt())
            if (stereo) le16((peak * sin(2 * PI * rightToneHz * t)).toInt())
        }
        out.flush()
        out.close()
        assertTrue("tone not written", file.exists() && file.length() > 0)
        return file
    }

    private fun createVideoOnlyFixture(): File {
        val destination = File(context.cacheDir, "eq_video_${System.nanoTime()}.mp4")
        val extractor = MediaExtractor()
        extractor.setDataSource(sourceClip.absolutePath)
        var track = -1
        for (index in 0 until extractor.trackCount) {
            val format = extractor.getTrackFormat(index)
            val mime = format.getString(MediaFormat.KEY_MIME) ?: continue
            if (mime.startsWith("video/")) {
                track = index
                break
            }
        }
        assertTrue("fixture clip has no video track", track >= 0)
        extractor.selectTrack(track)
        val format = extractor.getTrackFormat(track)
        val muxer = MediaMuxer(destination.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
        val destinationTrack = muxer.addTrack(format)
        muxer.start()
        val buffer = ByteBuffer.allocate(1 shl 20)
        val info = MediaCodec.BufferInfo()
        try {
            while (true) {
                val size = extractor.readSampleData(buffer, 0)
                if (size < 0) break
                info.set(0, size, extractor.sampleTime, extractor.sampleFlags)
                muxer.writeSampleData(destinationTrack, buffer, info)
                extractor.advance()
            }
        } finally {
            muxer.stop()
            muxer.release()
            extractor.release()
        }
        assertTrue("video-only fixture not written", destination.exists() && destination.length() > 0)
        return destination
    }

    private fun audioAsset(assetId: String, wav: File) = EdlAsset(
        assetId = assetId,
        kind = EdlAssetKind.AUDIO,
        name = wav.name,
        sourceUri = wav.toURI().toString(),
        codec = null,
        width = 0,
        height = 0,
        durationTicks = 2 * ticksPerSecond,
        rotationDegrees = 0,
        hasAudio = true,
    )

    private fun audioClip(
        clipId: String,
        wav: File,
        eq: EdlEq? = null,
        fade: EdlAudioFade? = null,
        animations: List<EdlAnimationChannel> = emptyList(),
        speedRamp: EdlSpeedRamp? = null,
        volumeDb: Double = 0.0,
        role: String? = null,
    ) = EdlClip(
        clipId = clipId,
        kind = "audio",
        assetId = "asset-${clipId.removePrefix("clip-")}",
        name = wav.name,
        startTicks = 0,
        durationTicks = ticksPerSecond,
        sourceStartTicks = 0,
        sourceEndTicks = ticksPerSecond,
        speed = EdlRational(1, 1),
        maintainPitch = false,
        volumeDb = volumeDb,
        muted = false,
        hidden = false,
        transform = identityTransform(),
        opacity = 1.0,
        audioFade = fade,
        eq = eq,
        audioRole = role,
        speedRamp = speedRamp,
        effects = emptyList(),
        hasMasks = false,
        animations = animations,
        params = emptyMap(),
    )

    private fun buildEdl(
        wav: File,
        eq: EdlEq? = null,
        fade: EdlAudioFade? = null,
        animations: List<EdlAnimationChannel> = emptyList(),
        speedRamp: EdlSpeedRamp? = null,
        volumeDb: Double = 0.0,
        dialogueWav: File? = null,
    ): Edl {
        val video = createVideoOnlyFixture()
        tempFiles += video
        val videoAsset = EdlAsset(
            assetId = "asset-video",
            kind = EdlAssetKind.VIDEO,
            name = video.name,
            sourceUri = video.toURI().toString(),
            codec = null,
            width = 320,
            height = 240,
            durationTicks = 2 * ticksPerSecond,
            rotationDegrees = 0,
            hasAudio = false,
        )
        val videoClip = EdlClip(
            clipId = "clip-video",
            kind = "video",
            assetId = videoAsset.assetId,
            name = "v",
            startTicks = 0,
            durationTicks = ticksPerSecond,
            sourceStartTicks = 0,
            sourceEndTicks = ticksPerSecond,
            speed = EdlRational(1, 1),
            maintainPitch = false,
            volumeDb = 0.0,
            muted = false,
            hidden = false,
            transform = identityTransform(),
            opacity = 1.0,
            effects = emptyList(),
            hasMasks = false,
            animations = emptyList(),
            params = emptyMap(),
        )
        val musicAsset = audioAsset(assetId = "asset-audio", wav = wav)
        val musicClip = audioClip(
            clipId = "clip-audio",
            wav = wav,
            eq = eq,
            fade = fade,
            animations = animations,
            speedRamp = speedRamp,
            volumeDb = volumeDb,
            role = if (dialogueWav != null) "music" else null,
        )
        val assets = mutableListOf(videoAsset, musicAsset)
        val tracks = mutableListOf(
            EdlTrack(
                trackId = "track-main",
                kind = EdlTrackKind.MAIN,
                trackType = EdlTrackType.VIDEO,
                name = "Main",
                zIndex = 0,
                muted = false,
                hidden = false,
                clips = listOf(videoClip),
            ),
            EdlTrack(
                trackId = "track-audio",
                kind = EdlTrackKind.AUDIO,
                trackType = EdlTrackType.AUDIO,
                name = "Music",
                zIndex = 1,
                muted = false,
                hidden = false,
                clips = listOf(musicClip),
            ),
        )
        if (dialogueWav != null) {
            assets += audioAsset(assetId = "asset-dialogue", wav = dialogueWav)
            tracks += EdlTrack(
                trackId = "track-dialogue",
                kind = EdlTrackKind.AUDIO,
                trackType = EdlTrackType.AUDIO,
                name = "Dialogue",
                zIndex = 2,
                muted = false,
                hidden = false,
                clips = listOf(
                    audioClip(clipId = "clip-dialogue", wav = dialogueWav, role = "dialogue"),
                ),
            )
        }
        return Edl(
            meta = EdlMeta(
                edlVersion = 1,
                generator = "cutlyra-eq-test",
                ticksPerSecond = ticksPerSecond,
                frameRate = EdlRational(30, 1),
                canvasWidth = 320,
                canvasHeight = 240,
                projectId = "proj-eq",
                projectName = "Eq Fixture",
                sceneId = "scene-1",
                sceneName = "Scene 1",
                durationTicks = ticksPerSecond,
            ),
            assets = assets,
            tracks = tracks,
            transitions = emptyList(),
            overlays = emptyList(),
            output = EdlOutput(
                container = "mp4",
                videoCodec = "avc1",
                audioCodec = "mp4a",
                bitrate = 4_000_000,
                fps = EdlRational(30, 1),
                resolutionWidth = 320,
                resolutionHeight = 240,
                includeAudio = true,
                audioDucking = if (dialogueWav != null) EdlAudioDucking() else null,
            ),
        )
    }

    private fun export(edl: Edl, name: String): File {
        val out = tmp(name)
        val latch = CountDownLatch(1)
        val events = mutableListOf<Media3Exporter.Event>()
        Media3Exporter.start(context, edl, out) { event ->
            events.add(event)
            if (event is Media3Exporter.Event.Done || event is Media3Exporter.Event.Error) latch.countDown()
        }
        assertTrue("export '$name' did not terminate: $events", latch.await(180, TimeUnit.SECONDS))
        val terminal = events.lastOrNull()
        assertTrue("export '$name' failed: $terminal", terminal is Media3Exporter.Event.Done)
        assertTrue("export '$name' wrote no file", out.exists() && out.length() > 0)
        return out
    }

    private data class DecodedAudio(val sampleRate: Int, val channels: List<DoubleArray>) {
        val channelZero: DoubleArray get() = channels[0]
    }

    /**
     * Decodes the exported audio track and drains it until the decoder reports
     * END_OF_STREAM. The previous loop broke on the first TRY_AGAIN after
     * queueing EOS, which could drop the decoder's final frames; the EOS flag
     * on an output buffer is now the only completion condition.
     */
    private fun decodeAudio(file: File): DecodedAudio {
        val extractor = MediaExtractor()
        extractor.setDataSource(file.absolutePath)
        var audioTrack = -1
        var format: MediaFormat? = null
        for (index in 0 until extractor.trackCount) {
            val trackFormat = extractor.getTrackFormat(index)
            val mime = trackFormat.getString(MediaFormat.KEY_MIME)
            if (mime?.startsWith("audio/") == true) {
                audioTrack = index
                format = trackFormat
                break
            }
        }
        assertTrue("exported file has no audio track", audioTrack >= 0)
        val sourceFormat = format!!
        val mimeType = sourceFormat.getString(MediaFormat.KEY_MIME) ?: throw IllegalStateException("no mime")
        var sampleRate = if (sourceFormat.containsKey(MediaFormat.KEY_SAMPLE_RATE)) sourceFormat.getInteger(MediaFormat.KEY_SAMPLE_RATE) else 44100
        var channelCount = if (sourceFormat.containsKey(MediaFormat.KEY_CHANNEL_COUNT)) sourceFormat.getInteger(MediaFormat.KEY_CHANNEL_COUNT) else 1
        val codec = MediaCodec.createDecoderByType(mimeType)
        codec.configure(sourceFormat, null, null, 0)
        codec.start()
        extractor.selectTrack(audioTrack)
        val collected = ArrayList<Short>(64 * 1024)
        val bufferInfo = MediaCodec.BufferInfo()
        val outputBuffer = ByteBuffer.allocate(32_768 * 4).order(ByteOrder.LITTLE_ENDIAN)
        var inputDone = false
        var outputDone = false
        val deadline = System.currentTimeMillis() + 30_000
        while (!outputDone && System.currentTimeMillis() <= deadline) {
            if (!inputDone) {
                val inIndex = codec.dequeueInputBuffer(1_000)
                if (inIndex >= 0) {
                    val size = extractor.readSampleData(codec.getInputBuffer(inIndex)!!, 0)
                    if (size < 0) {
                        codec.queueInputBuffer(inIndex, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                        inputDone = true
                    } else {
                        codec.queueInputBuffer(inIndex, 0, size, extractor.sampleTime, extractor.sampleFlags)
                        extractor.advance()
                    }
                }
            }
            val outIndex = codec.dequeueOutputBuffer(bufferInfo, 10_000)
            when {
                outIndex == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> {
                    val outputFormat = codec.outputFormat
                    if (outputFormat.containsKey(MediaFormat.KEY_SAMPLE_RATE)) sampleRate = outputFormat.getInteger(MediaFormat.KEY_SAMPLE_RATE)
                    if (outputFormat.containsKey(MediaFormat.KEY_CHANNEL_COUNT)) channelCount = outputFormat.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
                }
                outIndex >= 0 -> {
                    if (bufferInfo.size > 0) {
                        val buffer = codec.getOutputBuffer(outIndex)!!
                        buffer.position(bufferInfo.offset)
                        buffer.limit(bufferInfo.offset + bufferInfo.size)
                        outputBuffer.clear()
                        outputBuffer.put(buffer)
                        outputBuffer.flip()
                        while (outputBuffer.remaining() >= 2) collected.add(outputBuffer.short)
                    }
                    val eos = (bufferInfo.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0
                    codec.releaseOutputBuffer(outIndex, false)
                    if (eos) outputDone = true
                }
            }
        }
        codec.stop()
        codec.release()
        extractor.release()
        assertTrue("decoder never reported END_OF_STREAM", outputDone)
        val channels = channelCount.coerceAtLeast(1)
        val decoded = List(channels) { ArrayList<Double>(collected.size / channels + 1) }
        var index = 0
        while (index + channels <= collected.size) {
            for (channel in 0 until channels) decoded[channel].add(collected[index + channel].toDouble())
            index += channels
        }
        return DecodedAudio(sampleRate = sampleRate, channels = decoded.map { it.toDoubleArray() })
    }

    private fun rms(values: DoubleArray, fromFraction: Double = 0.0, toFraction: Double = 1.0): Double {
        if (values.isEmpty()) return 0.0
        val from = (values.size * fromFraction).toInt().coerceIn(0, values.size - 1)
        val to = (values.size * toFraction).toInt().coerceIn(from + 1, values.size)
        var sumsq = 0.0
        for (index in from until to) sumsq += values[index] * values[index]
        return sqrt(sumsq / (to - from))
    }

    /**
     * Amplitude of one frequency, so a band measurement is not diluted by
     * another track's energy in the mix (the composed test has a dialogue
     * track over the ducked music bed).
     */
    private fun toneMagnitude(
        values: DoubleArray,
        frequency: Double,
        sampleRate: Int,
        fromFraction: Double = 0.0,
        toFraction: Double = 1.0,
    ): Double {
        if (values.isEmpty()) return 0.0
        val from = (values.size * fromFraction).toInt().coerceIn(0, values.size - 1)
        val to = (values.size * toFraction).toInt().coerceIn(from + 1, values.size)
        var real = 0.0
        var imaginary = 0.0
        for (index in from until to) {
            val angle = 2 * PI * frequency * (index - from) / sampleRate
            real += values[index] * cos(angle)
            imaginary += values[index] * sin(angle)
        }
        return sqrt(real * real + imaginary * imaginary) / (to - from)
    }

    private fun maxAbs(values: DoubleArray): Double {
        var maximum = 0.0
        for (sample in values) maximum = maxOf(maximum, abs(sample))
        return maximum
    }

    @Test
    fun flat_and_bypass_are_equivalent() {
        val wav = synthesizeWav(toneHz = 440.0)
        val flat = decodeAudio(export(edl = buildEdl(wav = wav), name = "flat"))
        val bypass = decodeAudio(export(edl = buildEdl(wav = wav, eq = EdlEq(bypass = true)), name = "bypass"))
        val ratio = rms(values = flat.channelZero) / rms(values = bypass.channelZero).coerceAtLeast(1e-9)
        assertTrue("flat vs bypass ratio $ratio", ratio in 0.9..1.1)
    }

    @Test
    fun bass_boost_and_cut_change_low_frequency_energy() {
        val wav = synthesizeWav(toneHz = 100.0)
        val flat = rms(values = decodeAudio(export(edl = buildEdl(wav = wav), name = "bass-flat")).channelZero)
        val boosted = rms(values = decodeAudio(export(edl = buildEdl(wav = wav, eq = EdlEq(bass = 12.0)), name = "bass-boost")).channelZero)
        val cut = rms(values = decodeAudio(export(edl = buildEdl(wav = wav, eq = EdlEq(bass = -12.0)), name = "bass-cut")).channelZero)
        assertTrue("bass boost RMS $boosted should exceed flat $flat by ~4x", boosted > flat * 2.5)
        assertTrue("bass cut RMS $cut should be below flat $flat", cut < flat * 0.6)
    }

    @Test
    fun mid_boost_and_cut_change_midrange_energy() {
        val wav = synthesizeWav(toneHz = 1000.0)
        val flat = rms(values = decodeAudio(export(edl = buildEdl(wav = wav), name = "mid-flat")).channelZero)
        val boosted = rms(values = decodeAudio(export(edl = buildEdl(wav = wav, eq = EdlEq(mid = 12.0)), name = "mid-boost")).channelZero)
        val cut = rms(values = decodeAudio(export(edl = buildEdl(wav = wav, eq = EdlEq(mid = -12.0)), name = "mid-cut")).channelZero)
        assertTrue("mid boost RMS $boosted should exceed flat $flat", boosted > flat * 2.5)
        assertTrue("mid cut RMS $cut should be below flat $flat", cut < flat * 0.6)
    }

    @Test
    fun treble_boost_and_cut_change_high_frequency_energy() {
        val wav = synthesizeWav(toneHz = 6000.0)
        val flat = rms(values = decodeAudio(export(edl = buildEdl(wav = wav), name = "treble-flat")).channelZero)
        val boosted = rms(values = decodeAudio(export(edl = buildEdl(wav = wav, eq = EdlEq(treble = 12.0)), name = "treble-boost")).channelZero)
        val cut = rms(values = decodeAudio(export(edl = buildEdl(wav = wav, eq = EdlEq(treble = -12.0)), name = "treble-cut")).channelZero)
        // A high shelf gives ~half its dB gain at the corner frequency, so
        // +12 dB at 6 kHz is ~2x amplitude, not 4x.
        assertTrue("treble boost RMS $boosted should exceed flat $flat", boosted > flat * 1.6)
        assertTrue("treble cut RMS $cut should be below flat $flat", cut < flat * 0.75)
    }

    @Test
    fun stereo_bands_are_independent() {
        // 100 Hz only in the left channel, 6 kHz only in the right.
        val wav = synthesizeWav(toneHz = 100.0, rightToneHz = 6000.0, stereo = true)
        val flat = decodeAudio(export(edl = buildEdl(wav = wav), name = "stereo-flat"))
        val boosted = decodeAudio(export(edl = buildEdl(wav = wav, eq = EdlEq(bass = 12.0)), name = "stereo-bass"))
        val leftRatio = rms(values = boosted.channels[0]) / rms(values = flat.channels[0]).coerceAtLeast(1e-9)
        val rightRatio = rms(values = boosted.channels[1]) / rms(values = flat.channels[1]).coerceAtLeast(1e-9)
        assertTrue("left (bass) ratio $leftRatio should rise", leftRatio > 1.8)
        assertTrue("right (treble) ratio $rightRatio should stay near unity", rightRatio in 0.75..1.3)
    }

    @Test
    fun high_amplitude_boost_is_limited() {
        val wav = synthesizeWav(toneHz = 100.0, amplitude = 0.95)
        val boosted = decodeAudio(
            export(
                edl = buildEdl(wav = wav, eq = EdlEq(bass = 12.0, mid = 12.0, treble = 12.0)),
                name = "limited",
            ),
        )
        val peak = maxAbs(boosted.channelZero)
        assertTrue("peak $peak must stay within 16-bit range", peak <= 32767.0)
        assertTrue("peak $peak should be held below full scale after limiting", peak < 32760.0)
    }

    @Test
    fun eq_composes_with_fade_volume_keys_ducking_and_speed_ramp() {
        val wav = synthesizeWav(toneHz = 100.0)
        val dialogue = synthesizeWav(toneHz = 700.0, toneSeconds = 1.0)
        val volume = EdlAnimationChannel(
            propertyPath = "volume",
            componentKey = null,
            extrapolationBefore = "hold",
            extrapolationAfter = "hold",
            keyframes = listOf(
                EdlKeyframe("k0", 0, 0.0, "linear", null, null),
                EdlKeyframe("k1", ticksPerSecond, 0.0, "linear", null, null),
            ),
        )
        val ramp = EdlSpeedRamp(
            easing = "linear",
            points = listOf(
                EdlSpeedPoint(0, EdlRational(1, 1)),
                EdlSpeedPoint(ticksPerSecond, EdlRational(1, 1)),
            ),
        )
        fun withEffects(eq: EdlEq?): Edl = buildEdl(
            wav = wav,
            eq = eq,
            fade = EdlAudioFade(inTicks = ticksPerSecond / 8, outTicks = ticksPerSecond / 8),
            animations = listOf(volume),
            speedRamp = ramp,
            dialogueWav = dialogue,
        )

        val flat = decodeAudio(export(edl = withEffects(null), name = "composed-flat"))
        val boosted = decodeAudio(export(edl = withEffects(EdlEq(bass = 12.0)), name = "composed-boost"))
        // Middle half avoids the fade ramps and the ducking attack/release.
        // Measure the 100 Hz bed itself: total RMS would be diluted by the
        // dialogue tone sharing the mixed channel.
        val flatTone = toneMagnitude(flat.channelZero, 100.0, flat.sampleRate, 0.25, 0.75)
        val boostedTone = toneMagnitude(boosted.channelZero, 100.0, boosted.sampleRate, 0.25, 0.75)
        assertTrue(
            "EQ must survive fade/keyframes/ducking/ramp: 100 Hz $boostedTone vs $flatTone",
            boostedTone > flatTone * 1.8,
        )
    }
}
