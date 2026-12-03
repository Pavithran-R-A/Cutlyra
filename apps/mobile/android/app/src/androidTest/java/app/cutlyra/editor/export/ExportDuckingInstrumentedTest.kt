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
import app.cutlyra.editor.edl.EdlAsset
import app.cutlyra.editor.edl.EdlAssetKind
import app.cutlyra.editor.edl.EdlAudioDucking
import app.cutlyra.editor.edl.EdlClip
import app.cutlyra.editor.edl.EdlMeta
import app.cutlyra.editor.edl.EdlOutput
import app.cutlyra.editor.edl.EdlRational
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
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * Automatic music-bed ducking, proven from the DECODED AAC of a real exported
 * MP4.
 *
 * Two deterministic, distinguishable tones are used: a 300 Hz bed (role
 * `"music"`) and a 1 kHz voiceover (role `"dialogue"`). Each frequency's
 * amplitude is measured independently with a Goertzel filter, window by
 * window, so the test can state the bed's level BEFORE, DURING and AFTER the
 * dialogue, and that the dialogue's own level did not move.
 *
 * The envelope the exporter must reproduce is
 * `packages/editor-core/src/timeline/audio-ducking.ts` (ported in
 * `VoiceoverDucking.kt`): -12 dB at 150 ms attack in, 400 ms release out.
 */
@RunWith(AndroidJUnit4::class)
class ExportDuckingInstrumentedTest {
    private lateinit var context: Context
    private lateinit var testContext: Context
    private lateinit var videoOnly: File
    private lateinit var workDir: File
    private val outputs = mutableListOf<File>()

    private val ticksPerSecond = 120_000L
    private val bedHz = 300.0
    private val voiceHz = 1_000.0
    private val toneAmplitude = 8_000.0

    private fun ms(value: Long): Long = value * ticksPerSecond / 1000

    @Before
    fun setUp() {
        context = ApplicationProvider.getApplicationContext()
        testContext = InstrumentationRegistry.getInstrumentation().context
        workDir = File(context.cacheDir, "ducking_${System.nanoTime()}").apply { mkdirs() }
        val sourceClip = File(workDir, "source.mp4")
        testContext.resources.openRawResource(R.raw.test_clip).use { input ->
            sourceClip.outputStream().use { output -> input.copyTo(output) }
        }
        videoOnly = createVideoOnlyFixture(sourceClip)
    }

    @After
    fun tearDown() {
        outputs.forEach { it.delete() }
        workDir.deleteRecursively()
    }

    // --------------------------------------------------------------- fixtures

