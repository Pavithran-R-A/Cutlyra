package app.cutlyra.editor.backup

import android.content.Context
import android.net.Uri
import android.os.StatFs
import android.provider.OpenableColumns
import app.cutlyra.editor.export.ExportStoragePreflight
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import java.io.EOFException
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.io.InterruptedIOException
import java.io.InputStream
import java.io.OutputStream
import java.security.MessageDigest
import java.util.Locale
import java.util.UUID
import java.util.zip.ZipEntry
import java.util.zip.ZipInputStream
import java.util.zip.ZipOutputStream

/**
 * The native half of the project-backup archive (GitHub #35 / Linear PAV-51).
 *
 * This mirrors the TypeScript reference format in
 * `packages/editor-core/src/services/backup/archive-format.ts` exactly, so an
 * archive written on Android can be read by the web build (and vice versa):
 *
 *   manifest.json                          the versioned ArchiveManifest
 *   data/<enc(projectId)>/project.json     the SerializedProject
 *   data/<enc(projectId)>/media/<enc(assetId)>/<role><ext>   media files
 *
 * The media BYTES never cross the bridge (plan §2.2) — this module reads them
 * directly from native custody (`noBackupFilesDir/<subdir>/…`), SHA-256-hashes
 * each while streaming it into the container, and writes to a SAF
 * `content://` destination. Restore is the mirror: it verifies EVERY entry's
 * SHA-256 before committing anything, extracts media to FRESH custody paths
 * (staging dir → atomic rename) so a restore never overwrites an existing
 * file, and returns the fresh-path map for JS to persist.
 *
 * Interrupted-operation recovery: export writes to a temp sibling and only
 * the completed ZIP is copied to the SAF destination; import extracts to a
 * `restore-staging/` dir and only moves files into `media/` after every hash
 * verifies. A crash mid-operation leaves at worst a temp/staging dir that the
 * next import cleans up — never a half-written archive the app would accept.
 *
 * The SAF document itself is created by the system picker BEFORE we write a
 * single byte, so a failed export used to strand a 0-byte (or half-copied)
 * `.cutlyra-backup` in the user's folder. GitHub #37: on failure the
 * destination is deleted when [ArchiveDestination] can prove it was created
 * empty by this operation's picker, and the thrown message states plainly
 * whether that file was removed or is still there.
 */
object BackupArchive {

	class ArchiveException(val code: String, message: String, cause: Throwable? = null) :
		RuntimeException(message, cause)

	private const val MANIFEST_ENTRY = "manifest.json"
	private const val COPY_BUFFER_BYTES = 64 * 1024
	private const val STAGING_SUBDIR = "restore-staging"
	private const val FORMAT = "cutlyra-backup"
	private const val FORMAT_VERSION = 1

	// Hard limits for untrusted archive import (D-019). Checked against ACTUAL
	// decompressed bytes while streaming, not ZIP metadata.
	// Rationale: 100k entries bounds map work; 4 GiB/entry allows a long source
	// video; 16 GiB total bounds aggregate pressure; 16 MiB manifest and 64 MiB
	// project.json are generous caps for small JSON payloads.
	internal const val MAX_ENTRY_COUNT: Int = 100_000
	internal const val MAX_ENTRY_BYTES: Long = 4L * 1024L * 1024L * 1024L
	internal const val MAX_TOTAL_BYTES: Long = 16L * 1024L * 1024L * 1024L
	internal const val MAX_MANIFEST_BYTES: Long = 16L * 1024L * 1024L
	internal const val MAX_PROJECT_JSON_BYTES: Long = 64L * 1024L * 1024L

	data class Limits(
		val maxEntryCount: Int = MAX_ENTRY_COUNT,
		val maxEntryBytes: Long = MAX_ENTRY_BYTES,
		val maxTotalBytes: Long = MAX_TOTAL_BYTES,
		val maxManifestBytes: Long = MAX_MANIFEST_BYTES,
		val maxProjectJsonBytes: Long = MAX_PROJECT_JSON_BYTES,
	)

	// ---------------------------------------------------------------------
	// Storage admission (D-025)
	// ---------------------------------------------------------------------

	/**
	 * Free storage below which a restore must never take the device. Shared
	 * with [ExportStoragePreflight] (16 MiB) so every bulk media writer on the
	 * `/data` partition keeps the same headroom for the filesystem, the project
	 * record that JS persists right after import, and other apps.
	 */
	internal const val IMPORT_RESERVE_BYTES: Long = ExportStoragePreflight.RESERVE_BYTES

	/** How many extracted bytes may be written between two live free-space checks. */
	internal const val IMPORT_STREAM_CHECK_BYTES: Long = 4L * 1024L * 1024L

	/**
	 * Injectable source of free bytes on the filesystem that holds a directory.
	 * Production uses [DeviceStorageCapacity]; tests inject a fake so low-storage
	 * behaviour is exercised without filling a real device.
	 */
	fun interface StorageCapacity {
		fun availableBytes(directory: File): Long
	}

	/**
	 * Real free-space probe for the partition that holds the restore staging
	 * area. `StatFs.availableBytes` is what the kernel will actually let a
	 * non-root process allocate (it excludes root-reserved blocks), unlike
	 * `File.usableSpace`, which is kept only as a fallback. If neither probe
	 * answers, capacity is reported as unbounded rather than blocking a recovery
	 * path on a device whose filesystem cannot be queried.
	 */
	object DeviceStorageCapacity : StorageCapacity {
		override fun availableBytes(directory: File): Long {
			val stat = runCatching { StatFs(directory.absolutePath).availableBytes }.getOrNull()
			if (stat != null) return stat.coerceAtLeast(0L)
			return runCatching { directory.usableSpace }.getOrDefault(Long.MAX_VALUE).coerceAtLeast(0L)
		}
	}

