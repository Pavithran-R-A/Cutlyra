// Tests deliberately reach into the document with narrowing casts: they poke
// invalid values into a valid EDL to prove `validateEdl` catches them, and they
// hand raw imported JSON to the schema checker. Both are the point of the file.
/* eslint-disable @typescript-eslint/no-unsafe-type-assertion */
import { describe, expect, test } from "bun:test";
import edlSchema from "../../../schema/edl-v1.json";
import goldenEdl from "./golden-edl-v1.json";
import {
	buildEdl,
	parseEdl,
	serializeEdl,
	type Edl,
	EDL_SCHEMA_ID,
	EDL_VERSION,
	rationalFromNumber,
	rationalToNumber,
	reduceRational,
	scaleTicks,
	validateEdl,
} from "../index";
import { TICKS_PER_SECOND } from "@/wasm";
import type { TimelineElement } from "@/timeline/types";
import {
	buildFixtureMediaAssets,
	buildFixtureProject,
	buildFixtureScene,
	fixtureAssetResolver,
	FIXTURE_OUTPUT,
} from "./fixture";
import { validateAgainstSchema } from "./json-schema";

const TPS = 120_000;

function buildFixtureEdl(): Edl {
	return buildEdl({
		project: buildFixtureProject(),
		scene: buildFixtureScene(),
		mediaAssets: buildFixtureMediaAssets(),
		output: FIXTURE_OUTPUT,
		resolveAsset: fixtureAssetResolver,
	});
}

// ---------------------------------------------------------------------------
// Tick and rational math — the invariant the whole bridge rests on.
// ---------------------------------------------------------------------------
describe("EDL tick math", () => {
	test("the engine's tick rate is what the EDL advertises", () => {
		expect(TICKS_PER_SECOND).toBe(TPS);
		expect(buildFixtureEdl().meta.ticksPerSecond).toBe(TPS);
	});

	test("rationalFromNumber is exact for every speed the UI can produce", () => {
		// retime/rate.ts clamps to [0.01, 5]; these are the preset stops.
		for (const rate of [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4, 5]) {
			const r = rationalFromNumber({ value: rate });
			expect(Number.isInteger(r.numerator)).toBe(true);
			expect(Number.isInteger(r.denominator)).toBe(true);
			expect(rationalToNumber(r)).toBe(rate);
		}
	});

	test("rationalFromNumber recovers the drop-frame rates exactly", () => {
		expect(rationalFromNumber({ value: 30000 / 1001 })).toEqual({
			numerator: 30000,
			denominator: 1001,
		});
		expect(rationalFromNumber({ value: 24000 / 1001 })).toEqual({
			numerator: 24000,
			denominator: 1001,
		});
	});

	test("rationalFromNumber rejects values the bridge cannot carry", () => {
		expect(() => rationalFromNumber({ value: 0 })).toThrow();
		expect(() => rationalFromNumber({ value: -1 })).toThrow();
		expect(() => rationalFromNumber({ value: Number.NaN })).toThrow();
		expect(() => rationalFromNumber({ value: Number.POSITIVE_INFINITY })).toThrow();
	});

	test("reduceRational normalises sign and common factors", () => {
		expect(reduceRational({ numerator: 60, denominator: 24 })).toEqual({
			numerator: 5,
			denominator: 2,
		});
		expect(reduceRational({ numerator: -3, denominator: -6 })).toEqual({
			numerator: 1,
			denominator: 2,
		});
	});

	test("scaleTicks always returns an integer and rounds half away from zero", () => {
		expect(scaleTicks({ ticks: 100, rate: { numerator: 3, denominator: 2 } })).toBe(150);
		// 5 * 1/2 = 2.5 -> 3, matching roundMediaTime, not Math.round's -0 quirk.
		expect(scaleTicks({ ticks: 5, rate: { numerator: 1, denominator: 2 } })).toBe(3);
		expect(scaleTicks({ ticks: -5, rate: { numerator: 1, denominator: 2 } })).toBe(-3);
		expect(scaleTicks({ ticks: 0, rate: { numerator: 7, denominator: 3 } })).toBe(0);
	});

	test("every time-shaped value in a built EDL is an integer", () => {
		const edl = buildFixtureEdl();
		const offenders: string[] = [];

		const walk = ({ value, path }: { value: unknown; path: string }): void => {
			if (Array.isArray(value)) {
				value.forEach((item, i) => walk({ value: item, path: `${path}[${i}]` }));
				return;
			}
			if (value === null || typeof value !== "object") return;
			for (const [key, child] of Object.entries(value)) {
				const childPath = `${path}.${key}`;
				const looksTemporal =
					key.endsWith("Ticks") ||
					key === "ticksPerSecond" ||
					key === "numerator" ||
					key === "denominator";
				if (looksTemporal && typeof child === "number" && !Number.isInteger(child)) {
					offenders.push(`${childPath} = ${child}`);
				}
				walk({ value: child, path: childPath });
			}
		};

		walk({ value: edl, path: "$" });
		expect(offenders).toEqual([]);
	});
});

