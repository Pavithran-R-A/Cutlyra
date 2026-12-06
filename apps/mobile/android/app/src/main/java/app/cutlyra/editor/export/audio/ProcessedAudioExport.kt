package app.cutlyra.editor.export.audio

import android.content.Context
import android.net.Uri
import android.os.StatFs
import app.cutlyra.editor.edl.Edl
import app.cutlyra.editor.edl.EdlAssetKind
import app.cutlyra.editor.edl.EdlClip
import app.cutlyra.editor.export.DenoiseCancellation
import app.cutlyra.editor.export.ExportUnsupportedException
import app.cutlyra.editor.export.NoiseReduction
import app.cutlyra.editor.export.NoiseReductionParams
import app.cutlyra.editor.media.reverse.ReversedAudio
import java.io.File
import java.io.RandomAccessFile
import java.security.MessageDigest
import java.util.concurrent.CancellationException
import kotlin.math.roundToLong

/**
 * Renders the denoised audio an export will actually play.
 *
 * Noise reduction is a whole-clip spectral pass, so it cannot be a streaming
 * `AudioProcessor` in Media3's pipeline: the profile needs frames from across
 * the clip before pass 2 can emit anything. The export therefore decodes each
 * affected clip's SOURCE SPAN to a disk-backed PCM file, denoises it in bounded
 * windows, and publishes a WAV artifact that the audio-only sequence item plays
 * in place of the original — trim, retiming, reverse, EQ, fades, volume
 * keyframes, ducking and the limiter all stay exactly where they were.
 *
 * Everything is bounded by block size, not clip length: decode streams to disk,
 * the denoiser reads windows, and the WAV is assembled from per-channel spills.
 *
 * Artifacts are content-addressed in the app's cache directory, so re-exporting
 * an unchanged clip reuses its render instead of spending minutes of CPU again.
 * Every failure path deletes the partial file and throws
 * [ExportUnsupportedException]: exporting the untreated audio while the project
 * and preview claim the clip is denoised is never an acceptable fallback.
 */
object ProcessedAudioExport {
    private const val CACHE_DIRECTORY = "processed-audio"
    private const val ARTIFACT_VERSION = 1
    /** Total disk budget for cached processed audio (64 MiB). */
    private const val DISK_BUDGET_BYTES = 64L * 1024 * 1024
    /** Refuse a render when free space is below this. */
    private const val FREE_SPACE_RESERVE_BYTES = 16L * 1024 * 1024
    /** A decode this far short of the span is a real failure, not a rounding. */
    private const val MAX_SHORTFALL_FRAMES = 4800L

    data class Artifact(
        /** Published WAV covering exactly the clip's source span. */
        val file: File,
        val sampleRate: Int,
        val frameCount: Long,
        val channelCount: Int = 0,
    ) {
        val durationUs: Long
            get() = if (sampleRate <= 0) 0L else frameCount * 1_000_000L / sampleRate
    }

    /**
     * Render every clip of [edl] that has noise reduction enabled and will be
     * audible in the output. Returns an empty map when the project has none,
     * which is the unchanged path for every existing project.
     */
    fun renderForEdl(
        context: Context,
        edl: Edl,
        ticksPerSecond: Long,
        cancellation: DenoiseCancellation,
        onProgress: (Double) -> Unit = {},
    ): Map<String, Artifact> {
        if (!edl.output.includeAudio) return emptyMap()
        val targets = audibleNoiseReducedClips(edl)
        if (targets.isEmpty()) return emptyMap()

        val directory = File(context.cacheDir, CACHE_DIRECTORY).apply { mkdirs() }
        // Recover partial files from a previous crashed run. Only delete
        // stale temp files (older than an hour) so an in-progress export's
        // temporary file is never removed out from under it.
        val staleCutoff = System.currentTimeMillis() - 3_600_000L
        directory.listFiles()?.forEach { f ->
            if (f.name.endsWith(".tmp") && f.lastModified() < staleCutoff) {
                runCatching { f.delete() }
            }
        }
        val artifacts = HashMap<String, Artifact>(targets.size)
        val total = targets.size
        for ((index, clip) in targets.withIndex()) {
            if (cancellation.isCancelled()) throw CancellationException("export cancelled")
            val base = index.toDouble() / total
            val slice = 1.0 / total
            artifacts[clip.clipId] = renderClip(
                directory = directory,
                edl = edl,
                clip = clip,
                ticksPerSecond = ticksPerSecond,
                cancellation = cancellation,
                onProgress = { local -> onProgress(base + slice * local) },
            )
        }
        // Pin every artifact produced by this export until it completes:
        // eviction must never delete a file a concurrent/just-finished
        // render still needs.
        enforceDiskBudget(directory, pinned = artifacts.values.map { it.file }.toSet())
        onProgress(1.0)
        return artifacts
    }