    private fun createVideoOnlyFixture(source: File): File {
        val destination = File(workDir, "video_only.mp4")
        val extractor = MediaExtractor()
        val muxer = MediaMuxer(destination.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
        var muxerStarted = false
        try {
            extractor.setDataSource(source.absolutePath)
            var sourceVideoTrack = -1
            for (index in 0 until extractor.trackCount) {
                val mime = extractor.getTrackFormat(index).getString(MediaFormat.KEY_MIME)
                if (mime?.startsWith("video/") == true) {
                    sourceVideoTrack = index
                    break
                }
            }
            assertTrue("source fixture must contain a video track", sourceVideoTrack >= 0)
            val videoFormat = extractor.getTrackFormat(sourceVideoTrack)
            val destinationTrack = muxer.addTrack(videoFormat)
            extractor.selectTrack(sourceVideoTrack)
            muxer.start()
            muxerStarted = true
            val requested = if (videoFormat.containsKey(MediaFormat.KEY_MAX_INPUT_SIZE)) {
                videoFormat.getInteger(MediaFormat.KEY_MAX_INPUT_SIZE)
            } else {
                0
            }
            val buffer = ByteBuffer.allocate(maxOf(1_048_576, requested))
            val info = MediaCodec.BufferInfo()
            while (true) {
                buffer.clear()
                val size = extractor.readSampleData(buffer, 0)
                if (size < 0) break
                info.set(0, size, extractor.sampleTime, extractor.sampleFlags)
                muxer.writeSampleData(destinationTrack, buffer, info)
                extractor.advance()
            }
        } finally {
            if (muxerStarted) muxer.stop()
            muxer.release()
            extractor.release()
        }
        return destination
    }

    /** Mono 16-bit WAV of a constant tone at a fixed amplitude. */
    private fun synthesizeWav(hz: Double, seconds: Double, name: String): File {
        val sampleRate = 44_100
        val samples = (seconds * sampleRate).toInt()
        val file = File(workDir, name)
        val dataSize = samples * 2
        val header = ByteBuffer.allocate(44).order(ByteOrder.LITTLE_ENDIAN)
        header.put("RIFF".toByteArray(Charsets.US_ASCII))
        header.putInt(36 + dataSize)
        header.put("WAVE".toByteArray(Charsets.US_ASCII))
        header.put("fmt ".toByteArray(Charsets.US_ASCII))
        header.putInt(16)
        header.putShort(1)
        header.putShort(1)
        header.putInt(sampleRate)
        header.putInt(sampleRate * 2)
        header.putShort(2)
        header.putShort(16)
        header.put("data".toByteArray(Charsets.US_ASCII))
        header.putInt(dataSize)
        file.outputStream().use { out ->
            out.write(header.array())
            val bytes = ByteBuffer.allocate(samples * 2).order(ByteOrder.LITTLE_ENDIAN)
            for (i in 0 until samples) {
                val t = i / sampleRate.toDouble()
                bytes.putShort((toneAmplitude * sin(2 * PI * hz * t)).toInt().toShort())
            }
            out.write(bytes.array())
        }
        return file
    }

    // ------------------------------------------------------------------- EDL

    private fun identityTransform() = EdlTransform(0.0, 0.0, 1.0, 1.0, 0.0)

    private data class AudioClipSpec(
        val clipId: String,
        val role: String?,
        val startMs: Long,
        val durationMs: Long,
        val sourceStartMs: Long = 0,
        val muted: Boolean = false,
        val speedNumerator: Long = 1,
        val speedDenominator: Long = 1,
    )

    private fun audioClip(assetId: String, spec: AudioClipSpec): EdlClip = EdlClip(
        clipId = spec.clipId,
        kind = "audio",
        assetId = assetId,
        name = spec.clipId,
        startTicks = ms(spec.startMs),
        durationTicks = ms(spec.durationMs),
        sourceStartTicks = ms(spec.sourceStartMs),
        sourceEndTicks = ms(spec.sourceStartMs) +
            Math.round(ms(spec.durationMs) * spec.speedNumerator.toDouble() / spec.speedDenominator),
        speed = EdlRational(spec.speedNumerator, spec.speedDenominator),
        maintainPitch = false,
        volumeDb = 0.0,
        muted = spec.muted,
        hidden = false,
        transform = identityTransform(),
        opacity = 1.0,
        audioRole = spec.role,
        effects = emptyList(),
        hasMasks = false,
        animations = emptyList(),
        params = emptyMap(),
    )

    private fun audioAsset(assetId: String, file: File, durationMs: Long): EdlAsset = EdlAsset(
        assetId = assetId,
        kind = EdlAssetKind.AUDIO,
        name = file.name,
        sourceUri = file.toURI().toString(),
        codec = null,
        width = 0,
        height = 0,
        durationTicks = ms(durationMs),
        rotationDegrees = 0,
        hasAudio = true,
    )

    /**
     * Silent video main track (so the only audio is the clips under test) plus
     * one audio track per clip spec.
     */
    private fun buildEdl(
        projectDurationMs: Long,
        bed: File,
        voices: List<Pair<File, AudioClipSpec>>,
        ducking: EdlAudioDucking?,
        bedSpec: AudioClipSpec = AudioClipSpec(
            clipId = "clip-bed",
            role = "music",
            startMs = 0,
            durationMs = projectDurationMs,
        ),
    ): Edl {
        val videoAsset = EdlAsset(
            assetId = "asset-video",
            kind = EdlAssetKind.VIDEO,
            name = videoOnly.name,
            sourceUri = videoOnly.toURI().toString(),
            codec = null,
            width = 320,
            height = 240,
            durationTicks = ms(2_000),
            rotationDegrees = 0,
            hasAudio = false,
        )
        val videoClip = EdlClip(
            clipId = "clip-video",
            kind = "video",
            assetId = videoAsset.assetId,
            name = "v",
            startTicks = 0,
            durationTicks = ms(projectDurationMs),
            sourceStartTicks = 0,
            sourceEndTicks = ms(projectDurationMs),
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
        val bedAsset = audioAsset("asset-bed", bed, projectDurationMs)
        val assets = mutableListOf(videoAsset, bedAsset)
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
                trackId = "track-bed",
                kind = EdlTrackKind.AUDIO,
                trackType = EdlTrackType.AUDIO,
                name = "Music bed",
                zIndex = 1,
                muted = false,
                hidden = false,
                clips = listOf(audioClip(bedAsset.assetId, bedSpec)),
            ),
        )
        voices.forEachIndexed { index, (file, spec) ->
            val asset = audioAsset("asset-voice-$index", file, spec.durationMs + spec.sourceStartMs)
            assets.add(asset)
            tracks.add(
                EdlTrack(
                    trackId = "track-voice-$index",
                    kind = EdlTrackKind.AUDIO,
                    trackType = EdlTrackType.AUDIO,
                    name = "Voiceover $index",
                    zIndex = 2 + index,
                    muted = false,
                    hidden = false,
                    clips = listOf(audioClip(asset.assetId, spec)),
                ),
            )
        }
        return Edl(
            meta = EdlMeta(
                edlVersion = 1,
                generator = "cutlyra-ducking-test",
                ticksPerSecond = ticksPerSecond,
                frameRate = EdlRational(30, 1),
                canvasWidth = 320,
                canvasHeight = 240,
                projectId = "proj-ducking",
                projectName = "Ducking Fixture",
                sceneId = "scene-1",
                sceneName = "Scene 1",
                durationTicks = ms(projectDurationMs),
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
                audioDucking = ducking,
            ),
        )
    }

