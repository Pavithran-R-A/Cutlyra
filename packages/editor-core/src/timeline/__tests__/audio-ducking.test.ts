import { describe, expect, test } from "bun:test";
import {
	DEFAULT_AUDIO_DUCKING,
	clampDuckingSettings,
	collectDuckIntervals,
	duckGainAtTick,
	isDuckedClip,
	normalizeAudioRole,
	type AudioDuckingSettings,
	type DuckInterval,
} from "../audio-ducking";

const TPS = 120_000;
const defaults: AudioDuckingSettings = {
	enabled: true,
	reductionDb: 12,
	attackMs: 150,
	releaseMs: 400,
};
const target = 10 ** (-12 / 20);

function gainAt({
	intervals,
	seconds,
	settings = defaults,
}: {
	intervals: DuckInterval[];
	seconds: number;
	settings?: AudioDuckingSettings;
}): number {
	return duckGainAtTick({
		intervals,
		settings,
		timeTicks: Math.round(seconds * TPS),
		ticksPerSecond: TPS,
	});
}

describe("ducking envelope", () => {
	const intervals = [{ startTicks: 2 * TPS, endTicks: 3 * TPS }];

	test("is transparent with no dialogue, or when disabled", () => {
		expect(gainAt({ intervals: [], seconds: 2.5 })).toBe(1);
		expect(
			gainAt({ intervals, seconds: 2.5, settings: { ...defaults, enabled: false } }),
		).toBe(1);
		expect(
			gainAt({ intervals, seconds: 2.5, settings: { ...defaults, reductionDb: 0 } }),
		).toBe(1);
	});

	test("attacks BEFORE the dialogue so the first word is fully ducked", () => {
		// Attack is 150 ms: the ramp starts at 1.85 s, reaches full depth at 2 s.
		expect(gainAt({ intervals, seconds: 1.8 })).toBeCloseTo(1, 6);
		expect(gainAt({ intervals, seconds: 1.925 })).toBeCloseTo(
			1 + (target - 1) * 0.5,
			4,
		);
		expect(gainAt({ intervals, seconds: 2.0 })).toBeCloseTo(target, 6);
	});

	test("holds at the reduction for the whole interval", () => {
		expect(gainAt({ intervals, seconds: 2.1 })).toBeCloseTo(target, 6);
		expect(gainAt({ intervals, seconds: 2.999 })).toBeCloseTo(target, 4);
	});

	test("releases after the interval and is transparent again", () => {
		expect(gainAt({ intervals, seconds: 3.0 })).toBeCloseTo(target, 6);
		expect(gainAt({ intervals, seconds: 3.2 })).toBeCloseTo(
			target + (1 - target) * 0.5,
			3,
		);
		expect(gainAt({ intervals, seconds: 3.4 })).toBeCloseTo(1, 4);
		expect(gainAt({ intervals, seconds: 4.0 })).toBe(1);
	});

	test("overlapping dialogue holds the bed down once and releases after the last", () => {
		const overlapping = [
			{ startTicks: 2 * TPS, endTicks: 3 * TPS },
			{ startTicks: Math.round(2.5 * TPS), endTicks: 4 * TPS },
		];
		// Inside the first release window but still inside the second interval.
		expect(gainAt({ intervals: overlapping, seconds: 3.2 })).toBeCloseTo(target, 6);
		expect(gainAt({ intervals: overlapping, seconds: 4.2 })).toBeCloseTo(
			target + (1 - target) * 0.5,
			3,
		);
		expect(gainAt({ intervals: overlapping, seconds: 4.5 })).toBe(1);
	});

	test("a zero-length release snaps back without a divide-by-zero", () => {
		expect(
			gainAt({
				intervals: [{ startTicks: TPS, endTicks: 2 * TPS }],
				seconds: 2.0,
				settings: { ...defaults, releaseMs: 0 },
			}),
		).toBe(1);
	});

	test("the attack is clamped at timeline zero", () => {
		expect(
			gainAt({ intervals: [{ startTicks: 0, endTicks: TPS }], seconds: 0 }),
		).toBeCloseTo(target, 6);
	});
});

describe("dialogue intervals", () => {
	const base = {
		startTime: 1,
		duration: 0.5,
		muted: false,
		audioRole: "dialogue" as const,
	};

	test("only unmuted dialogue clips trigger", () => {
		expect(
			collectDuckIntervals({
				clips: [
					base,
					{ ...base, muted: true },
					{ ...base, audioRole: "music" as const },
					{ ...base, audioRole: null },
				],
				ticksPerSecond: TPS,
			}),
		).toEqual([{ startTicks: TPS, endTicks: Math.round(1.5 * TPS) }]);
	});

	test("intervals follow the clip's placed start, so moves and trims move the duck", () => {
		const moved = collectDuckIntervals({
			clips: [{ ...base, startTime: 4, duration: 0.25 }],
			ticksPerSecond: TPS,
		});
		// 3.9 s is a third of the way through the 150 ms attack that starts at 3.85 s.
		expect(gainAt({ intervals: moved, seconds: 3.9 })).toBeCloseTo(
			1 + (target - 1) / 3,
			3,
		);
		expect(gainAt({ intervals: moved, seconds: 4.1 })).toBeCloseTo(target, 4);
		// The 400 ms release runs to 4.65 s after the clip's trimmed end.
		expect(gainAt({ intervals: moved, seconds: 4.3 })).toBeCloseTo(
			target + (1 - target) * 0.125,
			3,
		);
		expect(gainAt({ intervals: moved, seconds: 4.7 })).toBe(1);
	});

	test("only a designated music bed is ducked", () => {
		const intervals = [{ startTicks: 0, endTicks: TPS }];
		expect(isDuckedClip({ audioRole: "music", settings: defaults, intervals })).toBe(true);
		expect(isDuckedClip({ audioRole: "dialogue", settings: defaults, intervals })).toBe(false);
		expect(isDuckedClip({ audioRole: null, settings: defaults, intervals })).toBe(false);
		expect(
			isDuckedClip({
				audioRole: "music",
				settings: { ...defaults, enabled: false },
				intervals,
			}),
		).toBe(false);
	});
});

describe("settings", () => {
	test("defaults match the mission's sensible values", () => {
		expect(DEFAULT_AUDIO_DUCKING).toEqual({
			enabled: true,
			reductionDb: 12,
			attackMs: 150,
			releaseMs: 400,
		});
	});

	test("clamping refuses NaN and out-of-range values", () => {
		expect(
			clampDuckingSettings({
				settings: {
					reductionDb: Number.NaN,
					attackMs: -100,
					releaseMs: 99_999,
				},
			}),
		).toEqual({ enabled: true, reductionDb: 12, attackMs: 0, releaseMs: 4_000 });
	});

	test("role normalisation accepts only the two explicit roles", () => {
		expect(normalizeAudioRole("dialogue")).toBe("dialogue");
		expect(normalizeAudioRole("music")).toBe("music");
		expect(normalizeAudioRole("voiceover")).toBeNull();
		expect(normalizeAudioRole(undefined)).toBeNull();
	});
});