// ---------------------------------------------------------------------------
// buildEdl: the project graph -> EDL mapping
// ---------------------------------------------------------------------------
describe("buildEdl", () => {
	test("carries the project frame rate as an exact rational, not a float", () => {
		const edl = buildFixtureEdl();
		expect(edl.meta.frameRate).toEqual({ numerator: 30000, denominator: 1001 });
		// The trap: 30000/1001 is 29.970029..., and 29.97 is not the same number.
		expect(rationalToNumber(edl.meta.frameRate)).not.toBe(29.97);
	});

	test("z-orders tracks bottom-to-top with the main track at the bottom", () => {
		// scene-builder composites [...overlay, main].reverse(), so main paints
		// first (bottom) and overlay[0] paints last (top). The EDL states that
		// outright instead of making each native mapper re-derive it.
		const edl = buildFixtureEdl();
		const composited = edl.tracks.filter((t) => t.zIndex !== null);
		expect(composited.map((t) => [t.trackId, t.zIndex])).toEqual([
			["track-main", 0],
			["track-text", 1],
		]);
		const audio = edl.tracks.filter((t) => t.kind === "audio");
		expect(audio).toHaveLength(1);
		expect(audio[0].zIndex).toBeNull();
	});

	test("a 1x clip consumes exactly its timeline duration of source", () => {
		const edl = buildFixtureEdl();
		const clip = edl.tracks[0].clips.find((c) => c.clipId === "clip-a");
		if (!clip) throw new Error("clip-a missing");
		expect(clip.speed).toEqual({ numerator: 1, denominator: 1 });
		expect(clip.startTicks).toBe(0);
		expect(clip.durationTicks).toBe(2 * TPS);
		expect(clip.sourceStartTicks).toBe(TPS / 2);
		expect(clip.sourceEndTicks).toBe(TPS / 2 + 2 * TPS);
	});

	test("a retimed clip's source span is durationTicks x speed, in integers", () => {
		const edl = buildFixtureEdl();
		const clip = edl.tracks[0].clips.find((c) => c.clipId === "clip-b");
		if (!clip) throw new Error("clip-b missing");
		// 1.5x stored as a float in RetimeConfig becomes 3/2 on the bridge.
		expect(clip.speed).toEqual({ numerator: 3, denominator: 2 });
		expect(clip.maintainPitch).toBe(true);
		expect(clip.durationTicks).toBe(2 * TPS);
		// 2 s of timeline at 1.5x consumes 3 s of source.
		expect(clip.sourceEndTicks - clip.sourceStartTicks).toBe(3 * TPS);
	});

	test("converts the asset's seconds-valued duration into ticks", () => {
		const edl = buildFixtureEdl();
		const asset = edl.assets.find((a) => a.assetId === "asset-video-1");
		expect(asset?.durationTicks).toBe(6 * TPS);
		expect(asset?.hasAudio).toBe(true);
		expect(asset?.sourceUri).toBe("cutlyra-media://sandbox/asset-video-1");
	});

	test("leaves asset URIs null when the host supplies no resolver", () => {
		const edl = buildEdl({
			project: buildFixtureProject(),
			scene: buildFixtureScene(),
			mediaAssets: buildFixtureMediaAssets(),
			output: FIXTURE_OUTPUT,
		});
		expect(edl.assets.every((a) => a.sourceUri === null)).toBe(true);
		// Fine for the preview renderer, useless to a native exporter.
		expect(validateEdl({ edl }).ok).toBe(true);
		expect(validateEdl({ edl, options: { strict: true } }).ok).toBe(false);
	});

	test("flattens animations into sorted channels with clip-relative ticks", () => {
		const edl = buildFixtureEdl();
		const title = edl.tracks
			.flatMap((t) => t.clips)
			.find((c) => c.clipId === "clip-title");
		if (!title) throw new Error("clip-title missing");
		expect(title.animations).toHaveLength(1);
		const channel = title.animations[0];
		expect(channel.propertyPath).toBe("opacity");
		expect(channel.componentKey).toBeNull();
		expect(channel.keyframes.map((k) => k.timeTicks)).toEqual([0, TPS / 2]);
		expect(channel.keyframes.map((k) => k.interpolation)).toEqual([
			"linear",
			"hold",
		]);
	});

	test("derives overlays[] consistently with tracks[]", () => {
		const edl = buildFixtureEdl();
		expect(edl.overlays).toHaveLength(1);
		expect(edl.overlays[0]).toMatchObject({
			kind: "text",
			trackId: "track-text",
			clipId: "clip-title",
			zIndex: 1,
			startTicks: TPS / 2,
			durationTicks: 3 * TPS,
		});
	});

	test("emits no transitions for a scene without any", () => {
		expect(buildFixtureEdl().transitions).toEqual([]);
	});

	test("emits scene transitions (round 17: the producer is live), dropping dormant ones", () => {
		const scene = {
			...buildFixtureScene(),
			transitions: [
				// real: clip-a is immediately followed by clip-b on main
				{ id: "tr-1", afterElementId: "clip-a", kind: "fade", duration: 24_000 as never },
				// dormant: target clip does not exist — native mapper would throw
				{ id: "tr-2", afterElementId: "deleted-clip", kind: "fade", duration: 24_000 as never },
				// dormant: clip-b is the LAST main clip, nothing follows it
				{ id: "tr-3", afterElementId: "clip-b", kind: "zoom", duration: 24_000 as never },
			],
		};
		const edl = buildEdl({
			project: buildFixtureProject(),
			scene,
			mediaAssets: buildFixtureMediaAssets(),
			output: FIXTURE_OUTPUT,
			resolveAsset: fixtureAssetResolver,
		});
		expect(edl.transitions).toEqual([
			{
				transitionId: "tr-1",
				afterClipId: "clip-a",
				// "fade" maps to the native compositor's canonical kind
				kind: "cross_fade",
				durationTicks: 24_000,
			},
		]);
	});

	test("slide carries its direction and the incoming head's channels, never on the clip", () => {
		const scene = {
			...buildFixtureScene(),
			transitions: [
				{
					id: "tr-slide",
					afterElementId: "clip-a",
					kind: "slide",
					direction: "up",
					duration: 24_000 as never,
				},
			],
		};
		const edl = buildEdl({
			project: buildFixtureProject(),
			scene,
			mediaAssets: buildFixtureMediaAssets(),
			output: FIXTURE_OUTPUT,
			resolveAsset: fixtureAssetResolver,
		});
		expect(edl.transitions).toHaveLength(1);
		const transition = edl.transitions[0];
		expect(transition).toMatchObject({ kind: "slide", direction: "up" });
		const channels = transition.incomingAnimations ?? [];
		expect(channels.map((c) => c.propertyPath)).toEqual([
			"transform.positionX",
			"transform.positionY",
		]);
		const y = channels[1];
		expect(y.keyframes.map((k) => k.timeTicks)).toEqual([0, 24_000]);
		// "up" = the clip enters from BELOW the frame.
		expect(y.keyframes.map((k) => k.value)).toEqual([
			buildFixtureProject().settings.canvasSize.height,
			0,
		]);
		// The base-sequence copies of the MAIN track stay clean: the head is the
		// animated one (its clock starts at the window; the base copy starts at
		// the window end). Overlay clips keep their own authored keyframes.
		for (const track of edl.tracks.filter((t) => t.kind === "main")) {
			for (const clip of track.clips) expect(clip.animations).toEqual([]);
		}
	});

	test("zoom emits its scale ramp but not the opacity the compositor already ramps", () => {
		const scene = {
			...buildFixtureScene(),
			transitions: [
				{ id: "tr-zoom", afterElementId: "clip-a", kind: "zoom", duration: 24_000 as never },
			],
		};
		const edl = buildEdl({
			project: buildFixtureProject(),
			scene,
			mediaAssets: buildFixtureMediaAssets(),
			output: FIXTURE_OUTPUT,
			resolveAsset: fixtureAssetResolver,
		});
		const channels = edl.transitions[0].incomingAnimations ?? [];
		expect(channels.map((c) => c.propertyPath)).toEqual([
			"transform.scaleX",
			"transform.scaleY",
		]);
		expect(channels[0].keyframes.map((k) => k.value)).toEqual([1.25, 1]);
	});

	test("is deterministic: two builds of the same graph are byte-identical", () => {
		const a = serializeEdl({ edl: buildFixtureEdl() });
		const b = serializeEdl({ edl: buildFixtureEdl() });
		expect(a).toBe(b);
	});
});