	/**
	 * Bytes that must be free before extraction starts for an archive whose
	 * on-disk (compressed) size is [archiveBytes]. Peak usage is:
	 *
	 *   staged extraction (sum of extracted entries, each block-rounded on disk)
	 *   + final custody files (the SAME bytes: commit is a rename within
	 *     noBackupFilesDir, so staging and final custody never hold duplicate
	 *     copies at once)
	 *   + [IMPORT_RESERVE_BYTES] headroom.
	 *
	 * The compressed archive is the only size available before reading it, and
	 * is a lower bound for ordinary deflate/stored archives; it is deliberately
	 * NOT treated as the authoritative extracted size. [importFromStream]
	 * additionally enforces the shared reserve against ACTUAL bytes written and
	 * the D-019 caps against ACTUAL decompressed bytes, so a highly compressed
	 * archive (or one that lies about sizes) is aborted safely mid-extraction.
	 * Saturates at [Long.MAX_VALUE] instead of overflowing.
	 */
	internal fun importRequiredBytes(archiveBytes: Long): Long {
		val bytes = archiveBytes.coerceAtLeast(0L)
		if (bytes > Long.MAX_VALUE - IMPORT_RESERVE_BYTES) return Long.MAX_VALUE
		return bytes + IMPORT_RESERVE_BYTES
	}

	/**
	 * User-facing refusal detail for the preflight, or `null` when [freeBytes]
	 * covers [requiredBytes]. The JS layer prefixes this with "There is not
	 * enough free storage to restore this archive." (see describeBackupError in
	 * apps/mobile/src/app/backup.ts), so this detail only states the numbers and
	 * the action.
	 */
	internal fun importStorageRefusal(freeBytes: Long, requiredBytes: Long): String? {
		if (freeBytes >= requiredBytes) return null
		return "${toWholeMegabytes(freeBytes)} MB available, " +
			"${toWholeMegabytes(requiredBytes)} MB needed. Free some space and try again."
	}

	/** Detail for a restore aborted because live free space fell below the reserve. */
	internal fun streamingStorageMessage(freeBytes: Long): String =
		"Free storage dropped below the ${toWholeMegabytes(IMPORT_RESERVE_BYTES)} MB safety margin " +
			"while extracting (${toWholeMegabytes(freeBytes)} MB available). Free some space and try again."

	/** Ceiling division to whole MiB, saturating for absurd values. */
	internal fun toWholeMegabytes(bytes: Long): Long {
		if (bytes <= 0L) return 0L
		val mib = 1_048_576L
		if (bytes > Long.MAX_VALUE - (mib - 1L)) return Long.MAX_VALUE / mib + 1L
		return (bytes + (mib - 1L)) / mib
	}

	/** True when [error] (or any cause) is a filesystem out-of-space/quota failure. */
	internal fun isOutOfSpace(error: Throwable): Boolean {
		var current: Throwable? = error
		var depth = 0
		while (current != null && depth < 8) {
			val message = current.message?.lowercase(Locale.ROOT).orEmpty()
			if (
				message.contains("enospc") ||
				message.contains("no space left on device") ||
				message.contains("edquot") ||
				message.contains("disk quota exceeded") ||
				message.contains("not enough space on the disk")
			) {
				return true
			}
			current = current.cause
			depth++
		}
		return false
	}

	/**
	 * Staging directories owned by imports running in THIS process. The cleanup
	 * at the start of an import removes only directories not in this set, so a
	 * crash orphan is reclaimed on the next run while a concurrent import's
	 * staging files are never deleted out from under it.
	 */
	private val stagingLock = Any()
	private val activeStagingDirs = HashSet<String>()

	/**
	 * Live free-space gate for streaming extraction. It meters writes in
	 * "authorized" chunks: a fresh [StorageCapacity.availableBytes] probe is
	 * taken whenever the current authorization is used up, and only the bytes
	 * that can be written while keeping [reserveBytes] free are authorized
	 * (`min(IMPORT_STREAM_CHECK_BYTES, free - reserve)`). Writes are at most
	 * [COPY_BUFFER_BYTES] each, so extraction can never spend the reserve, even
	 * when the archive's compressed size under-reports what it expands to or
	 * another process consumes space mid-restore. Probes therefore happen every
	 * 4 MiB under normal conditions and more often as free space approaches the
	 * reserve.
	 */
	internal class StreamingStorageGate(
		private val storage: StorageCapacity,
		private val destination: File,
		private val reserveBytes: Long = IMPORT_RESERVE_BYTES,
		private val maxAuthorizationBytes: Long = IMPORT_STREAM_CHECK_BYTES,
	) {
		private var authorizedBytes = 0L

		/** Must be called BEFORE writing [chunkBytes]; throws INSUFFICIENT_STORAGE. */
		fun beforeWrite(chunkBytes: Long) {
			val needed = chunkBytes.coerceAtLeast(0L)
			if (needed <= authorizedBytes) return
			val available = storage.availableBytes(destination)
			// Overflow-safe: if available is Long.MAX_VALUE (unknown capacity),
			// available - reserve stays huge and the authorization is capped.
			val safeToWrite = if (available <= reserveBytes) 0L else available - reserveBytes
			if (safeToWrite < needed) {
				throw ArchiveException("INSUFFICIENT_STORAGE", streamingStorageMessage(available))
			}
			authorizedBytes = minOf(maxAuthorizationBytes.coerceAtLeast(needed), safeToWrite)
		}

		/** Must be called after [chunkBytes] were actually written. */
		fun onWritten(chunkBytes: Long) {
			authorizedBytes -= chunkBytes.coerceAtLeast(0L)
			if (authorizedBytes < 0L) authorizedBytes = 0L
		}
	}

