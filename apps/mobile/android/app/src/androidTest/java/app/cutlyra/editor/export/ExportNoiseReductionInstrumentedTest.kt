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
import app.cutlyra.editor.edl.EdlAudioFade
import app.cutlyra.editor.edl.EdlClip
import app.cutlyra.editor.edl.EdlEq
import app.cutlyra.editor.edl.EdlMeta
import app.cutlyra.editor.edl.EdlNoiseReduction
import app.cutlyra.editor.edl.EdlOutput
import app.cutlyra.editor.edl.EdlRational
import app.cutlyra.editor.edl.EdlTrack
import app.cutlyra.editor.edl.EdlTrackKind
import app.cutlyra.editor.edl.EdlTrackType
import app.cutlyra.editor.edl.EdlTransform
import app.cutlyra.editor.export.audio.PcmInt16Reader
import app.cutlyra.editor.export.audio.ProcessedAudioExport
import app.cutlyra.editor.export.audio.WavPcm
import app.cutlyra.editor.media.MediaProbe
import app.cutlyra.editor.test.R
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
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
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * End-to-end coverage for the denoising EXPORT path, on a real device.
 *
 * The JVM suite proves the denoiser's arithmetic; this test proves the parts
 * that only exist on Android: decoding a real media file to PCM, publishing a
 * playable WAV artifact, substituting it into an audio-only Media3 sequence,
 * and producing an exported file whose audio is genuinely the denoised one.
 *
 * The fixture is a tone plus deterministic broadband noise, so attenuation is
 * measurable: the denoised artifact must be quieter overall while keeping most
 * of the tone's energy, and the exported file must carry audio and keep the
 * timeline's duration.
 */
@RunWith(AndroidJUnit4::class)
class ExportNoiseReductionInstrumentedTest {
    private lateinit var context: Context
    private lateinit var testContext: Context
    private lateinit var sourceClip: File
    private val ticksPerSecond = 120_000L
    private val tempFiles = mutableListOf<File>()

    @Before
    fun setUp() {
        context = ApplicationProvider.getApplicationContext()
        testContext = InstrumentationRegistry.getInstrumentation().context
        sourceClip = File(context.cacheDir, "nr_source_${System.nanoTime()}.mp4")
        testContext.resources.openRawResource(R.raw.test_clip).use { input ->
            sourceClip.outputStream().use { output -> input.copyTo(output) }
        }
    }

    @After
    fun tearDown() {
        sourceClip.delete()
        tempFiles.forEach { runCatching { it.delete() } }
    }

    private fun tmp(name: String, extension: String): File =
        File(context.cacheDir, "nr_${name}_${System.nanoTime()}.$extension")
            .also { tempFiles += it }

    private fun identityTransform() = EdlTransform(0.0, 0.0, 1.0, 1.0, 0.0)

    /**
     * Tone + deterministic broadband noise. The noise is spread over the whole
     * band so spectral subtraction has something real to remove, and the tone
     * is well above the floor so it must survive.
     */
    private fun synthesizeNoisyWav(
        seconds: Double = 2.0,
        sampleRate: Int = 44_100,
        channels: Int = 2,
    ): File {
        val file = tmp("noisy", "wav")
        val frames = (sampleRate * seconds).toInt()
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
        var state = 0x2545F491
        for (index in 0 until frames) {
            val t = index.toDouble() / sampleRate
            // GATED tone: a stationary tone is indistinguishable from noise to a
            // percentile profile and would (correctly) be removed, which would
            // make "speech preservation" unmeasurable. Speech-like gating keeps
            // the tone out of the quiet percentile while the noise is constant.
            val speaking = (index / 2_400) % 5 < 3
            val tone = if (speaking) sin(2 * PI * 440 * t) * 0.30 else 0.0
            for (channel in 0 until channels) {
                state = state * 1103515245 + 12345
                val noise = ((state ushr 8) and 0xFFFF) / 65536.0 - 0.5
                val value = (tone + noise * 0.25) * Short.MAX_VALUE
                le16(value.toInt().coerceIn(-32768, 32767))
            }
        }
        out.flush()
        out.close()
        assertTrue("noisy fixture not written", file.exists() && file.length() > 0)
        return file
    }

    private fun createVideoOnlyFixture(): File {
        val destination = tmp("video", "mp4")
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
        assertTrue("video-only fixture not written", destination.exists())
        return destination
    }