    private fun export(edl: Edl): File {
        val output = File(workDir, "export_${System.nanoTime()}.mp4")
        outputs.add(output)
        val latch = CountDownLatch(1)
        val events = mutableListOf<Media3Exporter.Event>()
        Media3Exporter.start(context, edl, output) { event ->
            events.add(event)
            if (event is Media3Exporter.Event.Done || event is Media3Exporter.Event.Error) {
                latch.countDown()
            }
        }
        assertTrue("ducking export did not terminate within 90s", latch.await(90, TimeUnit.SECONDS))
        val terminal = events.lastOrNull()
        assertTrue("expected ducking export to succeed, got: $terminal", terminal is Media3Exporter.Event.Done)
        return output
    }

    // --------------------------------------------------------------- decoding

    private data class DecodedAudio(val samples: DoubleArray, val sampleRate: Int)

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
        val mimeType = sourceFormat.getString(MediaFormat.KEY_MIME)!!
        var sampleRate = if (sourceFormat.containsKey(MediaFormat.KEY_SAMPLE_RATE)) {
            sourceFormat.getInteger(MediaFormat.KEY_SAMPLE_RATE)
        } else {
            44_100
        }
        var channelCount = if (sourceFormat.containsKey(MediaFormat.KEY_CHANNEL_COUNT)) {
            sourceFormat.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
        } else {
            1
        }
        val codec = MediaCodec.createDecoderByType(mimeType)
        codec.configure(format, null, null, 0)
        codec.start()
        extractor.selectTrack(audioTrack)

