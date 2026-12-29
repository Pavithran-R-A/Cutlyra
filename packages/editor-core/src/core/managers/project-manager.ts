import type { EditorCore } from "@/core";
import type {
	TProject,
	TProjectMetadata,
	TProjectSortKey,
	TProjectSortOption,
	TProjectSettings,
	TTimelineViewState,
} from "@/project/types";
import type { ExportOptions, ExportResult, ExportState } from "@/export";
import { storageService } from "@/services/storage/service";
import { toast } from "@/core/notifications";
import { generateUUID } from "@/utils/id";
import { UpdateProjectSettingsCommand } from "@/commands/project";
import { DEFAULT_BACKGROUND_COLOR } from "@/background/color";
import {
	DEFAULT_CANVAS_SIZE,
	getAdoptedCanvasSizeForImportedMedia,
} from "@/canvas/sizes";
import type { TCanvasSize } from "@/project/types";
import { DEFAULT_FPS } from "@/fps/defaults";
import { buildDefaultScene, getProjectDurationFromScenes } from "@/timeline/scenes";
import { buildScene } from "@/services/renderer/scene-builder";
import { CanvasRenderer } from "@/services/renderer/canvas-renderer";
import {
	CURRENT_PROJECT_VERSION,
	migrations,
	runStorageMigrations,
	type MigrationProgress,
} from "@/services/storage/migrations";
import { loadFonts } from "@/fonts/local-fonts";
import { DEFAULTS } from "@/timeline/defaults";
import { getElementFontFamilies } from "@/timeline/element-utils";
import { getRaisedProjectFpsForImportedMedia } from "@/fps/utils";
import type { MediaAsset } from "@/media/types";

export interface MigrationState {
	isMigrating: boolean;
	fromVersion: number | null;
	toVersion: number | null;
	projectName: string | null;
}

/**
 * A short, user-facing reason a storage read failed (D-046).
 *
 * Never surfaces the raw error text: it can carry internal paths and tells the
 * user nothing. The UI only needs to distinguish "your projects are temporarily
 * unreadable, try again" from "the device is full".
 */
function describeStorageFailure({ error }: { error: unknown }): string {
	const name = error instanceof Error ? error.name : "";
	if (name === "QuotaExceededError" || name === "StorageQuotaExceededError") {
		return "Your device is out of storage space, so your projects could not be read. Free some space and try again.";
	}
	return "Your projects could not be read from this device.";
}

export class ProjectManager {
	private active: TProject | null = null;
	private savedProjects: TProjectMetadata[] = [];
	private isLoading = true;
	private loadFailure: string | null = null;
	private loadGeneration = 0;
	private isInitialized = false;
	private invalidProjectIds = new Set<string>();
	private storageMigrationPromise: Promise<void> | null = null;
	private listeners = new Set<() => void>();
	private migrationState: MigrationState = {
		isMigrating: false,
		fromVersion: null,
		toVersion: null,
		projectName: null,
	};
	private exportState: ExportState = {
		isExporting: false,
		progress: 0,
		result: null,
	};
	private exportCancelRequested = false;

	constructor(private editor: EditorCore) {}

	private async ensureStorageMigrations(): Promise<void> {
		if (this.storageMigrationPromise) {
			await this.storageMigrationPromise;
			return;
		}

		// Never cache a REJECTED attempt. A transient failure (a quota error
		// while listing projects, a blocked database) would otherwise reject
		// every later storage read for the rest of the process, leaving the
		// project list permanently empty with no way to retry. StorageService
		// had the same defect (D-024) and clears it the same way.
		const attempt = (async () => {
			await runStorageMigrations({
				migrations,
				onProgress: (progress: MigrationProgress) => {
					this.migrationState = progress;
					this.notify();
				},
			});
		})();
		this.storageMigrationPromise = attempt;

		try {
			await attempt;
		} catch (error) {
			if (this.storageMigrationPromise === attempt) {
				this.storageMigrationPromise = null;
			}
			// The runner reports isMigrating:false only on a clean finish, so a
			// throw left it stuck true - and SaveManager skips every save while it
			// is, which wedges autosave for the rest of the process (D-051). Same
			// class as D-040, through a different flag.
			this.migrationState = {
				isMigrating: false,
				fromVersion: null,
				toVersion: null,
				projectName: null,
			};
			this.notify();
			throw error;
		}
	}

