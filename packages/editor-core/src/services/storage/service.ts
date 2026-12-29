import type { TProject, TProjectMetadata } from "@/project/types";
import { getProjectDurationFromScenes } from "@/timeline/scenes";
import type { MediaAsset } from "@/media/types";
import {
	resolveNativeMediaPath,
	salvageRelativeMediaPathFromStaleUrl,
} from "@/media/native-paths";
import { IndexedDBAdapter } from "./indexeddb-adapter";
import { OPFSAdapter } from "./opfs-adapter";
import {
	type StorageCapacityCheckResult,
	StorageQuotaExceededError,
	evaluateStorageCapacity,
	isStorageQuotaExceededError,
	readStorageQuotaStatus,
} from "./quota";
import type {
	MediaAssetData,
	StorageConfig,
	SerializedProject,
} from "./types";
import type { SavedSoundsData, SavedSound, SoundEffect } from "@/sounds/types";
import {
	migrations,
	runStorageMigrations,
} from "@/services/storage/migrations";
import type { TScene } from "@/timeline";
import { roundMediaTime } from "@/wasm";
import { serializeScene, deserializeScene } from "./scene-serialization";

/**
 * Every `mediaId` reachable in a serialized project record.
 *
 * Deliberately structural rather than typed: the point is to find references
 * wherever they live (scene tracks, overlays, keyframed elements, future
 * element kinds), because the caller uses this set to decide whether a media
 * namespace is safe to delete. A missed reference means deleting media another
 * project still uses.
 */
export function collectReferencedMediaIds({
	value,
	into = new Set<string>(),
}: {
	value: unknown;
	into?: Set<string>;
}): Set<string> {
	if (value === null || typeof value !== "object") return into;
	if (Array.isArray(value)) {
		for (const item of value) collectReferencedMediaIds({ value: item, into });
		return into;
	}
	// Own-property descriptors rather than Object.entries: entries widens to
	// `any` here (the value is only known to be an object), and the typed
	// descriptor keeps the recursion honest without an assertion.
	for (const key of Object.keys(value)) {
		const item = Object.getOwnPropertyDescriptor(value, key)?.value;
		if (key === "mediaId" && typeof item === "string" && item.length > 0) {
			into.add(item);
		} else {
			collectReferencedMediaIds({ value: item, into });
		}
	}
	return into;
}

class StorageService {
	private projectsAdapter: IndexedDBAdapter<SerializedProject>;
	private savedSoundsAdapter: IndexedDBAdapter<SavedSoundsData>;
	private config: StorageConfig;
	private migrationsPromise: Promise<void> | null = null;
	// Write-ahead queue for media cleanups that could not finish (D-045). Its
	// own database: adding a store to an existing DB at a fixed version never
	// triggers onupgradeneeded, so a store added to the projects DB would never
	// be created on an installed device.
	private mediaCleanupAdapter: IndexedDBAdapter<{ id: string }>;

	constructor() {
		this.config = {
			projectsDb: "video-editor-projects",
			mediaDb: "video-editor-media",
			savedSoundsDb: "video-editor-saved-sounds",
			version: 1,
		};

		this.projectsAdapter = new IndexedDBAdapter<SerializedProject>({
			dbName: this.config.projectsDb,
			storeName: "projects",
			version: this.config.version,
		});

		this.savedSoundsAdapter = new IndexedDBAdapter<SavedSoundsData>({
			dbName: this.config.savedSoundsDb,
			storeName: "saved-sounds",
			version: this.config.version,
		});

		this.mediaCleanupAdapter = new IndexedDBAdapter<{ id: string }>({
			dbName: "video-editor-maintenance",
			storeName: "pending-media-cleanup",
			version: this.config.version,
		});
	}

	private async ensureMigrations(): Promise<void> {
		if (this.migrationsPromise) {
			await this.migrationsPromise;
			return;
		}

		// Never cache a REJECTED attempt. A transient failure (a quota error
		// while listing projects, a blocked database) would otherwise reject
		// every later storage read for the rest of the process, leaving the app
		// with no project list at all and no way to delete the project that
		// caused it.
		const attempt = runStorageMigrations({ migrations }).then(() => undefined);
		this.migrationsPromise = attempt;
		try {
			await attempt;
		} catch (error) {
			if (this.migrationsPromise === attempt) {
				this.migrationsPromise = null;
			}
			throw error;
		}
	}

