package app.cutlyra.editor.export

import android.content.Context
import android.graphics.Bitmap
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.os.StatFs
import app.cutlyra.editor.edl.Edl
import app.cutlyra.editor.edl.EdlAsset
import app.cutlyra.editor.edl.EdlAssetKind
import app.cutlyra.editor.edl.EdlClip
import java.io.File
import java.util.Locale
import java.util.concurrent.CancellationException

/**
 * Materializes still-image proxies that custody stored as one-frame VIDEO
 * files (POCO Product Ad 2026-12-14, `1000219261.png`): the asset is kind
 * VIDEO and its element is kind "video", so the exporter built a video item
 * clipped to 0..6 s over a source with a single 0-duration sample. Media3
 * 1.11.0 decodes that one sample, the base sequence reports its end at the
 * first timestamp, and the export ends at the fade window's start — every
 * following clip is lost.
 *
 * Why this exists (pinned-media3 proof, 2026-12-15): the image pipeline is
 * selected by `TransformerUtil.isImage` — the MediaItem's mime type or the
 * URI PATH EXTENSION must name an image. These proxies are `.mp4` files, so
 * `setImageDurationMs`/`setMimeType("image/png")` alone never reach the
 * image loader, and the default `DataSourceBitmapLoader` cannot decode an
 * MP4 either. Declaring a longer duration does not generate frames (the
 * decoder emits what the container holds). The only correct route is a real
 * still file the image loader can bitmap-decode and synthesize frames from.
 *
 * CLASSIFICATION (hardened 2026-12-15). A file NAME is only a hint. The
 * deciding evidence is the CONTAINER itself, read once per candidate with
 * the bounded native stream probe ([StillSourceProbe]): an asset whose
 * source is an A/V container with a video track is materialized ONLY when
 * that container is genuinely a still proxy — its video track carries at
 * most [StillSourceProbe.MAX_STILL_PROXY_FRAMES] frames AND its total
 * duration is at most [StillSourceProbe.MAX_STILL_PROXY_DURATION_US]
 * microseconds of real media. A correctly named video, however short
 * (1 frame, VFR, slow motion), therefore keeps its video samples and is
 * never flattened to a PNG; a still-named file whose container holds real
 * moving frames is likewise left alone as a video. A source that is NOT an
 * A/V container at all (a genuine HEIC/JPEG/AVIF still already in the
 * image path, or an animated GIF) is never touched: Media3's image loader
 * reads it directly. An unreadable candidate fails the export loudly.
 *
 * LIFECYCLE (hardened 2026-12-15). Preparation runs on the caller's
 * background thread (the exporter's prepare executor), never the main
 * thread, checks [DenoiseCancellation] between assets, and writes into ONE
 * attempt-owned directory created by [ExportWorkspace.createAttemptDir]
 * inside the export workspace — never a process-shared cache directory
 * with deterministic names, so two attempts (including an immediate retry
 * after a failure) can never read, overwrite or delete each other's files.
 * The rewrite is transactional: if any asset fails, is cancelled, or the
 * disk fills, every file already written for THIS attempt is deleted
 * before the exception propagates; the caller never has to guess which
 * partial files exist. Publishing a PNG is atomic (write to a `.tmp` name,
 * then rename); a half-written PNG is never handed to Media3. Process
 * death mid-preparation leaves only attempt directories behind, which
 * [ExportWorkspace.sweepAttemptDirs] removes on the next export.
 *
 * One frame is extracted per DISTINCT asset, at the clip's source start,
 * with `OPTION_CLOSEST` — which does not guarantee a frame at the exact
 * requested timestamp, but for a one-frame proxy every frame IS that
 * frame, and for the frames this code extracts the nearest displayed frame
 * is the frame the user saw. The rewritten asset is a copy with kind IMAGE,
 * the PNG uri and the PNG's dimensions; every clip, effect, mask,
 * transition and audio field is unchanged.
 *
 * Memory: one bitmap at a time (the extracted frame), recycled immediately;
 * the PNG is decoded by Media3's bitmap loader during export. No frame list
 * is ever held. Failures are loud ([ExportUnsupportedException]) — a still
 * that cannot be extracted must fail the export, never silently truncate.
 */