	async createNewProject({ name }: { name: string }): Promise<string> {
		const mainScene = buildDefaultScene({ name: "Main scene", isMain: true });
		const newProject: TProject = {
			metadata: {
				id: generateUUID(),
				name,
				duration: getProjectDurationFromScenes({ scenes: [mainScene] }),
				createdAt: new Date(),
				updatedAt: new Date(),
			},
			scenes: [mainScene],
			currentSceneId: mainScene.id,
			settings: {
				fps: DEFAULT_FPS,
				canvasSize: DEFAULT_CANVAS_SIZE,
				canvasSizeMode: "preset",
				lastCustomCanvasSize: null,
				originalCanvasSize: null,
				background: {
					type: "color",
					color: DEFAULT_BACKGROUND_COLOR,
				},
			},
			version: CURRENT_PROJECT_VERSION,
		};

		this.active = newProject;
		this.notify();

		this.editor.media.clearAllAssets();
		this.editor.scenes.initializeScenes({
			scenes: newProject.scenes,
			currentSceneId: newProject.currentSceneId,
		});

		try {
			await storageService.saveProject({ project: newProject });
			this.updateMetadata(newProject);

			return newProject.metadata.id;
		} catch (error) {
			toast.error({ message: "Failed to save new project" });
			throw error;
		}
	}

	async loadProject({ id }: { id: string }): Promise<void> {
		if (!this.isInitialized) {
			this.isLoading = true;
			this.notify();
		}

		// `save.pause()` must be balanced by the `finally` below. Everything it
		// guards therefore lives inside the try: with the pause (and the
		// migration await) outside it, a rejected migration left the save
		// manager paused for the life of the process, so every later edit was
		// silently never autosaved and `isLoading` never returned to false.
		try {
			this.editor.save.pause();
			await this.ensureStorageMigrations();
			this.editor.media.clearAllAssets();
			this.editor.scenes.clearScenes();

			const result = await storageService.loadProject({ id });
			if (!result) {
				throw new Error(`Project with id ${id} not found`);
			}

			const project = result.project;

			this.active = project;
			this.notify();

			if (project.scenes && project.scenes.length > 0) {
				this.editor.scenes.initializeScenes({
					scenes: project.scenes,
					currentSceneId: project.currentSceneId,
				});
			}

			await this.editor.media.loadProjectMedia({ projectId: id });

			await loadFonts({
				families: [
					...new Set(
						(project.scenes ?? []).flatMap((scene) =>
							getElementFontFamilies({ tracks: scene.tracks }),
						),
					),
				],
			});

			if (!project.metadata.thumbnail) {
				try {
					const didUpdateThumbnail = await this.updateThumbnailFromTimeline();
					if (didUpdateThumbnail) {
						await this.saveCurrentProject();
					}
				} catch (error) {
					console.error("Failed to generate project thumbnail:", error);
				}
			}
		} catch (error) {
			console.error("Failed to load project:", error);
			throw error;
		} finally {
			this.isLoading = false;
			this.notify();
			this.editor.save.resume();
		}
	}

