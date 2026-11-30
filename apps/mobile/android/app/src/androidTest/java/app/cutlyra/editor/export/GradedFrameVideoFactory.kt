package app.cutlyra.editor.export

import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaFormat
import android.media.MediaMuxer
import java.io.File

/**
 * Deterministic "numbered frames" source for speed-ramp export tests.
 *
 * Every frame is a flat colour whose RED channel rises linearly with the frame
 * index (`red = 20 + 2 * index`, capped at 240), so a decoded frame's average
 * red channel is a monotone proxy for WHICH source frame it is. Sampling the
 * exported MP4 at several output times therefore measures the speed actually
 * applied: the slope of red over output time is the source-frames-per-second
 * rate, and a ramp shows up as a slope that changes across the clip.
 *
 * Why a gradient instead of literal drawn digits: H.264 4:2:0 perturbs a single
 * chroma sample across a 2×2 block and the decoder adds its own rounding, so
 * digit recognition would need a tolerance wider than the per-frame step. A
 * flat field averaged over tens of thousands of pixels absorbs that noise, and
 * monotonicity (never "the wrong frame") is what the export contract needs to
 * prove. A source with distinguishable per-frame colour blocks is the
 * instrumented equivalent of a counted frame sequence.
 */
object GradedFrameVideoFactory {
    fun create(
        output: File,
        frames: Int = 90,
        fps: Int = 30,
        width: Int = 320,
        height: Int = 240,
    ): File {
        require(frames in 2..110) { "frames must stay inside the 8-bit gradient" }
        require(width % 2 == 0 && height % 2 == 0)

        val mime = MediaFormat.MIMETYPE_VIDEO_AVC
        val format = MediaFormat.createVideoFormat(mime, width, height).apply {
            setInteger(
                MediaFormat.KEY_COLOR_FORMAT,
                MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420Flexible,
            )
            setInteger(MediaFormat.KEY_BIT_RATE, 6_000_000)
            setInteger(MediaFormat.KEY_FRAME_RATE, fps)
            // Every frame is a sync frame, so MediaMetadataRetriever's
            // OPTION_CLOSEST_SYNC returns the exact frame at a requested time
            // instead of the nearest second-boundary keyframe.
            setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 0)
        }
        val codec = MediaCodec.createEncoderByType(mime)
        val muxer = MediaMuxer(output.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
        var started = false
        var track = -1
        val info = MediaCodec.BufferInfo()

        fun drain(waitUs: Long): Boolean {
            while (true) {
                val index = codec.dequeueOutputBuffer(info, waitUs)
                when {
                    index == MediaCodec.INFO_TRY_AGAIN_LATER -> return false
                    index == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> {
                        track = muxer.addTrack(codec.outputFormat)
                        muxer.start()
                        started = true
                    }
                    index >= 0 -> {
                        if (info.size > 0) {
                            val buffer = codec.getOutputBuffer(index)!!
                            buffer.position(info.offset)
                            buffer.limit(info.offset + info.size)
                            muxer.writeSampleData(track, buffer, info)
                        }
                        codec.releaseOutputBuffer(index, false)
                        if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) return true
                    }
                }
            }
        }

        fun redFor(frame: Int): Int = (20 + 2 * frame).coerceAtMost(240)
        fun luma(red: Int, green: Int, blue: Int): Int =
            (0.2126 * red + 0.7152 * green + 0.0722 * blue).toInt()

        fun fill(codec: MediaCodec, inputIndex: Int, frame: Int) {
            val red = redFor(frame)
            val y = luma(red, 40, 40)
            val cb = (128 + (40 - y) / 1.8556).toInt().coerceIn(0, 255)
            val cr = (128 + (red - y) / 1.5748).toInt().coerceIn(0, 255)
            val image = codec.getInputImage(inputIndex)
            if (image != null) {
                val yPlane = image.planes[0]
                val uPlane = image.planes[1]
                val vPlane = image.planes[2]
                for (row in 0 until height) {
                    for (col in 0 until width) {
                        yPlane.buffer.put(
                            row * yPlane.rowStride + col * yPlane.pixelStride,
                            y.toByte(),
                        )
                    }
                }
                for (row in 0 until height / 2) {
                    for (col in 0 until width / 2) {
                        uPlane.buffer.put(
                            row * uPlane.rowStride + col * uPlane.pixelStride,
                            cb.toByte(),
                        )
                        vPlane.buffer.put(
                            row * vPlane.rowStride + col * vPlane.pixelStride,
                            cr.toByte(),
                        )
                    }
                }
                return
            }
            val buffer = codec.getInputBuffer(inputIndex)!!
            buffer.clear()
            val ySize = width * height
            val bytes = ByteArray(ySize + ySize / 2)
            java.util.Arrays.fill(bytes, 0, ySize, y.toByte())
            java.util.Arrays.fill(bytes, ySize, ySize + ySize / 4, cb.toByte())
            java.util.Arrays.fill(bytes, ySize + ySize / 4, ySize + ySize / 2, cr.toByte())
            buffer.put(bytes)
        }

        try {
            codec.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
            codec.start()
            var frame = 0
            while (frame < frames) {
                val inputIndex = codec.dequeueInputBuffer(10_000L)
                if (inputIndex >= 0) {
                    fill(codec, inputIndex, frame)
                    codec.queueInputBuffer(
                        inputIndex,
                        0,
                        width * height * 3 / 2,
                        frame * 1_000_000L / fps,
                        0,
                    )
                    frame++
                }
                drain(0L)
            }
            val eos = codec.dequeueInputBuffer(10_000L)
            check(eos >= 0)
            codec.queueInputBuffer(
                eos,
                0,
                0,
                frames * 1_000_000L / fps,
                MediaCodec.BUFFER_FLAG_END_OF_STREAM,
            )
            while (!drain(10_000L)) { /* drain to EOS */ }
        } finally {
            runCatching { codec.stop() }
            codec.release()
            if (started) runCatching { muxer.stop() }
            muxer.release()
        }
        check(output.length() > 0)
        return output
    }
}