object StillProxyMaterializer {

    /** Refuse to start when free storage is below this (matches the
     *  processed-audio pre-pass reserve). */
    private const val FREE_SPACE_RESERVE_BYTES = 16L * 1024 * 1024

    /** Assets whose sourceUri was rewritten to a materialized PNG. */
    data class MaterializedEdl(
        val edl: Edl,
        /** The attempt-owned directory holding every written PNG. */
        val directory: File,
        /** The PNG files written for this attempt. */
        val files: List<File>,
    )

    /**
     * Returns [edl] with any still-named one-frame video proxy replaced by a
     * real PNG still. No-op (same instance) when no clip qualifies.
     *
     * MUST be called on a background thread: frame extraction and PNG
     * compression are disk and codec work. [attemptDir] is the caller's
     * export-workspace attempt directory (see
     * [ExportWorkspace.createAttemptDir]); it is created lazily, only when
     * a qualifying asset is found, so exports without still proxies never
     * touch the disk. On ANY failure every file written so far is deleted
     * and the exception propagates — [cancellation] is checked between
     * assets and before each write.
     */
    fun rewrite(
        context: Context,
        edl: Edl,
        attemptDir: File,
        cancellation: DenoiseCancellation = object : DenoiseCancellation {
            override fun isCancelled(): Boolean = false
        },
    ): MaterializedEdl {
        val byAssetId = edl.assets.associateBy { it.assetId }
        // (assetId -> earliest source start among its still-identified clips)
        val targets = LinkedHashMap<String, EdlAsset>()
        val startByAsset = HashMap<String, Long>()
        for (track in edl.tracks) {
            for (clip in track.clips) {
                val assetId = clip.assetId ?: continue
                val asset = byAssetId[assetId] ?: continue
                if (!EdlToComposition.isStillImageClipCandidate(clip, asset)) continue
                if (asset.kind == EdlAssetKind.IMAGE) continue
                // The URI extension must NOT decide here: a one-frame MP4
                // proxy stored under a `.png` name (the Product Ad shape)
                // has an image extension but video content. Only the
                // container probe below may classify it; a genuine image
                // file probes as NOT_AV_CONTAINER and is skipped there.
                asset.sourceUri ?: continue
                targets[assetId] = asset
                val previous = startByAsset[assetId]
                if (previous == null || clip.sourceStartTicks < previous) {
                    startByAsset[assetId] = clip.sourceStartTicks
                }
            }
        }
        if (targets.isEmpty()) return MaterializedEdl(edl, attemptDir, emptyList())

        // Storage admission BEFORE any decoding: a full disk must refuse
        // here, not halfway through a multi-still project.
        val freeBytes = runCatching { StatFs(attemptDir.absolutePath).availableBytes }
            .getOrDefault(Long.MAX_VALUE)
        if (freeBytes < FREE_SPACE_RESERVE_BYTES) {
            throw ExportUnsupportedException(
                "still-image preparation: not enough free storage " +
                    "($freeBytes bytes available, needs $FREE_SPACE_RESERVE_BYTES)",
            )
        }

        val written = mutableListOf<File>()
        try {
            val rewritten = LinkedHashMap<String, Pair<EdlAsset, File>>()
            for ((assetId, asset) in targets) {
                if (cancellation.isCancelled()) throw CancellationException("export cancelled")
                val sourceStartTicks = startByAsset.getValue(assetId)
                val atUs = ticksToUs(sourceStartTicks, edl.meta.ticksPerSecond)
                val sourceFile = fileFromUriString(asset.sourceUri!!)
                if (!sourceFile.isFile) {
                    throw ExportUnsupportedException(
                        "still asset ${asset.assetId} (${asset.name}) source is not readable: " +
                            sourceFile.absolutePath,
                    )
                }
                // Container evidence decides. A genuine still proxy is
                // classified as one; a real (however short) video is left
                // as a video; a non-A/V source (genuine image, animated
                // GIF) is already on the image path and never touched.
                when (StillSourceProbe.classify(sourceFile)) {
                    StillSourceProbe.Classification.GENUINE_VIDEO ->
                        continue
                    StillSourceProbe.Classification.NOT_AV_CONTAINER ->
                        continue
                    StillSourceProbe.Classification.STILL_PROXY -> Unit
                    StillSourceProbe.Classification.UNREADABLE ->
                        throw ExportUnsupportedException(
                            "still asset ${asset.assetId} (${asset.name}) could not be read: " +
                                sourceFile.absolutePath,
                        )
                }
                if (cancellation.isCancelled()) throw CancellationException("export cancelled")
                val png = materializeOne(
                    asset = asset,
                    sourceFile = sourceFile,
                    atUs = atUs,
                    directory = attemptDir,
                    index = rewritten.size,
                )
                written.add(png.file)
                rewritten[assetId] = asset.copy(
                    kind = EdlAssetKind.IMAGE,
                    sourceUri = png.file.toURI().toString(),
                    width = png.width,
                    height = png.height,
                ) to png.file
            }
            if (rewritten.isEmpty()) return MaterializedEdl(edl, attemptDir, emptyList())
            return MaterializedEdl(
                edl = edl.copy(
                    assets = edl.assets.map { rewritten[it.assetId]?.first ?: it },
                ),
                directory = attemptDir,
                files = written.distinct(),
            )
        } catch (failure: Throwable) {
            // Transactional cleanup: whatever this attempt wrote so far is
            // removed before the failure propagates, so a half-prepared
            // attempt can never leak PNGs or hand stale files to a retry.
            release(attemptDir, written)
            throw failure
        }
    }