// ---------------------------------------------------------------------------
// Noise reduction (additive v1 field)
// ---------------------------------------------------------------------------
describe("noise reduction", () => {
	function buildWithNoiseReduction(noiseReduction: unknown): Edl {
		const scene = buildFixtureScene();
		const first = scene.tracks.main.elements[0];
		scene.tracks.main.elements[0] = {
			...first,
			params: { ...first.params, noiseReduction } as typeof first.params,
		} as typeof first;
		return buildEdl({
			project: buildFixtureProject(),
			scene,
			mediaAssets: buildFixtureMediaAssets(),
			output: FIXTURE_OUTPUT,
			resolveAsset: fixtureAssetResolver,
		});
	}

	function clipA(edl: Edl) {
		const clip = edl.tracks.flatMap((track) => track.clips).find((c) => c.clipId === "clip-a");
		if (!clip) throw new Error("clip-a missing");
		return clip;
	}

	test("is omitted unless enabled, so pre-denoise descriptors stay identical", () => {
		expect(clipA(buildFixtureEdl()).noiseReduction).toBeUndefined();
		expect(serializeEdl({ edl: buildFixtureEdl() })).not.toContain("noiseReduction");
		const disabled = buildWithNoiseReduction({ enabled: false, strengthDb: 18 });
		expect(clipA(disabled).noiseReduction).toBeUndefined();
	});

	test("emits an enabled setting with its strength, clamped to the model's range", () => {
		const enabled = buildWithNoiseReduction({ enabled: true, strengthDb: 18 });
		expect(clipA(enabled).noiseReduction).toEqual({ enabled: true, strengthDb: 18 });
		// The shared normaliser clamps; the EDL never carries a strength the
		// native port would refuse.
		expect(clipA(buildWithNoiseReduction({ enabled: true, strengthDb: 99 })).noiseReduction)
			.toEqual({ enabled: true, strengthDb: 24 });
		expect(clipA(buildWithNoiseReduction({ enabled: true })).noiseReduction).toEqual({
			enabled: true,
			strengthDb: 12,
		});
	});

	test("a built enabled descriptor validates, including against the JSON schema", () => {
		const edl = buildWithNoiseReduction({ enabled: true, strengthDb: 12 });
		expect(validateEdl({ edl }).ok).toBe(true);
		const schemaIssues = validateAgainstSchema({
			value: edl as unknown,
			schema: edlSchema as unknown as Record<string, unknown>,
		});
		expect(schemaIssues).toEqual([]);
	});

	test("rejects a malformed or out-of-range setting instead of guessing", () => {
		const edl = buildWithNoiseReduction({ enabled: true, strengthDb: 12 });
		const clip = clipA(edl);
		if (!clip.noiseReduction) throw new Error("expected noiseReduction");
		clip.noiseReduction.strengthDb = 30;
		expect(validateEdl({ edl }).ok).toBe(false);

		clip.noiseReduction.strengthDb = -1;
		expect(validateEdl({ edl }).ok).toBe(false);

		clip.noiseReduction.strengthDb = 12;
		// @ts-expect-error — deliberately wrong type, which validateEdl must catch.
		clip.noiseReduction.enabled = "yes";
		expect(validateEdl({ edl }).ok).toBe(false);
	});
});

