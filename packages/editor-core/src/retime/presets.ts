import type { RetimeConfig } from "@/timeline";
import { clampRetimeRate } from "@/retime/rate";
import { buildRampRetime } from "./ramp";

export function buildConstantRetime({
	rate,
	maintainPitch = false,
}: {
	rate: number;
	maintainPitch?: boolean;
}): RetimeConfig {
	return { rate: clampRetimeRate({ rate }), maintainPitch };
}

/**
 * Named ramp shapes offered by the editor. Each is expressed in the SAME
 * `{ at, rate }` model the engine evaluates, so a preset is just a starting
 * point a user can then drag — never a separate code path in the renderer.
 */
export const RETIME_RAMP_PRESETS: ReadonlyArray<{
	id: string;
	label: string;
	points: ReadonlyArray<{ at: number; rate: number }>;
}> = [
	{
		id: "slow-mo-in",
		label: "Slow in, normal out",
		points: [
			{ at: 0, rate: 0.5 },
			{ at: 0.35, rate: 1 },
			{ at: 1, rate: 1 },
		],
	},
	{
		id: "speed-up",
		label: "Speed up at the end",
		points: [
			{ at: 0, rate: 1 },
			{ at: 0.65, rate: 1 },
			{ at: 1, rate: 2.5 },
		],
	},
	{
		id: "hero",
		label: "Hero moment",
		points: [
			{ at: 0, rate: 2 },
			{ at: 0.5, rate: 0.4 },
			{ at: 1, rate: 2 },
		],
	},
];

export function buildRetimeRampPreset({
	id,
	easing = "smooth",
}: {
	id: (typeof RETIME_RAMP_PRESETS)[number]["id"];
	easing?: "linear" | "smooth";
}): RetimeConfig {
	const preset =
		RETIME_RAMP_PRESETS.find((candidate) => candidate.id === id) ??
		RETIME_RAMP_PRESETS[0];
	return buildRampRetime({
		points: preset.points.map((point) => ({ ...point })),
		easing,
	});
}

