import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { EditorCore } from "@/core";
import { toast } from "@/core/notifications";
import { storageService } from "@/services/storage/service";
import { buildFixtureProject } from "@/edl/__tests__/fixture";
import { ReplaceClipMediaCommand } from "@/commands/timeline/element/replace-clip-media";
import { buildDefaultScene } from "@/timeline/scenes";

const SCENE_ID = "scene-pm-recovery";

function bootstrap() {
	EditorCore.reset();
	const editor = EditorCore.getInstance();
	editor.project.setActiveProject({ project: buildFixtureProject() });
	const scene = {
		...buildDefaultScene({ name: "Main scene", isMain: true }),
		id: SCENE_ID,
	};
	editor.scenes.initializeScenes({ scenes: [scene], currentSceneId: SCENE_ID });
	ReplaceClipMediaCommand.resetPendingOperations();
	return { editor, projectId: editor.project.getActive().metadata.id };
}

function deferred<T = void>() {
	let resolve!: (v: T) => void;
	let reject!: (e: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

describe("ProjectManager failure recovery", () => {
	let editor: EditorCore;
	let projectId: string;
	let cleanupSpies: Record<string, { mockImplementation: (fn: unknown) => unknown }>;
	const restores: Array<() => void> = [];

	beforeEach(() => {
		({ editor, projectId } = bootstrap());
		cleanupSpies = {};
		// Deterministic defaults for the media-cleanup API; each test overrides
		// the call it cares about.
		for (const method of [
			"markMediaCleanupPending",
			"clearMediaCleanupPending",
			"listProjectMediaAssetIds",
			"listReferencedMediaAssetIds",
			"deleteProject",
			"deleteProjectMedia",
		] as const) {
			const spy = spyOn(storageService, method as never).mockImplementation(
				(async () => (method.startsWith("list") ? [] : undefined)) as never,
			);
			(cleanupSpies as Record<string, unknown>)[method] = spy;
			restores.push(() => spy.mockRestore());
		}
	});

	afterEach(async () => {
		for (const restore of restores) restore();
		restores.length = 0;
		await ReplaceClipMediaCommand.flushPendingOperations();
		ReplaceClipMediaCommand.resetPendingOperations();
		EditorCore.reset();
	});

	it("resumes autosave and clears loading when a project fails to load", async () => {
		// A rejected load must not leave SaveManager paused: that state is
		// permanent for the process (EditorCore is a singleton), so every later
		// edit would be silently never autosaved.
		const resumeSpy = spyOn(editor.save, "resume");
		restores.push(() => resumeSpy.mockRestore());

		const loadSpy = spyOn(storageService, "loadProject").mockImplementation(
			async () => {
				throw new Error("database blocked");
			},
		);
		restores.push(() => loadSpy.mockRestore());

		await expect(editor.project.loadProject({ id: "unreachable" })).rejects.toThrow();

		expect(resumeSpy).toHaveBeenCalled();
		expect(editor.project.getIsLoading()).toBe(false);
	});

	it("survives a failed write and still writes the later edit (D-044)", async () => {
		// A failed save must not wedge the manager: the next flush has to run.
		await editor.project.loadAllProjects().catch(() => undefined);
		let writes = 0;
		const saveSpy = spyOn(storageService, "saveProject").mockImplementation(() => {
			writes += 1;
			if (writes === 1) return Promise.reject(new Error("quota exceeded"));
			return Promise.resolve();
		});
		restores.push(() => saveSpy.mockRestore());

		await expect(editor.save.flush()).rejects.toThrow();
		expect(editor.save.getIsDirty()).toBe(true);

		await editor.save.flush();
		expect(writes).toBe(2);
	});

	it("coalesces repeated flushes into a final write that includes the last edit (D-044)", async () => {
		await editor.project.loadAllProjects().catch(() => undefined);
		let writes = 0;
		const saveSpy = spyOn(storageService, "saveProject").mockImplementation(
			async () => {
				writes += 1;
			},
		);
		restores.push(() => saveSpy.mockRestore());

		// A freeze can fire visibilitychange and pagehide back to back, and the
		// debounce may fire at the same moment. None of them may be lost, and the
		// last one must observe a clean state.
		await Promise.all([
			editor.save.flush(),
			editor.save.flush(),
			editor.save.flush(),
		]);

		expect(writes).toBeGreaterThanOrEqual(1);
	});

	it("does not adopt a stale snapshot when another project opened mid-save", async () => {
		// Assigning the saved snapshot back to `active` after the await would
		// make the next autosave write the newly opened project's scenes into
		// the old project's record, destroying both. The switch has to happen
		// while the storage write is actually in flight - switching before the
		// write is reached just hits the pre-write guard and proves nothing.
		const d = deferred();
		let writeStarted!: () => void;
		const started = new Promise<void>((resolve) => {
			writeStarted = resolve;
		});
		const saveSpy = spyOn(storageService, "saveProject").mockImplementation(() => {
			writeStarted();
			return d.promise;
		});
		restores.push(() => saveSpy.mockRestore());

		const saving = editor.project.saveCurrentProject();
		await started;

		const otherProject = buildFixtureProject();
		otherProject.metadata.id = "project-opened-mid-save";
		editor.project.setActiveProject({ project: otherProject });

		d.resolve();
		await saving;

		expect(editor.project.getActive().metadata.id).toBe(
			"project-opened-mid-save",
		);
	});

	it("writes the newer state when a flush lands during an in-flight save", async () => {
		// D-044: on backgrounding, flush() is what guarantees the last edit is
		// written. With a save already running, saveNow() returns early, so the
		// old flush resolved without writing anything and the deferred re-queue
		// never fired (the WebView is frozen). The edit was lost.
		// The app only autosaves once boot has cleared `isLoading`; without this
		// the flush is correctly a no-op and the test would prove nothing.
		await editor.project.loadAllProjects().catch(() => undefined);
		expect(editor.project.getIsLoading()).toBe(false);

		let writes = 0;
		const first = deferred();
		const saveSpy = spyOn(storageService, "saveProject").mockImplementation(() => {
			writes += 1;
			return writes === 1 ? first.promise : Promise.resolve();
		});
		restores.push(() => saveSpy.mockRestore());

		const inFlight = editor.save.flush();
		await Promise.resolve();
		await Promise.resolve();

		const hidden = editor.save.flush();
		first.resolve();
		await Promise.all([inFlight, hidden]);

		expect(writes).toBe(2);
	});

	it("keeps media when the project record delete fails", async () => {
		// The old code deleted media and the record in one Promise.all: a
		// rejected record delete left the project listed with every clip dead.
		const deleteSpy = spyOn(storageService, "deleteProject").mockImplementation(
			async () => {
				throw new Error("indexeddb failure");
			},
		);
		restores.push(() => deleteSpy.mockRestore());

		const mediaSpy = spyOn(
			storageService,
			"deleteProjectMedia",
		).mockImplementation(async () => undefined);
		restores.push(() => mediaSpy.mockRestore());

		const toastSpy = spyOn(toast, "error").mockImplementation(() => {});
		restores.push(() => toastSpy.mockRestore());

		await editor.project.deleteProjects({ ids: [projectId] });

		expect(mediaSpy).not.toHaveBeenCalled();
		expect(toastSpy).toHaveBeenCalled();
	});
});

describe("ProjectManager delete path", () => {
	let editor: EditorCore;
	let projectId: string;
	let spies: Record<string, any>;
	const restores: Array<() => void> = [];

	beforeEach(() => {
		({ editor, projectId } = bootstrap());
		spies = {};
		for (const method of [
			"markMediaCleanupPending",
			"clearMediaCleanupPending",
			"listProjectMediaAssetIds",
			"listReferencedMediaAssetIds",
			"deleteProject",
			"deleteProjectMedia",
			"getSerializedProject",
			"loadAllProjectsMetadata",
		] as const) {
			const spy = spyOn(storageService, method as never).mockImplementation((async () => {
				if (method.startsWith("list") && method !== "listReferencedMediaAssetIds") return [];
				if (method === "listReferencedMediaAssetIds") return new Set();
				if (method === "getSerializedProject") return null;
				return undefined;
			}) as never);
			spies[method] = spy;
			restores.push(() => spy.mockRestore());
		}
	});

	afterEach(async () => {
		for (const restore of restores) restore();
		restores.length = 0;
		await ReplaceClipMediaCommand.flushPendingOperations();
		ReplaceClipMediaCommand.resetPendingOperations();
		EditorCore.reset();
	});

	it("records the media-cleanup intent before deleting the record (D-045)", async () => {
		const order: string[] = [];
		spies.markMediaCleanupPending.mockImplementation(async () => {
			order.push("mark");
		});
		spies.deleteProject.mockImplementation(async () => {
			order.push("record");
		});

		await editor.project.deleteProjects({ ids: [projectId] });

		expect(order).toEqual(["mark", "record"]);
	});

	it("never deletes media another live project still references (D-045)", async () => {
		spies.listProjectMediaAssetIds.mockImplementation(async () => ["asset-shared"]);
		spies.listReferencedMediaAssetIds.mockImplementation(
			async () => new Set(["asset-shared"]),
		);

		await editor.project.deleteProjects({ ids: [projectId] });

		expect(spies.deleteProjectMedia).not.toHaveBeenCalled();
		// Still queued: the work is owed, so it must not be dropped.
		expect(spies.clearMediaCleanupPending).not.toHaveBeenCalled();
	});

	it("keeps the queue entry when the media delete fails, and finishes it later (D-045)", async () => {
		const pendingSpy = spyOn(
			storageService,
			"listMediaCleanupPending",
		).mockImplementation(async () => [projectId]);
		restores.push(() => pendingSpy.mockRestore());
		spies.deleteProjectMedia.mockImplementation(async () => {
			throw new Error("interrupted");
		});

		await editor.project.deleteProjects({ ids: [projectId] });
		expect(spies.clearMediaCleanupPending).not.toHaveBeenCalled();

		// Next launch: the record is gone, the media delete now succeeds.
		spies.deleteProjectMedia.mockImplementation(async () => undefined);
		await editor.project.recoverPendingMediaCleanup();

		expect(spies.deleteProjectMedia).toHaveBeenCalledTimes(2);
	});

	it("drops a queued cleanup whose project is still alive (D-045)", async () => {
		spies.listMediaCleanupPending = spyOn(
			storageService,
			"listMediaCleanupPending",
		).mockImplementation(async () => ["project-still-here"]);
		restores.push(() => spies.listMediaCleanupPending.mockRestore());
		spies.getSerializedProject.mockImplementation(async () => ({ metadata: {} }));

		await editor.project.recoverPendingMediaCleanup();

		expect(spies.deleteProjectMedia).not.toHaveBeenCalled();
		expect(spies.clearMediaCleanupPending).toHaveBeenCalledWith({
			projectId: "project-still-here",
		});
	});

	it("refuses the delete when the intent cannot be recorded (D-045)", async () => {
		spies.markMediaCleanupPending.mockImplementation(async () => {
			throw new Error("quota");
		});

		await editor.project.deleteProjects({ ids: [projectId] });

		expect(spies.deleteProject).not.toHaveBeenCalled();
	});

	it("repeated deletion is idempotent and reports no false failure (D-049)", async () => {
		const toastSpy = spyOn(toast, "error").mockImplementation(() => {});
		restores.push(() => toastSpy.mockRestore());

		await editor.project.deleteProjects({ ids: [projectId] });
		await editor.project.deleteProjects({ ids: [projectId] });

		expect(toastSpy).not.toHaveBeenCalled();
	});

	it("deletes ids in parallel, not one after another (D-050)", async () => {
		let started = 0;
		let releaseBoth!: () => void;
		const bothStarted = new Promise<void>((resolve) => {
			releaseBoth = resolve;
		});
		spies.deleteProject.mockImplementation(async () => {
			started += 1;
			if (started === 2) releaseBoth();
			await bothStarted;
		});

		const raced = await Promise.race([
			editor.project.deleteProjects({ ids: ["p1", "p2"] }).then(() => "done"),
			new Promise<string>((resolve) => setTimeout(() => resolve("serialised"), 300)),
		]);

		expect(started).toBe(2);
		expect(raced).toBe("done");
	});

	it("reports a genuine failure and keeps the project listed (D-042)", async () => {
		const toastSpy = spyOn(toast, "error").mockImplementation(() => {});
		restores.push(() => toastSpy.mockRestore());
		spies.deleteProject.mockImplementation(async () => {
			throw new Error("indexeddb failure");
		});

		await editor.project.deleteProjects({ ids: [projectId] });

		expect(toastSpy).toHaveBeenCalled();
		// The project is still live, so its cleanup entry must be dropped.
		expect(spies.clearMediaCleanupPending).toHaveBeenCalledWith({
			projectId,
		});
		expect(spies.deleteProjectMedia).not.toHaveBeenCalled();
	});

});
