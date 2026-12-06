package app.cutlyra.editor.export.audio

import java.io.Closeable
import java.io.File
import java.io.FileOutputStream
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * Bounded random-access view over a raw 16-bit PCM file.
 *
 * The denoiser needs a window of one channel at a time, at arbitrary frame
 * offsets, twice per channel. Handing it a whole-clip `FloatArray` is what this
 * class exists to avoid: a thirty-minute stereo clip is ~690 MB in PCM16 and
 * ~1.3 GB as float, so the reader returns exactly the window asked for and
 * zero-pads outside `[0, frameCount)`, mirroring the TS `DenoisePcmSource`.
 */
internal class PcmInt16Reader(
    private val file: File,
    val sampleRate: Int,
    val channelCount: Int,
    val frameCount: Long,
) : Closeable {
    private val raf = RandomAccessFile(file, "r")
    private val frameBytes = WavPcm.frameBytes(channelCount)

    /** Windows served so far, and the largest one — bounded-memory evidence. */
    var windowReads: Long = 0L
        private set
    var maxWindowFrames: Int = 0
        private set

    /** One window of one channel, zero-padded outside the clip. */
    fun readWindow(channel: Int, startFrame: Long, frameCount: Int): FloatArray {
        windowReads++
        maxWindowFrames = maxOf(maxWindowFrames, frameCount)
        require(channel in 0 until this.channelCount) { "pcm: channel $channel out of range" }
        require(frameCount > 0) { "pcm: window frameCount must be > 0" }
        val out = FloatArray(frameCount)
        val first = startFrame.coerceAtLeast(0L)
        val last = (startFrame + frameCount).coerceAtMost(this.frameCount)
        if (last <= first) return out
        val frames = (last - first).toInt()
        val bytes = frames * frameBytes
        val buffer = ByteBuffer.allocate(bytes).order(ByteOrder.LITTLE_ENDIAN)
        raf.seek(first * frameBytes)
        raf.readFully(buffer.array(), 0, bytes)
        val offset = (first - startFrame).toInt()
        val shorts = buffer.asShortBuffer()
        for (i in 0 until frames) {
            out[offset + i] = shorts.get(i * channelCount + channel) / 32768f
        }
        return out
    }

    /**
     * Raw samples of one in-range window, with no float round-trip. The bypass
     * path uses this so "no processing" means exactly the same 16-bit samples,
     * not a quantise/dequantise approximation of them.
     */
    fun readShorts(channel: Int, startFrame: Long, frameCount: Int): ShortArray {
        require(channel in 0 until this.channelCount) { "pcm: channel $channel out of range" }
        require(startFrame >= 0 && frameCount > 0) { "pcm: invalid window $startFrame..+$frameCount" }
        require(startFrame + frameCount <= this.frameCount) {
            "pcm: window $startFrame..+$frameCount is past ${this.frameCount} frames"
        }
        val bytes = frameCount * frameBytes
        val buffer = ByteBuffer.allocate(bytes).order(ByteOrder.LITTLE_ENDIAN)
        raf.seek(startFrame * frameBytes)
        raf.readFully(buffer.array(), 0, bytes)
        val shorts = buffer.asShortBuffer()
        return ShortArray(frameCount) { i -> shorts.get(i * channelCount + channel) }
    }

    override fun close() {
        runCatching { raf.close() }
    }

    companion object {
        /** Same scaling the rest of the pipeline uses at the int16 boundary. */
        fun toShort(value: Float): Short {
            val clamped = value.coerceIn(-1f, 1f)
            return (clamped * 32767f).toInt().coerceIn(-32768, 32767).toShort()
        }
    }
}

/**
 * Appends per-channel 16-bit PCM hops in ascending frame order, then interleaves
 * them into a WAV.
 *
 * The denoiser is channel-major (its profile and overlap-add accumulator are per
 * channel) while a WAV payload is interleaved. Buffering a channel in RAM to
 * reconcile the two is the whole-clip allocation this path forbids, so each
 * channel is spilled to its own file and the interleaved payload is assembled
 * one bounded block at a time.
 */