    /** Clips that will actually reach an audio-only sequence item. */
    fun audibleNoiseReducedClips(edl: Edl): List<EdlClip> {
        val result = ArrayList<EdlClip>()
        for (track in edl.tracks) {
            if (track.muted) continue
            for (clip in track.clips) {
                if (clip.noiseReduction?.enabled != true) continue
                if (clip.muted) continue
                if (clip.assetId == null) continue
                if (clip.kind == "image") continue
                val asset = edl.assetById(clip.assetId) ?: continue
                if (asset.kind == EdlAssetKind.IMAGE || !asset.hasAudio) continue
                result.add(clip)
            }
        }
        return result
    }

    @Suppress("LongParameterList")
    private fun renderClip(
        directory: File,
        edl: Edl,
        clip: EdlClip,
        ticksPerSecond: Long,
        cancellation: DenoiseCancellation,
        onProgress: (Double) -> Unit,
    ): Artifact {
        val params = NoiseReduction.normalize(
            clip.noiseReduction?.enabled,
            clip.noiseReduction?.strengthDb,
        )
        val asset = edl.assetById(clip.assetId ?: "")
            ?: throw ExportUnsupportedException(
                "clip \"${clip.name}\" has noise reduction enabled but its asset is missing",
            )
        val sourceFile = resolveSourceFile(asset.sourceUri)
        val sourceRevision = "${sourceFile.length()}-${sourceFile.lastModified()}"

        // Free-storage preflight.
        val stat = StatFs(directory.absolutePath)
        val freeBytes = stat.availableBytes
        if (freeBytes < FREE_SPACE_RESERVE_BYTES) {
            throw ExportUnsupportedException(
                "noise reduction: not enough free storage (${freeBytes} bytes available)",
            )
        }

        val key = artifactKey(
            sourceUri = asset.sourceUri ?: "",
            sourceRevision = sourceRevision,
            sourceStartTicks = clip.sourceStartTicks,
            sourceEndTicks = clip.sourceEndTicks,
            params = params,
        )
        val output = File(directory, "$key.wav")
        val existing = WavPcm.readHeader(output)
        if (existing != null && existing.frameCount > 0) {
            // Verify the cached artifact fully matches the requested span.
            val exactFrames = exactFrameCount(
                sourceTicks = clip.sourceEndTicks - clip.sourceStartTicks,
                ticksPerSecond = ticksPerSecond,
                sampleRate = existing.sampleRate,
            )
            if (existing.frameCount == exactFrames) {
                return Artifact(output, existing.sampleRate, existing.frameCount, existing.channelCount)
            }
            output.delete()
        }
        if (output.exists()) output.delete()

        val startMs = clip.sourceStartTicks * 1000L / ticksPerSecond
        val endMs = clip.sourceEndTicks * 1000L / ticksPerSecond
        if (endMs <= startMs) {
            throw ExportUnsupportedException(
                "clip \"${clip.name}\" has an empty source range (${clip.sourceStartTicks}..${clip.sourceEndTicks} ticks); " +
                    "trim it to at least a millisecond before enabling noise reduction",
            )
        }

        var pcm: ReversedAudio.PcmInfo? = null
        try {
            pcm = ReversedAudio.decodeReversedSource(
                sourceFile = sourceFile,
                startMs = startMs,
                endMs = endMs,
                tempDir = directory,
                isCancelled = object : () -> Boolean {
                    override fun invoke(): Boolean = cancellation.isCancelled()
                },
            ) ?: throw ExportUnsupportedException(
                "clip \"${clip.name}\" has noise reduction enabled but its media has no decodable audio track",
            )
            if (cancellation.isCancelled()) throw CancellationException("export cancelled")

            val exactFrames = exactFrameCount(
                sourceTicks = clip.sourceEndTicks - clip.sourceStartTicks,
                ticksPerSecond = ticksPerSecond,
                sampleRate = pcm.sampleRate,
            )
            alignPcmToFrames(
                file = pcm.pcmFile,
                channelCount = pcm.channelCount,
                frameCount = exactFrames,
                clipName = clip.name,
            )

            // Insufficient storage reservation: require the full artifact size
            // plus reserve before publishing.
            val requiredBytes = exactFrames * pcm.channelCount * 2 + 1_048_576L
            val currentFree = StatFs(directory.absolutePath).availableBytes
            if (currentFree < requiredBytes + FREE_SPACE_RESERVE_BYTES) {
                throw ExportUnsupportedException(
                    "noise reduction: not enough free storage (${currentFree} bytes available, needs ${requiredBytes + FREE_SPACE_RESERVE_BYTES})",
                )
            }
            val tempOutput = File(output.parentFile, "${output.name}.${System.nanoTime()}.tmp")
            if (tempOutput.exists()) tempOutput.delete()
            PcmInt16Reader(
                file = pcm.pcmFile,
                sampleRate = pcm.sampleRate,
                channelCount = pcm.channelCount,
                frameCount = exactFrames,
            ).use { reader ->
                StreamingDenoise.denoiseToWav(
                    source = reader,
                    params = params,
                    output = tempOutput,
                    cancellation = cancellation,
                    onProgress = { fraction -> onProgress(0.1 + 0.9 * fraction) },
                )
            }
            if (!tempOutput.renameTo(output)) {
                // Atomic publication only: never fall back to a non-atomic
                // copy that could leave a partial file behind.
                tempOutput.delete()
                throw ExportUnsupportedException(
                    "clip \"${clip.name}\": could not publish the denoised audio artifact",
                )
            }

            val header = WavPcm.readHeader(output)
                ?: throw ExportUnsupportedException(
                    "clip \"${clip.name}\": the denoised audio did not publish a readable file",
                )
            if (header.frameCount != exactFrames || header.sampleRate != pcm.sampleRate || header.channelCount != pcm.channelCount) {
                output.delete()
                throw ExportUnsupportedException(
                    "clip \"${clip.name}\": the denoised audio does not match the requested span " +
                        "(${header.frameCount} frames at ${header.sampleRate} Hz, expected $exactFrames at ${pcm.sampleRate} Hz)",
                )
            }
            return Artifact(output, header.sampleRate, header.frameCount, header.channelCount)
        } catch (cancelled: CancellationException) {
            output.delete()
            throw cancelled
        } catch (unsupported: ExportUnsupportedException) {
            output.delete()
            throw unsupported
        } catch (error: Exception) {
            output.delete()
            throw ExportUnsupportedException(
                "noise reduction could not be applied to clip \"${clip.name}\": " +
                    (error.message ?: error.javaClass.simpleName),
            )
        } finally {
            pcm?.pcmFile?.let { runCatching { it.delete() } }
            onProgress(1.0)
        }
    }

