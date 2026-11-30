import type { RetimeConfig } from "@/timeline";
import { getSourceTimeAtClipTime } from "./resolve";
import { isRampedRetime, sliceRetimeRamp } from "./ramp";

/**
 * Source span consumed by the first `clipTime` ticks of a clip. Pass
 * `clipDuration` for ramped clips — their span is the integral of the speed
 * profile, not a multiply.
 */
export function getSourceSpanAtClipTime({
	clipTime,
	retime,
	clipDuration,
}: {
	clipTime: number;
	retime?: RetimeConfig;
	clipDuration?: number;
}): number {
	return Math.max(
		0,
		getSourceTimeAtClipTime({ clipTime, retime, clipDuration }),
	);
}

/**
 * Split the retime model at a clip-local time.
 *
 * Constant retime is unchanged (both halves keep the same rate). A ramp is
 * SLICED at the split point and each half is re-normalized to its own 0..1,
 * so the left half plays only the speeds it used to play before the cut and
 * the right half resumes exactly where the left ended. Returning the original
 * ramp on both sides would replay the whole ramp twice.
 */
export function splitRetimeAtClipTime({
	retime,
	splitClipTime,
	clipDuration,
}: {
	retime?: RetimeConfig;
	splitClipTime: number;
	clipDuration?: number;
}): {
	left: RetimeConfig | undefined;
	right: RetimeConfig | undefined;
} {
	if (!retime) return { left: undefined, right: undefined };
	if (!isRampedRetime({ retime })) return { left: retime, right: retime };
	if (!(typeof clipDuration === "number" && clipDuration > 0)) {
		return { left: retime, right: retime };
	}
	if (splitClipTime <= 0) return { left: undefined, right: retime };
	if (splitClipTime >= clipDuration) return { left: retime, right: undefined };

	const splitFraction = splitClipTime / clipDuration;
	return {
		left: sliceRetimeRamp({ retime, from: 0, to: splitFraction }),
		right: sliceRetimeRamp({ retime, from: splitFraction, to: 1 }),
	};
}

/**
 * Re-target the retime model after a trim of `clipTrimTime` ticks from one
 * side. A ramp is sliced so the remaining clip plays exactly the speeds the
 * original played across the kept window; the constant model is untouched.
 */
export function adjustRetimeForTrimChange({
	retime,
	clipTrimTime,
	side,
	clipDuration,
}: {
	retime?: RetimeConfig;
	clipTrimTime: number;
	side: "start" | "end";
	clipDuration?: number;
}): RetimeConfig | undefined {
	if (!retime) return undefined;
	if (!isRampedRetime({ retime })) return retime;
	if (!(typeof clipDuration === "number" && clipDuration > 0)) return retime;
	if (!Number.isFinite(clipTrimTime) || clipTrimTime <= 0) return retime;

	const trimmedFraction = Math.min(1, clipTrimTime / clipDuration);
	if (trimmedFraction >= 1) return undefined;

	return sliceRetimeRamp(
		side === "start"
			? { retime, from: trimmedFraction, to: 1 }
			: { retime, from: 0, to: 1 - trimmedFraction },
	);
}
