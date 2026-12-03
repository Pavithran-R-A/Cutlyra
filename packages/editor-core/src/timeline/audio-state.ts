import { hasKeyframesForPath } from "@/animation/keyframe-query";
import { resolveNumberAtTime } from "@/animation/values";
import {
	duckGainAtTick,
	isDuckedClip,
	normalizeAudioRole,
	type AudioDuckingSettings,
	type AudioRole,
	type DuckInterval,
} from "./audio-ducking";
import { VOLUME_DB_MAX, VOLUME_DB_MIN } from "./audio-constants";
import type { TimelineElement } from "./types";
const DEFAULT_STEP_SECONDS = 1 / 60;

export type AudioCapableElement = Extract<
	TimelineElement,
	{ type: "audio" | "video" }
>;

export function clampDb(value: number): number {
	if (!Number.isFinite(value)) {
		return 0;
	}

	return Math.min(VOLUME_DB_MAX, Math.max(VOLUME_DB_MIN, value));
}

export function dBToLinear(db: number): number {
	return 10 ** (clampDb(db) / 20);
}

export function getElementVolume({
	element,
}: {
	element: AudioCapableElement;
}): number {
	const value = element.params.volume;
	return typeof value === "number" ? value : 0;
}

export function isElementMuted({
	element,
}: {
	element: AudioCapableElement;
}): boolean {
	return element.params.muted === true;
}

export function hasAnimatedVolume({
	element,
}: {
	element: AudioCapableElement;
}): boolean {
	return hasKeyframesForPath({
		animations: element.animations,
		propertyPath: "volume",
	});
}

import { TICKS_PER_SECOND } from "@/wasm";

/**
 * Everything the gain resolver needs to apply the music-bed ducking envelope,
 * computed once per playback session / export. `clipStartTicks` is the clip's
 * position on the OUTPUT timeline, which is what makes a moved, trimmed or
 * retimed clip duck against the dialogue actually over it.
 */
export interface ClipDuckingContext {
	intervals: DuckInterval[];
	settings: AudioDuckingSettings;
	clipStartTicks: number;
	ticksPerSecond?: number;
}

/** The clip's explicit role (`params.audioRole`), or null when unassigned. */
export function getElementAudioRole({
	element,
}: {
	element: TimelineElement;
}): AudioRole | null {
	return normalizeAudioRole(element.params.audioRole);
}

/** True when this element is a designated music bed with dialogue over it. */
export function hasAudioDucking({
	element,
	ducking,
}: {
	element: TimelineElement;
	ducking: ClipDuckingContext | null | undefined;
}): boolean {
	if (!ducking) return false;
	return isDuckedClip({
		audioRole: getElementAudioRole({ element }),
		settings: ducking.settings,
		intervals: ducking.intervals,
	});
}

export function resolveEffectiveAudioGain({
	element,
	trackMuted = false,
	localTime,
	ducking,
}: {
	element: AudioCapableElement;
	trackMuted?: boolean;
	localTime: number;
	ducking?: ClipDuckingContext | null;
}): number {
	if (trackMuted || isElementMuted({ element })) {
		return 0;
	}

	const resolvedDb = resolveNumberAtTime({
		baseValue: getElementVolume({ element }),
		animations: element.animations,
		propertyPath: "volume",
		localTime: Math.round(localTime * TICKS_PER_SECOND),
	});

	const gain = dBToLinear(resolvedDb);
	if (!ducking || !hasAudioDucking({ element, ducking })) return gain;

	const ticksPerSecond = ducking.ticksPerSecond ?? TICKS_PER_SECOND;
	const globalTicks =
		ducking.clipStartTicks + Math.round(localTime * ticksPerSecond);
	return (
		gain *
		duckGainAtTick({
			intervals: ducking.intervals,
			settings: ducking.settings,
			timeTicks: globalTicks,
			ticksPerSecond,
		})
	);
}

export function buildWaveformGainSamples({
	element,
	count,
}: {
	element: AudioCapableElement;
	count: number;
}): number[] {
	const durationSeconds = element.duration / TICKS_PER_SECOND;
	return Array.from({ length: count }, (_, i) => {
		const localTime = ((i + 0.5) / count) * durationSeconds;
		return resolveEffectiveAudioGain({ element, localTime });
	});
}

export function buildAudioGainAutomation({
	element,
	trackMuted = false,
	fromLocalTime,
	toLocalTime,
	stepSeconds = DEFAULT_STEP_SECONDS,
	ducking,
}: {
	element: AudioCapableElement;
	trackMuted?: boolean;
	fromLocalTime: number;
	toLocalTime: number;
	stepSeconds?: number;
	ducking?: ClipDuckingContext | null;
}): Array<{ localTime: number; gain: number }> {
	const startTime = Math.max(0, fromLocalTime);
	const endTime = Math.max(startTime, toLocalTime);
	const safeStep =
		Number.isFinite(stepSeconds) && stepSeconds > 0
			? stepSeconds
			: DEFAULT_STEP_SECONDS;
	const points: Array<{ localTime: number; gain: number }> = [];

	for (let localTime = startTime; localTime < endTime; localTime += safeStep) {
		points.push({
			localTime,
			gain: resolveEffectiveAudioGain({
				element,
				trackMuted,
				localTime,
				ducking,
			}),
		});
	}

	points.push({
		localTime: endTime,
		gain: resolveEffectiveAudioGain({
			element,
			trackMuted,
			localTime: endTime,
			ducking,
		}),
	});

	return points;
}