// ---------------------------------------------------------------------------
// Round-trip
// ---------------------------------------------------------------------------
describe("EDL round-trip", () => {
	test("project graph -> EDL -> JSON -> EDL is lossless", () => {
		const edl = buildFixtureEdl();
		const json = serializeEdl({ edl });
		const reparsed = parseEdl({ json });
		expect(reparsed).toEqual(edl);
		expect(serializeEdl({ edl: reparsed })).toBe(json);
	});

	test("clip timings in the EDL reproduce the source graph exactly", () => {
		const scene = buildFixtureScene();
		const edl = buildFixtureEdl();
		const byId = new Map(
			edl.tracks.flatMap((t) => t.clips).map((c) => [c.clipId, c]),
		);

		const sourceElements: TimelineElement[] = [
			...scene.tracks.main.elements,
			...scene.tracks.overlay.flatMap((t) => t.elements as TimelineElement[]),
			...scene.tracks.audio.flatMap((t) => t.elements as TimelineElement[]),
		];

		expect(byId.size).toBe(sourceElements.length);
		for (const element of sourceElements) {
			const clip = byId.get(element.id);
			if (!clip) throw new Error(`clip ${element.id} missing from EDL`);
			expect(clip.startTicks).toBe(element.startTime);
			expect(clip.durationTicks).toBe(element.duration);
			expect(clip.sourceStartTicks).toBe(element.trimStart);
			expect(clip.trimEndTicks).toBe(element.trimEnd);
			expect(clip.kind).toBe(element.type);
		}
	});

	test("the round-tripped document still validates", () => {
		const edl = parseEdl({ json: serializeEdl({ edl: buildFixtureEdl() }) });
		const result = validateEdl({ edl, options: { strict: true } });
		expect(result.errors).toEqual([]);
		expect(result.ok).toBe(true);
	});
});

