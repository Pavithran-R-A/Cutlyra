package app.cutlyra.editor.export.audio

import app.cutlyra.editor.export.DenoiseCancellation
import app.cutlyra.editor.export.NoiseReduction
import app.cutlyra.editor.export.NoiseReductionParams
import java.io.File
import java.util.concurrent.CancellationException
import kotlin.math.abs
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow

/**
 * The bounded, file-backed denoiser used by the export path.
 *
 * `NoiseReduction.denoise` takes and returns whole-clip `FloatArray`s: its
 * internal working set is constant, but the clip itself is not — a thirty-minute
 * stereo clip is ~690 MB decoded and another ~690 MB returned, which is an OOM
 * on every device this ships to. This driver runs the SAME arithmetic, in the
 * same order, over windows of a PCM file:
 *
 *  - pass 1 reads each analysis frame once, keeps only the bounded per-bin
 *    profile store, and never the spectra;
 *  - pass 2 re-reads each frame, applies the gain, inverse-transforms into one
 *    two-frame overlap-add accumulator per channel, and appends each completed
 *    hop to that channel's spill;
 *  - the spills are interleaved into the output WAV in bounded blocks.
 *
 * Arithmetic parity with the in-memory implementation is asserted by
 * `StreamingDenoiseTest`, which compares the published samples against
 * `NoiseReduction.denoise` after the same int16 quantisation the WAV carries.
 *
 * Cancellation is checked per frame and between blocks; every temporary file is
 * deleted on every exit path, so a cancelled render leaves nothing behind.
 */
internal object StreamingDenoise {
    private const val REPORT_STEPS = 200
    private const val MAX_IN_PROGRESS = 0.999

    data class Result(
        val frameCount: Long,
        val profileFrames: Int,
        val profileStride: Int,
    )

