import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { EditorCore } from "@/core";

/**
 * Regression: the debounced autosave must survive a project being closed while
 * a save is pending.
 *
 * `ProjectManager.getActive()` throws when nothing is open; `getActiveOrNull()`
 * returns null. `SaveManager.saveNow()` guarded the result with
 * `if (!activeProject) return;`, so the intent was clearly the nullable getter.
 * Calling the throwing one meant:
 *
 *   - the debounce timer's `void this.saveNow()` rejected with
 *     "No active project" and nothing handled it (unhandled rejection whenever
 *     the user closed a project within the 800 ms autosave window);
 *   - `flush()` rejected for the same reason.
 *
 * The suite caught this before as a cross-file flake: the rejection landed in
 * whichever test file happened to be running when the timer fired.
 */
describe("SaveManager with no active project", () => {
	beforeEach(() => {
		EditorCore.reset();
	});

	afterEach(() => {
		EditorCore.reset();
	});

	it("flush() resolves instead of throwing when no project is open", async () => {
		const editor = EditorCore.getInstance();

		expect(editor.project.getActiveOrNull()).toBeNull();

		await expect(editor.save.flush()).resolves.toBeUndefined();
	});

	it("a pending autosave that fires after the project closes does not throw", async () => {
		const editor = EditorCore.getInstance();

		// What an edit does: arm the debounce timer.
		editor.save.markDirty();

		// The user closes the project before the timer fires.
		expect(editor.project.getActiveOrNull()).toBeNull();

		// Waiting past the debounce window is the exact window in which the
		// old code threw an unhandled "No active project" rejection.
		await new Promise((resolve) => setTimeout(resolve, 1000));

		await expect(editor.save.flush()).resolves.toBeUndefined();
		expect(editor.save.getIsDirty()).toBe(false);
	});
});