	// ---------------------------------------------------------------------
	// Export
	// ---------------------------------------------------------------------

	/** One media descriptor as JS sent it over the bridge (JSON-only). */
	data class MediaDescriptor(
		val assetId: String,
		val proxyPath: String?,
		val sourcePath: String?,
		val thumbnailPath: String?,
		val name: String,
		val type: String,
		val sizeBytes: Long,
		val lastModified: Long,
		val width: Int?,
		val height: Int?,
		val duration: Double?,
		val fps: Double?,
		val hasAudio: Boolean?,
		val sourceRotationDegrees: Int?,
		val sourceWidth: Int?,
		val sourceHeight: Int?,
		/** Animated-GIF timing; frame FILES travel separately in [gifFrames]. */
		val gif: GifMetadata? = null,
		/** Custody-relative PNG paths of the decoded GIF frames, in order. */
		val gifFrames: List<String> = emptyList(),
		/** Freeze Frame provenance for a generated still. */
		val freezeFrame: FreezeFrameBlock? = null,
	) {
		data class GifMetadata(
			val width: Int,
			val height: Int,
			val loopCount: Int,
			val frameDelaysMs: List<Double>,
		)

		data class FreezeFrameBlock(
			val sourceElementId: String,
			val sourceMediaId: String,
			val sourceTimestampMicros: Long,
			val holdDurationMicros: Long,
			val width: Int,
			val height: Int,
			val capturedAt: String,
		)
	}

	/**
	 * Assembles a complete archive and writes it to [destinationUri]. Returns
	 * the authoritative manifest JSON (with the SHA-256 values computed here).
	 * Throws [ArchiveException] with code `IO_ERROR` on any read/write failure
	 * — the caller (NativeBridgePlugin) maps it to a Capacitor rejection.
	 *
	 * GitHub #37: [destinationOwnership] records whether the SAF document was
	 * created empty by this operation's picker. On any failure the destination
	 * is cleaned up when that ownership is proven (and only then), and the
	 * thrown message says plainly whether the leftover file was removed or is
	 * still sitting in the user's folder.
	 */
	fun export(
		context: Context,
		destinationUri: Uri,
		projectJson: String,
		media: List<MediaDescriptor>,
		appVersion: String,
		destinationOwnership: ArchiveDestination.Ownership = ArchiveDestination.Ownership.UNKNOWN,
	): JSONObject {
		val custodyRoot = context.noBackupFilesDir
		val projectId = readProjectId(projectJson)
		val projectPath = "data/${UriComponent.encode(projectId)}/project.json"

		// Build the ZIP in memory (project + media are bounded by device
		// storage; streaming straight to SAF is fine too, but building here
		// lets us hash everything and only touch SAF once complete).
		val tmpFile = File.createTempFile("cutlyra-archive-", ".zip", context.cacheDir)
		try {
			val projectBytes = projectJson.toByteArray(Charsets.UTF_8)
			val projectSha = sha256Hex(projectBytes)

			val assetJson = JSONArray()
			lateinit var manifest: JSONObject

			ZipOutputStream(tmpFile.outputStream().buffered()).use { zip ->
				// Project JSON entry.
				zip.putNextEntry(ZipEntry(projectPath))
				zip.write(projectBytes)
				zip.closeEntry()

				for (desc in media) {
					val filesArr = JSONArray()
					val roles = listOf(
						Triple("proxy", desc.proxyPath, extensionOf(desc.proxyPath, desc.name, desc.type)),
						Triple("source", desc.sourcePath, extensionOf(desc.sourcePath, desc.name, desc.type)),
						Triple("thumbnail", desc.thumbnailPath, ".jpg"),
					)
					for ((role, relPath, ext) in roles) {
						if (relPath == null) continue
						val abs = File(custodyRoot, relPath)
						if (!abs.isFile) continue
						val entryPath =
							"data/${UriComponent.encode(projectId)}/media/${UriComponent.encode(desc.assetId)}/${role}${ext}"
						val (sha, size) = writeEntry(zip, entryPath, abs)
						val fileObj = JSONObject()
						fileObj.put("role", role)
						fileObj.put("path", entryPath)
						fileObj.put("sizeBytes", size)
						fileObj.put("sha256", sha)
						fileObj.put("extension", ext)
						filesArr.put(fileObj)
					}
					// Decoded GIF frames: one entry per frame, all-or-nothing. A
					// partially present frame set would restore into metadata whose
					// frame count no longer matches its delays, so an incomplete set
					// is archived as timing only — the same shape an archive written
					// before frames were archived has.
					if (
						desc.gif != null &&
						desc.gifFrames.isNotEmpty() &&
						desc.gifFrames.all { File(custodyRoot, it).isFile }
					) {
						val gifPrefix =
							"data/${UriComponent.encode(projectId)}/media/${UriComponent.encode(desc.assetId)}/gif"
						desc.gifFrames.forEachIndexed { index, relPath ->
							val entryPath = "$gifPrefix/frame-%03d.png".format(index)
							val (sha, size) = writeEntry(zip, entryPath, File(custodyRoot, relPath))
							val fileObj = JSONObject()
							fileObj.put("role", "gif")
							fileObj.put("path", entryPath)
							fileObj.put("sizeBytes", size)
							fileObj.put("sha256", sha)
							fileObj.put("extension", ".png")
							fileObj.put("frameIndex", index)
							filesArr.put(fileObj)
						}
					}
					assetJson.put(assetToJson(desc, filesArr))
				}

				// Manifest written LAST so its hashes reflect everything; it is
				// also what gets returned to JS below (one build, not two).
				manifest = buildManifest(projectId, projectJson, projectPath, projectSha, assetJson, appVersion)
				zip.putNextEntry(ZipEntry(MANIFEST_ENTRY))
				zip.write(manifest.toString().toByteArray(Charsets.UTF_8))
				zip.closeEntry()
			}

			// Copy the finished ZIP to the SAF destination. A failure here
			// leaves the temp file (cleaned below) and never a partial SAF doc
			// the app would later accept — and because the SAF document itself
			// was created empty by the picker, it is removed in the catch below.
			tmpFile.inputStream().use { input ->
				context.contentResolver.openOutputStream(destinationUri, "wt")?.use { out ->
					copy(input, out)
				} ?: throw ArchiveException("IO_ERROR", "contentResolver.openOutputStream returned null for $destinationUri")
			}

			return manifest
		} catch (e: ArchiveException) {
			throw withDestinationCleanup(e, context, destinationUri, destinationOwnership)
		} catch (e: Exception) {
			val wrapped = ArchiveException("IO_ERROR", "Archive export failed", e)
			throw withDestinationCleanup(wrapped, context, destinationUri, destinationOwnership)
		} finally {
			tmpFile.delete()
		}
	}