	private getProjectMediaAdapters({ projectId }: { projectId: string }) {
		const mediaMetadataAdapter = new IndexedDBAdapter<MediaAssetData>({
			dbName: `${this.config.mediaDb}-${projectId}`,
			storeName: "media-metadata",
			version: this.config.version,
		});

		const mediaAssetsAdapter = new OPFSAdapter(`media-files-${projectId}`);

		return { mediaMetadataAdapter, mediaAssetsAdapter };
	}

	async canStoreFile({
		size,
	}: {
		size: number;
	}): Promise<StorageCapacityCheckResult> {
		const quotaStatus = await readStorageQuotaStatus();
		return evaluateStorageCapacity({
			requiredBytes: size,
			quotaStatus,
		});
	}

	isQuotaExceededError({ error }: { error: unknown }): boolean {
		return isStorageQuotaExceededError({ error });
	}

	async saveProject({ project }: { project: TProject }): Promise<void> {
		const duration =
			project.metadata.duration ??
			getProjectDurationFromScenes({ scenes: project.scenes });
		const serializedScenes = project.scenes.map((scene) => serializeScene({ scene }));

		const serializedProject: SerializedProject = {
			metadata: {
				id: project.metadata.id,
				name: project.metadata.name,
				thumbnail: project.metadata.thumbnail,
				duration,
				createdAt: project.metadata.createdAt.toISOString(),
				updatedAt: project.metadata.updatedAt.toISOString(),
			},
			scenes: serializedScenes,
			currentSceneId: project.currentSceneId,
			settings: project.settings,
			version: project.version,
			timelineViewState: project.timelineViewState,
		};

		await this.projectsAdapter.set({
			key: project.metadata.id,
			value: serializedProject,
		});
	}

	async loadProject({
		id,
	}: {
		id: string;
	}): Promise<{ project: TProject } | null> {
		await this.ensureMigrations();
		const serializedProject = await this.projectsAdapter.get(id);

		if (!serializedProject) return null;

		if (
			typeof serializedProject !== "object" ||
			serializedProject === null ||
			typeof serializedProject.metadata !== "object" ||
			serializedProject.metadata === null
		) {
			console.warn(
				"[storage] Skipping malformed project entry (missing metadata):",
				{ id, entry: serializedProject },
			);
			return null;
		}

		const scenes = serializedProject.scenes?.map((scene) => deserializeScene({ scene })) ?? [];

		const project: TProject = {
			metadata: {
				id: serializedProject.metadata.id,
				name: serializedProject.metadata.name,
				thumbnail: serializedProject.metadata.thumbnail,
				duration: roundMediaTime({
					time:
						serializedProject.metadata.duration ??
						getProjectDurationFromScenes({ scenes }),
				}),
				createdAt: new Date(serializedProject.metadata.createdAt),
				updatedAt: new Date(serializedProject.metadata.updatedAt),
			},
			scenes,
			currentSceneId: serializedProject.currentSceneId || "",
			settings: serializedProject.settings,
			version: serializedProject.version,
			timelineViewState: serializedProject.timelineViewState,
		};

		return { project };
	}

	async loadAllProjects(): Promise<TProject[]> {
		const projectIds = await this.projectsAdapter.list();
		const projects: TProject[] = [];

		for (const id of projectIds) {
			const result = await this.loadProject({ id });
			if (result?.project) {
				projects.push(result.project);
			}
		}

		return projects.sort(
			(a, b) => b.metadata.updatedAt.getTime() - a.metadata.updatedAt.getTime(),
		);
	}

	async loadAllProjectsMetadata(): Promise<TProjectMetadata[]> {
		await this.ensureMigrations();
		const serializedProjects = await this.projectsAdapter.getAll();

		const metadata: TProjectMetadata[] = [];
		for (const serializedProject of serializedProjects) {
			if (
				typeof serializedProject !== "object" ||
				serializedProject === null ||
				typeof serializedProject.metadata !== "object" ||
				serializedProject.metadata === null
			) {
				console.warn(
					"[storage] Skipping malformed project entry (missing metadata):",
					serializedProject,
				);
				continue;
			}

			metadata.push({
				id: serializedProject.metadata.id,
				name: serializedProject.metadata.name,
				thumbnail: serializedProject.metadata.thumbnail,
				duration: roundMediaTime({
					time:
						serializedProject.metadata.duration ??
						getProjectDurationFromScenes({
							scenes: (serializedProject.scenes ?? []) as unknown as TScene[],
						}),
				}),
				createdAt: new Date(serializedProject.metadata.createdAt),
				updatedAt: new Date(serializedProject.metadata.updatedAt),
			});
		}

		return metadata.sort(
			(a, b) => b.updatedAt.getTime() - a.updatedAt.getTime(),
		);
	}

