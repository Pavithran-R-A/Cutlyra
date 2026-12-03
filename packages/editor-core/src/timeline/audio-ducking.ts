/**
 * Automatic music-bed ducking under dialogue.
 *
 * This module is the ONE definition of the ducking envelope. The preview's
 * WebAudio automation reads it, `edl/build.ts` ships the same numbers to the
 * native exporters, and the Android exporter re-implements this exact math in
 * `export/VoiceoverDucking.kt`. A decoded-AAC gate compares the exported
 * envelope against this function's output, so the three cannot drift silently.
 *
 * ## Roles are explicit
 *
 * Ducking never guesses from a track name, a file name or loudness. A clip
 * only participates because its element carries `params.audioRole`:
 *
 *  - `"dialogue"` — voiceover takes (set by `media/voiceover.ts`) and any clip
 *    the user designates. These ARE the trigger; they are never attenuated.
 *  - `"music"` — a bed the user designates. Only these are ducked.
 *
 * An unassigned clip is left completely alone, which is why "accidentally
 * ducks unrelated tracks" cannot happen: no role, no ducking.
 *
 * ## Envelope
 *
 * For an interval `[s, e]` of dialogue on the OUTPUT timeline:
 *
 *     1 ─┐                       ┌──────────── 1
 *        │＼                     │
 *        │  ＼ (attack)          │ (release)
 *        │    ＼                 │
 *        └──────●───────────────●
 *      s-attack  s               e        e+release
 *
 * The attack ramp starts `attackMs` BEFORE the dialogue so the bed is already
 * at full attenuation on the first word (and it is clamped at timeline zero).
 * Release starts exactly at the dialogue end. Overlapping intervals take the
 * MINIMUM gain, so two overlapping voiceovers hold the bed down through the
 * second one and release once after the last one ends.
 */

/** Project-level ducking settings, persisted in `settings.audioDucking`. */
export interface AudioDuckingSettings {
	/** Off by default only in the sense that no clip is marked music yet. */
	enabled: boolean;
	/** Positive magnitude: 12 means the bed drops to -12 dB while ducking. */
	reductionDb: number;
	attackMs: number;
	releaseMs: number;
}

export type AudioRole = "dialogue" | "music";

export const DEFAULT_AUDIO_DUCKING: AudioDuckingSettings = {
	// Ducking is ON once a clip is designated as music: that designation is the
	// explicit opt-in, and a bed that ignores the voiceover on top of it is the
	// surprising outcome. A project with no music role exports byte-identically
	// to before (build.ts only emits the field when a music clip exists).
	enabled: true,
	reductionDb: 12,
	attackMs: 150,
	releaseMs: 400,
};

export const AUDIO_DUCKING_LIMITS = {
	minReductionDb: 0,
	maxReductionDb: 40,
	minAttackMs: 0,
	maxAttackMs: 2_000,
	minReleaseMs: 0,
	maxReleaseMs: 4_000,
} as const;

/** A dialogue span on the OUTPUT timeline, in integer ticks. */
export interface DuckInterval {
	startTicks: number;
	endTicks: number;
}

export function normalizeAudioRole(value: unknown): AudioRole | null {
	return value === "dialogue" || value === "music" ? value : null;
}

export function clampDuckingSettings({
	settings,
}: {
	settings: Partial<AudioDuckingSettings>;
}): AudioDuckingSettings {
	const finite = ({
		value,
		fallback,
	}: {
		value: unknown;
		fallback: number;
	}): number =>
		typeof value === "number" && Number.isFinite(value) ? value : fallback;
	return {
		enabled: settings.enabled !== false,
		reductionDb: Math.min(
			AUDIO_DUCKING_LIMITS.maxReductionDb,
			Math.max(
				AUDIO_DUCKING_LIMITS.minReductionDb,
				finite({
					value: settings.reductionDb,
					fallback: DEFAULT_AUDIO_DUCKING.reductionDb,
				}),
			),
		),
		attackMs: Math.min(
			AUDIO_DUCKING_LIMITS.maxAttackMs,
			Math.max(
				AUDIO_DUCKING_LIMITS.minAttackMs,
				finite({
					value: settings.attackMs,
					fallback: DEFAULT_AUDIO_DUCKING.attackMs,
				}),
			),
		),
		releaseMs: Math.min(
			AUDIO_DUCKING_LIMITS.maxReleaseMs,
			Math.max(
				AUDIO_DUCKING_LIMITS.minReleaseMs,
				finite({
					value: settings.releaseMs,
					fallback: DEFAULT_AUDIO_DUCKING.releaseMs,
				}),
			),
		),
	};
}

/** Inclusive–exclusive dialogue intervals from placed audio clips. */
export function collectDuckIntervals({
	clips,
	ticksPerSecond,
}: {
	/** Output-timeline placement, in seconds, plus the clip's role/mute state. */
	clips: Array<{
		startTime: number;
		duration: number;
		muted: boolean;
		audioRole: AudioRole | null;
	}>;
	ticksPerSecond: number;
}): DuckInterval[] {
	const intervals: DuckInterval[] = [];
	for (const clip of clips) {
		if (clip.muted) continue;
		if (clip.audioRole !== "dialogue") continue;
		if (!(clip.duration > 0)) continue;
		const startTicks = Math.round(clip.startTime * ticksPerSecond);
		const endTicks = Math.round(
			(clip.startTime + clip.duration) * ticksPerSecond,
		);
		if (endTicks <= startTicks) continue;
		intervals.push({ startTicks, endTicks });
	}
	intervals.sort((a, b) => a.startTicks - b.startTicks || a.endTicks - b.endTicks);
	return intervals;
}

/** Linear duck gain (1 = untouched) at an output-timeline tick. */
export function duckGainAtTick({
	intervals,
	settings,
	timeTicks,
	ticksPerSecond,
}: {
	intervals: DuckInterval[];
	settings: AudioDuckingSettings;
	timeTicks: number;
	ticksPerSecond: number;
}): number {
	if (!settings.enabled || settings.reductionDb <= 0) return 1;
	if (intervals.length === 0) return 1;

	const target = 10 ** (-settings.reductionDb / 20);
	const attackTicks = (settings.attackMs / 1000) * ticksPerSecond;
	const releaseTicks = (settings.releaseMs / 1000) * ticksPerSecond;

	let gain = 1;
	for (const interval of intervals) {
		const start = interval.startTicks;
		const end = interval.endTicks;
		if (end <= start) continue;
		const rampStart = start - attackTicks;
		if (timeTicks < rampStart) continue;

		let current: number;
		if (timeTicks < start) {
			const fraction = attackTicks > 0 ? (timeTicks - rampStart) / attackTicks : 1;
			current = 1 + (target - 1) * fraction;
		} else if (timeTicks < end) {
			current = target;
		} else if (timeTicks < end + releaseTicks) {
			const fraction =
				releaseTicks > 0 ? (timeTicks - end) / releaseTicks : 1;
			current = target + (1 - target) * fraction;
		} else {
			continue;
		}
		if (current < gain) gain = current;
	}
	return gain;
}

/** True when this clip should be attenuated by the ducking envelope. */
export function isDuckedClip({
	audioRole,
	settings,
	intervals,
}: {
	audioRole: AudioRole | null;
	settings: AudioDuckingSettings;
	intervals: DuckInterval[];
}): boolean {
	return (
		audioRole === "music" &&
		settings.enabled &&
		settings.reductionDb > 0 &&
		intervals.length > 0
	);
}