	async saveCurrentProject(): Promise<void> {
		if (!this.active) return;

		const projectId = this.active.metadata.id;
		const { ReplaceClipMediaCommand } = await import(
			"@/commands/timeline/element/replace-clip-media"
		);

		// Fail closed: a coordinator or media-persistence failure must never
		// fall through into storageService.saveProject(). The consistency
		// barrier also retries when a replacement mutates mid-save, so the
		// persisted snapshot cannot be invalidated by a concurrent operation.
		for (let attempt = 0; attempt < 50; attempt++) {
			const versionBefore = ReplaceClipMediaCommand.getMutationVersion();

			try {
				await ReplaceClipMediaCommand.waitForPendingMediaTransactions({
					projectId,
				});
			} catch (error) {
				console.error(
					"saveCurrentProject: durability coordinator failed",
					error,
				);
				toast.error({
					message: "Couldn't save project",
					description: "Replacement durability check failed",
				});
				return;
			}

			if (
				ReplaceClipMediaCommand.hasPendingMediaTransactions({ projectId }) ||
				ReplaceClipMediaCommand.getMutationVersion() !== versionBefore
			) {
				continue;
			}

			const failures =
				ReplaceClipMediaCommand.getFailedMediaTransactions({ projectId });
			if (failures.length > 0) {
				console.error(
					"saveCurrentProject: pending media persistence failed",
					failures,
				);
				toast.error({
					message: "Couldn't save project",
					description: "Replacement media failed to save",
				});
				return;
			}

			if (this.active?.metadata.id !== projectId) return;

			const scenes = this.editor.scenes.getScenes();
			const updatedProject = {
				...this.active,
				scenes,
				metadata: {
					...this.active.metadata,
					duration: getProjectDurationFromScenes({ scenes }),
					updatedAt: new Date(),
				},
			};

			if (
				ReplaceClipMediaCommand.getMutationVersion() !== versionBefore ||
				ReplaceClipMediaCommand.hasPendingMediaTransactions({ projectId })
			) {
				continue;
			}

			try {
				await storageService.saveProject({ project: updatedProject });
			} catch (error) {
				// Rethrow instead of swallowing (D-052). Returning here made a failed
				// write indistinguishable from a successful one to every caller, so
				// the exit-save could not report it and SaveManager could not tell
				// dirty state from clean state. Autosave logs it (its timer catches);
				// the exit path shows it to the user.
				console.error("Failed to save project:", error);
				throw error;
			}

			if (
				ReplaceClipMediaCommand.getMutationVersion() !== versionBefore ||
				ReplaceClipMediaCommand.hasPendingMediaTransactions({ projectId })
			) {
				// A replacement started while saving; retry so the final durable
				// project state wins instead of a stale snapshot.
				continue;
			}

			// The user may have opened another project while the write was in
			// flight. Adopting this snapshot as active then would make the next
			// autosave write the NEW project's scenes into this record, which
			// destroys both projects. Only adopt it while it is still open; the
			// saved-projects list still needs the new on-disk metadata either way.
			if (this.active?.metadata.id === projectId) {
				this.active = updatedProject;
			}
			this.updateMetadata(updatedProject);
			return;
		}

		console.error("saveCurrentProject: consistency barrier exhausted");
		toast.error({
			message: "Couldn't save project",
			description: "Replacement state changed repeatedly",
		});
	}

	async export({ options }: { options: ExportOptions }): Promise<ExportResult> {
		this.exportCancelRequested = false;
		this.exportState = { isExporting: true, progress: 0, result: null };
		this.notify();

		const result = await this.editor.renderer.exportProject({
			options,
			onProgress: ({ progress }) => {
				this.exportState = { ...this.exportState, progress };
				this.notify();
			},
			onCancel: () => this.exportCancelRequested,
		});

		this.exportState = {
			isExporting: false,
			progress: this.exportState.progress,
			result,
		};
		this.notify();

		return result;
	}

	cancelExport(): void {
		this.exportCancelRequested = true;
	}

	clearExportState(): void {
		this.exportState = { isExporting: false, progress: 0, result: null };
		this.notify();
	}

	getExportState(): ExportState {
		return this.exportState;
	}

	async loadAllProjects(): Promise<void> {
		if (!this.isInitialized) {
			this.isLoading = true;
			this.notify();
		}

		// A failure here used to be indistinguishable from "you have no
		// projects": the list rendered the first-run empty state with no error
		// and no retry (D-046). Track the failure so the UI can say so.
		let failure: string | null = null;
		// An older run must not overwrite a newer one's result (D-055): the retry
		// can start while the first load is still settling.
		const generation = ++this.loadGeneration;

		try {
			await this.ensureStorageMigrations();
			try {
				const metadata = await storageService.loadAllProjectsMetadata();
				// Guard the LIST too, not just loadFailure: a superseded run that
				// settles last used to replace the newer snapshot with no error and
				// leave the two halves describing different runs (D-061).
				if (generation === this.loadGeneration) {
					this.savedProjects = metadata;
				}
				this.notify();
			} catch (error) {
				console.error("Failed to load projects:", error);
				failure = describeStorageFailure({ error });
			} finally {
				this.isLoading = false;
				this.isInitialized = true;
				if (generation === this.loadGeneration) {
					this.loadFailure = failure;
				}
				this.notify();
			}
		} catch (error) {
			console.error("Failed to run migrations:", error);
			failure = describeStorageFailure({ error });
			this.isLoading = false;
			this.isInitialized = true;
			if (generation === this.loadGeneration) {
				this.loadFailure = failure;
			}
			this.notify();
		}

		// Fire and forget: finishing an interrupted delete must never block the
		// project list from appearing (D-045).
		void this.recoverPendingMediaCleanup().catch((error: unknown) => {
			console.error("Pending media cleanup failed:", error);
		});
	}