	/**
	 * Runs destination cleanup for a failed export and rewrites the message so
	 * the caller learns what was left behind. Never converts a failure into a
	 * success and never swallows the original cause or its error code.
	 */
	private fun withDestinationCleanup(
		failure: ArchiveException,
		context: Context,
		destinationUri: Uri,
		ownership: ArchiveDestination.Ownership,
	): ArchiveException {
		val outcome = ArchiveDestination.cleanup(
			uri = destinationUri.toString(),
			ownership = ownership,
			ops = ContentResolverDocumentOps(context),
		)
		return ArchiveException(
			failure.code,
			ArchiveDestination.describeFailure(failure.message ?: "Archive export failed", ownership, outcome),
			failure,
		)
	}

	/** [ArchiveDestination.DocumentOps] over the real SAF provider. */
	private class ContentResolverDocumentOps(private val context: Context) : ArchiveDestination.DocumentOps {
		override fun deleteDocument(uri: String): Boolean =
			android.provider.DocumentsContract.deleteDocument(context.contentResolver, android.net.Uri.parse(uri))
	}

	// ---------------------------------------------------------------------
	// Import
	// ---------------------------------------------------------------------

	data class RestoredFile(
		val assetId: String,
		val role: String,
		val newPath: String,
		val sha256: String,
		/** `gif` role only: the frame's index in the archived frame order. */
		val frameIndex: Int? = null,
	)

	data class ImportResult(
		val manifest: JSONObject,
		val projectJson: String,
		val restoredFiles: List<RestoredFile>,
	)

	/**
	 * Reads the archive at [sourceUri], verifies EVERY entry's SHA-256 against
	 * the manifest, extracts media to FRESH custody paths, and returns the
	 * manifest + project JSON + restore map. Throws [ArchiveException] with
	 * code `CORRUPT_ARCHIVE` on any integrity failure (nothing committed) or
	 * `UNSUPPORTED_FORMAT` for an unknown formatVersion.
	 */
	fun import(
		context: Context,
		sourceUri: Uri,
		limits: Limits = Limits(),
		storage: StorageCapacity = DeviceStorageCapacity,
	): ImportResult {
		val custodyRoot = context.noBackupFilesDir
		val estimatedArchiveBytes = archiveSizeHint(context, sourceUri)
		val input = context.contentResolver.openInputStream(sourceUri)
			?: throw ArchiveException("IO_ERROR", "contentResolver.openInputStream returned null for $sourceUri")
		return input.use { stream ->
			importFromStream(
				custodyRoot = custodyRoot,
				source = stream,
				limits = limits,
				storage = storage,
				estimatedArchiveBytes = estimatedArchiveBytes,
			)
		}
	}

