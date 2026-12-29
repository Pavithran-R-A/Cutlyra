import { afterEach, describe, expect, it, mock } from "bun:test";

// A transient storage fault must not disable the project list for the rest of
// the process. The migration promise used to be cached unconditionally, so the
// first rejection rejected every later load and `loadAllProjects` then rendered
// an empty list with no error and no retry.
let attempts = 0;
let failNext = true;

// Keep every other export (CURRENT_PROJECT_VERSION and the step list are
// imported directly by other storage modules) and replace only the runner.
const realMigrations = await import("@/services/storage/migrations");

mock.module("@/services/storage/migrations", () => ({
	...realMigrations,
	runStorageMigrations: async () => {
		attempts += 1;
		if (failNext) {
			failNext = false;
			throw new Error("database blocked");
		}
	},
}));

const { EditorCore } = await import("@/core");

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