    /** Temp files for one attempt; deleted by the session cleanup. */
    fun release(files: List<File>) {
        files.forEach { runCatching { it.delete() } }
    }

    /** Deletes [files] inside [directory]; the directory itself is the
     *  attempt's and is removed by the session cleanup. */
    fun release(directory: File, files: List<File>) {
        release(files)
        if (directory.listFiles().isNullOrEmpty()) {
            runCatching { directory.delete() }
        }
    }

    private data class MaterializedStill(val file: File, val width: Int, val height: Int)

    private fun materializeOne(
        asset: EdlAsset,
        sourceFile: File,
        atUs: Long,
        directory: File,
        index: Int,
    ): MaterializedStill {
        if (!directory.exists()) directory.mkdirs()
        // Attempt-local name: the directory is already unique per attempt,
        // so a plain per-asset index is collision-free and never shared.
        val file = File(directory, "still-$index.png")
        val tmp = File(directory, "still-$index.tmp")
        val retriever = MediaMetadataRetriever()
        var bitmap: Bitmap? = null
        try {
            retriever.setDataSource(sourceFile.absolutePath)
            bitmap = retriever.getFrameAtTime(atUs, MediaMetadataRetriever.OPTION_CLOSEST)
                ?: throw ExportUnsupportedException(
                    "still asset ${asset.assetId} (${asset.name}) has no frame at ${atUs}us to materialize",
                )
            val width = bitmap.width
            val height = bitmap.height
            tmp.outputStream().use { out ->
                if (!bitmap.compress(Bitmap.CompressFormat.PNG, 100, out)) {
                    throw ExportUnsupportedException(
                        "could not encode still asset ${asset.assetId} (${asset.name}) to PNG",
                    )
                }
            }
            if (!tmp.renameTo(file)) {
                // Atomic publication only: a non-atomic copy could leave a
                // partial PNG behind after a failure, exactly like the
                // processed-audio artifacts refuse to do.
                tmp.delete()
                throw ExportUnsupportedException(
                    "could not publish still asset ${asset.assetId} (${asset.name})",
                )
            }
            return MaterializedStill(file, width, height)
        } catch (unsupported: ExportUnsupportedException) {
            tmp.delete()
            file.delete()
            throw unsupported
        } catch (error: Exception) {
            tmp.delete()
            file.delete()
            throw ExportUnsupportedException(
                "still asset ${asset.assetId} (${asset.name}) could not be materialized as a still image: " +
                    (error.message ?: error.javaClass.simpleName),
            )
        } finally {
            bitmap?.recycle()
            retriever.release()
        }
    }