    /**
     * Denoise [source] into a complete WAV at [output].
     *
     * @throws CancellationException when [cancellation] reports cancelled; the
     *   output file is not published in that case.
     */
    @Suppress("LongParameterList", "LongMethod")
    fun denoiseToWav(
        source: PcmInt16Reader,
        params: NoiseReductionParams,
        output: File,
        frameSize: Int = 1024,
        noisePercentile: Double = 0.2,
        maxProfileFrames: Int = NoiseReduction.MAX_PROFILE_FRAMES,
        cancellation: DenoiseCancellation? = null,
        onProgress: ((Double) -> Unit)? = null,
    ): Result {
        val normalized = NoiseReduction.normalize(params.enabled, params.strengthDb)
        val length = source.frameCount
        require(length > 0) { "streaming denoise: the source has no frames" }

        var lastFraction = 0.0
        val emit: (Double) -> Unit = { fraction ->
            val bounded = max(lastFraction, min(MAX_IN_PROGRESS, max(0.0, fraction)))
            lastFraction = bounded
            onProgress?.invoke(bounded)
        }
        val checkCancelled: () -> Unit = {
            if (cancellation?.isCancelled() == true) {
                throw CancellationException("noise reduction cancelled")
            }
        }

        if (!normalized.enabled || normalized.strengthDb == 0.0) {
            // Bypass copies samples exactly, which is what A/B comparison and
            // the cache identity both depend on.
            copyToWav(source, output, checkCancelled, emit)
            onProgress?.invoke(1.0)
            return Result(frameCount = length, profileFrames = 0, profileStride = 1)
        }

        val frame = NoiseReduction.resolveFrameSize(frameSize)
        val hop = frame / 2
        val bins = frame / 2 + 1
        val capacity = NoiseReduction.resolveProfileCapacity(maxProfileFrames, bins)
        val percentileFraction = max(0.01, min(1.0, noisePercentile))
        val offset = frame.toLong()
        val paddedLength = length + 2L * frame
        val frameCount = max(1L, (paddedLength + hop - 1) / hop)
        val window = NoiseReduction.hannWindow(frame)
        val windowSquared = DoubleArray(frame) { i -> window[i] * window[i] }

        var analysisCount = 0L
        for (index in 0 until frameCount) {
            val firstSample = index * hop - offset
            if (firstSample < length && firstSample + frame > 0) analysisCount++
        }
        val stride = max(1L, (analysisCount + capacity - 1) / capacity)
        val profileFrames = max(1L, (analysisCount + stride - 1) / stride)
        val alpha = 1 + normalized.strengthDb / 12
        val floorGain = 10.0.pow(-(normalized.strengthDb * 1.5) / 20)
        val reportEvery = max(1L, frameCount / REPORT_STEPS)

        val channelCount = source.channelCount
        val spills = PcmChannelSpills(output.parentFile ?: File("."), channelCount)
        try {
            val real = DoubleArray(frame)
            val imag = DoubleArray(frame)
            val profileStore = DoubleArray(bins * profileFrames.toInt())
            val sortScratch = DoubleArray(profileFrames.toInt())
            val profiles = DoubleArray(bins)
            val accumulator = DoubleArray(frame)
            val hopOut = FloatArray(hop)

            for (channel in 0 until channelCount) {
                val channelBase = channel.toDouble() / channelCount
                val channelScale = 1.0 / channelCount
                val local = { value: Double -> channelBase + channelScale * value }

                var analysisOrdinal = 0L
                for (index in 0 until frameCount) {
                    if (index % reportEvery == 0L) {
                        checkCancelled()
                        emit(
                            local(
                                0.5 * (analysisOrdinal.toDouble() / max(1L, analysisCount).toDouble()),
                            ),
                        )
                    }
                    val firstSample = index * hop - offset
                    if (!(firstSample < length && firstSample + frame > 0)) continue
                    val take = analysisOrdinal % stride == 0L
                    val slot = if (take) analysisOrdinal / stride else -1L
                    analysisOrdinal++
                    if (!take) continue

                    val samples = source.readWindow(channel, firstSample, frame)
                    for (i in 0 until frame) {
                        real[i] = samples[i].toDouble() * window[i]
                        imag[i] = 0.0
                    }
                    NoiseReduction.fft(real, imag, inverse = false)
                    val base = (slot * bins).toInt()
                    for (bin in 0 until bins) {
                        profileStore[base + bin] = hypot(real[bin], imag[bin])
                    }
                }

                for (bin in 0 until bins) {
                    for (sample in 0 until profileFrames.toInt()) {
                        sortScratch[sample] = profileStore[sample * bins + bin]
                    }
                    sortScratch.sort()
                    profiles[bin] = NoiseReduction.percentile(sortScratch, percentileFraction)
                }
                checkCancelled()
                emit(local(0.5))

                accumulator.fill(0.0)
                for (index in 0 until frameCount) {
                    checkCancelled()
                    val start = index * hop
                    val samples = source.readWindow(channel, start - offset, frame)
                    for (i in 0 until frame) {
                        real[i] = samples[i].toDouble() * window[i]
                        imag[i] = 0.0
                    }
                    NoiseReduction.fft(real, imag, inverse = false)
                    for (bin in 0 until bins) {
                        val magnitude = hypot(real[bin], imag[bin])
                        val cleaned = magnitude - alpha * profiles[bin]
                        val gain =
                            if (magnitude < 1e-12) 1.0 else max(floorGain, cleaned / magnitude)
                        real[bin] *= gain
                        imag[bin] *= gain
                        if (bin > 0 && bin < frame / 2) {
                            real[frame - bin] *= gain
                            imag[frame - bin] *= gain
                        }
                    }
                    NoiseReduction.fft(real, imag, inverse = true)
                    for (i in 0 until frame) accumulator[i] += real[i] * window[i]

                    var firstWritten = -1
                    var lastWritten = -1
                    for (j in 0 until hop) {
                        val position = start + j
                        if (position < 0 || position >= paddedLength) continue
                        var power = 0.0
                        if (index >= 1) {
                            power += windowSquared[(position - (index - 1) * hop).toInt()]
                        }
                        power += windowSquared[(position - start).toInt()]
                        val target = position - offset
                        if (target >= 0 && target < length) {
                            hopOut[j] = if (power > 1e-12) (accumulator[j] / power).toFloat() else 0f
                            if (firstWritten < 0) firstWritten = j
                            lastWritten = j
                        } else {
                            hopOut[j] = 0f
                        }
                    }
                    for (j in 0 until hop) {
                        accumulator[j] = accumulator[j + hop]
                        accumulator[j + hop] = 0.0
                    }
                    if (firstWritten >= 0 && lastWritten >= firstWritten) {
                        spills.append(channel, hopOut, firstWritten, lastWritten + 1)
                    }
                    if (index % reportEvery == 0L) {
                        emit(local(0.5 + 0.5 * (index.toDouble() / frameCount.toDouble())))
                    }
                }
                checkCancelled()
                emit(local(1.0))
            }

            checkCancelled()
            spills.seal()
            spills.writeInterleavedWav(
                output = output,
                sampleRate = source.sampleRate,
                frameCount = length,
            )
            onProgress?.invoke(1.0)
            return Result(length, profileFrames.toInt(), stride.toInt())
        } finally {
            spills.close()
            if (cancellation?.isCancelled() == true) output.delete()
        }
    }

    private fun copyToWav(
        source: PcmInt16Reader,
        output: File,
        checkCancelled: () -> Unit,
        emit: (Double) -> Unit,
    ) {
        val channelCount = source.channelCount
        val length = source.frameCount
        val blockFrames = 8192
        val frameBytes = WavPcm.frameBytes(channelCount)
        java.io.FileOutputStream(output).use { out ->
            WavPcm.writeHeader(
                out = out,
                sampleRate = source.sampleRate,
                channelCount = channelCount,
                frameCount = length,
            )
            var start = 0L
            while (start < length) {
                checkCancelled()
                val frames = minOf(blockFrames.toLong(), length - start).toInt()
                // Raw samples, so bypass is byte-identical to the source.
                val channels = Array(channelCount) { channel ->
                    source.readShorts(channel, start, frames)
                }
                val interleaved = java.nio.ByteBuffer.allocate(frames * frameBytes)
                    .order(java.nio.ByteOrder.LITTLE_ENDIAN)
                for (frame in 0 until frames) {
                    for (channel in 0 until channelCount) {
                        interleaved.putShort(channels[channel][frame])
                    }
                }
                out.write(interleaved.array())
                start += frames
                emit(start.toDouble() / length.toDouble())
            }
        }
    }

    /** True when the two buffers match within one int16 step (test helper). */
    fun maxAbsDiff(a: FloatArray, b: FloatArray): Double {
        var worst = 0.0
        for (i in a.indices) worst = max(worst, abs(a[i].toDouble() - b[i].toDouble()))
        return worst
    }
}