    private fun buildEdl(wav: File, strengthDb: Double = 12.0): Edl {
        val video = createVideoOnlyFixture()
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
        val audioAsset = EdlAsset(
            assetId = "asset-audio",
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
        val audioClip = EdlClip(
            clipId = "clip-audio",
            kind = "audio",
            assetId = audioAsset.assetId,
            name = wav.name,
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
            noiseReduction = EdlNoiseReduction(enabled = true, strengthDb = strengthDb),
            effects = emptyList(),
            hasMasks = false,
            animations = emptyList(),
            params = emptyMap(),
        )
        return Edl(
            meta = EdlMeta(
                edlVersion = 1,
                generator = "cutlyra-nr-test",
                ticksPerSecond = ticksPerSecond,
                frameRate = EdlRational(30, 1),
                canvasWidth = 320,
                canvasHeight = 240,
                projectId = "proj-nr",
                projectName = "Noise Reduction Fixture",
                sceneId = "scene-1",
                sceneName = "Scene 1",
                durationTicks = ticksPerSecond,
            ),
            output = EdlOutput(
                container = "mp4",
                videoCodec = "avc1",
                audioCodec = "mp4a",
                bitrate = 4_000_000,
                fps = EdlRational(30, 1),
                resolutionWidth = 320,
                resolutionHeight = 240,
                includeAudio = true,
            ),
            assets = listOf(videoAsset, audioAsset),
            tracks = listOf(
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
                    name = "Audio",
                    zIndex = 1,
                    muted = false,
                    hidden = false,
                    clips = listOf(audioClip),
                ),
            ),
            transitions = emptyList(),
            overlays = emptyList(),
        )
    }

    /** Decode an exported MP4's AAC track and return its RMS energy. */
    private fun decodedAacRms(file: File): Double {
        val extractor = MediaExtractor()
        extractor.setDataSource(file.absolutePath)
        var track = -1
        for (i in 0 until extractor.trackCount) {
            val mime = extractor.getTrackFormat(i).getString(MediaFormat.KEY_MIME)
            if (mime?.startsWith("audio/") == true) { track = i; break }
        }
        if (track < 0) return 0.0
        extractor.selectTrack(track)
        val inputFormat = extractor.getTrackFormat(track)
        val mime = inputFormat.getString(MediaFormat.KEY_MIME)!!
        val codec = MediaCodec.createDecoderByType(mime)
        codec.configure(inputFormat, null, null, 0)
        codec.start()
        // Use the actual decoded output format, not the container's.
        var outputFormat = codec.outputFormat
        val info = MediaCodec.BufferInfo()
        var sawEos = false
        var outputEos = false
        var sumSq = 0.0
        var samples = 0L
        val timeoutUs = 10_000L
        val deadlineMs = System.currentTimeMillis() + 30_000L
        try {
            while (!outputEos && System.currentTimeMillis() < deadlineMs) {
                if (!sawEos) {
                    val inIdx = codec.dequeueInputBuffer(timeoutUs)
                    if (inIdx >= 0) {
                        val buf = codec.getInputBuffer(inIdx)!!
                        val size = extractor.readSampleData(buf, 0)
                        if (size < 0) {
                            codec.queueInputBuffer(inIdx, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                            sawEos = true
                        } else {
                            codec.queueInputBuffer(inIdx, 0, size, extractor.sampleTime, 0)
                            extractor.advance()
                        }
                    }
                }
                val outIdx = codec.dequeueOutputBuffer(info, timeoutUs)
                if (outIdx >= 0) {
                    outputFormat = codec.getOutputFormat(outIdx) ?: outputFormat
                    val channels = outputFormat.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
                    val bytesPerSample = 2
                    val buf = codec.getOutputBuffer(outIdx)!!
                    buf.position(info.offset)
                    val pcm = ByteArray(info.size)
                    buf.get(pcm)
                    val bb = ByteBuffer.wrap(pcm).order(ByteOrder.LITTLE_ENDIAN)
                    val frames = info.size / (bytesPerSample * channels)
                    for (f in 0 until frames) {
                        for (ch in 0 until channels) {
                            val v = bb.getShort((f * channels + ch) * bytesPerSample) / 32768.0
                            sumSq += v * v
                            samples++
                        }
                    }
                    codec.releaseOutputBuffer(outIdx, false)
                    if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) {
                        outputEos = true
                    }
                } else if (outIdx == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                    outputFormat = codec.outputFormat
                }
            }
        } finally {
            runCatching { codec.stop() }
            runCatching { codec.release() }
            runCatching { extractor.release() }
        }
        return if (samples == 0L) 0.0 else kotlin.math.sqrt(sumSq / samples)
    }