    /** Same resolution [NativeBridgePlugin.fileFromNativeUri] uses. */
    private fun fileFromUriString(uriString: String): File {
        val uri = Uri.parse(uriString)
        if (uri.scheme == "file" || uri.scheme.isNullOrEmpty()) {
            return File(uri.path ?: uriString)
        }
        return File(uri.path ?: uriString)
    }
}

/**
 * Container-level classification of a still candidate's source file.
 *
 * Reads only stream METADATA (track mime types, video sample count and
 * duration via `MediaExtractor`) — no frame is decoded. A one-frame proxy
 * is indistinguishable from a one-frame video by declaration; what
 * separates them is the ASSET's own still evidence (a still-image name, or
 * the source duration it was imported with) combined with what the
 * container actually holds. This probe answers the container half of that
 * question: does this file hold a real video track, and if so, how many
 * frames and how much real duration?
 */
internal object StillSourceProbe {

    enum class Classification {
        /** Real image file (PNG/JPEG/HEIC/...) or animated GIF: not an
         *  A/V container. Media3's image loader already reads it. */
        NOT_AV_CONTAINER,

        /** A/V container with a video track holding a real, multi-frame
         *  video. Never flatten this to a PNG, whatever its name. */
        GENUINE_VIDEO,

        /** A/V container with a video track holding at most
         *  [MAX_STILL_PROXY_FRAMES] frames over at most
         *  [STILL_PROXY_MAX_DURATION_US] microseconds: a still proxy. */
        STILL_PROXY,

        /** The file could not be opened as a container at all. */
        UNREADABLE,
    }

    /** At most this many video samples in the container still counts as a
     *  still proxy. A genuine one-frame recording imported as a still-name
     *  asset is indistinguishable from a proxy — and treating the (single)
     *  frame as a still at the clip's duration is exactly what its editor
     *  element asks for, so this stays safe. */
    const val MAX_STILL_PROXY_FRAMES = 1

    /** At most this much real media duration still counts as a still
     *  proxy. Custody writes one-frame proxies with ~0 duration; the slack
     *  covers container rounding, not a real clip. */
    const val STILL_PROXY_MAX_DURATION_US = 250_000L

    fun classify(file: File): Classification {
        if (!file.isFile) return Classification.UNREADABLE
        val extractor = android.media.MediaExtractor()
        try {
            extractor.setDataSource(file.absolutePath)
        } catch (_: Exception) {
            extractor.release()
            // Distinguish a positively identified image file (its magic
            // bytes name a still format Media3's image loader reads) from
            // a corrupt/unreadable source, which must fail loudly.
            return if (hasImageMagic(file)) {
                Classification.NOT_AV_CONTAINER
            } else {
                Classification.UNREADABLE
            }
        }
        try {
            var videoTrack = -1
            var durationUs = Long.MAX_VALUE
            for (index in 0 until extractor.trackCount) {
                val format = extractor.getTrackFormat(index)
                val mime = format.getString(android.media.MediaFormat.KEY_MIME) ?: continue
                if (mime.startsWith("video/")) {
                    videoTrack = index
                    if (format.containsKey(android.media.MediaFormat.KEY_DURATION)) {
                        durationUs = format.getLong(android.media.MediaFormat.KEY_DURATION)
                    }
                    break
                }
            }
            if (videoTrack < 0) {
                // Opened as a container but with no video track: only a
                // positively identified image counts as a still source.
                return if (hasImageMagic(file)) {
                    Classification.NOT_AV_CONTAINER
                } else {
                    Classification.UNREADABLE
                }
            }
            extractor.selectTrack(videoTrack)
            var samples = 0
            var lastSampleUs = -1L
            while (extractor.sampleTime >= 0) {
                samples++
                lastSampleUs = extractor.sampleTime
                // Stop as soon as a second sample proves this is not a
                // one-frame proxy: a long misnamed video must not be
                // scanned sample-by-sample to its end.
                if (samples > MAX_STILL_PROXY_FRAMES) break
                if (!extractor.advance()) break
            }
            if (samples == 0) {
                // A video track that yields no readable sample is corrupt
                // or empty — never a still proxy, never a genuine video.
                return Classification.UNREADABLE
            }
            val effectiveDurationUs = when {
                // A second sample already proved genuine motion above;
                // the declared duration only matters for the <=1 sample
                // case, where it separates a proxy from a short clip.
                samples > MAX_STILL_PROXY_FRAMES -> Long.MAX_VALUE
                durationUs != Long.MAX_VALUE -> durationUs
                lastSampleUs >= 0 -> lastSampleUs
                else -> 0L
            }
            return if (samples <= MAX_STILL_PROXY_FRAMES &&
                effectiveDurationUs <= STILL_PROXY_MAX_DURATION_US
            ) {
                Classification.STILL_PROXY
            } else {
                Classification.GENUINE_VIDEO
            }
        } catch (_: Exception) {
            return Classification.UNREADABLE
        } finally {
            extractor.release()
        }
    }