	/** Retry after a failed load (D-046). Re-runs migrations too: the cache no
	 *  longer remembers a rejection, so a transient fault can recover. */
	async retryLoadProjects(): Promise<void> {
		this.loadFailure = null;
		await this.loadAllProjects();
	}

	getLoadFailure(): string | null {
		return this.loadFailure;
	}

	/**
	 * Delete a project's media unless another live project's scenes still
	 * reference one of its assets (D-045).
	 *
	 * Media namespaces are per-project, so a cross-project reference can only
	 * come from a restore that reused media ids - but deleting it would destroy
	 * a project the user still has, which is worse than leaking a namespace.
	 */
	private async deleteProjectMediaSafely({
		projectId,
	}: {
		projectId: string;
	}): Promise<void> {
		const mediaIds = await storageService.listProjectMediaAssetIds({ projectId });

		if (mediaIds.length > 0) {
			const referenced = await storageService.listReferencedMediaAssetIds();
			const shared = mediaIds.filter((id) => referenced.has(id));
			if (shared.length > 0) {
				throw new Error(
					`refusing to delete ${shared.length} media asset(s) still referenced by another project`,
				);
			}
		}

		await storageService.deleteProjectMedia({ projectId });
	}

	/**
	 * Finish media cleanups that were interrupted (D-045).
	 *
	 * The queue is written before any media is deleted, so a crash, a force
	 * stop or a failed write leaves an entry rather than an unreclaimable
	 * namespace. An entry whose project record still exists is dropped: the
	 * delete never committed, so the project and its media are still live.
	 */
	async recoverPendingMediaCleanup(): Promise<void> {
		let pending: string[];
		try {
			pending = await storageService.listMediaCleanupPending();
		} catch (error) {
			console.error("Could not read pending media cleanups:", error);
			return;
		}

		for (const projectId of pending) {
			try {
				const record = await storageService.getSerializedProject({
					id: projectId,
				});
				if (record) {
					await storageService.clearMediaCleanupPending({ projectId });
					continue;
				}

				await this.deleteProjectMediaSafely({ projectId });
				await storageService.clearMediaCleanupPending({ projectId });
			} catch (error) {
				// Stays queued for the next launch: never drop the only record of
				// work still owed.
				console.error(
					`Media cleanup for project ${projectId} is still pending:`,
					error,
				);
			}
		}
	}