// ---------------------------------------------------------------------------
// validateEdl
// ---------------------------------------------------------------------------
describe("validateEdl", () => {
	test("accepts the fixture in strict mode", () => {
		const result = validateEdl({ edl: buildFixtureEdl(), options: { strict: true } });
		expect(result.errors).toEqual([]);
		expect(result.ok).toBe(true);
	});

	test("rejects a float tick value", () => {
		const edl = buildFixtureEdl();
		(edl.tracks[0].clips[0] as { startTicks: number }).startTicks = 1.5;
		const result = validateEdl({ edl });
		expect(result.ok).toBe(false);
		expect(result.errors[0].path).toBe("tracks[0].clips[0].startTicks");
		expect(result.errors[0].message).toContain("integer tick count");
	});

	test("rejects a float frame rate smuggled in as a rational", () => {
		const edl = buildFixtureEdl();
		edl.meta.frameRate = { numerator: 29.97, denominator: 1 };
		const result = validateEdl({ edl });
		expect(result.ok).toBe(false);
		expect(result.errors.some((e) => e.path === "meta.frameRate")).toBe(true);
	});

	test("rejects a source span inconsistent with duration x speed", () => {
		const edl = buildFixtureEdl();
		const clip = edl.tracks[0].clips[1];
		clip.sourceEndTicks = clip.sourceStartTicks + 1;
		const result = validateEdl({ edl });
		expect(result.ok).toBe(false);
		expect(
			result.errors.some((e) => e.message.includes("durationTicks x speed")),
		).toBe(true);
	});

	test("rejects a blob: URL, which means nothing to a native exporter", () => {
		const edl = buildFixtureEdl();
		edl.assets[0].sourceUri = "blob:http://localhost/abc";
		const result = validateEdl({ edl });
		expect(result.ok).toBe(false);
		expect(result.errors.some((e) => e.message.includes("blob:"))).toBe(true);
	});

	test("rejects an overlay that disagrees with its clip", () => {
		const edl = buildFixtureEdl();
		edl.overlays[0].startTicks += 1;
		const result = validateEdl({ edl });
		expect(result.ok).toBe(false);
		expect(result.errors.some((e) => e.path === "overlays[0]")).toBe(true);
	});

	test("rejects a non-dense z-order", () => {
		const edl = buildFixtureEdl();
		edl.tracks[1].zIndex = 7;
		const result = validateEdl({ edl });
		expect(result.ok).toBe(false);
		expect(result.errors.some((e) => e.path === "tracks[].zIndex")).toBe(true);
	});

	test("rejects a transition attached to a non-main-track clip", () => {
		const edl = buildFixtureEdl();
		edl.transitions.push({
			transitionId: "t1",
			afterClipId: "clip-title",
			kind: "crossfade",
			durationTicks: TPS / 2,
		});
		const result = validateEdl({ edl });
		expect(result.ok).toBe(false);
		expect(
			result.errors.some((e) => e.message.includes("main-track only")),
		).toBe(true);
	});

	test("rejects an unknown edlVersion outright", () => {
		const edl = buildFixtureEdl();
		(edl.meta as { edlVersion: number }).edlVersion = 2;
		const result = validateEdl({ edl });
		expect(result.ok).toBe(false);
		expect(result.errors).toHaveLength(1);
		expect(result.errors[0].path).toBe("meta.edlVersion");
	});

	test("accepts a valid chroma key and rejects a malformed one", () => {
		const edl = buildFixtureEdl();
		edl.tracks[0].clips[0].effects.push({
			effectId: "fx-chroma",
			type: "chroma-key",
			enabled: true,
			params: { keyColor: "#00b140", similarity: 30, softness: 8, spill: 60 },
		});
		const accepted = validateEdl({ edl });
		expect(accepted.errors).toEqual([]);
		// The fixture already carries an unrelated legacy effect, so only this
		// effect's own warning matters: a mapped type must not add one.
		expect(accepted.warnings.some((w) => w.message.includes("chroma-key"))).toBe(false);

		const broken = buildFixtureEdl();
		broken.tracks[0].clips[0].effects.push({
			effectId: "fx-chroma",
			type: "chroma-key",
			enabled: true,
			params: { keyColor: "green", similarity: 150, softness: -1, spill: "high" },
		});
		const rejected = validateEdl({ edl: broken });
		expect(rejected.ok).toBe(false);
		for (const key of ["keyColor", "similarity", "softness", "spill"]) {
			expect(
				rejected.errors.some((e) => e.path.endsWith(`.params.${key}`)),
				`${key} should be rejected`,
			).toBe(true);
		}
	});

	test("accepts the mapped mask shapes and warns on post-v1 effects", () => {
		const edl = buildFixtureEdl();
		edl.tracks[0].clips[0].masks.push({
			maskId: "m1",
			type: "ellipse",
			params: {
				centerX: 0,
				centerY: 0,
				width: 0.5,
				height: 0.5,
				rotation: 0,
				feather: 12,
				inverted: false,
			},
		});
		edl.tracks[0].clips[0].effects.push({
			effectId: "fx-x",
			type: "body-slim",
			enabled: true,
			params: {},
		});
		const result = validateEdl({ edl });
		expect(result.ok).toBe(true);
		expect(result.warnings.some((w) => w.message.includes("body-slim"))).toBe(true);
	});
});