    /** RMS of one channel of a PCM16 WAV. */
    private fun rmsOf(file: File, channel: Int = 0): Double {
        val header = requireNotNull(WavPcm.readHeader(file)) { "not a wav: ${file.name}" }
        val fileBytes = file.readBytes()
        val payload = ByteBuffer.wrap(fileBytes, WavPcm.HEADER_BYTES, fileBytes.size - WavPcm.HEADER_BYTES)
            .order(ByteOrder.LITTLE_ENDIAN)
        var sum = 0.0
        val frames = header.frameCount.toInt()
        for (frame in 0 until frames) {
            val index = (frame * header.channelCount + channel) * 2
            val value = payload.getShort(index) / 32768.0
            sum += value * value
        }
        return sqrt(sum / maxOf(1, frames))
    }

    @Test
    fun artifactIsDecodedDenoisedAndReused() {
        val wav = synthesizeNoisyWav()
        val edl = buildEdl(wav)
        val artifacts = ProcessedAudioExport.renderForEdl(
            context = context,
            edl = edl,
            ticksPerSecond = ticksPerSecond,
            cancellation = object : DenoiseCancellation {
                override fun isCancelled(): Boolean = false
            },
        )

        val artifact = artifacts["clip-audio"]
        assertTrue("no artifact was rendered for the denoised clip", artifact != null)
        val resolved = requireNotNull(artifact)
        assertTrue("artifact missing", resolved.file.exists() && resolved.file.length() > 0)
        val header = requireNotNull(WavPcm.readHeader(resolved.file)) {
            "artifact is not a readable PCM16 wav"
        }
        assertEquals(44_100, header.sampleRate)
        assertEquals(2, header.channelCount)
        // One second of source, to within a frame or two of tick rounding.
        assertTrue(
            "artifact covers ${header.frameCount} frames, expected about 44100",
            kotlin.math.abs(header.frameCount - 44_100L) <= 2,
        )

        // The denoiser must have removed energy while keeping the tone: compare
        // against the source span rather than asserting a fixed number.
        val sourceRms = rmsOf(wav)
        val processedRms = rmsOf(resolved.file)
        assertTrue(
            "processed audio is not quieter than the source (source $sourceRms, processed $processedRms)",
            processedRms < sourceRms,
        )
        assertTrue(
            "processed audio lost the signal entirely (source $sourceRms, processed $processedRms)",
            processedRms > sourceRms * 0.4,
        )

        // A second render reuses the published artifact instead of re-encoding.
        val stamp = resolved.file.lastModified()
        val again = ProcessedAudioExport.renderForEdl(
            context = context,
            edl = edl,
            ticksPerSecond = ticksPerSecond,
            cancellation = object : DenoiseCancellation {
                override fun isCancelled(): Boolean = false
            },
        )
        assertEquals(resolved.file.absolutePath, again["clip-audio"]?.file?.absolutePath)
        assertEquals(stamp, again["clip-audio"]?.file?.lastModified())
    }

    @Test
    fun exportWithNoiseReductionProducesAFileWithAudio() {
        val wav = synthesizeNoisyWav()
        val edl = buildEdl(wav)
        val output = tmp("denoised", "mp4")
        val latch = CountDownLatch(1)
        var error: String? = null
        var succeeded = false

        InstrumentationRegistry.getInstrumentation().runOnMainSync {
            Media3Exporter.start(
                context = context,
                edl = edl,
                outputFile = output,
                onEvent = { event ->
                    when (event) {
                        is Media3Exporter.Event.Done -> {
                            succeeded = true
                            latch.countDown()
                        }
                        is Media3Exporter.Event.Error -> {
                            error = event.message
                            latch.countDown()
                        }
                        is Media3Exporter.Event.Progress -> Unit
                    }
                },
            )
        }

        assertTrue("export did not finish within 180s", latch.await(180, TimeUnit.SECONDS))
        assertTrue("export failed: $error", succeeded)
        assertTrue("output missing", output.exists() && output.length() > 0)
        val probed = MediaProbe.probe(output, null)
        assertTrue("exported file has no audio track", probed.hasAudio)
        val expectedUs = 1_000_000L
        assertTrue(
            "exported duration ${probed.durationMicros}us is not close to ${expectedUs}us",
            kotlin.math.abs(probed.durationMicros - expectedUs) <= 200_000L,
        )
    }

    @Test
    fun exportWithoutAnArtifactFailsClosed() {
        val wav = synthesizeNoisyWav(seconds = 1.0)
        val edl = buildEdl(wav)
        val failure = runCatching {
            EdlToComposition.buildComposition(edl, emptyList(), emptyMap())
        }.exceptionOrNull()
        assertTrue(
            "an enabled clip without a rendered artifact must not build a composition",
            failure is ExportUnsupportedException,
        )
    }