    /** Exact frame count of a source span, so timing does not drift. */
    fun exactFrameCount(sourceTicks: Long, ticksPerSecond: Long, sampleRate: Int): Long {
        require(ticksPerSecond > 0) { "exactFrameCount: ticksPerSecond must be > 0" }
        require(sampleRate > 0) { "exactFrameCount: sampleRate must be > 0" }
        if (sourceTicks <= 0) return 0
        return (sourceTicks.toDouble() * sampleRate / ticksPerSecond.toDouble()).roundToLong()
    }

    /**
     * Truncate or zero-pad the decoded PCM so the artifact is exactly as long as
     * the span it replaces. A decode that came up meaningfully short is a real
     * failure (a truncated/unsupported stream), not something to paper over.
     */
    private fun alignPcmToFrames(
        file: File,
        channelCount: Int,
        frameCount: Long,
        clipName: String,
    ) {
        require(frameCount > 0) { "alignPcmToFrames: frameCount must be > 0" }
        val frameBytes = WavPcm.frameBytes(channelCount)
        val expected = frameCount * frameBytes
        val actual = file.length()
        if (actual == expected) return
        if (actual < expected) {
            val shortfallFrames = (expected - actual) / frameBytes
            if (shortfallFrames > MAX_SHORTFALL_FRAMES) {
                throw ExportUnsupportedException(
                    "clip \"$clipName\": the decoder produced $shortfallFrames frames fewer than the " +
                        "clip's source span; the media may be truncated",
                )
            }
        }
        RandomAccessFile(file, "rw").use { raf ->
            raf.setLength(expected)
        }
    }