	async deleteProject({ id }: { id: string }): Promise<void> {
		await this.projectsAdapter.remove(id);
	}

	// -----------------------------------------------------------------------
	// Raw project/media accessors for the backup service (GitHub #35).
	//
	// These expose the SERIALIZED record (the exact JSON that goes into an
	// archive) rather than the hydrated TProject, because a backup must be a
	// lossless byte-level snapshot of what is persisted — re-serializing a
	// hydrated project could drift from the stored form. Import writes the
	// raw record back directly (after ID remapping), never through the
	// hydrate/re-serialize round trip.
	// -----------------------------------------------------------------------

	async getSerializedProject({ id }: { id: string }): Promise<SerializedProject | null> {
		await this.ensureMigrations();
		return this.projectsAdapter.get(id);
	}

	async putSerializedProject({
		project,
	}: {
		project: SerializedProject;
	}): Promise<void> {
		await this.projectsAdapter.set({
			key: project.metadata.id,
			value: project,
		});
	}

	async projectExists({ id }: { id: string }): Promise<boolean> {
		await this.ensureMigrations();
		return (await this.projectsAdapter.get(id)) !== null;
	}

	async listMediaAssetData({
		projectId,
	}: {
		projectId: string;
	}): Promise<MediaAssetData[]> {
		const { mediaMetadataAdapter } = this.getProjectMediaAdapters({ projectId });
		return mediaMetadataAdapter.getAll();
	}

	async putMediaAssetData({
		projectId,
		data,
	}: {
		projectId: string;
		data: MediaAssetData;
	}): Promise<void> {
		const { mediaMetadataAdapter } = this.getProjectMediaAdapters({ projectId });
		await mediaMetadataAdapter.set({ key: data.id, value: data });
	}

	/** Writes the OPFS file for a restored media asset. On web these are the
	 *  real bytes; on native-custody platforms they are the zero-byte stub
	 *  (the bytes live in native custody — see MediaAssetData.url). */
	async putMediaAssetFile({
		projectId,
		assetId,
		file,
	}: {
		projectId: string;
		assetId: string;
		file: File;
	}): Promise<void> {
		const { mediaAssetsAdapter } = this.getProjectMediaAdapters({ projectId });
		await mediaAssetsAdapter.set({ key: assetId, value: file });
	}

