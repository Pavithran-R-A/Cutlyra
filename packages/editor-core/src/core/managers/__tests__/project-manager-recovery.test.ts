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
	const restores: Array<() => void> = [];

	beforeEach(() => {
		({ editor, projectId } = bootstrap());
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