internal class PcmChannelSpills(
    directory: File,
    private val channelCount: Int,
) : Closeable {
    private val streams = ArrayList<FileOutputStream>(channelCount)
    private val files = ArrayList<File>(channelCount)
    private val written = LongArray(channelCount)

    init {
        require(channelCount in 1..32) { "pcm: channelCount $channelCount is out of range" }
        for (channel in 0 until channelCount) {
            val file = File(directory, "spill-${System.nanoTime()}-$channel.pcm")
            files.add(file)
            streams.add(FileOutputStream(file))
        }
    }

    fun appendedFrames(channel: Int): Long = written[channel]

    	/**
	 * Append `[from, to)` of one hop of one channel. Ranges must arrive in
	 * ascending order; a gap or an overlap is what the frame-count check at
	 * publication catches.
	 */
	fun append(channel: Int, samples: FloatArray, from: Int, to: Int) {
		require(channel in 0 until channelCount) { "pcm: channel $channel out of range" }
		require(from in 0..samples.size && to in from..samples.size) {
			"pcm: range $from..$to is outside ${samples.size} samples"
		}
		val count = to - from
		if (count <= 0) return
		val bytes = ByteBuffer.allocate(count * WavPcm.BYTES_PER_SAMPLE)
			.order(ByteOrder.LITTLE_ENDIAN)
		for (i in from until to) bytes.putShort(PcmInt16Reader.toShort(samples[i]))
		streams[channel].write(bytes.array())
		written[channel] += count
	}

    /** Flush every spill so the interleave pass can read them back. */
    fun seal() {
        for (stream in streams) runCatching { stream.flush() }
    }

    /**
     * Write a complete WAV of [frameCount] frames by interleaving the spills in
     * bounded blocks. Refuses a channel that produced the wrong frame count
     * rather than padding it silently.
     */
    fun writeInterleavedWav(output: File, sampleRate: Int, frameCount: Long) {
        require(frameCount > 0) { "pcm: cannot publish an empty clip" }
        val readers = ArrayList<RandomAccessFile>(channelCount)
        try {
            for (channel in 0 until channelCount) {
                check(written[channel] == frameCount) {
                    "pcm: channel $channel produced ${written[channel]} frames, expected $frameCount"
                }
                readers.add(RandomAccessFile(files[channel], "r"))
            }
            val blockFrames = 8192
            val frameBytes = WavPcm.frameBytes(channelCount)
            FileOutputStream(output).use { out ->
                WavPcm.writeHeader(
                    out = out,
                    sampleRate = sampleRate,
                    channelCount = channelCount,
                    frameCount = frameCount,
                )
                var start = 0L
                while (start < frameCount) {
                    val frames = minOf(blockFrames.toLong(), frameCount - start).toInt()
                    val channels = Array(channelCount) { channel ->
                        val buffer = ByteBuffer.allocate(frames * WavPcm.BYTES_PER_SAMPLE)
                            .order(ByteOrder.LITTLE_ENDIAN)
                        readers[channel].seek(start * WavPcm.BYTES_PER_SAMPLE)
                        readers[channel].readFully(
                            buffer.array(),
                            0,
                            frames * WavPcm.BYTES_PER_SAMPLE,
                        )
                        buffer.asShortBuffer()
                    }
                    val interleaved = ByteBuffer.allocate(frames * frameBytes)
                        .order(ByteOrder.LITTLE_ENDIAN)
                    for (frame in 0 until frames) {
                        for (channel in 0 until channelCount) {
                            interleaved.putShort(channels[channel].get(frame))
                        }
                    }
                    out.write(interleaved.array())
                    start += frames
                }
            }
        } finally {
            for (reader in readers) runCatching { reader.close() }
            delete()
        }
    }

    override fun close() {
        for (stream in streams) runCatching { stream.close() }
        delete()
    }

    fun delete() {
        for (file in files) runCatching { file.delete() }
    }
}