	async saveMediaAsset({
		projectId,
		mediaAsset,
	}: {
		projectId: string;
		mediaAsset: MediaAsset;
	}): Promise<void> {
		const { mediaMetadataAdapter, mediaAssetsAdapter } =
			this.getProjectMediaAdapters({ projectId });

		const metadata: MediaAssetData = {
			id: mediaAsset.id,
			name: mediaAsset.name,
			type: mediaAsset.type,
			size: mediaAsset.file.size,
			lastModified: mediaAsset.file.lastModified,
			width: mediaAsset.width,
			height: mediaAsset.height,
			duration: mediaAsset.duration,
			fps: mediaAsset.fps,
			hasAudio: mediaAsset.hasAudio,
			thumbnailUrl: mediaAsset.thumbnailUrl,
			ephemeral: mediaAsset.ephemeral,
			// Native-custody assets (zero-byte stub file) live behind their
			// converted proxy URL — persist it or reopened projects rehydrate
			// a dead object-URL-of-zero-bytes (found on device 2026-08-19).
			// Blob-backed assets get NO persisted url: their object URLs are
			// session-scoped and regenerated in loadMediaAsset. The absolute
			// url is only a same-install fallback — the durable identity is
			// the container-relative path (media/native-paths.ts).
			url: mediaAsset.file.size === 0 ? mediaAsset.url : undefined,
			nativeRelativePath: mediaAsset.nativeRelativePath,
			thumbnailNativeRelativePath: mediaAsset.thumbnailNativeRelativePath,
			sourceNativeRelativePath: mediaAsset.sourceNativeRelativePath,
			sourceRotationDegrees: mediaAsset.sourceRotationDegrees,
			sourceWidth: mediaAsset.sourceWidth,
			sourceHeight: mediaAsset.sourceHeight,
			// Real filmstrip frames (GitHub #54) — already custody-relative
			// in memory (that IS the durable form), so pass through as-is.
			thumbnailStrip: mediaAsset.thumbnailStrip,
			// The bundled-library fingerprint (GitHub #63) — pass through so the
			// same sound dedupes to one asset row after reopen/restore.
			librarySoundId: mediaAsset.librarySoundId,
			// Voiceover take marker — without it a reopened project's take
			// would look like an ordinary import and the custody sweep could
			// never tell which generated WAVs are takes.
			voiceoverTakeId: mediaAsset.voiceoverTakeId,
			// Animated-GIF timing + custody-relative frame paths. Without this
			// a reopened project would treat the GIF as a still: the renderer
			// would lose its delays/loop count and the exporter its frames.
			gif: mediaAsset.gif,
			// Freeze Frame provenance — the still is only meaningful with the
			// clip/instant it froze, and "Remove freeze" reads it back.
			freezeFrame: mediaAsset.freezeFrame,
		};

		try {
			await mediaAssetsAdapter.set({
				key: mediaAsset.id,
				value: mediaAsset.file,
			});
			await mediaMetadataAdapter.set({
				key: mediaAsset.id,
				value: metadata,
			});
		} catch (error) {
			try {
				await mediaAssetsAdapter.remove(mediaAsset.id);
			} catch {
				// Ignore cleanup failures so the original storage error is preserved.
			}

			if (this.isQuotaExceededError({ error })) {
				throw new StorageQuotaExceededError({
					requiredBytes: mediaAsset.file.size,
				});
			}

			throw error;
		}
	}

	async loadMediaAsset({
		projectId,
		id,
	}: {
		projectId: string;
		id: string;
	}): Promise<MediaAsset | null> {
		const { mediaMetadataAdapter, mediaAssetsAdapter } =
			this.getProjectMediaAdapters({ projectId });

		const [file, metadata] = await Promise.all([
			mediaAssetsAdapter.get(id),
			mediaMetadataAdapter.get(id),
		]);

		if (!file || !metadata) return null;

		// Native-custody asset: the stored file is the zero-byte stub and the
		// playable bytes live on the native filesystem. Prefer re-anchoring
		// the container-RELATIVE path to the CURRENT custody root — the
		// persisted absolute url dies whenever iOS rotates the app container
		// UUID (every update/reinstall; found live 2026-08-19). URLs saved
		// before relative-path support get a best-effort salvage: the files
		// survive the rotation (iOS migrates Application Support), only the
		// path prefix changed.
		let rebasedUrl = metadata.nativeRelativePath
			? resolveNativeMediaPath(metadata.nativeRelativePath)
			: null;
		if (!rebasedUrl && metadata.url) {
			const salvaged = salvageRelativeMediaPathFromStaleUrl(metadata.url);
			if (salvaged) rebasedUrl = resolveNativeMediaPath(salvaged);
		}

		let url: string | undefined;
		if (rebasedUrl) {
			url = rebasedUrl;
		} else if (metadata.url) {
			url = metadata.url;
		} else if (file.size === 0) {
			// Dead legacy native asset (saved before ANY url/relative-path
			// persistence existed): the stored file is the zero-byte stub and
			// no pointer to the native bytes survives. Leave url undefined —
			// the scene builder skips url-less assets — instead of the old
			// behavior of wrapping the stub in an object URL, which fed the
			// decoder a zero-byte blob and produced an endless error storm on
			// device (2026-08-19). Re-importing the clip is the only recovery.
			console.warn(
				`[cutlyra] media asset ${metadata.id} ("${metadata.name}") predates durable native paths — re-import it to restore playback`,
			);
			url = undefined;
		} else if (metadata.type === "image" && (!file.type || file.type === "")) {
			try {
				const text = await file.text();
				if (text.trim().startsWith("<svg")) {
					const svgBlob = new Blob([text], { type: "image/svg+xml" });
					url = URL.createObjectURL(svgBlob);
				} else {
					url = URL.createObjectURL(file);
				}
			} catch {
				url = URL.createObjectURL(file);
			}
		} else {
			url = URL.createObjectURL(file);
		}

		return {
			id: metadata.id,
			name: metadata.name,
			type: metadata.type,
			file,
			url,
			width: metadata.width,
			height: metadata.height,
			duration: metadata.duration,
			fps: metadata.fps,
			hasAudio: metadata.hasAudio,
			thumbnailUrl:
				(metadata.thumbnailNativeRelativePath
					? resolveNativeMediaPath(metadata.thumbnailNativeRelativePath)
					: null) ??
				(metadata.thumbnailUrl
					? (() => {
							const salvaged = salvageRelativeMediaPathFromStaleUrl(
								metadata.thumbnailUrl,
							);
							return salvaged ? resolveNativeMediaPath(salvaged) : null;
						})()
					: null) ??
				metadata.thumbnailUrl,
			ephemeral: metadata.ephemeral,
			nativeRelativePath: metadata.nativeRelativePath,
			thumbnailNativeRelativePath: metadata.thumbnailNativeRelativePath,
			sourceNativeRelativePath: metadata.sourceNativeRelativePath,
			sourceRotationDegrees: metadata.sourceRotationDegrees,
			sourceWidth: metadata.sourceWidth,
			sourceHeight: metadata.sourceHeight,
			// Animated-GIF metadata survives reopen so the restored clip still
			// animates with its own delays/loop count and export frames.
			gif: metadata.gif,
			freezeFrame: metadata.freezeFrame,
			// Relative strip paths ride through unresolved — the timeline
			// resolves them per read via resolveNativeMediaPath so a
			// container-UUID rotation re-anchors at the LAST possible moment
			// (same discipline as the paths above, which re-anchor here
			// because playback URLs must be absolute to be loadable).
			thumbnailStrip: metadata.thumbnailStrip,
			// The bundled-library fingerprint (GitHub #63) — the dedupe key.
			librarySoundId: metadata.librarySoundId,
			voiceoverTakeId: metadata.voiceoverTakeId,
		};
	}

