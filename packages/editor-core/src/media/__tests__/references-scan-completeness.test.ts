import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { EditorCore } from "@/core";
import { referencedCustodyPaths } from "@/media/references";
import { storageService } from "@/services/storage/service";

/**
 * Regression: the prune callers must not accept a partial referenced set.
 *
 * `referencedCustodyPaths` scans every project so that generated custody files
 * shared between projects are never mistaken for garbage. It used to swallow a
 * failed scan and return only the ACTIVE project's paths. The native prune then
 * deletes everything in `<custodyRoot>/freeze/` (and `/reverse/`) that is not in
 * that list, so one storage error during the scan deleted other projects' freeze
 * stills and reversed clips -- irreversible, with no prompt.
 *
 * `strict: true` is what the prune callers now pass: a failed scan must throw so
 * the caller can capture without pruning, instead of pruning with a set that
 * looks complete but is not.
 */
describe("referencedCustodyPaths scan completeness", () => {
	afterEach(() => {
		EditorCore.reset();
	});

	it("throws in strict mode when another project cannot be read", async () => {
		EditorCore.reset();
		const editor = EditorCore.getInstance();
		const failure = new Error("quota exceeded while listing projects");
		const spy = spyOn(storageService, "loadAllProjectsMetadata").mockRejectedValue(
			failure,
		);
		try {
			await expect(
				referencedCustodyPaths({ editor, strict: true }),
			).rejects.toThrow("quota exceeded");
		} finally {
			spy.mockRestore();
		}
	});

	it("still degrades quietly in the default (read-only) mode", async () => {
		EditorCore.reset();
		const editor = EditorCore.getInstance();
		const spy = spyOn(storageService, "loadAllProjectsMetadata").mockRejectedValue(
			new Error("quota exceeded while listing projects"),
		);
		try {
			// Read-only callers tolerate a partial set; nothing is deleted on
			// the strength of it.
			await expect(referencedCustodyPaths({ editor })).resolves.toBeArray();
		} finally {
			spy.mockRestore();
		}
	});
});