describe("EDL v1 mask validation", () => {
	function mask(type: string, params: Record<string, unknown>) {
		return { maskId: "m1", type, params };
	}

	const boxParams = {
		centerX: 0.1,
		centerY: -0.05,
		width: 0.6,
		height: 0.4,
		rotation: 30,
		feather: 20,
		inverted: true,
		strokeWidth: 0,
	};

	test("rectangle, circle, ellipse and linear all validate", () => {
		for (const [type, params] of [
			["rectangle", boxParams],
			["circle", { ...boxParams, height: undefined }],
			["ellipse", boxParams],
			["split", { centerX: 0, centerY: 0, rotation: 45, feather: 20, inverted: false }],
			["linear", { centerX: 0, centerY: 0, rotation: 45, feather: 20, inverted: false }],
		] as const) {
			const edl = buildFixtureEdl();
			edl.tracks[0].clips[0].masks.push(mask(type, { ...params }));
			const result = validateEdl({ edl });
			expect(`${type}: ${result.errors.map((e) => e.message).join("; ")}`).toBe(`${type}: `);
		}
	});

	test("an unsupported shape is an error, not a warning", () => {
		const edl = buildFixtureEdl();
		edl.tracks[0].clips[0].masks.push(mask("heart", boxParams));
		const result = validateEdl({ edl });
		expect(result.ok).toBe(false);
		expect(result.errors.some((e) => e.path.endsWith(".type"))).toBe(true);
	});

	test("rejects out-of-range geometry and feather", () => {
		const edl = buildFixtureEdl();
		edl.tracks[0].clips[0].masks.push(
			mask("rectangle", { ...boxParams, width: 0, feather: 1001, rotation: 99999 }),
		);
		const result = validateEdl({ edl });
		expect(result.ok).toBe(false);
		expect(result.errors.some((e) => e.path.endsWith(".params.width"))).toBe(true);
		expect(result.errors.some((e) => e.path.endsWith(".params.feather"))).toBe(true);
		expect(result.errors.some((e) => e.path.endsWith(".params.rotation"))).toBe(true);
	});

	test("rejects a preview-only stroke", () => {
		const edl = buildFixtureEdl();
		edl.tracks[0].clips[0].masks.push(mask("ellipse", { ...boxParams, strokeWidth: 8 }));
		const result = validateEdl({ edl });
		expect(result.ok).toBe(false);
		expect(result.errors.some((e) => e.path.endsWith(".params.strokeWidth"))).toBe(true);
	});
});

