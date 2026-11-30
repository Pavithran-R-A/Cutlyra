import { describe, expect, test } from "bun:test";
import edlSchema from "../../../schema/edl-v1.json";
import { buildEdl, rationalToNumber, validateEdl } from "@/edl";
import { validateAgainstSchema } from "@/edl/__tests__/json-schema";
import {
	buildFixtureMediaAssets,
	buildFixtureProject,
	buildFixtureScene,
	fixtureAssetResolver,
	FIXTURE_OUTPUT,
} from "@/edl/__tests__/fixture";
import {
	MAX_RETIME_RAMP_POINTS,
	RETIME_RAMP_PRESETS,
	adjustRetimeForTrimChange,
	buildRampRetime,
	buildRetimeRampPreset,
	getClipTimeAtSourceTime,
	getEffectiveRateAt,
	getRetimeRampMeanRate,
	getSourceSpanAtClipTime,
	getSourceTimeAtClipTime,
	getTimelineDurationForSourceSpan,
	isRampedRetime,
	normalizeRetimeConfig,
	normalizeRetimeRamp,
	sliceRetimeRamp,
	splitRetimeAtClipTime,
} from "@/retime";
import type { RetimeConfig, SceneTracks, VideoElement } from "@/timeline";
import { applyElementUpdate } from "@/timeline/update-pipeline";
import { ZERO_MEDIA_TIME, mediaTime } from "@/wasm";

/** 0.5x -> 2x linear over normalized clip time. Mean = 1.25. */
const linearRamp: RetimeConfig = buildRampRetime({
	points: [
		{ at: 0, rate: 0.5 },
		{ at: 1, rate: 2 },
	],
	easing: "linear",
});

const DURATION = 10;