	/**
	 * Android-free core of [import] so the full extraction lifecycle, storage
	 * admission, rollback and cleanup can be exercised by plain JVM regression
	 * tests with an injected [StorageCapacity] and an in-memory archive stream.
	 * [estimatedArchiveBytes] is the archive's on-disk (compressed) size, or 0
	 * when the source cannot report it.
	 */
	internal fun importFromStream(
		custodyRoot: File,
		source: InputStream,
		limits: Limits = Limits(),
		storage: StorageCapacity = DeviceStorageCapacity,
		estimatedArchiveBytes: Long = 0L,
	): ImportResult {
		// Phase 0 (D-025): storage admission BEFORE creating any staging
		// directory or extracting a single byte. The compressed size is only an
		// opening estimate; the live reserve check below is the authoritative
		// guard against archives that expand far beyond it.
		val requiredBytes = importRequiredBytes(estimatedArchiveBytes)
		val availableBytes = storage.availableBytes(custodyRoot)
		importStorageRefusal(availableBytes, requiredBytes)?.let { detail ->
			throw ArchiveException("INSUFFICIENT_STORAGE", detail)
		}
		if (Thread.currentThread().isInterrupted) {
			throw ArchiveException("IO_ERROR", "Archive import was cancelled before extraction started")
		}

		val stagingRoot = File(custodyRoot, STAGING_SUBDIR)
		val staging = File(stagingRoot, UUID.randomUUID().toString())
		registerStaging(stagingRoot, staging)
		try {
			// Phase 1: stream every entry to disk with bounded buffers, enforcing
			// entry-count, per-entry, and aggregate size caps against ACTUAL
			// decompressed bytes (never ZIP metadata alone). Reject duplicates
			// and unsafe paths before any extraction.
			val staged = LinkedHashMap<String, File>()
			var entryCount = 0
			var totalBytes = 0L
			val buffer = ByteArray(COPY_BUFFER_BYTES)
			val storageGate = StreamingStorageGate(storage, custodyRoot)
			ZipInputStream(source.buffered()).use { zip ->
				while (true) {
					val entry = zip.nextEntry ?: break
					if (entry.isDirectory) {
						zip.closeEntry()
						continue
					}
					val name = entry.name
					verifySafePath(name)
					if (name.isEmpty()) {
						throw ArchiveException("CORRUPT_ARCHIVE", "Empty archive entry name")
					}
					if (staged.containsKey(name)) {
						throw ArchiveException("CORRUPT_ARCHIVE", "Duplicate archive entry: $name")
					}
					entryCount++
					if (entryCount > limits.maxEntryCount) {
						throw ArchiveException("CORRUPT_ARCHIVE", "Archive has too many entries (limit ${limits.maxEntryCount})")
					}
					val stagedFile = File(staging, "entry-$entryCount")
					var entryBytes = 0L
					FileOutputStream(stagedFile).use { out ->
						while (true) {
							// Cooperative cancellation: if the worker thread is
							// interrupted (app/OS teardown, caller cancellation),
							// stop extracting; the finally block removes staging.
							if (Thread.currentThread().isInterrupted) {
								throw InterruptedIOException("Archive import was interrupted while extracting $name")
							}
							val read = zip.read(buffer)
							if (read == -1) break
							if (entryBytes > limits.maxEntryBytes - read) {
								throw ArchiveException("CORRUPT_ARCHIVE", "Archive entry $name exceeds the per-entry size limit")
							}
							val newEntryBytes = entryBytes + read
							if (totalBytes > limits.maxTotalBytes - newEntryBytes) {
								throw ArchiveException("CORRUPT_ARCHIVE", "Archive exceeds the total uncompressed size limit")
							}
							// Live guard against ACTUAL decompressed bytes: a highly
							// compressed archive or a misleading size hint must never
							// consume the shared reserve. Probes are metered, so this
							// is a comparison on most chunks and a StatFs at most every
							// IMPORT_STREAM_CHECK_BYTES (less near the reserve).
							storageGate.beforeWrite(read.toLong())
							out.write(buffer, 0, read)
							storageGate.onWritten(read.toLong())
							entryBytes = newEntryBytes
						}
					}
					totalBytes += entryBytes
					staged[name] = stagedFile
					zip.closeEntry()
				}
			}

			// Phase 2: manifest (size-capped, parsed from staged file).
			val manifestFile = staged[MANIFEST_ENTRY]
				?: throw ArchiveException("CORRUPT_ARCHIVE", "Archive is missing manifest.json")
			if (manifestFile.length() > limits.maxManifestBytes) {
				throw ArchiveException("CORRUPT_ARCHIVE", "Archive manifest is too large")
			}
			val manifestBytes = manifestFile.readBytes()
			val manifest = JSONObject(String(manifestBytes, Charsets.UTF_8))
			validateManifest(manifest)

			val projects = manifest.getJSONArray("projects")
			if (projects.length() != 1) {
				throw ArchiveException("UNSUPPORTED_FORMAT", "Expected exactly one project per archive")
			}
			val project = projects.getJSONObject(0)
			val projectEntry = project.getJSONObject("projectEntry")
			val projectPath = projectEntry.getString("path")
			verifySafePath(projectPath)
			val projectStaged = staged[projectPath]
				?: throw ArchiveException("CORRUPT_ARCHIVE", "Archive is missing declared entry $projectPath")
			val expectedProjectSha = projectEntry.getString("sha256")
			val expectedProjectSize = projectEntry.getLong("sizeBytes")
			verifyStagedFile(projectStaged, projectPath, expectedProjectSha, expectedProjectSize, limits.maxProjectJsonBytes)
			val projectJson = String(projectStaged.readBytes(), Charsets.UTF_8)

			// Phase 3: verify every declared media entry. Nothing is created in
			// final custody until EVERY entry has verified, so an integrity or
			// storage failure cannot leave orphan media or directories behind.
			val mediaDir = File(custodyRoot, "media")
			val restored = mutableListOf<RestoredFile>()
			val pendingMoves = mutableListOf<Pair<File, File>>()
			val gifDirs = HashMap<String, String>()
			val gifTargetDirs = LinkedHashSet<String>()
			val seenGifFrames = HashSet<String>()
			val assets = project.getJSONArray("assets")
			for (i in 0 until assets.length()) {
				val asset = assets.getJSONObject(i)
				val assetId = asset.getString("id")
				val files = asset.getJSONArray("files")
				for (j in 0 until files.length()) {
					val f = files.getJSONObject(j)
					val role = f.getString("role")
					val path = f.getString("path")
					verifySafePath(path)
					val stagedFile = staged[path]
						?: throw ArchiveException("CORRUPT_ARCHIVE", "Archive is missing declared entry $path")
					verifyStagedFile(stagedFile, path, f.getString("sha256"), f.getLong("sizeBytes"))
					val sha = f.getString("sha256")
					if (role == "gif") {
						val frameIndex = if (f.has("frameIndex")) f.optInt("frameIndex", -1) else -1
						if (frameIndex < 0) {
							throw ArchiveException(
								"CORRUPT_ARCHIVE",
								"GIF frame entry $path is missing its frame index",
							)
						}
						if (!seenGifFrames.add("$assetId#$frameIndex")) {
							throw ArchiveException(
								"CORRUPT_ARCHIVE",
								"Archive declares GIF frame $frameIndex of $assetId twice",
							)
						}
						val dir = gifDirs.getOrPut(assetId) { "gif/${UUID.randomUUID()}" }
						gifTargetDirs.add(dir)
						val gifFileName = "frame-%03d.png".format(frameIndex)
						pendingMoves.add(stagedFile to File(custodyRoot, "$dir/$gifFileName"))
						restored.add(
							RestoredFile(assetId, role, "$dir/$gifFileName", sha, frameIndex),
						)
					} else {
						val ext = f.optString("extension", ".bin")
						if (!isSafeExtension(ext)) {
							throw ArchiveException(
								"CORRUPT_ARCHIVE",
								"Unsafe archive file extension rejected",
							)
						}
						val newFileName = "${UUID.randomUUID()}$ext"
						pendingMoves.add(stagedFile to File(mediaDir, newFileName))
						restored.add(RestoredFile(assetId, role, "media/$newFileName", sha))
					}
				}
			}

			// Phase 4: commit. Every hash verified. Staging and final custody are
			// both under custodyRoot (one filesystem), so each commit is a rename
			// that is atomic and needs NO extra space. There is deliberately no
			// copy fallback: a copy would need a second full copy on the same
			// partition and could leave a partial file on a full disk. Any
			// failure here rolls back only the fresh files/directories created
			// by THIS attempt (UUID names), never existing projects.
			val createdGifDirs = mutableListOf<File>()
			val committedFiles = mutableListOf<File>()
			try {
				for (dir in gifTargetDirs) {
					val target = File(custodyRoot, dir)
					if (!target.exists()) {
						if (!target.mkdirs() && !target.isDirectory) {
							throw ArchiveException("IO_ERROR", "Could not create the GIF frame directory $dir")
						}
						createdGifDirs.add(target)
					}
				}
				if (pendingMoves.isNotEmpty() && !mediaDir.exists() && !mediaDir.mkdirs() && !mediaDir.isDirectory) {
					throw ArchiveException("IO_ERROR", "Could not create the restored media directory")
				}
				for ((src, dest) in pendingMoves) {
					if (!src.renameTo(dest)) {
						throw ArchiveException("IO_ERROR", "Could not finalize restored media file ${dest.name}")
					}
					committedFiles.add(dest)
				}
			} catch (e: Exception) {
				for (file in committedFiles) runCatching { file.delete() }
				for (dir in createdGifDirs.asReversed()) runCatching { dir.deleteRecursively() }
				throw e
			}

			return ImportResult(manifest, projectJson, restored)
		} catch (e: ArchiveException) {
			throw e
		} catch (e: java.util.zip.ZipException) {
			throw ArchiveException("CORRUPT_ARCHIVE", "Archive is damaged and could not be read", e)
		} catch (e: EOFException) {
			throw ArchiveException("CORRUPT_ARCHIVE", "Archive is truncated and could not be read", e)
		} catch (e: JSONException) {
			throw ArchiveException("CORRUPT_ARCHIVE", "Archive manifest is not valid JSON", e)
		} catch (e: IOException) {
			// A write that raced past the last live check (another process took
			// the remaining space, or block/inode accounting ran out) must surface
			// as the same actionable storage error the preflight produces.
			if (isOutOfSpace(e) || storageBelowReserve(storage, custodyRoot)) {
				val freeNow = runCatching { storage.availableBytes(custodyRoot) }.getOrDefault(0L)
				throw ArchiveException("INSUFFICIENT_STORAGE", streamingStorageMessage(freeNow), e)
			}
			throw ArchiveException("IO_ERROR", "Archive could not be read from or written to storage", e)
		} catch (e: Exception) {
			throw ArchiveException("IO_ERROR", "Archive import failed", e)
		} finally {
			releaseStaging(stagingRoot, staging)
		}
	}

