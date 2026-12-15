package app.cutlyra.editor.export

import android.content.Context
import android.graphics.Bitmap
import android.media.MediaMetadataRetriever
import android.net.Uri
import app.cutlyra.editor.edl.Edl
import app.cutlyra.editor.edl.EdlAsset
import app.cutlyra.editor.edl.EdlAssetKind
import app.cutlyra.editor.edl.EdlClip
import java.io.File
import java.security.MessageDigest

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
 * Scope is deliberately narrow: [MaterializedEdl.rewrite] collects exactly
 * the assets [EdlToComposition.isStillImageClip] positively identifies by a
 * still-image file name while their URI does not already name an image.
 * Genuine short/VFR videos keep video names and are never touched; assets
 * already pointing at real stills (genuine images, GIF frames, freezes) are
 * never touched. One frame is extracted per DISTINCT asset, at the clip's
 * source start, written as a PNG into this export's cache directory
 * (`File(context.cacheDir, "still-proxies")`), content-addressed by
 * `SHA-256(sourcePath + "|" + sourceStartTicks)` so re-exports reuse it and
 * two different trims never collide. The rewritten asset is a copy with
 * kind IMAGE, the PNG uri and the PNG's dimensions; every clip, effect,
 * mask, transition and audio field is unchanged.
 *
 * Memory: one bitmap at a time (the extracted frame), recycled immediately;
 * the PNG is decoded by Media3's bitmap loader during export. No frame list
 * is ever held. Failures are loud ([ExportUnsupportedException]) — a still
 * that cannot be extracted must fail the export, never silently truncate.
 */
object StillProxyMaterializer {

    private const val CACHE_DIRECTORY = "still-proxies"

    /** Assets whose sourceUri was rewritten to a materialized PNG. */
    data class MaterializedEdl(
        val edl: Edl,
        val files: List<File>,
    )

    /**
     * Returns [edl] with any still-named one-frame video proxy replaced by a
     * real PNG still. No-op (same instance) when no clip qualifies.
     */
    fun rewrite(context: Context, edl: Edl): MaterializedEdl {
        val byAssetId = edl.assets.associateBy { it.assetId }
        // (assetId -> earliest source start among its still-identified clips)
        val targets = LinkedHashMap<String, EdlAsset>()
        val startByAsset = HashMap<String, Long>()
        for (track in edl.tracks) {
            for (clip in track.clips) {
                val assetId = clip.assetId ?: continue
                val asset = byAssetId[assetId] ?: continue
                if (!EdlToComposition.isStillImageClip(clip, asset)) continue
                if (asset.kind == EdlAssetKind.IMAGE) continue
                val uri = Uri.parse(asset.sourceUri ?: continue).path ?: continue
                if (TransformerImageUtil.hasImageExtension(uri)) continue
                targets[assetId] = asset
                val previous = startByAsset[assetId]
                if (previous == null || clip.sourceStartTicks < previous) {
                    startByAsset[assetId] = clip.sourceStartTicks
                }
            }
        }
        if (targets.isEmpty()) return MaterializedEdl(edl, emptyList())

        val directory = File(context.cacheDir, CACHE_DIRECTORY).apply { mkdirs() }
        val rewritten = targets.mapValues { (assetId, asset) ->
            val startTicks = startByAsset.getValue(assetId)
            val sourceFile = fileFromUriString(asset.sourceUri!!)
            val png = materializeOne(
                asset = asset,
                sourceFile = sourceFile,
                atUs = ticksToUs(startTicks, edl.meta.ticksPerSecond),
                directory = directory,
            )
            asset.copy(
                kind = EdlAssetKind.IMAGE,
                sourceUri = png.file.toURI().toString(),
                width = png.width,
                height = png.height,
            ) to png.file
        }
        val files = rewritten.values.map { it.second }.distinct()
        return MaterializedEdl(
            edl = edl.copy(assets = edl.assets.map { rewritten[it.assetId]?.first ?: it }),
            files = files,
        )
    }

    /** Temp files for one attempt; deleted by the session cleanup. */
    fun release(files: List<File>) {
        files.forEach { it.delete() }
    }

    private data class MaterializedStill(val file: File, val width: Int, val height: Int)

    private fun materializeOne(
        asset: EdlAsset,
        sourceFile: File,
        atUs: Long,
        directory: File,
    ): MaterializedStill {
        if (!sourceFile.isFile) {
            throw ExportUnsupportedException(
                "still asset ${asset.assetId} (${asset.name}) source is not readable: ${sourceFile.absolutePath}",
            )
        }
        val digest = MessageDigest.getInstance("SHA-256")
            .digest("${sourceFile.absolutePath}|$atUs".toByteArray())
            .joinToString("") { "%02x".format(it) }
        val file = File(directory, "still-$digest.png")
        if (file.isFile && file.length() > 0L) {
            val bounds = android.graphics.BitmapFactory.Options().apply { inJustDecodeBounds = true }
            android.graphics.BitmapFactory.decodeFile(file.absolutePath, bounds)
            if (bounds.outWidth > 0 && bounds.outHeight > 0) {
                return MaterializedStill(file, bounds.outWidth, bounds.outHeight)
            }
            file.delete()
        }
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
            val tmp = File(directory, "still-$digest.tmp")
            tmp.outputStream().use { out ->
                if (!bitmap.compress(Bitmap.CompressFormat.PNG, 100, out)) {
                    tmp.delete()
                    throw ExportUnsupportedException(
                        "could not encode still asset ${asset.assetId} (${asset.name}) to PNG",
                    )
                }
            }
            if (!tmp.renameTo(file)) {
                tmp.copyTo(file, overwrite = true)
                tmp.delete()
            }
            return MaterializedStill(file, width, height)
        } catch (unsupported: ExportUnsupportedException) {
            throw unsupported
        } catch (error: Exception) {
            throw ExportUnsupportedException(
                "still asset ${asset.assetId} (${asset.name}) could not be materialized as a still image: ${error.message}",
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
}
