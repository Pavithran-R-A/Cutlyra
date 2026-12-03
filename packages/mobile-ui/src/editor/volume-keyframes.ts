/**
 * Mobile volume-keyframe authoring — the CapCut-style dB envelope over the
 * engine's `volume` animation channel.
 *
 * THE MODEL: the engine keys `volume` as an ordinary scalar param channel with
 * clip-local tick times and dB values. Preview (`resolveEffectiveAudioGain`)
 * and native export (`VolumeAutomation` + `KeyframeEvaluator` on the clip
 * clock) already read that channel; what was missing was a mobile way to
 * AUTHOR it. One point here = one engine keyframe on `volume`.
 *
 * Every function is pure: no EditorCore, no DOM. `actions.ts` wraps the
 * mutations in one `UpdateElementsCommand` per gesture (one undo step) and the
 * panel renders from these reads.
 */
import type { TimelineElement } from "@cutlyra/editor-core/timeline";
import type {
	AnimationInterpolation,
	ElementAnimations,
	ScalarAnimationKey,
} from "@cutlyra/editor-core/animation/types";
import {
	getChannel,
	getCurveHandlesForNormalizedCubicBezier,
	removeElementKeyframe,
	resolveAnimationPathValueAtTime,
	updateScalarKeyframeCurve,
	upsertPathKeyframe,
} from "@cutlyra/editor-core/animation";
import { resolveAnimationTarget } from "@cutlyra/editor-core/timeline/animation-targets";
import { VOLUME_DB_MAX, VOLUME_DB_MIN } from "@cutlyra/editor-core/timeline/audio-constants";
import { mediaTime, type MediaTime } from "@cutlyra/editor-core/wasm";

/** The engine property path this editor writes. */
export const VOLUME_KEYFRAME_PATH = "volume";

/** What the mobile UI offers; maps onto the engine's segment types. */
export type VolumeInterpolation = "linear" | "smooth" | "hold";

/** Both presets' curves are the CSS-standard control points, the same ones
 *  the clip-keyframe Graph sheet uses for "ease-in-out". */
const SMOOTH_CURVE: [number, number, number, number] = [0.42, 0, 0.58, 1];

/** A segment with a flat value has no span to normalise handles against. */
const FLAT_SEGMENT_REFERENCE_SPAN = 1;

export interface VolumeKeyframePoint {
	/** Engine keyframe id — preserved across edits so a move keeps the key. */
	id: string;
	/** Clip-local ticks (the frame grid the panel edits on). */
	time: MediaTime;
	/** Level in dB; `0` is unity. */
	db: number;
}

export function clampVolumeDb({ db }: { db: number }): number {
	if (!Number.isFinite(db)) return 0;
	return Math.min(VOLUME_DB_MAX, Math.max(VOLUME_DB_MIN, db));
}

function isScalarKey(key: unknown): key is ScalarAnimationKey {
	return typeof key === "object" && key !== null && "segmentToNext" in key;
}

/** The clip's authored points, ascending. Empty when the clip is not keyed
 *  (its single static `volume` param then applies, as before). */
export function readVolumeKeyframePoints({
	element,
}: {
	element: TimelineElement;
}): VolumeKeyframePoint[] {
	const channel = getChannel({
		animations: element.animations,
		propertyPath: VOLUME_KEYFRAME_PATH,
	});
	if (!channel) return [];
	const points: VolumeKeyframePoint[] = [];
	for (const key of channel.keys) {
		if (!isScalarKey(key) || typeof key.value !== "number") continue;
		points.push({ id: key.id, time: mediaTime({ ticks: key.time }), db: key.value });
	}
	return points.sort((left, right) => left.time - right.time);
}

/** The effective level at a clip-local time: animated channel first, else the
 *  element's static `volume` param — exactly `resolveEffectiveAudioGain`'s
 *  value before the dB→linear conversion. */
export function resolveVolumeDbAtTime({
	element,
	localTime,
}: {
	element: TimelineElement;
	localTime: MediaTime;
}): number {
	const staticDb = typeof element.params.volume === "number" ? element.params.volume : 0;
	return resolveAnimationPathValueAtTime({
		animations: element.animations,
		propertyPath: VOLUME_KEYFRAME_PATH,
		localTime: Math.max(0, localTime),
		fallbackValue: staticDb,
	});
}

function interpolationOfKey({ key }: { key: ScalarAnimationKey }): VolumeInterpolation | "custom" {
	if (key.segmentToNext === "step") return "hold";
	if (key.segmentToNext === "linear") return "linear";
	if (!key.rightHandle) return "linear";
	return "smooth";
}

/** How the value travels from each point to the next. `"mixed"` when the
 *  segments disagree (a desktop-authored channel), `null` with fewer than two
 *  points — there is no segment to describe. */