	/**
	 * Creates this import's staging directory and reclaims leftovers from
	 * interrupted earlier runs. Only directories not owned by a live import in
	 * this process are removed, so concurrent restores can never delete each
	 * other's staged bytes.
	 */
	private fun registerStaging(stagingRoot: File, staging: File) {
		synchronized(stagingLock) {
			val rootReady = stagingRoot.isDirectory || stagingRoot.mkdirs() || stagingRoot.isDirectory
			val stagingReady = rootReady && (staging.isDirectory || staging.mkdirs() || staging.isDirectory)
			if (!stagingReady) {
				throw ArchiveException(
					"IO_ERROR",
					"Could not create the restore staging directory. Free some space and try again.",
				)
			}
			activeStagingDirs.add(staging.absolutePath)
			stagingRoot.listFiles()?.forEach { candidate ->
				if (candidate.absolutePath !in activeStagingDirs) {
					candidate.deleteRecursively()
				}
			}
		}
	}

	/**
	 * Removes only this attempt's staging directory. When no import is live in
	 * this process, any remaining entries (crash orphans that appeared
	 * concurrently) are swept as well.
	 */
	private fun releaseStaging(stagingRoot: File, staging: File) {
		synchronized(stagingLock) {
			activeStagingDirs.remove(staging.absolutePath)
			staging.deleteRecursively()
			if (activeStagingDirs.isEmpty()) {
				stagingRoot.listFiles()?.forEach { orphan -> orphan.deleteRecursively() }
				stagingRoot.delete()
			}
		}
	}

