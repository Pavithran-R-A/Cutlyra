import { describe, expect, test } from "bun:test";
import { mediaTime, TICKS_PER_SECOND } from "@cutlyra/editor-core/wasm";
import type { UploadAudioElement } from "@cutlyra/editor-core/timeline";
import { resolveAnimationPathValueAtTime } from "@cutlyra/editor-core/animation";
import {
	buildVolumeAnimations,
	clampVolumeDb,
	readVolumeInterpolation,
	readVolumeKeyframePoints,
	removeVolumeAnimations,
	resolveVolumeDbAtTime,
	volumeInterpolationMatches,
	type VolumeKeyframePoint,
} from "../editor/volume-keyframes";

const TPS = TICKS_PER_SECOND;

function audioElement({
	params = { volume: 0 },
	animations,
}: {
	params?: Record<string, number>;
	animations?: UploadAudioElement["animations"];
} = {}): UploadAudioElement {
	return {
		id: "clip-audio",
		name: "tone.wav",
		type: "audio",
		mediaId: "media-audio",
		sourceType: "upload",
		duration: mediaTime({ ticks: 4 * TPS }),
		startTime: mediaTime({ ticks: 0 }),
		trimStart: mediaTime({ ticks: 0 }),
		trimEnd: mediaTime({ ticks: 0 }),
		params,
		animations,
	};
}

function point({ id, at, db }: { id: string; at: number; db: number }): VolumeKeyframePoint {
	return { id, time: mediaTime({ ticks: at * TPS }), db };
}