describe("speed ramp — canonical profile", () => {
	test("a constant retime is untouched (legacy path)", () => {
		expect(getSourceTimeAtClipTime({ clipTime: 5, retime: { rate: 2 } })).toBe(10);
		expect(getSourceTimeAtClipTime({ clipTime: 5 })).toBe(5);
		expect(getEffectiveRateAt({ retime: { rate: 3 } })).toBe(3);
	});

	test("a two-point linear ramp integrates exactly", () => {
		// rate(u) = 0.5 + 1.5u; ∫₀¹ = 1.25
		expect(getRetimeRampMeanRate({ retime: linearRamp })).toBeCloseTo(1.25, 12);
		// ∫₀^0.5 = 0.25 + 1.5·0.125 = 0.4375
		expect(
			getSourceTimeAtClipTime({
				clipTime: 5,
				retime: linearRamp,
				clipDuration: DURATION,
			}),
		).toBeCloseTo(4.375, 12);
		expect(
			getSourceTimeAtClipTime({
				clipTime: DURATION,
				retime: linearRamp,
				clipDuration: DURATION,
			}),
		).toBeCloseTo(12.5, 12);
	});

	test("the instantaneous rate follows the profile", () => {
		expect(
			getEffectiveRateAt({
				retime: linearRamp,
				clipTime: 0,
				clipDuration: DURATION,
			}),
		).toBeCloseTo(0.5, 12);
		expect(
			getEffectiveRateAt({
				retime: linearRamp,
				clipTime: 5,
				clipDuration: DURATION,
			}),
		).toBeCloseTo(1.25, 12);
		expect(
			getEffectiveRateAt({
				retime: linearRamp,
				clipTime: 10,
				clipDuration: DURATION,
			}),
		).toBeCloseTo(2, 12);
	});

	test("smooth easing uses the cubic smoothstep integral", () => {
		const smooth = buildRampRetime({
			points: [
				{ at: 0, rate: 1 },
				{ at: 1, rate: 2 },
			],
			easing: "smooth",
		});
		// ∫₀¹ (1 + smoothstep) = 1.5
		expect(getRetimeRampMeanRate({ retime: smooth })).toBeCloseTo(1.5, 12);
		// ∫₀^0.5 = 0.5 + (0.5³ − 0.5⁴/2) = 0.59375
		expect(
			getSourceTimeAtClipTime({
				clipTime: 0.5,
				retime: smooth,
				clipDuration: 1,
			}),
		).toBeCloseTo(0.59375, 12);
	});

	test("duration is sourceSpan / meanRate in both directions", () => {
		expect(
			getTimelineDurationForSourceSpan({ sourceSpan: 12.5, retime: linearRamp }),
		).toBeCloseTo(10, 12);
		expect(
			getTimelineDurationForSourceSpan({ sourceSpan: 10, retime: linearRamp }),
		).toBeCloseTo(8, 12);
		expect(getSourceSpanAtClipTime({ clipTime: 0 })).toBe(0);
	});

	test("mapping round-trips with no cumulative drift", () => {
		for (let i = 0; i <= 200; i++) {
			const clipTime = (i / 200) * DURATION;
			const sourceTime = getSourceTimeAtClipTime({
				clipTime,
				retime: linearRamp,
				clipDuration: DURATION,
			});
			const back = getClipTimeAtSourceTime({
				sourceTime,
				retime: linearRamp,
				clipDuration: DURATION,
			});
			expect(back).toBeCloseTo(clipTime, 9);
		}
	});

	test("the inverse saturates instead of extrapolating", () => {
		expect(
			getClipTimeAtSourceTime({
				sourceTime: 1000,
				retime: linearRamp,
				clipDuration: DURATION,
			}),
		).toBeCloseTo(DURATION, 12);
		expect(
			getClipTimeAtSourceTime({
				sourceTime: -5,
				retime: linearRamp,
				clipDuration: DURATION,
			}),
		).toBe(0);
	});

	test("endpoints are filled when the author omits 0 or 1", () => {
		const profile = normalizeRetimeRamp({
			ramp: {
				points: [
					{ at: 0.25, rate: 2 },
					{ at: 0.75, rate: 4 },
				],
			},
		});
		expect(profile?.points[0]).toEqual({ at: 0, rate: 2 });
		expect(profile?.points[profile.points.length - 1]).toEqual({ at: 1, rate: 4 });
	});

	test("points are clamped, sorted and bounded", () => {
		const messy = normalizeRetimeRamp({
			ramp: {
				easing: "linear",
				points: [
					{ at: 1.5, rate: 200 },
					{ at: -1, rate: 0 },
					{ at: 0.5, rate: Number.NaN },
				],
			},
		});
		expect(messy).not.toBeNull();
		const points = messy?.points ?? [];
		expect(points[0].at).toBe(0);
		expect(points[points.length - 1].at).toBe(1);
		// clampRetimeRate: <=0/NaN -> 1, >5 -> 5
		expect(points.map((point) => point.rate)).toEqual([1, 1, 5]);

		const many = normalizeRetimeRamp({
			ramp: {
				points: Array.from({ length: 80 }, (_, index) => ({
					at: index / 79,
					rate: 1 + (index % 3),
				})),
			},
		});
		expect((many?.points.length ?? 0) <= MAX_RETIME_RAMP_POINTS).toBe(true);
		expect(many?.points[0].at).toBe(0);
		expect(many?.points[many.points.length - 1].at).toBe(1);
	});

	test("degenerate ramps fall back to the constant model", () => {
		expect(isRampedRetime({ retime: { rate: 1 } })).toBe(false);
		expect(
			isRampedRetime({
				retime: { rate: 1, ramp: { points: [{ at: 0, rate: 1 }] } },
			}),
		).toBe(false);
		expect(
			isRampedRetime({
				retime: {
					rate: 1,
					ramp: {
						points: [
							{ at: 0, rate: 2 },
							{ at: 1, rate: 2 },
						],
					},
				},
			}),
		).toBe(false);
		// Negative / zero / NaN point rates collapse to 1.0 and stay constant.
		expect(
			isRampedRetime({
				retime: {
					rate: 1,
					ramp: {
						points: [
							{ at: 0, rate: 0 },
							{ at: 1, rate: -4 },
						],
					},
				},
			}),
		).toBe(false);
		// A single authored point is a constant, not a ramp.
		const single = buildRampRetime({ points: [{ at: 0.5, rate: 2 }] });
		expect(single.ramp).toBeUndefined();
		expect(single.rate).toBe(2);
	});

	test("normalizing enforces the ramped pitch policy", () => {
		const normalized = normalizeRetimeConfig({
			retime: {
				rate: 1,
				maintainPitch: true,
				ramp: {
					points: [
						{ at: 0, rate: 0.5 },
						{ at: 1, rate: 2 },
					],
				},
			},
		});
		expect(normalized?.maintainPitch).toBe(false);
		expect(normalized?.rate).toBeCloseTo(1.25, 12);
		expect(normalized?.ramp?.points.length).toBe(2);
	});
});

