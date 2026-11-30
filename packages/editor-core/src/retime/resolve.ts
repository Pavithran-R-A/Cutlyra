import type { RetimeConfig } from "@/timeline";
import { clampRetimeRate } from "@/retime/rate";
import {
	getRetimeRampMeanRate,
	isRampedRetime,
	retimeClipFractionAtSourceFraction,
	retimeRateAtClipFraction,
	retimeSourceFractionAtClipFraction,
} from "./ramp";

function constantRate({ retime }: { retime?: RetimeConfig }): number {
	return clampRetimeRate({ rate: retime?.rate ?? 1 });
}

/**
 * Clip time -> source time (ticks in, ticks out; any consistent unit works).
 *
 * Constant retime is the historical `clipTime * rate`. A ramped retime needs
 * the clip's own timeline duration because the ramp is expressed over
 * normalized time and its mapping is an integral:
 *
 *     sourceTime = clipDuration · ∫₀^(clipTime/clipDuration) rate(u) du
 *
 * Callers that never see a ramp may omit `clipDuration`; a ramp without a
 * duration degrades to the constant mean rate rather than guessing, and the
 * EDL/preview tests pin that the duration is always supplied on that path.
 */
export function getSourceTimeAtClipTime({
	clipTime,
	retime,
	clipDuration,
}: {
	clipTime: number;
	retime?: RetimeConfig;
	clipDuration?: number;
}): number {
	if (!isRampedRetime({ retime })) {
		return clipTime * constantRate({ retime });
	}
	if (!(typeof clipDuration === "number" && clipDuration > 0)) {
		return clipTime * getRetimeRampMeanRate({ retime });
	}
	return (
		clipDuration *
		retimeSourceFractionAtClipFraction({
			retime,
			u: clipTime / clipDuration,
		})
	);
}

/**
 * Inverse of `getSourceTimeAtClipTime`. For constant retime this is the
 * historical division; for a ramp it is the inverse of the integral, computed
 * by bounded bisection on the same profile (no drift, no per-frame state).
 */
export function getClipTimeAtSourceTime({
	sourceTime,
	retime,
	clipDuration,
}: {
	sourceTime: number;
	retime?: RetimeConfig;
	clipDuration?: number;
}): number {
	if (!isRampedRetime({ retime })) {
		return sourceTime / constantRate({ retime });
	}
	if (!(typeof clipDuration === "number" && clipDuration > 0)) {
		return sourceTime / getRetimeRampMeanRate({ retime });
	}
	return (
		clipDuration *
		retimeClipFractionAtSourceFraction({
			retime,
			f: sourceTime / clipDuration,
		})
	);
}

/** Instantaneous speed at a clip position (1.0 when there is no retime). */
export function getEffectiveRateAt({
	retime,
	clipTime,
	clipDuration,
}: {
	clipTime?: number;
	retime?: RetimeConfig;
	clipDuration?: number;
}): number {
	if (!isRampedRetime({ retime })) {
		return constantRate({ retime });
	}
	const u =
		typeof clipDuration === "number" && clipDuration > 0
			? (clipTime ?? 0) / clipDuration
			: 0;
	return retimeRateAtClipFraction({ retime, u });
}

/**
 * Timeline duration that consumes `sourceSpan` of source media. For a ramp
 * this is `sourceSpan / meanRate` — the exact inverse of the integrated
 * mapping at the span's end, so `duration -> span -> duration` round-trips.
 */
export function getTimelineDurationForSourceSpan({
	sourceSpan,
	retime,
}: {
	sourceSpan: number;
	retime?: RetimeConfig;
}): number {
	if (sourceSpan <= 0) {
		return 0;
	}
	if (isRampedRetime({ retime })) {
		const mean = getRetimeRampMeanRate({ retime });
		return mean > 0 ? sourceSpan / mean : 0;
	}
	return sourceSpan / constantRate({ retime });
}