	private fun storageBelowReserve(storage: StorageCapacity, custodyRoot: File): Boolean =
		runCatching { storage.availableBytes(custodyRoot) < IMPORT_RESERVE_BYTES }.getOrDefault(false)

	/**
	 * The archive's on-disk size as reported by the picker/document provider, or
	 * its file length for `file://` sources. 0 means "unknown": the import then
	 * relies on the live streaming reserve check instead of an opening estimate.
	 */
	private fun archiveSizeHint(context: Context, uri: Uri): Long {
		if (uri.scheme == "file") {
			val path = uri.path
			if (!path.isNullOrEmpty()) {
				val len = runCatching { File(path).length() }.getOrDefault(0L)
				if (len > 0L) return len
			}
		}
		val fromProvider = runCatching {
			context.contentResolver.query(uri, arrayOf(OpenableColumns.SIZE), null, null, null)?.use { cursor ->
				if (!cursor.moveToFirst()) return@use null
				val index = cursor.getColumnIndex(OpenableColumns.SIZE)
				if (index < 0 || cursor.isNull(index)) null else cursor.getLong(index)
			}
		}.getOrNull()
		if (fromProvider != null && fromProvider > 0L) return fromProvider
		val fromDescriptor = runCatching {
			context.contentResolver.openAssetFileDescriptor(uri, "r")?.use { afd ->
				afd.length.takeIf { it > 0L }
			}
		}.getOrNull()
		return fromDescriptor ?: 0L
	}

	// ---------------------------------------------------------------------
	// Helpers
	// ---------------------------------------------------------------------

	private fun buildManifest(
		projectId: String,
		projectJson: String,
		projectPath: String,
		projectSha: String,
		assets: JSONArray,
		appVersion: String,
	): JSONObject {
		val projectEntry = JSONObject()
		projectEntry.put("path", projectPath)
		projectEntry.put("sizeBytes", projectJson.toByteArray(Charsets.UTF_8).size.toLong())
		projectEntry.put("sha256", projectSha)
		val archivedProject = JSONObject()
		archivedProject.put("id", projectId)
		archivedProject.put("name", readProjectName(projectJson))
		archivedProject.put("projectEntry", projectEntry)
		archivedProject.put("assets", assets)
		val projects = JSONArray()
		projects.put(archivedProject)
		val manifest = JSONObject()
		manifest.put("format", FORMAT)
		manifest.put("formatVersion", FORMAT_VERSION)
		manifest.put("appVersion", appVersion)
		manifest.put("createdAt", java.time.Instant.now().toString())
		manifest.put("projects", projects)
		return manifest
	}

	private fun assetToJson(desc: MediaDescriptor, files: JSONArray): JSONObject {
		val o = JSONObject()
		o.put("id", desc.assetId)
		o.put("name", desc.name)
		o.put("type", desc.type)
		o.put("sizeBytes", desc.sizeBytes)
		o.put("lastModified", desc.lastModified)
		desc.width?.let { o.put("width", it) }
		desc.height?.let { o.put("height", it) }
		desc.duration?.let { o.put("duration", it) }
		desc.fps?.let { o.put("fps", it) }
		desc.hasAudio?.let { o.put("hasAudio", it) }
		desc.sourceRotationDegrees?.let { o.put("sourceRotationDegrees", it) }
		desc.sourceWidth?.let { o.put("sourceWidth", it) }
		desc.sourceHeight?.let { o.put("sourceHeight", it) }
		// Timing only: the frame FILES are separate entries, so a restored
		// project never inherits this device's custody paths.
		desc.gif?.let { gif ->
			val gifObj = JSONObject()
			gifObj.put("width", gif.width)
			gifObj.put("height", gif.height)
			gifObj.put("loopCount", gif.loopCount)
			val delays = JSONArray()
			for (delay in gif.frameDelaysMs) delays.put(delay)
			gifObj.put("frameDelaysMs", delays)
			o.put("gif", gifObj)
		}
		desc.freezeFrame?.let { freeze ->
			val freezeObj = JSONObject()
			freezeObj.put("sourceElementId", freeze.sourceElementId)
			freezeObj.put("sourceMediaId", freeze.sourceMediaId)
			freezeObj.put("sourceTimestampMicros", freeze.sourceTimestampMicros)
			freezeObj.put("holdDurationMicros", freeze.holdDurationMicros)
			freezeObj.put("width", freeze.width)
			freezeObj.put("height", freeze.height)
			freezeObj.put("capturedAt", freeze.capturedAt)
			o.put("freezeFrame", freezeObj)
		}
		o.put("files", files)
		return o
	}

	/** Streams [file] into [zip] at [entryPath], returning (sha256, size). */
	private fun writeEntry(zip: ZipOutputStream, entryPath: String, file: File): Pair<String, Long> {
		val digest = MessageDigest.getInstance("SHA-256")
		var size = 0L
		zip.putNextEntry(ZipEntry(entryPath))
		FileInputStream(file).use { input ->
			val buffer = ByteArray(COPY_BUFFER_BYTES)
			while (true) {
				val read = input.read(buffer)
				if (read == -1) break
				digest.update(buffer, 0, read)
				zip.write(buffer, 0, read)
				size += read
			}
		}
		zip.closeEntry()
		return Pair(digest.digest().joinToString("") { "%02x".format(it) }, size)
	}