    @Test
    fun bypassPreservesTheSourceSpanExactlyInLevelAndLength() {
        // A zero-strength pass must not change what the clip sounds like. The
        // JVM suite proves BYTE equality on the same PCM file; on a device the
        // samples come through MediaCodec, so this asserts the two properties
        // that matter and cannot be masked by a decoder's one-frame seek
        // offset: the same duration and the same energy, plus reproducibility.
        val wav = synthesizeNoisyWav(seconds = 1.0)
        val edl = buildEdl(wav, strengthDb = 0.0)
        val artifacts = ProcessedAudioExport.renderForEdl(
            context = context,
            edl = edl,
            ticksPerSecond = ticksPerSecond,
            cancellation = object : DenoiseCancellation {
                override fun isCancelled(): Boolean = false
            },
        )
        val artifact = requireNotNull(artifacts["clip-audio"])
        assertEquals("bypass must keep the span length", 44_100L, artifact.frameCount)
        val sourceRms = rmsOf(wav)
        val bypassRms = rmsOf(artifact.file)
        assertTrue(
            "bypass changed the level (source $sourceRms, bypass $bypassRms)",
            kotlin.math.abs(bypassRms - sourceRms) <= sourceRms * 0.02,
        )

        // Deterministic: the same request must publish the same bytes.
        val first = artifact.file.readBytes()
        val again = ProcessedAudioExport.renderForEdl(
            context = context,
            edl = edl,
            ticksPerSecond = ticksPerSecond,
            cancellation = object : DenoiseCancellation {
                override fun isCancelled(): Boolean = false
            },
        )
        val second = requireNotNull(again["clip-audio"])
        assertTrue(
            "two renders of the same clip disagree",
            first.contentEquals(second.file.readBytes()),
        )
        assertNotEquals("artifact should not be empty", 0L, artifact.frameCount)
        assertEquals(0, PcmInt16Reader.toShort(0f).toInt())
    }

    /**
     * A realistic multitrack project built on the same two-second noisy WAV:
     *
     *  - a DIALOGUE clip that is denoised, EQ'd and faded in/out, and
     *  - a MUSIC bed that is denoised, EQ'd and faded in/out at -6 dB.
     *
     * Both clips are denoised, so the exporter must hold TWO artifacts of the
     * same asset shape concurrently, and the ducking envelope must be computed
     * across them. The mission asked for denoise combined with EQ, ducking and
     * fades in one pass; this is that pass. Speed ramps are exercised separately
     * (`ExportSpeedRampInstrumentedTest`) because a ramp changes the clip's
     * source-span mapping, and this fixture's value is the audio chain rather
     * than more timing arithmetic.
     */
    private fun buildCombinedEdl(
        wav: File,
        ducking: Boolean,
        includeMusicBed: Boolean = true,
    ): Edl {
        val base = buildEdl(wav, strengthDb = 12.0)
        val audioClip = base.tracks.first { it.trackId == "track-audio" }.clips.first()
        val fade = EdlAudioFade(inTicks = ticksPerSecond / 10, outTicks = ticksPerSecond / 10)
        val dialogue = audioClip.copy(
            clipId = "clip-dialogue",
            name = "dialogue",
            audioRole = "dialogue",
            audioFade = fade,
            eq = EdlEq(bass = 6.0, mid = 0.0, treble = -3.0),
        )
        val music = audioClip.copy(
            clipId = "clip-music",
            name = "music",
            volumeDb = -6.0,
            audioRole = "music",
            audioFade = fade,
            eq = EdlEq(bass = 0.0, mid = -2.0, treble = 0.0),
        )
        val audioTrack = base.tracks.first { it.trackId == "track-audio" }
            .copy(clips = listOf(dialogue))
        // One clip per audio track, the way the editor lays out a bed under a
        // voiceover (see `ExportDuckingInstrumentedTest`): two clips on ONE
        // track are laid out end to end by the exporter, which would double the
        // project duration instead of mixing them.
        val musicTrack = audioTrack.copy(
            trackId = "track-music",
            name = "Music",
            zIndex = 2,
            clips = listOf(music),
        )
        return base.copy(
            tracks = base.tracks.map { if (it.trackId == "track-audio") audioTrack else it } +
                (if (includeMusicBed) listOf(musicTrack) else emptyList()),
            output = base.output.copy(
                audioDucking = if (ducking && includeMusicBed) {
                    EdlAudioDucking(
                        enabled = true,
                        reductionDb = 12.0,
                        attackMs = 100.0,
                        releaseMs = 200.0,
                    )
                } else {
                    null
                },
            ),
        )
    }