describe("speed ramp — split, trim and resize semantics", () => {
	test("splitting a ramp slices it instead of replaying it", () => {
		const { left, right } = splitRetimeAtClipTime({
			retime: linearRamp,
			splitClipTime: 5,
			clipDuration: DURATION,
		});
		expect(left && isRampedRetime({ retime: left })).toBe(true);
		expect(right && isRampedRetime({ retime: right })).toBe(true);
		// Left covers u∈[0,0.5] of the original: 0.5x → 1.25x, mean 0.875.
		expect(getRetimeRampMeanRate({ retime: left })).toBeCloseTo(0.875, 12);
		// Right covers u∈[0.5,1]: 1.25x → 2x, mean 1.625.
		expect(getRetimeRampMeanRate({ retime: right })).toBeCloseTo(1.625, 12);

		const leftSourceSpan = getSourceSpanAtClipTime({
			clipTime: 5,
			retime: linearRamp,
			clipDuration: DURATION,
		});
		expect(
			getTimelineDurationForSourceSpan({ sourceSpan: leftSourceSpan, retime: left }),
		).toBeCloseTo(5, 9);
		const rightSourceSpan =
			getSourceSpanAtClipTime({
				clipTime: DURATION,
				retime: linearRamp,
				clipDuration: DURATION,
			}) - leftSourceSpan;
		expect(
			getTimelineDurationForSourceSpan({ sourceSpan: rightSourceSpan, retime: right }),
		).toBeCloseTo(5, 9);
	});

	test("splitting at the edges returns one side only", () => {
		expect(
			splitRetimeAtClipTime({
				retime: linearRamp,
				splitClipTime: 0,
				clipDuration: DURATION,
			}),
		).toEqual({ left: undefined, right: linearRamp });
		expect(
			splitRetimeAtClipTime({
				retime: linearRamp,
				splitClipTime: DURATION,
				clipDuration: DURATION,
			}),
		).toEqual({ left: linearRamp, right: undefined });
	});

	test("splitting a constant retime keeps both halves identical", () => {
		const constant: RetimeConfig = { rate: 2, maintainPitch: true };
		const { left, right } = splitRetimeAtClipTime({
			retime: constant,
			splitClipTime: 3,
			clipDuration: 10,
		});
		expect(left).toBe(constant);
		expect(right).toBe(constant);
	});

	test("trimming the head re-targets the ramp to the kept window", () => {
		const trimmed = adjustRetimeForTrimChange({
			retime: linearRamp,
			clipTrimTime: 2.5,
			side: "start",
			clipDuration: DURATION,
		});
		expect(trimmed && isRampedRetime({ retime: trimmed })).toBe(true);
		// Window u∈[0.25,1]: starts at 0.875x and ends at 2x => mean 1.4375.
		expect(getRetimeRampMeanRate({ retime: trimmed })).toBeCloseTo(1.4375, 12);
		// The retained source span (F(1)−F(0.25)) = 1.25−0.171875 = 1.078125
		// of the original duration; that is 7.5 timeline seconds at that mean.
		expect(
			getTimelineDurationForSourceSpan({
				sourceSpan: DURATION * 1.078125,
				retime: trimmed,
			}),
		).toBeCloseTo(7.5, 9);
	});

	test("trimming the tail keeps the head profile", () => {
		const trimmed = adjustRetimeForTrimChange({
			retime: linearRamp,
			clipTrimTime: 2.5,
			side: "end",
			clipDuration: DURATION,
		});
		// Window u∈[0,0.75]: 0.5x → 1.625x.
		expect(getRetimeRampMeanRate({ retime: trimmed })).toBeCloseTo(1.0625, 12);
		expect(
			getTimelineDurationForSourceSpan({
				sourceSpan: DURATION * 0.796875,
				retime: trimmed,
			}),
		).toBeCloseTo(7.5, 9);
	});

	test("a constant retime survives trimming unchanged", () => {
		const constant: RetimeConfig = { rate: 2 };
		expect(
			adjustRetimeForTrimChange({
				retime: constant,
				clipTrimTime: 1,
				side: "start",
				clipDuration: 10,
			}),
		).toBe(constant);
	});

	test("slice windows are deterministic and normalized", () => {
		const slice = sliceRetimeRamp({ retime: linearRamp, from: 0.25, to: 0.75 });
		const points = normalizeRetimeRamp({ ramp: slice?.ramp })?.points ?? [];
		expect(points[0].at).toBe(0);
		expect(points[points.length - 1].at).toBe(1);
		expect(slice && isRampedRetime({ retime: slice })).toBe(true);
		expect(sliceRetimeRamp({ retime: linearRamp, from: 0.5, to: 0.5 })).toBeUndefined();
	});
});