	async loadAllMediaAssets({
		projectId,
	}: {
		projectId: string;
	}): Promise<MediaAsset[]> {
		const { mediaMetadataAdapter } = this.getProjectMediaAdapters({
			projectId,
		});

		const mediaIds = await mediaMetadataAdapter.list();
		const mediaItems: MediaAsset[] = [];

		for (const id of mediaIds) {
			const item = await this.loadMediaAsset({ projectId, id });
			if (item) {
				mediaItems.push(item);
			}
		}

		return mediaItems;
	}

	async deleteMediaAsset({
		projectId,
		id,
	}: {
		projectId: string;
		id: string;
	}): Promise<void> {
		const { mediaMetadataAdapter, mediaAssetsAdapter } =
			this.getProjectMediaAdapters({ projectId });

		await Promise.all([
			mediaAssetsAdapter.remove(id),
			mediaMetadataAdapter.remove(id),
		]);
	}

	/**
	 * Record that a project's media still has to be deleted (D-045).
	 *
	 * Written BEFORE the media delete is attempted, so an interruption between
	 * "project record deleted" and "media deleted" is recoverable instead of
	 * leaking silently. Idempotent: re-queueing an id is a no-op overwrite.
	 */
	async markMediaCleanupPending({ projectId }: { projectId: string }): Promise<void> {
		await this.mediaCleanupAdapter.set({ key: projectId, value: { id: projectId } });
	}

	async listMediaCleanupPending(): Promise<string[]> {
		return this.mediaCleanupAdapter.list();
	}

	async clearMediaCleanupPending({ projectId }: { projectId: string }): Promise<void> {
		await this.mediaCleanupAdapter.remove(projectId);
	}

	/** Media asset ids physically present in a project's own namespace. */
	async listProjectMediaAssetIds({
		projectId,
	}: {
		projectId: string;
	}): Promise<string[]> {
		const { mediaMetadataAdapter } = this.getProjectMediaAdapters({ projectId });
		return mediaMetadataAdapter.list();
	}

	/**
	 * Media asset ids referenced by project records that still exist.
	 *
	 * Used as a guard before deleting a namespace: media is never deleted while
	 * another live project's scenes reference one of its assets, which can
	 * happen after a restore that reuses media ids.
	 */
	async listReferencedMediaAssetIds(): Promise<Set<string>> {
		const ids = await this.projectsAdapter.list();
		const referenced = new Set<string>();
		for (const id of ids) {
			const record = await this.projectsAdapter.get(id);
			if (record) collectReferencedMediaIds({ value: record, into: referenced });
		}
		return referenced;
	}

