import { describe, expect, test } from "bun:test";
import { isRefSelected, toggleRefInSelection } from "./multi-select";

const a = { trackId: "main", elementId: "a" };
const b = { trackId: "main", elementId: "b" };
const c = { trackId: "overlay:1", elementId: "c" };

describe("toggleRefInSelection", () => {
	test("an unselected clip is appended, keeping authored order", () => {
		expect(toggleRefInSelection({ refs: [a], ref: b })).toEqual([a, b]);
	});

	test("a selected clip is removed and the rest keep their order", () => {
		expect(toggleRefInSelection({ refs: [a, b, c], ref: b })).toEqual([a, c]);
	});

	test("removing the only selected clip leaves an empty selection", () => {
		expect(toggleRefInSelection({ refs: [a], ref: a })).toEqual([]);
	});

	test("identity is track AND element: same id on another track is a different clip", () => {
		const otherTrackSameId = { trackId: "overlay:2", elementId: "a" };
		expect(toggleRefInSelection({ refs: [a], ref: otherTrackSameId })).toEqual([
			a,
			otherTrackSameId,
		]);
	});

	test("the input array is never mutated", () => {
		const refs = [a, b];
		toggleRefInSelection({ refs, ref: c });
		toggleRefInSelection({ refs, ref: a });
		expect(refs).toEqual([a, b]);
	});

	test("toggling twice returns the original selection", () => {
		const once = toggleRefInSelection({ refs: [a, b], ref: c });
		expect(toggleRefInSelection({ refs: once, ref: c })).toEqual([a, b]);
	});
});

describe("isRefSelected", () => {
	test("true for a selected clip and false for the same id on another track", () => {
		expect(isRefSelected({ refs: [a, c], ref: a })).toBe(true);
		expect(isRefSelected({ refs: [a, c], ref: b })).toBe(false);
		expect(isRefSelected({ refs: [a], ref: { trackId: "audio:1", elementId: "a" } })).toBe(false);
	});

	test("an empty selection matches nothing", () => {
		expect(isRefSelected({ refs: [], ref: a })).toBe(false);
	});
});