	async deleteProjects({ ids }: { ids: string[] }): Promise<void> {
		const uniqueIds = Array.from(new Set(ids));
		if (uniqueIds.length === 0) return;

		const removed: string[] = [];
		const failed: string[] = [];

		// Ids are independent, so they run in parallel; the steps WITHIN an id
		// are strictly ordered. Deleting the record first means a failure leaves
		// an orphaned media set (invisible, and now recoverable) instead of a
		// project still listed with every clip dead.
		//
		// The cleanup entry is written BEFORE the record delete so that an
		// interruption anywhere after this point is recoverable at next launch.
		// If it cannot be written, nothing is deleted for that id: an
		// unrecoverable orphan is worse than a delete the user can retry.
		// Barrier (D-054): a save already in flight can write a project record
		// back AFTER the reference check saw it gone, which would delete the media
		// of a project that is still listed. Pausing stops new debounced saves and
		// awaitIdle drains the one running; the finally resumes.
		this.editor.save.pause();
		try {
			await this.editor.save.awaitIdle();
		} catch {
			// A failed save is exactly what we are trying to get past.
		}

		try {
			await Promise.all(
				uniqueIds.map(async (id) => {
				try {
					await storageService.markMediaCleanupPending({ projectId: id });
				} catch (error) {
					console.error(
						`Refusing to delete project ${id}: could not record the intent:`,
						error,
					);
					failed.push(id);
					return;
				}

				try {
					// A missing record is success, not failure: a repeated delete, a
					// double tap or a stale id from the list is already deleted (D-049).
					await storageService.deleteProject({ id });
					removed.push(id);
				} catch (error) {
					console.error(`Failed to delete project ${id}:`, error);
					failed.push(id);
					// The project is still live; its media must not be reclaimed.
					await storageService
						.clearMediaCleanupPending({ projectId: id })
						.catch((clearError: unknown) => {
							console.error(
								`Could not clear the media cleanup entry for ${id}:`,
								clearError,
							);
						});
					return;
				}

				try {
					await this.deleteProjectMediaSafely({ projectId: id });
					await storageService.clearMediaCleanupPending({ projectId: id });
				} catch (error) {
					// Left queued on purpose: recoverPendingMediaCleanup retries it at
					// the next launch instead of leaking the namespace forever.
					console.error(
						`Deleted project ${id} but its media cleanup is pending:`,
						error,
					);
				}
				}),
			);
		} finally {
			this.editor.save.resume();
		}

		if (failed.length > 0) {
			toast.error({
				message:
					removed.length === 0
						? "Couldn't delete project"
						: "Some projects could not be deleted",
				description: `${failed.length} of ${uniqueIds.length} still in your projects`,
			});
		}

		if (removed.length === 0) return;

		const idSet = new Set(removed);
		this.savedProjects = this.savedProjects.filter(
			(project) => !idSet.has(project.id),
		);

		const shouldClearActive = this.active && idSet.has(this.active.metadata.id);

		if (shouldClearActive) {
			this.active = null;
			this.editor.media.clearAllAssets();
			this.editor.scenes.clearScenes();
		}

		this.notify();
	}

	closeProject(): void {
		this.active = null;
		this.notify();

		this.editor.media.clearAllAssets();
		this.editor.scenes.clearScenes();
	}

	async renameProject({
		id,
		name,
	}: {
		id: string;
		name: string;
	}): Promise<void> {
		try {
			const result = await storageService.loadProject({ id });
			if (!result) {
				toast.error({
					message: "Project not found",
					description: "Please try again",
				});
				return;
			}

			const updatedProject: TProject = {
				...result.project,
				metadata: {
					...result.project.metadata,
					name,
					updatedAt: new Date(),
				},
			};

			await storageService.saveProject({ project: updatedProject });

			if (this.active?.metadata.id === id) {
				this.active = updatedProject;
				this.notify();
			}

			this.updateMetadata(updatedProject);
		} catch (error) {
			console.error("Failed to rename project:", error);
			toast.error({
				message: "Failed to rename project",
				description:
					error instanceof Error ? error.message : "Please try again",
			});
		}
	}

