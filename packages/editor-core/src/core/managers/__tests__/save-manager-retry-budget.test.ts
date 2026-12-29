import { describe, expect, it } from "bun:test";
import { SaveManager } from "@/core/managers/save-manager";

// D-053: a write that fails permanently (a full disk is the real case) must not
// re-arm itself every debounce interval for the life of the process. It backs
// off, gives up, and keeps getIsDirty() honest so the UI can still say the work
// is unsaved. An explicit flush is a deliberate retry and gets a fresh budget.
function makeManager({ onSave }: { onSave: () => Promise<void> }) {
	const noop = { subscribe: () => () => undefined };
	const editor = {
		scenes: noop,
		timeline: noop,
		project: {
			getActiveOrNull: () => ({ metadata: { id: "project-1" } }),
			getIsLoading: () => false,
			getMigrationState: () => ({ isMigrating: false }),
			saveCurrentProject: onSave,
		},
	};
	return new SaveManager({ editor: editor, debounceMs: 5 });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("SaveManager retry budget", () => {
	it("stops retrying a permanently failing write", async () => {
		let attempts = 0;
		const manager = makeManager({
			onSave: async () => {
				attempts += 1;
				throw new Error("disk full");
			},
		});

		manager.markDirty();
		await sleep(400);

		// 5 retries with doubling backoff from a 5 ms debounce is ~6 attempts.
		// Before the budget existed this was ~80 in the same window.
		expect(attempts).toBeGreaterThan(0);
		expect(attempts).toBeLessThanOrEqual(7);
		expect(manager.getIsDirty()).toBe(true);

		const attemptsAtGiveUp = attempts;
		await sleep(150);
		expect(attempts).toBe(attemptsAtGiveUp);

		manager.stop();
	});

	it("gives an explicit flush a fresh budget", async () => {
		let attempts = 0;
		const manager = makeManager({
			onSave: async () => {
				attempts += 1;
				throw new Error("disk full");
			},
		});

		manager.markDirty();
		await sleep(400);
		const afterGiveUp = attempts;

		await manager.flush().catch(() => undefined);
		expect(attempts).toBe(afterGiveUp + 1);

		manager.stop();
	});

	it("resets the budget after a success", async () => {
		let attempts = 0;
		let fail = true;
		const manager = makeManager({
			onSave: async () => {
				attempts += 1;
				if (fail) throw new Error("disk full");
			},
		});

		manager.markDirty();
		await sleep(400);
		const failures = attempts;

		fail = false;
		await manager.flush();
		expect(manager.getIsDirty()).toBe(false);
		expect(attempts).toBe(failures + 1);

		// A further edit is written on the normal schedule again.
		await manager.flush();
		expect(attempts).toBe(failures + 2);

		manager.stop();
	});
});