describe("volume keyframes", () => {
	test("an un-keyed clip has no points and resolves to its static volume", () => {
		const element = audioElement({ params: { volume: -6 } });
		expect(readVolumeKeyframePoints({ element })).toEqual([]);
		expect(resolveVolumeDbAtTime({ element, localTime: mediaTime({ ticks: TPS }) })).toBe(-6);
		expect(readVolumeInterpolation({ element })).toBeNull();
	});

	test("points are written to the volume channel and read back in time order", () => {
		const element = audioElement();
		const animations = buildVolumeAnimations({
			element,
			points: [point({ id: "k-end", at: 2, db: -60 }), point({ id: "k-start", at: 0, db: 0 })],
			interpolation: "linear",
		});
		const keyed = { ...element, animations };
		const points = readVolumeKeyframePoints({ element: keyed });
		expect(points.map((entry) => entry.id)).toEqual(["k-start", "k-end"]);
		expect(points.map((entry) => entry.db)).toEqual([0, -60]);
		// Linear across the whole 2 s span.
		expect(resolveVolumeDbAtTime({ element: keyed, localTime: mediaTime({ ticks: TPS }) })).toBeCloseTo(-30, 6);
	});

	test("moving a key keeps its id; dropping a key removes it from the channel", () => {
		const element = audioElement();
		const first = buildVolumeAnimations({
			element,
			points: [point({ id: "k-a", at: 0, db: 0 }), point({ id: "k-b", at: 2, db: -20 })],
			interpolation: "linear",
		});
		const moved = buildVolumeAnimations({
			element: { ...element, animations: first },
			points: [point({ id: "k-a", at: 0, db: 0 }), point({ id: "k-b", at: 1, db: -20 })],
			interpolation: "linear",
		});
		expect(readVolumeKeyframePoints({ element: { ...element, animations: moved } }).map((p) => p.id)).toEqual([
			"k-a",
			"k-b",
		]);
		const removed = buildVolumeAnimations({
			element: { ...element, animations: moved },
			points: [point({ id: "k-b", at: 1, db: -20 })],
			interpolation: "linear",
		});
		expect(readVolumeKeyframePoints({ element: { ...element, animations: removed } }).map((p) => p.id)).toEqual([
			"k-b",
		]);
	});

	test("levels clamp to the engine's dB range", () => {
		expect(clampVolumeDb({ db: 40 })).toBe(20);
		expect(clampVolumeDb({ db: -100 })).toBe(-60);
		expect(clampVolumeDb({ db: Number.NaN })).toBe(0);
		const element = audioElement();
		const animations = buildVolumeAnimations({
			element,
			points: [point({ id: "k-a", at: 0, db: 40 }), point({ id: "k-b", at: 2, db: -100 })],
			interpolation: "linear",
		});
		expect(readVolumeKeyframePoints({ element: { ...element, animations } }).map((p) => p.db)).toEqual([20, -60]);
	});

	test("hold keeps the previous level until the next point", () => {
		const element = audioElement();
		const animations = buildVolumeAnimations({
			element,
			points: [point({ id: "k-a", at: 0, db: 0 }), point({ id: "k-b", at: 2, db: -40 })],
			interpolation: "hold",
		});
		const keyed = { ...element, animations };
		expect(readVolumeInterpolation({ element: keyed })).toBe("hold");
		expect(resolveVolumeDbAtTime({ element: keyed, localTime: mediaTime({ ticks: Math.round(1.9 * TPS) }) })).toBe(0);
		expect(resolveVolumeDbAtTime({ element: keyed, localTime: mediaTime({ ticks: 2 * TPS }) })).toBe(-40);
	});

	test("smooth eases the segment instead of interpolating linearly", () => {
		const element = audioElement();
		const animations = buildVolumeAnimations({
			element,
			points: [point({ id: "k-a", at: 0, db: 0 }), point({ id: "k-b", at: 2, db: -60 })],
			interpolation: "smooth",
		});
		const keyed = { ...element, animations };
		expect(readVolumeInterpolation({ element: keyed })).toBe("smooth");
		expect(volumeInterpolationMatches({ element: keyed, interpolation: "smooth" })).toBe(true);
		expect(volumeInterpolationMatches({ element: keyed, interpolation: "linear" })).toBe(false);
		const quarter = resolveVolumeDbAtTime({ element: keyed, localTime: mediaTime({ ticks: Math.round(0.5 * TPS) }) });
		// cubic-bezier(0.42, 0, 0.58, 1) barely moves at first: about 13% of the
		// way into a −60 dB drop at a quarter of the segment, where linear is 25%.
		expect(quarter).toBeGreaterThan(-15);
		expect(quarter).toBeLessThan(-1);
		// The curve is symmetric, so the midpoint still sits at half the drop.
		expect(resolveVolumeDbAtTime({ element: keyed, localTime: mediaTime({ ticks: TPS }) })).toBeCloseTo(-30, 1);
	});

	test("switching interpolation reuses the same points", () => {
		const element = audioElement();
		const linear = buildVolumeAnimations({
			element,
			points: [point({ id: "k-a", at: 0, db: 0 }), point({ id: "k-b", at: 2, db: -30 })],
			interpolation: "linear",
		});
		const hold = buildVolumeAnimations({
			element: { ...element, animations: linear },
			points: readVolumeKeyframePoints({ element: { ...element, animations: linear } }),
			interpolation: "hold",
		});
		const keyed = { ...element, animations: hold };
		expect(readVolumeKeyframePoints({ element: keyed }).map((p) => p.id)).toEqual(["k-a", "k-b"]);
		expect(readVolumeInterpolation({ element: keyed })).toBe("hold");
	});

	test("reset removes every volume key and leaves other channels alone", () => {
		const element = audioElement();
		const withOpacity = buildVolumeAnimations({
			element,
			points: [point({ id: "k-a", at: 0, db: 0 })],
			interpolation: "linear",
		});
		const animations = resolveAnimationPathValueAtTime({
			animations: withOpacity,
			propertyPath: "volume",
			localTime: mediaTime({ ticks: 0 }),
			fallbackValue: 0,
		});
		expect(animations).toBe(0);
		const cleared = removeVolumeAnimations({ element: { ...element, animations: withOpacity } });
		expect(readVolumeKeyframePoints({ element: { ...element, animations: cleared } })).toEqual([]);
	});
});