        val collected = ArrayList<Short>(64 * 1024)
        val bufferInfo = MediaCodec.BufferInfo()
        val outputBuffer = ByteBuffer.allocate(32_768 * 4).order(ByteOrder.LITTLE_ENDIAN)
        var sawEos = false
        val deadline = System.currentTimeMillis() + 30_000
        while (System.currentTimeMillis() < deadline) {
            if (!sawEos) {
                val inIndex = codec.dequeueInputBuffer(1_000)
                if (inIndex >= 0) {
                    val input = codec.getInputBuffer(inIndex)!!
                    val size = extractor.readSampleData(input, 0)
                    if (size < 0) {
                        codec.queueInputBuffer(inIndex, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                        sawEos = true
                    } else {
                        codec.queueInputBuffer(inIndex, 0, size, extractor.sampleTime, extractor.sampleFlags)
                        extractor.advance()
                    }
                }
            }
            val outIndex = codec.dequeueOutputBuffer(bufferInfo, 1_000)
            when (outIndex) {
                MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> {
                    val outputFormat = codec.outputFormat
                    if (outputFormat.containsKey(MediaFormat.KEY_SAMPLE_RATE)) {
                        sampleRate = outputFormat.getInteger(MediaFormat.KEY_SAMPLE_RATE)
                    }
                    if (outputFormat.containsKey(MediaFormat.KEY_CHANNEL_COUNT)) {
                        channelCount = outputFormat.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
                    }
                }
                MediaCodec.INFO_TRY_AGAIN_LATER -> if (sawEos) break
                else -> {
                    if ((bufferInfo.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) sawEos = true
                    outputBuffer.clear()
                    outputBuffer.put(codec.getOutputBuffer(outIndex)!!)
                    outputBuffer.flip()
                    while (outputBuffer.remaining() >= 2) collected.add(outputBuffer.short)
                    codec.releaseOutputBuffer(outIndex, false)
                }
            }
        }
        codec.stop()
        codec.release()
        extractor.release()
        val channels = channelCount.coerceAtLeast(1)
        val mono = ArrayList<Double>(collected.size / channels + 1)
        var index = 0
        while (index + channels <= collected.size) {
            mono.add(collected[index].toDouble())
            index += channels
        }
        return DecodedAudio(mono.toDoubleArray(), sampleRate)
    }

    /** Goertzel amplitude of `hz` over a slice of mono PCM, in Int16 units. */
    private fun toneAmplitude(samples: DoubleArray, sampleRate: Int, hz: Double): Double {
        if (samples.isEmpty() || sampleRate <= 0) return 0.0
        val omega = 2.0 * PI * hz / sampleRate
        val coefficient = 2.0 * cos(omega)
        var s1 = 0.0
        var s2 = 0.0
        for (sample in samples) {
            val s0 = sample + coefficient * s1 - s2
            s2 = s1
            s1 = s0
        }
        val real = s1 - s2 * cos(omega)
        val imaginary = s2 * sin(omega)
        return 2.0 * sqrt(real * real + imaginary * imaginary) / samples.size
    }

    private fun slice(audio: DecodedAudio, fromSec: Double, toSec: Double): DoubleArray {
        val from = max(0, (fromSec * audio.sampleRate).toInt())
        val to = minOf(audio.samples.size, (toSec * audio.sampleRate).toInt())
        if (to <= from) return DoubleArray(0)
        return audio.samples.copyOfRange(from, to)
    }

    private fun level(audio: DecodedAudio, hz: Double, fromSec: Double, toSec: Double): Double =
        toneAmplitude(slice(audio, fromSec, toSec), audio.sampleRate, hz)

    private fun db(value: Double): Double = 20.0 * kotlin.math.log10(value.coerceAtLeast(1e-9))

    private fun format(value: Double): String = "%.1f".format(value)

    private fun project(projectMs: Long, voiceStartMs: Long, voiceMs: Long): Triple<File, File, List<Pair<File, AudioClipSpec>>> {
        val bed = synthesizeWav(bedHz, projectMs / 1000.0, "bed300.wav")
        val voice = synthesizeWav(voiceHz, voiceMs / 1000.0, "voice1k.wav")
        return Triple(
            bed,
            voice,
            listOf(
                voice to AudioClipSpec(
                    clipId = "clip-voice",
                    role = "dialogue",
                    startMs = voiceStartMs,
                    durationMs = voiceMs,
                ),
            ),
        )
    }

    // ----------------------------------------------------------------- tests

    @Test
    fun ducking_lowers_only_the_music_bed_by_the_configured_amount() {
        val projectMs = 2_000L
        val voiceStartMs = 600L
        val voiceMs = 600L
        val (bed, voice, voices) = project(projectMs, voiceStartMs, voiceMs)
        val ducking = EdlAudioDucking(
            enabled = true,
            reductionDb = 12.0,
            attackMs = 150.0,
            releaseMs = 400.0,
        )

        val ducked = decodeAudio(export(buildEdl(projectMs, bed, voices, ducking)))
        val control = decodeAudio(export(buildEdl(projectMs, bed, voices, null)))

        val before = level(ducked, bedHz, 0.15, 0.35)
        val during = level(ducked, bedHz, 0.80, 1.00)
        val after = level(ducked, bedHz, 1.75, 1.95)
        val controlBefore = level(control, bedHz, 0.15, 0.35)
        val controlDuring = level(control, bedHz, 0.80, 1.00)
        val voiceDucked = level(ducked, voiceHz, 0.80, 1.00)
        val voiceControl = level(control, voiceHz, 0.80, 1.00)

        println(
            "DUCKING bed before=${format(before)} during=${format(during)} after=${format(after)}; " +
                "control during=${format(controlDuring)}; voice ducked=${format(voiceDucked)} " +
                "control=${format(voiceControl)}",
        )

        // The bed is present and unchanged before the dialogue.
        assertTrue("bed must be audible before the dialogue ($before)", before > 4_000.0)
        assertTrue(
            "ducking must not change the bed before the dialogue (${format(before)} vs ${format(controlBefore)})",
            abs(db(before) - db(controlBefore)) <= 3.0,
        )

        // -12 dB during the dialogue, measured independently of the voice.
        val reduction = db(during) - db(controlDuring)
        println("DUCKING reduction during dialogue = ${"%.2f".format(reduction)} dB")
        assertTrue(
            "bed must be ducked by about -12 dB, measured ${"%.2f".format(reduction)} dB",
            reduction <= -9.0 && reduction >= -15.0,
        )

        // Release returns the bed to its own level within the excluded window.
        val recovered = db(after) - db(before)
        println("DUCKING recovery after release = ${"%.2f".format(recovered)} dB")
        assertTrue(
            "bed must recover after the release (${"%.2f".format(recovered)} dB)",
            abs(recovered) <= 3.0,
        )

        // The dialogue is NEVER attenuated: same level as the control export.
        val voiceDelta = db(voiceDucked) - db(voiceControl)
        println("DUCKING dialogue level change vs control = ${"%.2f".format(voiceDelta)} dB")
        assertTrue("dialogue must be audible ($voiceDucked)", voiceDucked > 4_000.0)
        assertTrue(
            "ducking must not reduce the dialogue (${"%.2f".format(voiceDelta)} dB)",
            abs(voiceDelta) <= 3.0,
        )

        // Nothing is clipped: the summed mix stays inside full scale.
        val peak = ducked.samples.maxOf { abs(it) }
        println("DUCKING peak = ${format(peak)}")
        assertTrue("the mix must not exceed full scale (peak $peak)", peak <= 32_768.0)
    }

    @Test
    fun attack_and_release_are_ramps_not_steps() {
        val projectMs = 2_600L
        val voiceStartMs = 800L
        val voiceMs = 800L
        val (bed, _, voices) = project(projectMs, voiceStartMs, voiceMs)
        val decoded = decodeAudio(
            export(
                buildEdl(
                    projectDurationMs = projectMs,
                    bed = bed,
                    voices = voices,
                    ducking = EdlAudioDucking(
                        reductionDb = 12.0,
                        attackMs = 300.0,
                        releaseMs = 600.0,
                    ),
                ),
            ),
        )

        // 150 ms windows, half-way through the 300 ms attack and 600 ms release.
        // Voiceover 0.8..1.6 s; 300 ms attack starts at 0.5 s, 600 ms release
        // runs 1.6..2.2 s.
        val before = level(decoded, bedHz, 0.20, 0.40)
        val attackMid = level(decoded, bedHz, 0.58, 0.72)
        val held = level(decoded, bedHz, 1.00, 1.20)
        val releaseMid = level(decoded, bedHz, 1.82, 1.96)
        val recovered = level(decoded, bedHz, 2.30, 2.50)
        println(
            "DUCKING ramp before=${format(before)} attackMid=${format(attackMid)} held=${format(held)} " +
                "releaseMid=${format(releaseMid)} recovered=${format(recovered)}",
        )

        assertTrue("attack must be gradual (mid ${format(attackMid)} < before ${format(before)})", attackMid < before * 0.85)
        assertTrue("attack must still be above the full duck (${format(attackMid)})", attackMid > held * 1.2)
        assertTrue("the bed must be held down (${format(held)} vs ${format(before)})", db(held) - db(before) <= -9.0)
        assertTrue(
            "release must be gradual (mid ${format(releaseMid)} between ${format(held)} and ${format(before)})",
            releaseMid > held * 1.2 && releaseMid < before * 0.95,
        )
        assertTrue("the bed must recover after release (${format(recovered)})", abs(db(recovered) - db(before)) <= 3.0)
    }

    @Test
    fun overlapping_dialogue_holds_the_duck_and_muted_dialogue_does_not_trigger() {
        val projectMs = 3_000L
        val bed = synthesizeWav(bedHz, projectMs / 1000.0, "bed300.wav")
        val first = synthesizeWav(voiceHz, 0.8, "voice-a.wav")
        val second = synthesizeWav(voiceHz, 1.0, "voice-b.wav")
        val overlapping = listOf(
            first to AudioClipSpec("voice-a", "dialogue", startMs = 500, durationMs = 800),
            second to AudioClipSpec("voice-b", "dialogue", startMs = 1_000, durationMs = 1_000),
        )
        val ducking = EdlAudioDucking(reductionDb = 12.0, attackMs = 100.0, releaseMs = 300.0)
        val decoded = decodeAudio(export(buildEdl(projectMs, bed, overlapping, ducking)))

        val before = level(decoded, bedHz, 0.10, 0.30)
        // 1.3 s: the first voiceover has ended (1.3 s) but the second still runs.
        val between = level(decoded, bedHz, 1.10, 1.30)
        val afterLast = level(decoded, bedHz, 2.50, 2.80)
        println(
            "DUCKING overlap before=${format(before)} between=${format(between)} afterLast=${format(afterLast)}",
        )
        assertTrue(
            "overlapping dialogue must hold the bed down (${"%.2f".format(db(between) - db(before))} dB)",
            db(between) - db(before) <= -9.0,
        )
        assertTrue(
            "the bed must release after the LAST voiceover (${"%.2f".format(db(afterLast) - db(before))} dB)",
            abs(db(afterLast) - db(before)) <= 3.0,
        )

        // A muted dialogue clip is silence: it must not duck anything.
        val muted = listOf(
            first to AudioClipSpec("voice-muted", "dialogue", startMs = 500, durationMs = 800, muted = true),
        )
        val mutedDecoded = decodeAudio(export(buildEdl(projectMs, bed, muted, ducking)))
        val mutedBefore = level(mutedDecoded, bedHz, 0.10, 0.30)
        val mutedDuring = level(mutedDecoded, bedHz, 0.70, 0.90)
        println("DUCKING muted dialogue before=${format(mutedBefore)} during=${format(mutedDuring)}")
        assertTrue(
            "a muted dialogue clip must not duck the bed (${"%.2f".format(db(mutedDuring) - db(mutedBefore))} dB)",
            abs(db(mutedDuring) - db(mutedBefore)) <= 3.0,
        )
    }

    @Test
    fun a_retimed_music_bed_still_ducks_on_the_global_timeline() {
        val projectMs = 2_000L
        val voiceMs = 600L
        val voiceStartMs = 600L
        val bed = synthesizeWav(bedHz, projectMs / 1000.0, "bed300.wav")
        val voice = synthesizeWav(voiceHz, voiceMs / 1000.0, "voice1k.wav")
        val voices = listOf(
            voice to AudioClipSpec("clip-voice", "dialogue", startMs = voiceStartMs, durationMs = voiceMs),
        )
        // 0.5x playback: the 300 Hz bed is heard at 150 Hz, and the gain clock
        // must still be OUTPUT-time (D1 removed the wrong source-clock retime).
        val retimedBed = AudioClipSpec(
            clipId = "clip-bed",
            role = "music",
            startMs = 0,
            durationMs = projectMs,
            speedNumerator = 1,
            speedDenominator = 2,
        )
        val bedWav = synthesizeWav(bedHz, projectMs * 2 / 1000.0, "bed300_long.wav")
        val decoded = decodeAudio(
            export(
                buildEdl(
                    projectDurationMs = projectMs,
                    bed = bedWav,
                    voices = voices,
                    ducking = EdlAudioDucking(
                        reductionDb = 12.0,
                        attackMs = 150.0,
                        releaseMs = 400.0,
                    ),
                    bedSpec = retimedBed,
                ),
            ),
        )
        val before = level(decoded, bedHz / 2, 0.15, 0.35)
        val during = level(decoded, bedHz / 2, 0.80, 1.00)
        println(
            "DUCKING retimed bed 150Hz before=${format(before)} during=${format(during)} " +
                "delta=${"%.2f".format(db(during) - db(before))} dB",
        )
        assertTrue("retimed bed must be audible ($before)", before > 4_000.0)
        assertTrue(
            "retimed bed must duck on the output timeline (${"%.2f".format(db(during) - db(before))} dB)",
            db(during) - db(before) <= -9.0,
        )
    }
}