	private fun verifyStagedFile(
		file: File,
		path: String,
		expectedSha: String,
		expectedSize: Long,
		maxBytes: Long = MAX_ENTRY_BYTES,
	) {
		verifySafePath(path)
		if (expectedSize < 0 || expectedSize > maxBytes) {
			throw ArchiveException(
				"CORRUPT_ARCHIVE",
				"Archive entry $path declares an unsupported size",
			)
		}
		val actualSize = file.length()
		if (actualSize != expectedSize) {
			throw ArchiveException(
				"CORRUPT_ARCHIVE",
				"Size mismatch for $path: manifest says $expectedSize, archive holds $actualSize",
			)
		}
		val actual = sha256HexFile(file)
		if (actual != expectedSha) {
			throw ArchiveException("CORRUPT_ARCHIVE", "SHA-256 mismatch for $path: archive is corrupt or tampered")
		}
	}

	private fun sha256HexFile(file: File): String {
		val digest = MessageDigest.getInstance("SHA-256")
		FileInputStream(file).use { input ->
			val buffer = ByteArray(COPY_BUFFER_BYTES)
			while (true) {
				val read = input.read(buffer)
				if (read == -1) break
				digest.update(buffer, 0, read)
			}
		}
		return digest.digest().joinToString("") { "%02x".format(it) }
	}

	private fun validateManifest(m: JSONObject) {
		if (m.optString("format") != FORMAT) {
			throw ArchiveException("CORRUPT_ARCHIVE", "Unrecognized archive format marker")
		}
		if (m.optInt("formatVersion", -1) != FORMAT_VERSION) {
			throw ArchiveException(
				"UNSUPPORTED_FORMAT",
				"Archive format version ${m.optInt("formatVersion")} is not supported (expected $FORMAT_VERSION)",
			)
		}
		if (m.opt("appVersion") !is String) {
			throw ArchiveException("CORRUPT_ARCHIVE", "Invalid archive manifest: missing appVersion")
		}
		if (m.opt("createdAt") !is String) {
			throw ArchiveException("CORRUPT_ARCHIVE", "Invalid archive manifest: missing createdAt")
		}
		if (!m.has("projects") || m.get("projects") !is JSONArray) {
			throw ArchiveException("CORRUPT_ARCHIVE", "Invalid archive manifest: projects must be an array")
		}
	}

	/**
	 * The manifest `extension` is appended to a generated media file name during
	 * import. A crafted archive must not be able to turn it into an absolute
	 * path or a directory escape (path separators / NUL). Legitimate archives
	 * carry a leading dot plus at most a few characters (writer caps at 6); the
	 * 16-character bound keeps older unusual extensions readable.
	 */
	internal fun isSafeExtension(extension: String): Boolean =
		extension.length in 2..16 &&
			extension.startsWith(".") &&
			extension.none { it == '/' || it == '\\' || it == '\u0000' }

	internal fun verifySafePath(path: String) {
		// Zip-slip guard: reject any path that could escape the extraction root.
		if (path.isEmpty()) {
			throw ArchiveException("CORRUPT_ARCHIVE", "Unsafe archive path rejected: $path")
		}
		if (path.length > 4096) {
			throw ArchiveException("CORRUPT_ARCHIVE", "Unsafe archive path rejected: $path")
		}
		if (path.contains("\u0000") || path.contains("\\") || path.startsWith("/")) {
			throw ArchiveException("CORRUPT_ARCHIVE", "Unsafe archive path rejected: $path")
		}
		if (Regex("^[A-Za-z]:").containsMatchIn(path)) {
			throw ArchiveException("CORRUPT_ARCHIVE", "Unsafe archive path rejected: $path")
		}
		val segments = path.split("/")
		for (segment in segments) {
			if (segment == "." || segment == "..") {
				throw ArchiveException("CORRUPT_ARCHIVE", "Unsafe archive path rejected: $path")
			}
		}
		// Reject traversal even when not a clean segment ("a/../b").
		if (path.contains("..")) {
			throw ArchiveException("CORRUPT_ARCHIVE", "Unsafe archive path rejected: $path")
		}
	}

	private fun readProjectId(projectJson: String): String {
		return try {
			val id = JSONObject(projectJson).getJSONObject("metadata").getString("id")
			if (id.isBlank()) throw ArchiveException("CORRUPT_ARCHIVE", "project.json is missing metadata.id")
			id
		} catch (e: ArchiveException) {
			throw e
		} catch (e: Exception) {
			throw ArchiveException("CORRUPT_ARCHIVE", "project.json is not valid JSON", e)
		}
	}

	private fun readProjectName(projectJson: String): String {
		return try {
			JSONObject(projectJson).getJSONObject("metadata").optString("name", "")
		} catch (_: Exception) {
			""
		}
	}

	private fun extensionOf(relPath: String?, name: String, type: String): String {
		// Prefer the source file's own extension; fall back by type.
		val fromRel = relPath?.substringAfterLast('.', "")
		if (!fromRel.isNullOrBlank() && fromRel.length <= 5) return ".$fromRel"
		val fromName = name.substringAfterLast('.', "")
		if (fromName.isNotBlank() && fromName.length <= 5) return ".$fromName"
		return when (type) {
			"image" -> ".jpg"
			"audio" -> ".m4a"
			else -> ".mp4"
		}
	}

	private fun sha256Hex(bytes: ByteArray): String =
		MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

	private fun copy(input: InputStream, out: OutputStream) {
		val buffer = ByteArray(COPY_BUFFER_BYTES)
		while (true) {
			val read = input.read(buffer)
			if (read == -1) break
			out.write(buffer, 0, read)
		}
		out.flush()
	}
}