// ---------------------------------------------------------------------------
// The frozen artefacts: JSON Schema + golden fixture
// ---------------------------------------------------------------------------
describe("EDL v1 frozen artefacts", () => {
	test("a built EDL validates against schema/edl-v1.json", () => {
		const errors = validateAgainstSchema({
			value: buildFixtureEdl() as unknown,
			schema: edlSchema as unknown as Record<string, unknown>,
		});
		expect(errors).toEqual([]);
	});

	test("the golden fixture validates against the schema", () => {
		const errors = validateAgainstSchema({
			value: goldenEdl as unknown,
			schema: edlSchema as unknown as Record<string, unknown>,
		});
		expect(errors).toEqual([]);
	});

	test("the golden fixture is exactly what buildEdl produces today", () => {
		// If this fails, the EDL contract changed. That is allowed — but it is a
		// deliberate act: update golden-edl-v1.json, bump docs/EDL.md's changelog,
		// and tell the iOS and Android mapper owners. It must never be a silent
		// side effect of an unrelated engine change.
		expect(buildFixtureEdl()).toEqual(goldenEdl as unknown as Edl);
	});

	test("the golden fixture passes strict validation", () => {
		const result = validateEdl({
			edl: goldenEdl as unknown as Edl,
			options: { strict: true },
		});
		expect(result.errors).toEqual([]);
	});

	test("schema $id and version constants agree with the code", () => {
		expect((edlSchema as { $id: string }).$id).toBe(EDL_SCHEMA_ID);
		expect(
			(edlSchema as { $defs: { meta: { properties: { edlVersion: { const: number } } } } })
				.$defs.meta.properties.edlVersion.const,
		).toBe(EDL_VERSION);
		expect(buildFixtureEdl().$schema).toBe(EDL_SCHEMA_ID);
	});
});

/**
 * Round 34 (founder: "make sure captions are always layered on top of
 * text"): overlay stacking otherwise follows track order, so a text track
 * added after the captions out-stacked them. `orderTracks` sorts caption
 * tracks last (highest zIndex = drawn on top), and
 * `services/renderer/scene-builder.ts` applies the same rule so the
 * preview and the export stack identically.
 */
describe("overlay stacking: captions always on top", () => {
	function buildSceneWithCaptionUnderText() {
		const scene = buildFixtureScene();
		const captionTrack = {
			id: "track-caption",
			name: "Captions",
			type: "caption" as const,
			hidden: false,
			elements: [],
		};
		return {
			...scene,
			tracks: {
				...scene.tracks,
				// Captions FIRST in the array — i.e. visually below the text
				// track under the old rule. The builder must still put them on
				// top.
				overlay: [captionTrack as never, ...scene.tracks.overlay],
			},
		};
	}

	test("a caption track outranks a text track added after it", () => {
		const edl = buildEdl({
			project: buildFixtureProject(),
			scene: buildSceneWithCaptionUnderText(),
			mediaAssets: buildFixtureMediaAssets(),
			output: FIXTURE_OUTPUT,
			resolveAsset: fixtureAssetResolver,
		});
		const caption = edl.tracks.find((t) => t.trackId === "track-caption");
		const text = edl.tracks.find((t) => t.trackId === "track-text");
		expect(caption?.zIndex).not.toBeNull();
		expect(text?.zIndex).not.toBeNull();
		expect(caption!.zIndex!).toBeGreaterThan(text!.zIndex!);
	});

	test("the main track stays at the bottom", () => {
		const edl = buildEdl({
			project: buildFixtureProject(),
			scene: buildSceneWithCaptionUnderText(),
			mediaAssets: buildFixtureMediaAssets(),
			output: FIXTURE_OUTPUT,
			resolveAsset: fixtureAssetResolver,
		});
		const main = edl.tracks.find((t) => t.kind === "main");
		const others = edl.tracks.filter(
			(t) => t.kind === "overlay" && t.zIndex !== null,
		);
		for (const track of others) {
			expect(track.zIndex!).toBeGreaterThan(main!.zIndex!);
		}
	});
});


describe("framing (#22)", () => {
	test("emits fit by default and carries fill from element params", () => {
		const scene = buildFixtureScene();
		(scene.tracks.main.elements[0].params as Record<string, unknown>).framing = "fill";
		const edl = buildEdl({
			project: buildFixtureProject(),
			scene,
			mediaAssets: buildFixtureMediaAssets(),
			output: FIXTURE_OUTPUT,
			resolveAsset: fixtureAssetResolver,
		});
		const clipA = edl.tracks[0].clips.find((c) => c.clipId === "clip-a");
		const clipB = edl.tracks[0].clips.find((c) => c.clipId === "clip-b");
		expect(clipA?.framing).toBe("fill");
		expect(clipB?.framing).toBe("fit");
	});
});

