package app.cutlyra.editor.media.reverse

import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMuxer
import java.io.File
import java.io.FileOutputStream
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.max
import kotlin.math.roundToLong

/**
 * Reversed AUDIO for Reverse Video — the second half of the feature.
 *
 * Reverse Video generates one ordinary forward-playing MP4 whose frames are
 * the clip's source frames in reverse. Turning that into reversed AUDIO as well
 * needs the samples themselves reversed, which only a real PCM pass can do; no
 * player decodes backwards.
 *
 * Bounded processing, in three passes:
 *
 *  1. DECODE the source audio for `[startMs, endMs)` into a temporary raw PCM
 *     file (16-bit, source rate/channels). Sample-accurate trimming: the
 *     decoder is seeked to the previous sync, then the leading frames before
 *     `startMs` and the trailing frames past `endMs` are dropped by FRAME
 *     COUNT, so a trim boundary is honoured to the sample.
 *  2. ENCODE that PCM BACKWARDS into a temporary AAC/MP4. The PCM is read with
 *     [RandomAccessFile] in frame-aligned blocks from the end, so memory is
 *     one block — never the whole clip.
 *  3. MUX the generated video file and the reversed audio file into one final
 *     MP4, writing whichever track's next sample is earlier so timestamps stay
 *     chronological for the muxer.
 *
 * Correct ordering: reversal happens on FRAMES (all channels of one sample
 * stay together), never on raw bytes, so stereo does not swap channels.
 * Frames are also kept in their original channel order within the frame.
 *
 * Cancellation is checked between blocks/frames, and every temporary file is
 * deleted on every exit path.
 */
internal object ReversedAudio {
    private const val TIMEOUT_US = 10_000L
    private const val ENCODE_BLOCK_FRAMES = 1024
    private const val BYTES_PER_SAMPLE = 2

    class ReversedAudioException(
        val code: String,
        message: String,
        cause: Throwable? = null,
    ) : RuntimeException(message, cause)

    data class PcmInfo(
        val pcmFile: File,
        val sampleRate: Int,
        val channelCount: Int,
        val frameCount: Long,
    )

    /**
     * The order frame blocks are read in for reversal. Pure, so the ordering
     * rule (last block first, and a partial FIRST block last) is unit-tested
     * without an encoder.
     */
    fun reversedBlockStarts(totalFrames: Long, blockFrames: Int): List<Long> {
        require(totalFrames >= 0) { "totalFrames must be >= 0" }
        require(blockFrames > 0) { "blockFrames must be > 0" }
        if (totalFrames == 0L) return emptyList()
        val starts = mutableListOf<Long>()
        var end = totalFrames
        while (end > 0) {
            val start = max(0L, end - blockFrames)
            starts.add(start)
            end = start
        }
        return starts
    }

    /** True when the source has an audio track Reverse can include. */
    fun hasAudioTrack(sourceFile: File): Boolean {
        if (!sourceFile.isFile) return false
        val extractor = MediaExtractor()
        return try {
            extractor.setDataSource(sourceFile.absolutePath)
            (0 until extractor.trackCount).any { index ->
                extractor.getTrackFormat(index)
                    .getString(MediaFormat.KEY_MIME)
                    ?.startsWith("audio/") == true
            }
        } catch (_: Exception) {
            false
        } finally {
            runCatching { extractor.release() }
        }
    }