	async duplicateProjects({ ids }: { ids: string[] }): Promise<string[]> {
		const uniqueIds = Array.from(new Set(ids));
		if (uniqueIds.length === 0) return [];

		try {
			const getDuplicateBaseName = ({ name }: { name: string }) => {
				const match = name.match(/^\((\d+)\)\s+(.+)$/);
				const number = match ? Number.parseInt(match[1], 10) : null;
				const baseName = match ? match[2] : name;
				return { baseName, number };
			};

			const loadResults = await Promise.all(
				uniqueIds.map(async (projectId) => {
					const result = await storageService.loadProject({ id: projectId });
					return { projectId, project: result?.project ?? null };
				}),
			);

			const missingProjectIds = loadResults
				.filter((result) => !result.project)
				.map((result) => result.projectId);

			if (missingProjectIds.length > 0) {
				toast.error({
					message:
						missingProjectIds.length === 1
							? "Project not found"
							: "Projects not found",
					description:
						missingProjectIds.length === 1
							? "Please try again"
							: "Some projects could not be found",
				});
				throw new Error(`Projects not found: ${missingProjectIds.join(", ")}`);
			}

			const projectsToDuplicate = loadResults.flatMap((result) =>
				result.project ? [result.project] : [],
			);

			const maxNumberByBaseName = new Map<string, number>();

			for (const project of this.savedProjects) {
				const { baseName, number } = getDuplicateBaseName({
					name: project.name,
				});

				if (number === null) continue;

				const currentMax = maxNumberByBaseName.get(baseName);
				if (currentMax === undefined || number > currentMax) {
					maxNumberByBaseName.set(baseName, number);
				}
			}

			const nextNumberByBaseName = new Map<string, number>();
			for (const [baseName, maxNumber] of maxNumberByBaseName) {
				nextNumberByBaseName.set(baseName, maxNumber + 1);
			}

			const duplicationPlans = projectsToDuplicate.map((project) => {
				const { baseName } = getDuplicateBaseName({
					name: project.metadata.name,
				});
				const nextNumber = nextNumberByBaseName.get(baseName) ?? 1;
				nextNumberByBaseName.set(baseName, nextNumber + 1);

				const newProjectId = generateUUID();
				const newProject: TProject = {
					...project,
					metadata: {
						...project.metadata,
						id: newProjectId,
						name: `(${nextNumber}) ${baseName}`,
						createdAt: new Date(),
						updatedAt: new Date(),
					},
				};

				return {
					newProjectId,
					newProject,
					sourceProjectId: project.metadata.id,
				};
			});

			await Promise.all(
				duplicationPlans.map(({ newProject }) =>
					storageService.saveProject({ project: newProject }),
				),
			);

			await Promise.all(
				duplicationPlans.map(async ({ sourceProjectId, newProjectId }) => {
					const sourceMediaAssets = await storageService.loadAllMediaAssets({
						projectId: sourceProjectId,
					});

					await Promise.all(
						sourceMediaAssets.map((mediaAsset) =>
							storageService.saveMediaAsset({
								projectId: newProjectId,
								mediaAsset,
							}),
						),
					);
				}),
			);

			for (const { newProject } of duplicationPlans) {
				this.updateMetadata(newProject);
			}

			return duplicationPlans.map((plan) => plan.newProjectId);
		} catch (error) {
			console.error("Failed to duplicate projects:", error);
			toast.error({
				message: "Failed to duplicate projects",
				description:
					error instanceof Error ? error.message : "Please try again",
			});
			throw error;
		}
	}

	async updateSettings({
		settings,
		pushHistory = true,
	}: {
		settings: Partial<TProjectSettings>;
		pushHistory?: boolean;
	}): Promise<void> {
		if (!this.active) return;

		const command = new UpdateProjectSettingsCommand(settings);
		if (pushHistory) {
			this.editor.command.execute({ command });
			return;
		}

		command.execute();
	}

	ratchetFpsForImportedMedia({
		importedAssets,
	}: {
		importedAssets: Array<Pick<MediaAsset, "type" | "fps">>;
	}): import("opencut-wasm").FrameRate | null {
		if (!this.active) return null;

		const nextFps = getRaisedProjectFpsForImportedMedia({
			currentFps: this.active.settings.fps,
			importedAssets,
		});
		if (nextFps === null) return null;

		new UpdateProjectSettingsCommand({ fps: nextFps }).execute();
		return nextFps;
	}

	/**
	 * Same seam as the fps ratchet above, for the canvas: the first visual
	 * asset imported into an untouched factory-default project sets the
	 * canvas aspect (see getAdoptedCanvasSizeForImportedMedia for the exact
	 * guards). Returns the adopted size, or null when nothing changed.
	 */
	adoptCanvasAspectForImportedMedia({
		importedAssets,
		hadVisualMediaBefore,
	}: {
		importedAssets: Array<
			Pick<MediaAsset, "type" | "width" | "height" | "sourceWidth" | "sourceHeight">
		>;
		hadVisualMediaBefore: boolean;
	}): TCanvasSize | null {
		if (!this.active) return null;

		const adopted = getAdoptedCanvasSizeForImportedMedia({
			currentSize: this.active.settings.canvasSize,
			currentMode: this.active.settings.canvasSizeMode,
			hadVisualMediaBefore,
			importedAssets,
		});
		if (adopted === null) return null;

		new UpdateProjectSettingsCommand({ canvasSize: adopted }).execute();
		return adopted;
	}

	async updateThumbnail({ thumbnail }: { thumbnail: string }): Promise<void> {
		if (!this.active) return;

		const updatedProject: TProject = {
			...this.active,
			metadata: { ...this.active.metadata, thumbnail, updatedAt: new Date() },
		};
		this.active = updatedProject;
		this.notify();
		this.updateMetadata(updatedProject);
		this.editor.save.markDirty();
	}