	async deleteProjectMedia({
		projectId,
	}: {
		projectId: string;
	}): Promise<void> {
		const { mediaMetadataAdapter, mediaAssetsAdapter } =
			this.getProjectMediaAdapters({ projectId });

		await Promise.all([
			mediaMetadataAdapter.clear(),
			mediaAssetsAdapter.clear(),
		]);
	}

	async clearAllData(): Promise<void> {
		await this.projectsAdapter.clear();
		// project-specific media and timelines cleaned up when projects are deleted
	}

	async getStorageInfo(): Promise<{
		projects: number;
		isOPFSSupported: boolean;
		isIndexedDBSupported: boolean;
	}> {
		const projectIds = await this.projectsAdapter.list();

		return {
			projects: projectIds.length,
			isOPFSSupported: this.isOPFSSupported(),
			isIndexedDBSupported: this.isIndexedDBSupported(),
		};
	}

	async getProjectStorageInfo({ projectId }: { projectId: string }): Promise<{
		mediaItems: number;
	}> {
		const { mediaMetadataAdapter } = this.getProjectMediaAdapters({
			projectId,
		});

		const mediaIds = await mediaMetadataAdapter.list();

		return {
			mediaItems: mediaIds.length,
		};
	}

	async loadSavedSounds(): Promise<SavedSoundsData> {
		try {
			const savedSoundsData = await this.savedSoundsAdapter.get("user-sounds");
			return (
				savedSoundsData || {
					sounds: [],
					lastModified: new Date().toISOString(),
				}
			);
		} catch (error) {
			console.error("Failed to load saved sounds:", error);
			return { sounds: [], lastModified: new Date().toISOString() };
		}
	}

	async saveSoundEffect({
		soundEffect,
	}: {
		soundEffect: SoundEffect;
	}): Promise<void> {
		try {
			const currentData = await this.loadSavedSounds();

			if (currentData.sounds.some((sound) => sound.id === soundEffect.id)) {
				return; // Already saved
			}

			const savedSound: SavedSound = {
				id: soundEffect.id,
				name: soundEffect.name,
				username: soundEffect.username,
				previewUrl: soundEffect.previewUrl,
				downloadUrl: soundEffect.downloadUrl,
				duration: soundEffect.duration,
				tags: soundEffect.tags,
				license: soundEffect.license,
				savedAt: new Date().toISOString(),
			};

			const updatedData: SavedSoundsData = {
				sounds: [...currentData.sounds, savedSound],
				lastModified: new Date().toISOString(),
			};

			await this.savedSoundsAdapter.set({
				key: "user-sounds",
				value: updatedData,
			});
		} catch (error) {
			console.error("Failed to save sound effect:", error);
			throw error;
		}
	}

	async removeSavedSound({ soundId }: { soundId: number }): Promise<void> {
		try {
			const currentData = await this.loadSavedSounds();

			const updatedData: SavedSoundsData = {
				sounds: currentData.sounds.filter((sound) => sound.id !== soundId),
				lastModified: new Date().toISOString(),
			};

			await this.savedSoundsAdapter.set({
				key: "user-sounds",
				value: updatedData,
			});
		} catch (error) {
			console.error("Failed to remove saved sound:", error);
			throw error;
		}
	}

	async isSoundSaved({ soundId }: { soundId: number }): Promise<boolean> {
		try {
			const currentData = await this.loadSavedSounds();
			return currentData.sounds.some((sound) => sound.id === soundId);
		} catch (error) {
			console.error("Failed to check if sound is saved:", error);
			return false;
		}
	}

	async clearSavedSounds(): Promise<void> {
		try {
			await this.savedSoundsAdapter.remove("user-sounds");
		} catch (error) {
			console.error("Failed to clear saved sounds:", error);
			throw error;
		}
	}

	isOPFSSupported(): boolean {
		return OPFSAdapter.isSupported();
	}

	isIndexedDBSupported(): boolean {
		return "indexedDB" in window;
	}

	isFullySupported(): boolean {
		return this.isIndexedDBSupported() && this.isOPFSSupported();
	}
}

export const storageService = new StorageService();
export { StorageService };