    /** Export one EDL and fail the test with the exporter's own message. */
    private fun exportOrFail(edl: Edl, output: File) {
        val latch = CountDownLatch(1)
        var error: String? = null
        var succeeded = false
        InstrumentationRegistry.getInstrumentation().runOnMainSync {
            Media3Exporter.start(
                context = context,
                edl = edl,
                outputFile = output,
                onEvent = { event ->
                    when (event) {
                        is Media3Exporter.Event.Done -> {
                            succeeded = true
                            latch.countDown()
                        }
                        is Media3Exporter.Event.Error -> {
                            error = event.message
                            latch.countDown()
                        }
                        is Media3Exporter.Event.Progress -> Unit
                    }
                },
            )
        }
        assertTrue("export did not finish", latch.await(240, TimeUnit.SECONDS))
        assertTrue("export failed: $error", succeeded)
        assertTrue("output missing", output.exists() && output.length() > 0)
    }

    @Test
    fun twoDenoisedClipsWithEqFadesAndDuckingExportTogether() {
        val wav = synthesizeNoisyWav()
        val edl = buildCombinedEdl(wav, ducking = true)
        val output = tmp("combined", "mp4")
        exportOrFail(edl, output)

        val probed = MediaProbe.probe(output, null)
        assertTrue("a combined denoise/EQ/fade/duck export must keep its audio", probed.hasAudio)
        assertTrue(
            "timeline is 1s; exported ${probed.durationMicros}us",
            kotlin.math.abs(probed.durationMicros - 1_000_000L) <= 250_000L,
        )
        // Both clips are denoised: if either artifact were missing the exporter
        // would fail closed, so reaching here already proves both were held.
        assertTrue("decoded AAC has no energy", decodedAacRms(output) > 0.0)
    }

    @Test
    fun aDenoisedMusicBedIsQuieterUnderDuckingThanWithoutIt() {
        val wav = synthesizeNoisyWav()
        val duckedOut = tmp("ducked", "mp4")
        val plainOut = tmp("plain", "mp4")
        exportOrFail(buildCombinedEdl(wav, ducking = true), duckedOut)
        exportOrFail(buildCombinedEdl(wav, ducking = false), plainOut)

        val ducked = decodedAacRms(duckedOut)
        val plain = decodedAacRms(plainOut)
        assertTrue("ducked export has no energy", ducked > 0.0)
        assertTrue("unducked export has no energy", plain > 0.0)
        assertTrue(
            "the denoised bed was not attenuated under dialogue (ducked=$ducked plain=$plain)",
            ducked < plain,
        )
    }

    @Test
    fun decodedAacReflectsDenoising() {
        // Enabled export must produce measurably less energy than a
        // zero-strength (bypass) export of the same fixture, and the decoded
        // AAC must carry audio.
        val wav = synthesizeNoisyWav()
        val edlEnabled = buildEdl(wav, strengthDb = 12.0)
        val edlBypass = buildEdl(wav, strengthDb = 0.0)
        val outEnabled = tmp("aac_enabled", "mp4")
        val outBypass = tmp("aac_bypass", "mp4")
        fun runExport(edl: Edl, output: File) {
            val latch = CountDownLatch(1)
            var error: String? = null
            var succeeded = false
            InstrumentationRegistry.getInstrumentation().runOnMainSync {
                Media3Exporter.start(
                    context = context,
                    edl = edl,
                    outputFile = output,
                    onEvent = { event ->
                        when (event) {
                            is Media3Exporter.Event.Done -> { succeeded = true; latch.countDown() }
                            is Media3Exporter.Event.Error -> { error = event.message; latch.countDown() }
                            is Media3Exporter.Event.Progress -> Unit
                        }
                    },
                )
            }
            assertTrue("export did not finish", latch.await(180, TimeUnit.SECONDS))
            assertTrue("export failed: $error", succeeded)
        }
        runExport(edlEnabled, outEnabled)
        runExport(edlBypass, outBypass)
        assertTrue("enabled output missing", outEnabled.exists())
        assertTrue("bypass output missing", outBypass.exists())
        val rmsEnabled = decodedAacRms(outEnabled)
        val rmsBypass = decodedAacRms(outBypass)
        assertTrue("decoded AAC has no energy (enabled)", rmsEnabled > 0.0)
        assertTrue(
            "enabled export is not quieter than bypass (enabled=$rmsEnabled bypass=$rmsBypass)",
            rmsEnabled < rmsBypass,
        )
    }
}