describe("speed ramp — engine integration", () => {
	test("patching a retime recomputes duration from the ramp's mean", () => {
		const element: VideoElement = {
			id: "el-1",
			type: "video",
			name: "clip",
			mediaId: "media-1",
			startTime: ZERO_MEDIA_TIME,
			duration: mediaTime({ ticks: 10 }),
			trimStart: ZERO_MEDIA_TIME,
			trimEnd: ZERO_MEDIA_TIME,
			sourceDuration: mediaTime({ ticks: 10 }),
			params: {},
		};
		const tracks: SceneTracks = {
			main: {
				id: "main",
				name: "Main",
				type: "video",
				elements: [element],
				muted: false,
				hidden: false,
			},
			overlay: [],
			audio: [],
		};
		const updated = applyElementUpdate({
			element,
			patch: { retime: linearRamp },
			context: { tracks, trackId: "main" },
		});
		// 10 source ticks consumed but the ramp averages 1.25x.
		expect(updated.duration).toBeCloseTo(8, 6);
		expect(
			updated.type === "video" && isRampedRetime({ retime: updated.retime }),
		).toBe(true);
	});

	test("a saved/restored retime round-trips losslessly", () => {
		// What a project save writes (JSON) must read back to the same config.
		const serialized: unknown = JSON.parse(
			JSON.stringify({ retime: linearRamp }),
		);
		expect(serialized).toEqual({ retime: linearRamp });
		// And normalisation is idempotent on that value, which is what the
		// load path runs.
		expect(normalizeRetimeConfig({ retime: linearRamp })).toEqual(linearRamp);
	});

	test("presets build real ramps in the shared model", () => {
		for (const preset of RETIME_RAMP_PRESETS) {
			const retime = buildRetimeRampPreset({ id: preset.id });
			expect(isRampedRetime({ retime })).toBe(true);
			expect(retime.maintainPitch).toBe(false);
		}
	});
});

describe("speed ramp — EDL bridge", () => {
	function buildRampedEdl() {
		const scene = buildFixtureScene();
		const element = scene.tracks.main.elements.find(
			(candidate) => candidate.type === "video",
		);
		if (!element) throw new Error("fixture has no video element");
		element.retime = linearRamp;
		return buildEdl({
			project: buildFixtureProject(),
			scene,
			mediaAssets: buildFixtureMediaAssets(),
			output: FIXTURE_OUTPUT,
			resolveAsset: fixtureAssetResolver,
		});
	}

	test("emits tick-offset points, the mean speed and an integrated span", () => {
		const edl = buildRampedEdl();
		const clip = edl.tracks
			.find((track) => track.kind === "main")
			?.clips.find((candidate) => candidate.clipId === "clip-a");
		expect(clip?.speedRamp?.easing).toBe("linear");
		expect(clip?.speedRamp?.points.length).toBe(2);
		expect(clip?.speedRamp?.points[0].atTicks).toBe(0);
		expect(clip?.speedRamp?.points[1].atTicks).toBe(clip?.durationTicks);
		expect(rationalToNumber(clip?.speed ?? { numerator: 0, denominator: 1 })).toBeCloseTo(
			1.25,
			6,
		);
		expect(
			(clip?.sourceEndTicks ?? 0) - (clip?.sourceStartTicks ?? 0),
		).toBe(Math.round((clip?.durationTicks ?? 0) * 1.25));
		expect(clip?.maintainPitch).toBe(false);
	});

	test("a ramped EDL passes validateEdl and the JSON schema", () => {
		const edl = buildRampedEdl();
		expect(validateEdl({ edl }).errors).toEqual([]);
		// `validateAgainstSchema` walks `unknown` (see json-schema.ts), so the
		// built EDL and the imported schema go in with no casts at all.
		expect(validateAgainstSchema({ value: edl, schema: edlSchema })).toEqual([]);
	});

	test("rejects a ramp whose declared span disagrees with the curve", () => {
		const edl = buildRampedEdl();
		const broken = {
			...edl,
			tracks: edl.tracks.map((track) => ({
				...track,
				clips: track.clips.map((candidate) =>
					candidate.clipId === "clip-a"
						? { ...candidate, sourceEndTicks: candidate.sourceEndTicks + 5000 }
						: candidate,
				),
			})),
		};
		const result = validateEdl({ edl: broken });
		expect(result.ok).toBe(false);
		expect(result.errors.some((error) => error.path.endsWith(".sourceEndTicks"))).toBe(true);
	});

	test("rejects out-of-order or out-of-range ramp points", () => {
		const edl = buildRampedEdl();
		const tampered = {
			...edl,
			tracks: edl.tracks.map((track) => ({
				...track,
				clips: track.clips.map((candidate) =>
					candidate.clipId === "clip-a" && candidate.speedRamp
						? {
								...candidate,
								speedRamp: {
									easing: "linear" as const,
									points: [
										{ atTicks: 100, rate: { numerator: 1, denominator: 1 } },
										{ atTicks: 50, rate: { numerator: 9, denominator: 1 } },
									],
								},
							}
						: candidate,
				),
			})),
		};
		const result = validateEdl({ edl: tampered });
		expect(result.ok).toBe(false);
		expect(result.errors.some((error) => error.path.includes(".speedRamp."))).toBe(true);
	});
});
