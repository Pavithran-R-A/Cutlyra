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
import app.cutlyra.editor.edl.EdlClip
import app.cutlyra.editor.edl.EdlEq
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

    private fun synthesizeWav(toneHz: Double, toneSeconds: Double = 2.0, sampleRate: Int = 44100): File {
        val file = File(context.cacheDir, "eq_tone_${System.nanoTime()}.wav")
        tempFiles += file
        val samples = (sampleRate * toneSeconds).toInt()
        val dataBytes = samples * 2
        val out = java.io.DataOutputStream(file.outputStream().buffered())
        fun le16(value: Int) { out.write(value and 0xFF); out.write((value shr 8) and 0xFF) }
        fun le32(value: Int) {
            out.write(value and 0xFF); out.write((value shr 8) and 0xFF)
            out.write((value shr 16) and 0xFF); out.write((value shr 24) and 0xFF)
        }
        out.writeBytes("RIFF"); le32(36 + dataBytes)
        out.writeBytes("WAVEfmt "); le32(16); le16(1); le16(1); le32(sampleRate)
        le32(sampleRate * 2); le16(2); le16(16)
        out.writeBytes("data"); le32(dataBytes)
        val amplitude = 28_000.0
        for (index in 0 until samples) {
            val t = index.toDouble() / sampleRate
            le16((amplitude * sin(2 * PI * toneHz * t)).toInt())
        }
        out.flush(); out.close()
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
            if (mime.startsWith("video/")) { track = index; break }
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
            muxer.stop(); muxer.release(); extractor.release()
        }
        assertTrue("video-only fixture not written", destination.exists() && destination.length() > 0)
        return destination
    }

    private fun buildEdl(wav: File, eq: EdlEq?): Edl {
        val video = createVideoOnlyFixture()
        tempFiles += video
        val videoAsset = EdlAsset(
            assetId = "asset-video", kind = EdlAssetKind.VIDEO, name = video.name,
            sourceUri = video.toURI().toString(), codec = null, width = 320, height = 240,
            durationTicks = 2 * ticksPerSecond, rotationDegrees = 0, hasAudio = false,
        )
        val videoClip = EdlClip(
            clipId = "clip-video", kind = "video", assetId = videoAsset.assetId, name = "v",
            startTicks = 0, durationTicks = ticksPerSecond, sourceStartTicks = 0,
            sourceEndTicks = ticksPerSecond, speed = EdlRational(1, 1), maintainPitch = false,
            volumeDb = 0.0, muted = false, hidden = false, transform = identityTransform(),
            opacity = 1.0, effects = emptyList(), hasMasks = false, animations = emptyList(),
            params = emptyMap(),
        )
        val audioAsset = EdlAsset(
            assetId = "asset-audio", kind = EdlAssetKind.AUDIO, name = wav.name,
            sourceUri = wav.toURI().toString(), codec = null, width = 0, height = 0,
            durationTicks = 2 * ticksPerSecond, rotationDegrees = 0, hasAudio = true,
        )
        val audioClip = EdlClip(
            clipId = "clip-audio", kind = "audio", assetId = audioAsset.assetId, name = wav.name,
            startTicks = 0, durationTicks = ticksPerSecond, sourceStartTicks = 0,
            sourceEndTicks = ticksPerSecond, speed = EdlRational(1, 1), maintainPitch = false,
            volumeDb = 0.0, muted = false, hidden = false, transform = identityTransform(),
            opacity = 1.0, audioFade = null, eq = eq, audioRole = null, speedRamp = null,
            effects = emptyList(), hasMasks = false, animations = emptyList(), params = emptyMap(),
        )
        return Edl(
            meta = EdlMeta(
                edlVersion = 1, generator = "cutlyra-eq-test", ticksPerSecond = ticksPerSecond,
                frameRate = EdlRational(30, 1), canvasWidth = 320, canvasHeight = 240,
                projectId = "proj-eq", projectName = "Eq Fixture", sceneId = "scene-1",
                sceneName = "Scene 1", durationTicks = ticksPerSecond,
            ),
            assets = listOf(videoAsset, audioAsset),
            tracks = listOf(
                EdlTrack(trackId = "track-main", kind = EdlTrackKind.MAIN, trackType = EdlTrackType.VIDEO, name = "Main", zIndex = 0, muted = false, hidden = false, clips = listOf(videoClip)),
                EdlTrack(trackId = "track-audio", kind = EdlTrackKind.AUDIO, trackType = EdlTrackType.AUDIO, name = "Audio", zIndex = 1, muted = false, hidden = false, clips = listOf(audioClip)),
            ),
            transitions = emptyList(), overlays = emptyList(),
            output = EdlOutput(container = "mp4", videoCodec = "avc1", audioCodec = "mp4a", bitrate = 4_000_000, fps = EdlRational(30, 1), resolutionWidth = 320, resolutionHeight = 240, includeAudio = true),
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

    private data class DecodedAudio(val sampleRate: Int, val channelZero: DoubleArray)

    private fun decodeAudio(file: File): DecodedAudio {
        val extractor = MediaExtractor()
        extractor.setDataSource(file.absolutePath)
        var audioTrack = -1
        var format: MediaFormat? = null
        for (index in 0 until extractor.trackCount) {
            val trackFormat = extractor.getTrackFormat(index)
            val mime = trackFormat.getString(MediaFormat.KEY_MIME)
            if (mime?.startsWith("audio/") == true) { audioTrack = index; format = trackFormat; break }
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
        var sawEos = false
        val deadline = System.currentTimeMillis() + 30_000
        while (System.currentTimeMillis() <= deadline) {
            if (!sawEos) {
                val inIndex = codec.dequeueInputBuffer(1_000)
                if (inIndex >= 0) {
                    val size = extractor.readSampleData(codec.getInputBuffer(inIndex)!!, 0)
                    if (size < 0) { codec.queueInputBuffer(inIndex, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM); sawEos = true }
                    else { codec.queueInputBuffer(inIndex, 0, size, extractor.sampleTime, extractor.sampleFlags); extractor.advance() }
                }
            }
            val outIndex = codec.dequeueOutputBuffer(bufferInfo, 1_000)
            when (outIndex) {
                MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> {
                    val outputFormat = codec.outputFormat
                    if (outputFormat.containsKey(MediaFormat.KEY_SAMPLE_RATE)) sampleRate = outputFormat.getInteger(MediaFormat.KEY_SAMPLE_RATE)
                    if (outputFormat.containsKey(MediaFormat.KEY_CHANNEL_COUNT)) channelCount = outputFormat.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
                }
                MediaCodec.INFO_TRY_AGAIN_LATER -> if (sawEos) break
                else -> {
                    if ((bufferInfo.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) sawEos = true
                    outputBuffer.clear(); outputBuffer.put(codec.getOutputBuffer(outIndex)!!); outputBuffer.flip()
                    while (outputBuffer.remaining() >= 2) collected.add(outputBuffer.short)
                    codec.releaseOutputBuffer(outIndex, false)
                }
            }
        }
        codec.stop(); codec.release(); extractor.release()
        val channels = channelCount.coerceAtLeast(1)
        val channelZero = ArrayList<Double>(collected.size / channels + 1)
        var index = 0
        while (index + channels <= collected.size) { channelZero.add(collected[index].toDouble()); index += channels }
        return DecodedAudio(sampleRate = sampleRate, channelZero = channelZero.toDoubleArray())
    }

    private fun rms(decoded: DecodedAudio): Double {
        var sumsq = 0.0
        for (s in decoded.channelZero) sumsq += s * s
        return sqrt(sumsq / decoded.channelZero.size)
    }

    private fun maxAbs(decoded: DecodedAudio): Double {
        var m = 0.0
        for (s in decoded.channelZero) m = maxOf(m, abs(s))
        return m
    }

    @Test
    fun flat_and_bypass_are_equivalent() {
        val wav = synthesizeWav(440.0)
        val flat = decodeAudio(export(buildEdl(wav, null), "flat"))
        val bypass = decodeAudio(export(buildEdl(wav, EdlEq(bypass = true)), "bypass"))
        val ratio = rms(flat) / rms(bypass).coerceAtLeast(1e-9)
        assertTrue("flat vs bypass ratio $ratio", ratio in 0.9..1.1)
    }

    @Test
    fun bass_boost_increases_low_frequency_energy() {
        val wav = synthesizeWav(100.0)
        val flat = decodeAudio(export(buildEdl(wav, null), "flat"))
        val boosted = decodeAudio(export(buildEdl(wav, EdlEq(bass = 12.0)), "boost"))
        assertTrue("boosted RMS ${rms(boosted)} should exceed flat ${rms(flat)}", rms(boosted) > rms(flat) * 1.2)
    }

    @Test
    fun bass_cut_decreases_low_frequency_energy() {
        val wav = synthesizeWav(100.0)
        val flat = decodeAudio(export(buildEdl(wav, null), "flat"))
        val cut = decodeAudio(export(buildEdl(wav, EdlEq(bass = -12.0)), "cut"))
        assertTrue("cut RMS ${rms(cut)} should be below flat ${rms(flat)}", rms(cut) < rms(flat) * 0.8)
    }

    @Test
    fun max_boost_does_not_clip_beyond_full_scale() {
        val wav = synthesizeWav(100.0)
        val boosted = decodeAudio(export(buildEdl(wav, EdlEq(bass = 12.0, mid = 12.0, treble = 12.0)), "max"))
        assertTrue("peak ${maxAbs(boosted)} must stay within 16-bit range", maxAbs(boosted) <= 32767.0)
    }

    @Test
    fun treble_boost_increases_high_frequency_energy() {
        val wav = synthesizeWav(6000.0)
        val flat = decodeAudio(export(buildEdl(wav, null), "flat"))
        val boosted = decodeAudio(export(buildEdl(wav, EdlEq(treble = 12.0)), "treble"))
        assertTrue("treble boosted RMS ${rms(boosted)} should exceed flat ${rms(flat)}", rms(boosted) > rms(flat) * 1.1)
    }
}