	async prepareExit(): Promise<void> {
		if (!this.active) return;

		try {
			const didUpdateThumbnail = await this.updateThumbnailFromTimeline();
			if (didUpdateThumbnail) {
				await this.editor.save.flush();
			}
		} catch (error) {
			console.error("Failed to generate project thumbnail on exit:", error);
		}
	}

	getFilteredAndSortedProjects({
		searchQuery,
		sortOption,
	}: {
		searchQuery: string;
		sortOption: TProjectSortOption;
	}): TProjectMetadata[] {
		const filteredProjects = this.savedProjects.filter((project) =>
			project.name.toLowerCase().includes(searchQuery.toLowerCase()),
		);

		const [key, order] = sortOption.split("-") as [
			TProjectSortKey,
			"asc" | "desc",
		];

		const sortedProjects = [...filteredProjects].sort((a, b) => {
			const aValue = a[key];
			const bValue = b[key];

			if (order === "asc") {
				if (aValue < bValue) return -1;
				if (aValue > bValue) return 1;
				return 0;
			}
			if (aValue > bValue) return -1;
			if (aValue < bValue) return 1;
			return 0;
		});

		return sortedProjects;
	}

	isInvalidProjectId({ id }: { id: string }): boolean {
		return this.invalidProjectIds.has(id);
	}

	markProjectIdAsInvalid({ id }: { id: string }): void {
		this.invalidProjectIds.add(id);
		this.notify();
	}

	clearInvalidProjectIds(): void {
		this.invalidProjectIds.clear();
		this.notify();
	}

	getActive(): TProject {
		if (!this.active) {
			throw new Error("No active project");
		}
		return this.active;
	}

	/**
	 * for agents:
	 * in most cases, the project is guaranteed to be active, in which getActive() should be used instead.
	 * for very rare cases, this function may be used.
	 */
	getActiveOrNull(): TProject | null {
		return this.active;
	}

	getTimelineViewState(): TTimelineViewState {
		return this.active?.timelineViewState ?? DEFAULTS.timeline.viewState;
	}

	setTimelineViewState({ viewState }: { viewState: TTimelineViewState }): void {
		if (!this.active) return;
		this.active = {
			...this.active,
			timelineViewState: viewState ?? undefined,
		};
		this.editor.save.markDirty();
		this.notify();
	}

	getSavedProjects(): TProjectMetadata[] {
		return this.savedProjects;
	}

	getIsLoading(): boolean {
		return this.isLoading;
	}

	getIsInitialized(): boolean {
		return this.isInitialized;
	}

	getMigrationState(): MigrationState {
		return this.migrationState;
	}

	setActiveProject({ project }: { project: TProject }): void {
		this.active = project;
		this.notify();
	}

	subscribe(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	private async updateThumbnailFromTimeline(): Promise<boolean> {
		if (!this.active) return false;

		const tracks = this.editor.scenes.getActiveScene().tracks;
		const mediaAssets = this.editor.media.getAssets();
		const duration = this.editor.timeline.getTotalDuration();
		const { canvasSize, background } = this.active.settings;

		const scene = buildScene({
			tracks,
			mediaAssets,
			duration: duration || 1,
			canvasSize,
			background,
		});

		const renderer = new CanvasRenderer({
			width: canvasSize.width,
			height: canvasSize.height,
			fps: this.active.settings.fps,
		});

		const tempCanvas = document.createElement("canvas");
		tempCanvas.width = canvasSize.width;
		tempCanvas.height = canvasSize.height;

		await renderer.renderToCanvas({
			node: scene,
			time: 0,
			targetCanvas: tempCanvas,
		});

		const thumbnailDataUrl = tempCanvas.toDataURL("image/png");

		await this.updateThumbnail({ thumbnail: thumbnailDataUrl });
		return true;
	}

	private updateMetadata(project: TProject): void {
		const index = this.savedProjects.findIndex(
			(p) => p.id === project.metadata.id,
		);

		if (index !== -1) {
			this.savedProjects = this.savedProjects.with(index, project.metadata);
		} else {
			this.savedProjects = [project.metadata, ...this.savedProjects];
		}

		this.notify();
	}

	private notify(): void {
		this.listeners.forEach((fn) => {
			fn();
		});
	}
}