    /**
     * Decodes `[startMs, endMs)` to a temporary PCM file and returns it, or
     * null when the source has no audio track. The caller owns (and deletes)
     * the file.
     */
    fun decodeReversedSource(
        sourceFile: File,
        startMs: Long,
        endMs: Long,
        tempDir: File,
        isCancelled: () -> Boolean = { false },
    ): PcmInfo? {
        if (endMs <= startMs) {
            throw ReversedAudioException("INVALID_RANGE", "Source range $startMs..$endMs ms is empty")
        }
        val extractor = MediaExtractor()
        var decoder: MediaCodec? = null
        val pcmFile = File(tempDir, "reverse-pcm-${System.nanoTime()}.pcm")
        try {
            extractor.setDataSource(sourceFile.absolutePath)
            var trackIndex = -1
            var format: MediaFormat? = null
            for (index in 0 until extractor.trackCount) {
                val candidate = extractor.getTrackFormat(index)
                if (candidate.getString(MediaFormat.KEY_MIME)?.startsWith("audio/") == true) {
                    trackIndex = index
                    format = candidate
                    break
                }
            }
            if (trackIndex < 0 || format == null) return null
            extractor.selectTrack(trackIndex)
            val startUs = startMs * 1000L
            val endUs = endMs * 1000L
            // Seek to the sync point at or before the range; the leading
            // frames are dropped by frame count below.
            extractor.seekTo(startUs, MediaExtractor.SEEK_TO_PREVIOUS_SYNC)

            val codec = MediaCodec.createDecoderByType(format.getString(MediaFormat.KEY_MIME)!!)
            decoder = codec
            codec.configure(format, null, null, 0)
            codec.start()

            val info = MediaCodec.BufferInfo()
            var sawInputEos = false
            var sampleRate = 44_100
            var channels = 1
            var targetFrames = 0L
            var writtenFrames = 0L
            var skipFrames = -1L
            var firstPtsUs = -1L

            FileOutputStream(pcmFile).use { out ->
                while (true) {
                    if (isCancelled()) {
                        throw ReversedAudioException("CANCELLED", "Reverse generation was cancelled")
                    }
                    if (!sawInputEos) {
                        val inIndex = codec.dequeueInputBuffer(TIMEOUT_US)
                        if (inIndex >= 0) {
                            val input = codec.getInputBuffer(inIndex)
                                ?: error("decoder returned a null input buffer")
                            val size = extractor.readSampleData(input, 0)
                            val timeUs = extractor.sampleTime
                            if (size < 0 || timeUs >= endUs) {
                                codec.queueInputBuffer(
                                    inIndex,
                                    0,
                                    0,
                                    0,
                                    MediaCodec.BUFFER_FLAG_END_OF_STREAM,
                                )
                                sawInputEos = true
                            } else {
                                codec.queueInputBuffer(inIndex, 0, size, timeUs, 0)
                                extractor.advance()
                            }
                        }
                    }
                    val outIndex = codec.dequeueOutputBuffer(info, TIMEOUT_US)
                    when {
                        outIndex == MediaCodec.INFO_TRY_AGAIN_LATER -> if (sawInputEos) break
                        outIndex == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> {
                            val outputFormat = codec.outputFormat
                            sampleRate = outputFormat.getInteger(MediaFormat.KEY_SAMPLE_RATE)
                            channels = outputFormat.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
                            targetFrames =
                                ((endMs - startMs) * sampleRate / 1000.0).roundToLong()
                        }
                        outIndex >= 0 -> {
                            val buffer = codec.getOutputBuffer(outIndex)
                            if (buffer != null && info.size > 0) {
                                buffer.position(info.offset)
                                buffer.limit(info.offset + info.size)
                                if (firstPtsUs < 0) {
                                    firstPtsUs = info.presentationTimeUs
                                    skipFrames = max(
                                        0L,
                                        ((startUs - firstPtsUs) * sampleRate / 1_000_000.0)
                                            .roundToLong(),
                                    )
                                }
                                val frameBytes = BYTES_PER_SAMPLE * channels
                                var framesInBuffer = info.size / frameBytes
                                var offset = 0
                                if (skipFrames > 0) {
                                    val drop = minOf(skipFrames, framesInBuffer.toLong()).toInt()
                                    offset = drop * frameBytes
                                    framesInBuffer -= drop
                                    skipFrames -= drop
                                }
                                if (framesInBuffer > 0 && writtenFrames < targetFrames) {
                                    val keep = minOf(
                                        framesInBuffer.toLong(),
                                        targetFrames - writtenFrames,
                                    ).toInt()
                                    val bytes = ByteArray(keep * frameBytes)
                                    buffer.position(info.offset + offset)
                                    buffer.get(bytes)
                                    out.write(bytes)
                                    writtenFrames += keep
                                }
                            }
                            codec.releaseOutputBuffer(outIndex, false)
                            if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) break
                        }
                    }
                    if (writtenFrames >= targetFrames && targetFrames > 0) break
                }
            }
            if (writtenFrames <= 0) {
                pcmFile.delete()
                return null
            }
            return PcmInfo(
                pcmFile = pcmFile,
                sampleRate = sampleRate,
                channelCount = channels,
                frameCount = writtenFrames,
            )
        } catch (e: ReversedAudioException) {
            pcmFile.delete()
            throw e
        } catch (e: Exception) {
            pcmFile.delete()
            throw ReversedAudioException(
                "AUDIO_DECODE_FAILED",
                "reversed-audio decode failed: ${e.message}",
                e,
            )
        } finally {
            runCatching { decoder?.stop() }
            runCatching { decoder?.release() }
            runCatching { extractor.release() }
        }
    }

    /**
     * Encodes [pcm] BACKWARDS into an AAC/MP4 at [destination]. Frame blocks are
     * read from the end of the PCM file, so memory is bounded by
     * [ENCODE_BLOCK_FRAMES] regardless of the clip length.
     */
    fun encodeReversedAudio(
        pcm: PcmInfo,
        destination: File,
        isCancelled: () -> Boolean = { false },
    ): File {
        val frameBytes = BYTES_PER_SAMPLE * pcm.channelCount
        var encoder: MediaCodec? = null
        var muxer: MediaMuxer? = null
        var muxerStarted = false
        try {
            val format = MediaFormat.createAudioFormat(
                MediaFormat.MIMETYPE_AUDIO_AAC,
                pcm.sampleRate,
                pcm.channelCount,
            )
            format.setInteger(
                MediaFormat.KEY_AAC_PROFILE,
                MediaCodecInfo.CodecProfileLevel.AACObjectLC,
            )
            format.setInteger(MediaFormat.KEY_BIT_RATE, 128_000)
            format.setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, ENCODE_BLOCK_FRAMES * frameBytes)

            val codec = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_AUDIO_AAC)
            encoder = codec
            codec.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
            codec.start()
            val outMuxer = MediaMuxer(destination.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
            muxer = outMuxer
            val info = MediaCodec.BufferInfo()
            var trackIndex = -1
            var framesQueued = 0L

            fun drain(waitUs: Long): Boolean {
                while (true) {
                    val outIndex = codec.dequeueOutputBuffer(info, waitUs)
                    when {
                        outIndex == MediaCodec.INFO_TRY_AGAIN_LATER -> return false
                        outIndex == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> {
                            trackIndex = outMuxer.addTrack(codec.outputFormat)
                            outMuxer.start()
                            muxerStarted = true
                        }
                        outIndex >= 0 -> {
                            if (info.size > 0) {
                                check(trackIndex >= 0) { "encoder emitted samples before its format" }
                                val encoded = codec.getOutputBuffer(outIndex)
                                    ?: error("encoder returned a null output buffer")
                                encoded.position(info.offset)
                                encoded.limit(info.offset + info.size)
                                outMuxer.writeSampleData(trackIndex, encoded, info)
                            }
                            codec.releaseOutputBuffer(outIndex, false)
                            if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) return true
                        }
                    }
                }
            }

            RandomAccessFile(pcm.pcmFile, "r").use { pcmFile ->
                for (blockStart in reversedBlockStarts(pcm.frameCount, ENCODE_BLOCK_FRAMES)) {
                    if (isCancelled()) {
                        throw ReversedAudioException("CANCELLED", "Reverse generation was cancelled")
                    }
                    val frames = minOf(
                        ENCODE_BLOCK_FRAMES.toLong(),
                        pcm.frameCount - blockStart,
                    ).toInt()
                    val bytes = ByteArray(frames * frameBytes)
                    pcmFile.seek(blockStart * frameBytes)
                    pcmFile.readFully(bytes)

                    var queued = false
                    while (!queued) {
                        if (isCancelled()) {
                            throw ReversedAudioException("CANCELLED", "Reverse generation was cancelled")
                        }
                        val inIndex = codec.dequeueInputBuffer(TIMEOUT_US)
                        if (inIndex >= 0) {
                            val input = codec.getInputBuffer(inIndex)
                                ?: error("encoder returned a null input buffer")
                            input.clear()
                            input.put(bytes)
                            val presentationUs = framesQueued * 1_000_000L / pcm.sampleRate
                            codec.queueInputBuffer(inIndex, 0, bytes.size, presentationUs, 0)
                            framesQueued += frames
                            queued = true
                        }
                        drain(0L)
                    }
                    drain(0L)
                }
            }

            val eosIndex = codec.dequeueInputBuffer(10_000L)
            check(eosIndex >= 0) { "encoder never accepted the end-of-stream marker" }
            codec.queueInputBuffer(
                eosIndex,
                0,
                0,
                framesQueued * 1_000_000L / pcm.sampleRate,
                MediaCodec.BUFFER_FLAG_END_OF_STREAM,
            )
            while (!drain(TIMEOUT_US)) {
                if (isCancelled()) {
                    throw ReversedAudioException("CANCELLED", "Reverse generation was cancelled")
                }
            }
            return destination
        } catch (e: ReversedAudioException) {
            destination.delete()
            throw e
        } catch (e: Exception) {
            destination.delete()
            throw ReversedAudioException(
                "AUDIO_ENCODE_FAILED",
                "reversed-audio encode failed: ${e.message}",
                e,
            )
        } finally {
            runCatching { encoder?.stop() }
            runCatching { encoder?.release() }
            if (muxerStarted) {
                runCatching { muxer?.stop() }
            }
            runCatching { muxer?.release() }
        }
    }

    /**
     * Copies [videoFile]'s video track and [audioFile]'s audio track into
     * [destination], writing the globally earlier sample first so the muxer
     * sees chronological input.
     */
    fun muxVideoAndAudio(videoFile: File, audioFile: File, destination: File) {
        val videoExtractor = MediaExtractor()
        val audioExtractor = MediaExtractor()
        var muxer: MediaMuxer? = null
        var muxerStarted = false
        try {
            videoExtractor.setDataSource(videoFile.absolutePath)
            audioExtractor.setDataSource(audioFile.absolutePath)
            val videoTrack = (0 until videoExtractor.trackCount).firstOrNull { index ->
                videoExtractor.getTrackFormat(index)
                    .getString(MediaFormat.KEY_MIME)
                    ?.startsWith("video/") == true
            } ?: throw ReversedAudioException("AUDIO_MUX_FAILED", "The generated video has no video track")
            val audioTrack = (0 until audioExtractor.trackCount).firstOrNull { index ->
                audioExtractor.getTrackFormat(index)
                    .getString(MediaFormat.KEY_MIME)
                    ?.startsWith("audio/") == true
            } ?: throw ReversedAudioException("AUDIO_MUX_FAILED", "The reversed audio has no audio track")

            val outMuxer = MediaMuxer(destination.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
            muxer = outMuxer
            val videoOut = outMuxer.addTrack(videoExtractor.getTrackFormat(videoTrack))
            val audioOut = outMuxer.addTrack(audioExtractor.getTrackFormat(audioTrack))
            outMuxer.start()
            muxerStarted = true

            videoExtractor.selectTrack(videoTrack)
            audioExtractor.selectTrack(audioTrack)
            // Two independent read cursors: each track's next sample is read
            // into a dedicated buffer so ordering never loses a sample.
            val videoBuffer = ByteBuffer.allocateDirect(2 * 1024 * 1024)
            val audioBuffer = ByteBuffer.allocateDirect(2 * 1024 * 1024)
            var videoReady = false
            var audioReady = false
            var videoInfo = MediaCodec.BufferInfo()
            var audioInfo = MediaCodec.BufferInfo()

            fun advanceVideo(): Boolean {
                videoBuffer.clear()
                val size = videoExtractor.readSampleData(videoBuffer, 0)
                if (size < 0) return false
                videoInfo.set(0, size, videoExtractor.sampleTime, videoExtractor.sampleFlags)
                videoExtractor.advance()
                return true
            }

            fun advanceAudio(): Boolean {
                audioBuffer.clear()
                val size = audioExtractor.readSampleData(audioBuffer, 0)
                if (size < 0) return false
                audioInfo.set(0, size, audioExtractor.sampleTime, audioExtractor.sampleFlags)
                audioExtractor.advance()
                return true
            }

            videoReady = advanceVideo()
            audioReady = advanceAudio()
            while (videoReady || audioReady) {
                val takeVideo = videoReady && (!audioReady || videoInfo.presentationTimeUs <= audioInfo.presentationTimeUs)
                if (takeVideo) {
                    outMuxer.writeSampleData(videoOut, videoBuffer, videoInfo)
                    videoReady = advanceVideo()
                } else {
                    outMuxer.writeSampleData(audioOut, audioBuffer, audioInfo)
                    audioReady = advanceAudio()
                }
            }
        } catch (e: ReversedAudioException) {
            destination.delete()
            throw e
        } catch (e: Exception) {
            destination.delete()
            throw ReversedAudioException(
                "AUDIO_MUX_FAILED",
                "reversed-audio mux failed: ${e.message}",
                e,
            )
        } finally {
            if (muxerStarted) {
                runCatching { muxer?.stop() }
            }
            runCatching { muxer?.release() }
            runCatching { videoExtractor.release() }
            runCatching { audioExtractor.release() }
        }
    }
}
