package app.cutlyra.editor.export.audio

import java.io.File
import java.io.OutputStream
import java.io.RandomAccessFile

/**
 * Canonical 44-byte RIFF/WAVE header for 16-bit PCM, plus the couple of checks
 * the export path needs on an already-rendered artifact.
 *
 * WAV is what the processed-audio artifact is published as: Media3's
 * `WavExtractor` decodes it without a codec session, it is seekable, and it
 * carries its own duration, so a half-written file is detectable — the header
 * is written last only once the payload is complete, and every read validates
 * the declared length against the file's actual size.
 */
internal object WavPcm {
    const val HEADER_BYTES = 44
    const val BYTES_PER_SAMPLE = 2

    data class Header(
        val sampleRate: Int,
        val channelCount: Int,
        val frameCount: Long,
    ) {
        val durationUs: Long
            get() = if (sampleRate <= 0) 0L else frameCount * 1_000_000L / sampleRate
    }

    /** Bytes one interleaved frame occupies. */
    fun frameBytes(channelCount: Int): Int = BYTES_PER_SAMPLE * channelCount

    /**
     * Write the header for a payload of [frameCount] frames. Sizes are 32-bit
     * fields in RIFF, so a payload past `Int.MAX_VALUE` bytes is refused rather
     * than wrapped — a corrupt header is worse than a refusal.
     */
    fun writeHeader(
        out: OutputStream,
        sampleRate: Int,
        channelCount: Int,
        frameCount: Long,
    ) {
        require(sampleRate in 1..384_000) { "wav: sampleRate $sampleRate is out of range" }
        require(channelCount in 1..32) { "wav: channelCount $channelCount is out of range" }
        require(frameCount >= 0) { "wav: frameCount $frameCount is negative" }
        val dataBytes = frameCount * frameBytes(channelCount)
        require(dataBytes <= Int.MAX_VALUE - HEADER_BYTES) {
            "wav: $frameCount frames is too long for a 32-bit RIFF payload"
        }
        val riffBytes = (HEADER_BYTES - 8 + dataBytes).toInt()

        fun u32(value: Int) {
            out.write(value and 0xff)
            out.write((value ushr 8) and 0xff)
            out.write((value ushr 16) and 0xff)
            out.write((value ushr 24) and 0xff)
        }

        fun u16(value: Int) {
            out.write(value and 0xff)
            out.write((value ushr 8) and 0xff)
        }

        fun ascii(value: String) {
            for (char in value) out.write(char.code and 0xff)
        }

        // Canonical 44-byte layout: RIFF[4] size[4] WAVE[4] fmt_[4] 16[4]
        // format[2] channels[2] rate[4] byteRate[4] blockAlign[2] bits[2]
        // data[4] size[4].
        val blockAlign = frameBytes(channelCount)
        ascii("RIFF")
        u32(riffBytes)
        ascii("WAVE")
        ascii("fmt ")
        u32(16) // PCM fmt chunk size
        u16(1) // PCM
        u16(channelCount)
        u32(sampleRate)
        u32(sampleRate * blockAlign) // byte rate
        u16(blockAlign)
        u16(16) // bits per sample
        ascii("data")
        u32(dataBytes.toInt())
    }

    /**
     * Read and validate a header. Returns null for anything that is not a
     * complete PCM16 WAV whose declared payload matches its actual size, which
     * is exactly what a cancelled or crashed render leaves behind.
     */
    fun readHeader(file: File): Header? {
        if (!file.isFile || file.length() < HEADER_BYTES) return null
        val header = ByteArray(HEADER_BYTES)
        try {
            RandomAccessFile(file, "r").use { raf -> raf.readFully(header) }
        } catch (_: Exception) {
            return null
        }
        fun ascii(offset: Int, count: Int): String =
            String(header.copyOfRange(offset, offset + count), Charsets.US_ASCII)

        fun u32(offset: Int): Long =
            (header[offset].toLong() and 0xff) or
                ((header[offset + 1].toLong() and 0xff) shl 8) or
                ((header[offset + 2].toLong() and 0xff) shl 16) or
                ((header[offset + 3].toLong() and 0xff) shl 24)

        fun u16(offset: Int): Int =
            (header[offset].toInt() and 0xff) or ((header[offset + 1].toInt() and 0xff) shl 8)

        if (ascii(0, 4) != "RIFF" || ascii(8, 4) != "WAVE" || ascii(12, 4) != "fmt ") return null
        val format = u16(20)
        val channelCount = u16(22)
        val sampleRate = u32(24).toInt()
        val blockAlign = u16(32)
        val bits = u16(34)
        if (ascii(36, 4) != "data") return null
        val dataBytes = u32(40)
        if (format != 1 || bits != 16) return null
        if (sampleRate !in 1..384_000 || channelCount !in 1..32) return null
        if (blockAlign != frameBytes(channelCount)) return null
        if (file.length() != HEADER_BYTES + dataBytes) return null
        if (dataBytes % blockAlign != 0L) return null
        return Header(
            sampleRate = sampleRate,
            channelCount = channelCount,
            frameCount = dataBytes / blockAlign,
        )
    }
}