export function readVolumeInterpolation({
	element,
}: {
	element: TimelineElement;
}): VolumeInterpolation | "mixed" | null {
	const channel = getChannel({
		animations: element.animations,
		propertyPath: VOLUME_KEYFRAME_PATH,
	});
	const keys = (channel?.keys ?? []).filter(isScalarKey);
	if (keys.length < 2) return null;
	let result: VolumeInterpolation | "custom" | null = null;
	for (let index = 0; index < keys.length - 1; index++) {
		const easing = interpolationOfKey({ key: keys[index] });
		if (easing === "custom") return "mixed";
		if (result === null) result = easing;
		else if (result !== easing) return "mixed";
	}
	return result;
}

/** Points whose value span is zero have no curve to shape; they stay linear. */
function applySmoothSegments({
	animations,
	pointIds,
}: {
	animations: ElementAnimations | undefined;
	pointIds: string[];
}): ElementAnimations | undefined {
	const channel = getChannel({ animations, propertyPath: VOLUME_KEYFRAME_PATH });
	const keys = (channel?.keys ?? []).filter(isScalarKey);
	let next = animations;
	for (let index = 0; index < pointIds.length - 1; index++) {
		const leftKey = keys.find((key) => key.id === pointIds[index]);
		const rightKey = keys.find((key) => key.id === pointIds[index + 1]);
		if (!leftKey || !rightKey) continue;
		const span = Math.abs(rightKey.value - leftKey.value);
		const handles = getCurveHandlesForNormalizedCubicBezier({
			leftKey,
			rightKey,
			cubicBezier: SMOOTH_CURVE,
			referenceSpanValue: span > 0 ? span : FLAT_SEGMENT_REFERENCE_SPAN,
		});
		if (!handles) continue;
		next = updateScalarKeyframeCurve({
			animations: next,
			propertyPath: VOLUME_KEYFRAME_PATH,
			componentKey: "value",
			keyframeId: leftKey.id,
			patch: { segmentToNext: "bezier", rightHandle: handles.rightHandle, tangentMode: "broken" },
		});
		next = updateScalarKeyframeCurve({
			animations: next,
			propertyPath: VOLUME_KEYFRAME_PATH,
			componentKey: "value",
			keyframeId: rightKey.id,
			patch: { leftHandle: handles.leftHandle, tangentMode: "broken" },
		});
	}
	return next;
}

/**
 * Rewrite the clip's `volume` channel so it holds exactly `points`, with
 * `interpolation` on every segment. Keys that survive keep their engine id
 * (a time change is a move, not a delete + add); keys absent from `points`
 * are removed. Pure: returns the element's next `animations`.
 */
export function buildVolumeAnimations({
	element,
	points,
	interpolation,
}: {
	element: TimelineElement;
	points: readonly VolumeKeyframePoint[];
	interpolation: VolumeInterpolation;
}): ElementAnimations | undefined {
	const target = resolveAnimationTarget({ element, path: VOLUME_KEYFRAME_PATH });
	if (!target) return element.animations;

	let animations = element.animations;
	const keptIds = new Set(points.map((point) => point.id));
	const existing = getChannel({
		animations,
		propertyPath: VOLUME_KEYFRAME_PATH,
	});
	for (const key of existing?.keys ?? []) {
		if (keptIds.has(key.id)) continue;
		animations = removeElementKeyframe({
			animations,
			propertyPath: VOLUME_KEYFRAME_PATH,
			keyframeId: key.id,
		});
	}

	const engineInterpolation: AnimationInterpolation =
		interpolation === "hold" ? "hold" : "linear";
	const sorted = [...points].sort((left, right) => left.time - right.time);
	for (const point of sorted) {
		animations = upsertPathKeyframe({
			animations,
			propertyPath: VOLUME_KEYFRAME_PATH,
			time: mediaTime({ ticks: Math.round(point.time) }),
			value: clampVolumeDb({ db: point.db }),
			interpolation: engineInterpolation,
			keyframeId: point.id,
			channelLayout: target.channelLayout,
			coerceValue: target.coerceValue,
		});
	}

	if (interpolation === "smooth") {
		animations = applySmoothSegments({
			animations,
			pointIds: sorted.map((point) => point.id),
		});
	}

	return animations;
}

/** Strip every `volume` keyframe (Reset), leaving the channel empty. */
export function removeVolumeAnimations({
	element,
}: {
	element: TimelineElement;
}): ElementAnimations | undefined {
	let animations = element.animations;
	for (const point of readVolumeKeyframePoints({ element })) {
		animations = removeElementKeyframe({
			animations,
			propertyPath: VOLUME_KEYFRAME_PATH,
			keyframeId: point.id,
		});
	}
	return animations;
}

/** Whether every segment already uses the requested preset — lets the caller
 *  skip a no-op command. */
export function volumeInterpolationMatches({
	element,
	interpolation,
}: {
	element: TimelineElement;
	interpolation: VolumeInterpolation;
}): boolean {
	return readVolumeInterpolation({ element }) === interpolation;
}