    /** Magic-byte identification of still-image formats a bitmap loader
     *  can read directly (PNG, JPEG, GIF incl. animated, WebP, BMP,
     *  HEIF/HEIC and AVIF ftyp boxes). Conservative: the first bytes must
     *  match a known signature; anything else is not claimed as an image.
     */
    private fun hasImageMagic(file: File): Boolean {
        return try {
            file.inputStream().use { input ->
                val header = ByteArray(16)
                val read = input.read(header)
                if (read < 8) return false
                fun ascii(offset: Int, text: String): Boolean {
                    if (offset + text.length > read) return false
                    return text.indices.all { header[offset + it] == text[it].code.toByte() }
                }
                when {
                    // PNG: 89 50 4E 47 0D 0A 1A 0A
                    header[0] == 0x89.toByte() && ascii(1, "PNG") -> true
                    // JPEG: FF D8 FF
                    header[0] == 0xFF.toByte() && header[1] == 0xD8.toByte() &&
                        header[2] == 0xFF.toByte() -> true
                    ascii(0, "GIF87a") || ascii(0, "GIF89a") -> true
                    // WebP: RIFF....WEBP
                    ascii(0, "RIFF") && ascii(8, "WEBP") -> true
                    ascii(0, "BM") -> true
                    // HEIF/HEIC/AVIF: ftyp box naming an image brand.
                    ascii(4, "ftyp") && (
                        ascii(8, "heic") || ascii(8, "heix") || ascii(8, "hevc") ||
                            ascii(8, "mif1") || ascii(8, "msf1") || ascii(8, "avif") ||
                            ascii(8, "avis")
                        ) -> true
                    else -> false
                }
            }
        } catch (_: Exception) {
            false
        }
    }
}

/** Mirrors media3 1.11.0's `TransformerUtil.isImage` path-extension test. */
internal object TransformerImageUtil {
    private val IMAGE_EXTENSIONS = setOf(
        "png", "jpg", "jpeg", "webp", "bmp", "dib", "gif", "avif", "heic", "heif",
    )

    fun hasImageExtension(path: String): Boolean {
        val dot = path.lastIndexOf('.')
        if (dot < 0 || dot == path.length - 1) return false
        return path.substring(dot + 1).lowercase() in IMAGE_EXTENSIONS
    }

    /** Uppercase-safe extension of a file NAME, or "" when it has none. */
    fun nameExtension(name: String): String {
        val lower = name.lowercase(Locale.ROOT)
        val dot = lower.lastIndexOf('.')
        if (dot < 0 || dot == lower.length - 1) return ""
        return lower.substring(dot + 1)
    }
}
