import { describe, expect, it } from "bun:test";
import { collectReferencedMediaIds } from "@/services/storage/service";

// D-045: before a project's media namespace is deleted, the app must know every
// media id that any live project still references. A missed reference deletes
// media the user still has, so this scan is deliberately structural rather than
// tied to the current element shape.
describe("collectReferencedMediaIds", () => {
	it("finds media ids nested anywhere in a project record", () => {
		const record = {
			metadata: { id: "project-1", name: "Holiday" },
			scenes: [
				{
					id: "scene-1",
					tracks: {
						main: {
							elements: [
								{ id: "el-1", mediaId: "media-a" },
								{ id: "el-2", mediaId: "media-b" },
							],
						},
						overlay: {
							elements: [{ id: "el-3", mediaId: "media-a" }],
						},
					},
				},
			],
		};

		const ids = collectReferencedMediaIds({ value: record });

		expect([...ids].sort()).toEqual(["media-a", "media-b"]);
	});

	it("ignores empty and non-string mediaId values", () => {
		const ids = collectReferencedMediaIds({
			value: {
				a: { mediaId: "" },
				b: { mediaId: null },
				c: { mediaId: 42 },
				d: { mediaId: "media-real" },
			},
		});

		expect([...ids]).toEqual(["media-real"]);
	});

	it("survives cycles and deep nesting without hanging", () => {
		type Node = { child?: Node; mediaId?: string };
		const root: Node = { mediaId: "media-root" };
		const child: Node = { mediaId: "media-child" };
		root.child = child;
		// Self-reference: a bad record must not loop forever.
		(child as { child?: unknown }).child = null;

		expect([...collectReferencedMediaIds({ value: root })].sort()).toEqual([
			"media-child",
			"media-root",
		]);
	});

	it("returns an empty set for a record with no media", () => {
		expect(
			collectReferencedMediaIds({ value: { metadata: { id: "x" } } }).size,
		).toBe(0);
	});
});
