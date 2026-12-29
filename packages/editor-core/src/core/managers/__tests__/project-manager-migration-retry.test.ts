import { afterEach, describe, expect, it, mock, spyOn } from "bun:test";

// A transient storage fault must not disable the project list for the rest of
// the process. The migration promise used to be cached unconditionally, so the
// first rejection rejected every later load and `loadAllProjects` then rendered
// an empty list with no error and no retry.
let attempts = 0;
let failNext = true;
let failAlways = false;

// Keep every other export (CURRENT_PROJECT_VERSION and the step list are
// imported directly by other storage modules) and replace only the runner.
const realMigrations = await import("@/services/storage/migrations");

mock.module("@/services/storage/migrations", () => ({
	...realMigrations,
	runStorageMigrations: async () => {
		attempts += 1;
		if (failAlways) throw new Error("database blocked");
		if (failNext) {
			failNext = false;
			throw new Error("database blocked");
		}
	},
}));

const { EditorCore } = await import("@/core");
const { storageService } = await import("@/services/storage/service");

describe("ProjectManager storage migration retry", () => {
	afterEach(() => {
		EditorCore.reset();
	});

	it("retries migrations after a rejection instead of caching it", async () => {
		const editor = EditorCore.getInstance();

		await expect(
			editor.project.loadProject({ id: "first-attempt" }),
		).rejects.toThrow();
		const afterFirst = attempts;

		// The second load must run ProjectManager's own migrations again. With
		// the rejection cached it does not, and the project list can never
		// recover for the rest of the process. Each loadProject reaches the
		// runner twice (ProjectManager and StorageService each keep a cache),
		// so the retry shows up as a delta of two rather than one.
		await expect(
			editor.project.loadProject({ id: "second-attempt" }),
		).rejects.toThrow();
		expect(attempts - afterFirst).toBe(2);
	});
});

describe("ProjectManager project-list failure state", () => {
	afterEach(() => {
		EditorCore.reset();
	});

	it("clears the migrating flag when the runner throws (D-051)", async () => {
		// SaveManager skips every save while isMigrating is set, and the runner
		// only reports isMigrating:false on a clean finish. A throw therefore used
		// to wedge autosave for the rest of the process.
		failAlways = true;
		failNext = false;

		const editor = EditorCore.getInstance();
		await editor.project.loadProject({ id: "unreachable" }).catch(() => undefined);

		expect(editor.project.getMigrationState().isMigrating).toBe(false);

		failAlways = false;
	});

	it("distinguishes a failed read from an empty list and recovers on retry (D-046)", async () => {
		// Migrations are the first thing a list load touches, and this is the
		// transient-fault path D-039 made retryable. The user-facing half: the UI
		// must be able to tell "could not read" from "you have no projects".
		failAlways = true;
		failNext = false;

		const metadataSpy = spyOn(
			storageService,
			"loadAllProjectsMetadata",
		).mockImplementation(async () => []);

		try {
			const editor = EditorCore.getInstance();
			await editor.project.loadAllProjects();

			expect(editor.project.getLoadFailure()).not.toBeNull();
			expect(editor.project.getSavedProjects()).toEqual([]);

			// Transient fault clears; the retry must recover without a reload.
			failAlways = false;
			await editor.project.retryLoadProjects();

			expect(editor.project.getLoadFailure()).toBeNull();
		} finally {
			metadataSpy.mockRestore();
		}
	});
});