describe("crop propagation", () => {
	function edlWithCrop(
		params: Record<string, number | string | boolean>,
	): Edl {
		const scene = buildFixtureScene();
		const clip = scene.tracks.main.elements.find((e) => e.id === "clip-a");
		if (!clip) throw new Error("clip-a missing");
		Object.assign(clip.params, params);
		return buildEdl({
			project: buildFixtureProject(),
			scene,
			mediaAssets: buildFixtureMediaAssets(),
			output: FIXTURE_OUTPUT,
			resolveAsset: fixtureAssetResolver,
		});
	}

	function mainClip(edl: Edl) {
		const clip = edl.tracks[0].clips.find((c) => c.clipId === "clip-a");
		if (!clip) throw new Error("clip-a missing from EDL");
		return clip;
	}

	test("omits the field entirely for an untouched (full-frame) crop", () => {
		const clip = mainClip(edlWithCrop({}));
		expect(clip.crop).toBeUndefined();
		expect("crop" in clip).toBe(false);
	});

	test("carries a normalised crop rectangle through to the EDL", () => {
		const clip = mainClip(
			edlWithCrop({
				"crop.x": 0.25,
				"crop.y": 0.1,
				"crop.width": 0.5,
				"crop.height": 0.4,
			}),
		);
		expect(clip.crop).toEqual({ x: 0.25, y: 0.1, width: 0.5, height: 0.4 });
	});

	test("clamps an out-of-range persisted crop like the preview does", () => {
		const clip = mainClip(edlWithCrop({ "crop.x": 0.9, "crop.width": 0.5 }));
		expect(clip.crop?.x).toBeCloseTo(0.5);
		expect(clip.crop?.width).toBeCloseTo(0.5);
	});
});

describe("rotate/mirror propagation (#50)", () => {
	function edlWithMainClipParams(
		params: Record<string, number | string | boolean>,
	): Edl {
		const scene = buildFixtureScene();
		const clip = scene.tracks.main.elements.find((e) => e.id === "clip-a");
		if (!clip) throw new Error("clip-a missing");
		Object.assign(clip.params, params);
		return buildEdl({
			project: buildFixtureProject(),
			scene,
			mediaAssets: buildFixtureMediaAssets(),
			output: FIXTURE_OUTPUT,
			resolveAsset: fixtureAssetResolver,
		});
	}

	function mainClip(edl: Edl) {
		const clip = edl.tracks[0].clips.find((c) => c.clipId === "clip-a");
		if (!clip) throw new Error("clip-a missing from EDL");
		return clip;
	}

	test("carries clip rotation into the clip transform", () => {
		expect(mainClip(edlWithMainClipParams({ "transform.rotate": -90 })).transform).toEqual({
			positionX: 0,
			positionY: 0,
			scaleX: 1,
			scaleY: 1,
			rotateDegrees: -90,
		});
		expect(mainClip(edlWithMainClipParams({ "transform.rotate": 270 })).transform.rotateDegrees).toBe(270);
	});

	test("carries a mirror as a signed scale on one axis only", () => {
		const transform = mainClip(
			edlWithMainClipParams({ "transform.scaleX": -1.25, "transform.scaleY": 0.5 }),
		).transform;
		expect(transform.scaleX).toBe(-1.25);
		expect(transform.scaleY).toBe(0.5);
		expect(transform.rotateDegrees).toBe(0);
	});

	test("carries combined rotation and mirror together", () => {
		const transform = mainClip(
			edlWithMainClipParams({ "transform.rotate": 90, "transform.scaleY": -1 }),
		).transform;
		expect(transform.rotateDegrees).toBe(90);
		expect(transform.scaleY).toBe(-1);
		expect(transform.scaleX).toBe(1);
	});

	test("mirroring the main clip leaves the text overlay transform untouched", () => {
		const edl = edlWithMainClipParams({ "transform.scaleX": -1, "transform.rotate": 90 });
		const overlay = edl.tracks.find((t) => t.kind === "overlay");
		if (!overlay) throw new Error("overlay track missing");
		const title = overlay.clips.find((c) => c.clipId === "clip-title");
		if (!title) throw new Error("clip-title missing");
		expect(title.transform).toEqual({
			positionX: 0,
			positionY: -200,
			scaleX: 1,
			scaleY: 1,
			rotateDegrees: 0,
		});
	});
});