    /**
     * Content-addressed name for one render. Everything that changes the
     * published samples is in the key; a change to the algorithm version
     * invalidates every artifact without a separate prune step.
     */
    fun artifactKey(
        sourceUri: String,
        sourceRevision: String,
        sourceStartTicks: Long,
        sourceEndTicks: Long,
        params: NoiseReductionParams,
    ): String {
        val descriptor = listOf(
            "v$ARTIFACT_VERSION",
            "alg${NoiseReduction.ALGORITHM_VERSION}",
            sourceUri,
            sourceRevision,
            "$sourceStartTicks-$sourceEndTicks",
            if (params.enabled) "on" else "off",
            String.format(java.util.Locale.US, "%.4f", params.strengthDb),
        ).joinToString("|")
        val digest = MessageDigest.getInstance("SHA-1").digest(descriptor.toByteArray())
        return digest.joinToString("") { byte -> "%02x".format(byte) }
    }

    /**
     * A `file://` URI or a bare path. Media in app custody always is; anything
     * else (a `content://` a streamed import left behind) is refused loudly
     * rather than exported untreated.
     */
    /** Evict oldest cached artifacts until total size is within budget. */
    private fun enforceDiskBudget(directory: File, pinned: Set<File> = emptySet()) {
        val files = directory.listFiles { f -> f.isFile && f.name.endsWith(".wav") } ?: return
        var total = files.sumOf { it.length() }
        if (total <= DISK_BUDGET_BYTES) return
        // Never evict artifacts required by the current export.
        for (file in files.sortedBy { it.lastModified() }) {
            if (total <= DISK_BUDGET_BYTES) break
            if (file in pinned) continue
            val len = file.length()
            if (file.delete()) total -= len
        }
    }

    internal fun resolveSourceFile(sourceUri: String?): File {
        if (sourceUri.isNullOrBlank()) {
            throw ExportUnsupportedException(
                "noise reduction needs the clip's media file, but its asset has no sourceUri",
            )
        }
        val uri = Uri.parse(sourceUri)
        val path = when {
            uri.scheme == null || uri.scheme == "file" -> uri.path ?: sourceUri
            else -> throw ExportUnsupportedException(
                "noise reduction cannot read a ${uri.scheme} source; copy the clip into the project first",
            )
        }
        val file = File(path)
        if (!file.isFile) {
            throw ExportUnsupportedException("noise reduction could not open ${file.name}: the file is missing")
        }
        return file
    }
}
