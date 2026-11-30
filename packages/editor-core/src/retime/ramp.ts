import type {
	RetimeConfig,
	RetimeEasing,
	RetimeRamp,
	RetimeSpeedPoint,
} from "@/timeline/types";
import { DEFAULT_RETIME_RATE, clampRetimeRate } from "./rate";

/**
 * SPEED RAMPS — the one piecewise speed representation every renderer shares.
 *
 * A ramp is an ordered list of `{ at, rate }` points over NORMALIZED clip time
 * (`at` in 0..1, `rate` = source seconds consumed per timeline second). Between
 * two points the rate is either linear (`"linear"`) or a cubic smoothstep
 * (`"smooth"`), so the profile is C1 at the joins for smooth ramps and
 * piecewise-linear otherwise.
 *
 * The mapping is defined by the integral, never by a per-frame multiply:
 *
 *     sourceFraction(u) = ∫₀ᵘ rate(x) dx        (in units of clip duration)
 *     sourceTime(t)     = duration · sourceFraction(t / duration)
 *
 * and the clip's timeline duration is therefore
 *
 *     duration = sourceSpan / meanRate,   meanRate = sourceFraction(1)
 *
 * Both functions are exact closed forms for linear segments and for the
 * smoothstep (∫ x²(3−2x) dx = x³ − x⁴/2); the inverse is closed-form for
 * linear segments and a bounded bisection for smooth ones. Nothing accumulates
 * per frame, so a 30-minute clip maps to exactly the same source tick as a
 * fresh evaluation — there is no cumulative drift to bound.
 *
 * ENDPOINT RULES
 *  - A missing point at 0 (or 1) is filled with the nearest point's rate: the
 *    ramp holds its first/last speed outside the authored range.
 *  - Points are sorted by `at`; duplicate `at` values keep the FIRST (the list
 *    is sorted stably, so this is deterministic).
 *  - `at` is clamped into 0..1 and every rate is clamped to the engine's
 *    [0.01, 5] range by `clampRetimeRate`; non-finite input degrades to 1.0.
 *  - Fewer than two distinct points is NOT a ramp: the caller falls back to
 *    the constant `RetimeConfig.rate` path, which keeps every legacy project
 *    byte-identical.
 *
 * PRECISION
 *  - Closed-form integrals use float64 directly (relative error ~1e-16).
 *  - The smooth inverse bisects 60 times on a monotone branch, which is below
 *    1e-15 of the segment for any value the UI can produce; the resulting
 *    source tick is rounded ONCE by the caller.
 *  - `RETIME_RAMP_EPSILON` is the "is this actually a ramp" threshold used by
 *    every renderer, so a ramp whose points all carry the same rate renders
 *    through the constant path and cannot drift against a legacy project.
 */

export const MAX_RETIME_RAMP_POINTS = 32;

/** Below this spread (max rate − min rate) a ramp is treated as constant. */
export const RETIME_RAMP_EPSILON = 1e-6;

/** Bisection depth for the smooth easement's inverse. */
const INVERSE_ITERATIONS = 60;

export interface NormalizedSpeedPoint {
	at: number;
	rate: number;
}

export interface NormalizedRamp {
	easing: RetimeEasing;
	points: NormalizedSpeedPoint[];
}

function clampFraction({ value }: { value: number }): number {
	if (!Number.isFinite(value)) return 0;
	if (value <= 0) return 0;
	if (value >= 1) return 1;
	return value;
}

function readEasing({ easing }: { easing: unknown }): RetimeEasing {
	return easing === "smooth" ? "smooth" : "linear";
}

function sanitizePoints({
	points,
}: {
	points: readonly RetimeSpeedPoint[];
}): NormalizedSpeedPoint[] {
	const sanitized: NormalizedSpeedPoint[] = [];
	for (const point of points) {
		if (!point || typeof point !== "object") continue;
		const at = Number(point.at);
		if (!Number.isFinite(at)) continue;
		sanitized.push({
			at: clampFraction({ value: at }),
			rate: clampRetimeRate({ rate: Number(point.rate) }),
		});
	}

	// Stable sort by `at` so equal positions resolve deterministically (the
	// first authored point wins, matching how a duplicate key would be read).
	sanitized.sort((a, b) => a.at - b.at || 0);

	const deduped: NormalizedSpeedPoint[] = [];
	for (const point of sanitized) {
		const previous = deduped[deduped.length - 1];
		if (previous && Math.abs(previous.at - point.at) <= 1e-12) continue;
		deduped.push(point);
	}
	return deduped;
}

/**
 * Down-sample to `MAX_RETIME_RAMP_POINTS` while always keeping the endpoints.
 * This only triggers for programmatically generated ramps; the UI caps well
 * below the limit.
 */
function capPoints({
	points,
}: {
	points: NormalizedSpeedPoint[];
}): NormalizedSpeedPoint[] {
	if (points.length <= MAX_RETIME_RAMP_POINTS) return points;
	const kept: NormalizedSpeedPoint[] = [];
	const lastIndex = points.length - 1;
	for (let i = 0; i < MAX_RETIME_RAMP_POINTS; i++) {
		const index = Math.round((i * lastIndex) / (MAX_RETIME_RAMP_POINTS - 1));
		const point = points[index];
		if (!point) continue;
		const previous = kept[kept.length - 1];
		if (previous && previous.at === point.at) continue;
		kept.push(point);
	}
	return kept;
}

/**
 * Canonical ramp, or `null` when the input is not a usable ramp. Every consumer
 * (preview, audio, EDL, native) must go through this so they all read the same
 * point list, easing and endpoint fill.
 */
export function normalizeRetimeRamp({
	ramp,
}: {
	ramp?: RetimeRamp | null;
}): NormalizedRamp | null {
	if (!ramp || !Array.isArray(ramp.points)) return null;
	const points = capPoints({ points: sanitizePoints({ points: ramp.points }) });
	if (points.length === 0) return null;

	const first = points[0];
	const last = points[points.length - 1];
	if (first.at > 0) points.unshift({ at: 0, rate: first.rate });
	if (last.at < 1) points.push({ at: 1, rate: last.rate });
	if (points.length < 2) return null;

	return { easing: readEasing({ easing: ramp.easing }), points };
}

function rampRateSpread({ profile }: { profile: NormalizedRamp }): number {
	let min = Number.POSITIVE_INFINITY;
	let max = Number.NEGATIVE_INFINITY;
	for (const point of profile.points) {
		if (point.rate < min) min = point.rate;
		if (point.rate > max) max = point.rate;
	}
	return max - min;
}

/** True when this retime carries a ramp that actually varies the speed. */
export function isRampedRetime({
	retime,
}: {
	retime?: RetimeConfig | null;
}): boolean {
	const profile = normalizeRetimeRamp({ ramp: retime?.ramp });
	if (!profile) return false;
	return rampRateSpread({ profile }) > RETIME_RAMP_EPSILON;
}

export function getRetimeRampProfile({
	retime,
}: {
	retime?: RetimeConfig | null;
}): NormalizedRamp | null {
	return normalizeRetimeRamp({ ramp: retime?.ramp });
}

/** Rate at a normalized clip position (0..1). Constant path when no ramp. */
export function retimeRateAtClipFraction({
	retime,
	u,
}: {
	retime?: RetimeConfig | null;
	u: number;
}): number {
	const profile = normalizeRetimeRamp({ ramp: retime?.ramp });
	if (!profile || !isRampedRetime({ retime })) {
		return clampRetimeRate({ rate: retime?.rate ?? DEFAULT_RETIME_RATE });
	}
	const position = clampFraction({ value: u });
	const points = profile.points;
	for (let i = 0; i < points.length - 1; i++) {
		const left = points[i];
		const right = points[i + 1];
		if (position > right.at) continue;
		const span = right.at - left.at;
		if (span <= 0) return right.rate;
		const x = (position - left.at) / span;
		return left.rate + (right.rate - left.rate) * easeFraction({ x, easing: profile.easing });
	}
	return points[points.length - 1]?.rate ?? DEFAULT_RETIME_RATE;
}

function easeFraction({
	x,
	easing,
}: {
	x: number;
	easing: RetimeEasing;
}): number {
	const clamped = clampFraction({ value: x });
	if (easing !== "smooth") return clamped;
	return clamped * clamped * (3 - 2 * clamped);
}

/**
 * Closed-form integral of the easing VALUE over 0..x, normalized so the
 * segment multiplier stays in 0..1:
 *   linear:  ∫ x dx        = x²/2
 *   smooth:  ∫ x²(3−2x) dx = x³ − x⁴/2
 */
function easeIntegral({
	x,
	easing,
}: {
	x: number;
	easing: RetimeEasing;
}): number {
	const clamped = clampFraction({ value: x });
	if (easing !== "smooth") return (clamped * clamped) / 2;
	return clamped ** 3 - clamped ** 4 / 2;
}

function segmentIntegral({
	rate0,
	rate1,
	span,
	x,
	easing,
}: {
	rate0: number;
	rate1: number;
	span: number;
	x: number;
	easing: RetimeEasing;
}): number {
	return span * (rate0 * x + (rate1 - rate0) * easeIntegral({ x, easing }));
}

/**
 * ∫₀ᵘ rate(x) dx in units of the clip duration (i.e. source fraction).
 * 0 at u=0, `meanRate` at u=1.
 */
export function retimeSourceFractionAtClipFraction({
	retime,
	u,
}: {
	retime?: RetimeConfig | null;
	u: number;
}): number {
	const profile = normalizeRetimeRamp({ ramp: retime?.ramp });
	if (!profile || !isRampedRetime({ retime })) {
		return clampFraction({ value: u }) * clampRetimeRate({
			rate: retime?.rate ?? DEFAULT_RETIME_RATE,
		});
	}
	const target = clampFraction({ value: u });
	const points = profile.points;
	let accumulated = 0;
	for (let i = 0; i < points.length - 1; i++) {
		const left = points[i];
		const right = points[i + 1];
		const span = right.at - left.at;
		if (target >= right.at) {
			accumulated += segmentIntegral({
				rate0: left.rate,
				rate1: right.rate,
				span,
				x: 1,
				easing: profile.easing,
			});
			continue;
		}
		if (span <= 0) return accumulated;
		const x = (target - left.at) / span;
		return (
			accumulated +
			segmentIntegral({
				rate0: left.rate,
				rate1: right.rate,
				span,
				x,
				easing: profile.easing,
			})
		);
	}
	return accumulated;
}

export function getRetimeRampMeanRate({
	retime,
}: {
	retime?: RetimeConfig | null;
}): number {
	const profile = normalizeRetimeRamp({ ramp: retime?.ramp });
	if (!profile || !isRampedRetime({ retime })) {
		return clampRetimeRate({ rate: retime?.rate ?? DEFAULT_RETIME_RATE });
	}
	const mean = retimeSourceFractionAtClipFraction({ retime, u: 1 });
	return mean > 0 ? mean : DEFAULT_RETIME_RATE;
}

function invertSegment({
	rate0,
	rate1,
	span,
	target,
	easing,
}: {
	rate0: number;
	rate1: number;
	span: number;
	target: number;
	easing: RetimeEasing;
}): number {
	// `target` is the within-segment integral (source units). Solve for x.
	const full = segmentIntegral({ rate0, rate1, span, x: 1, easing });
	if (target <= 0) return 0;
	if (target >= full) return 1;

	if (easing !== "smooth") {
		const delta = rate1 - rate0;
		const q = target / span;
		if (Math.abs(delta) <= 1e-12) {
			return rate0 > 0 ? clampFraction({ value: q / rate0 }) : 0;
		}
		// (Δ/2)x² + rate0·x − q = 0
		const a = delta / 2;
		const discriminant = Math.max(0, rate0 * rate0 + 4 * a * q);
		const x = (-rate0 + Math.sqrt(discriminant)) / (2 * a);
		return clampFraction({ value: x });
	}

	let low = 0;
	let high = 1;
	for (let i = 0; i < INVERSE_ITERATIONS; i++) {
		const mid = (low + high) / 2;
		const value = segmentIntegral({
			rate0,
			rate1,
			span,
			x: mid,
			easing,
		});
		if (value < target) low = mid;
		else high = mid;
	}
	return (low + high) / 2;
}

/**
 * Inverse of `retimeSourceFractionAtClipFraction`: source fraction -> clip
 * fraction. Saturates at the endpoints so a caller asking past the consumed
 * span gets the clip's last frame instead of extrapolated garbage.
 */
export function retimeClipFractionAtSourceFraction({
	retime,
	f,
}: {
	retime?: RetimeConfig | null;
	f: number;
}): number {
	const profile = normalizeRetimeRamp({ ramp: retime?.ramp });
	if (!profile || !isRampedRetime({ retime })) {
		return clampFraction({ value: f }) /
			clampRetimeRate({ rate: retime?.rate ?? DEFAULT_RETIME_RATE });
	}

	const mean = retimeSourceFractionAtClipFraction({ retime, u: 1 });
	const target = Math.max(0, Number.isFinite(f) ? f : 0);
	if (mean <= 0) return 0;
	if (target >= mean) return 1;

	const points = profile.points;
	let accumulated = 0;
	for (let i = 0; i < points.length - 1; i++) {
		const left = points[i];
		const right = points[i + 1];
		const span = right.at - left.at;
		const integral = segmentIntegral({
			rate0: left.rate,
			rate1: right.rate,
			span,
			x: 1,
			easing: profile.easing,
		});
		if (accumulated + integral >= target) {
			const x = invertSegment({
				rate0: left.rate,
				rate1: right.rate,
				span,
				target: target - accumulated,
				easing: profile.easing,
			});
			return clampFraction({ value: left.at + x * span });
		}
		accumulated += integral;
	}
	return 1;
}

/**
 * Build a ramp retime from UI points. `rate` is stored as the profile's MEAN
 * so a consumer that does not understand ramps computes the same duration; the
 * ramp remains the normative timing. `maintainPitch` is forced off: the initial
 * ramped-audio policy is pitch-changing playback in BOTH preview and export
 * (see `renderRetimedBuffer`), and this function is the only way to create one.
 */
export function buildRampRetime({
	points,
	easing = "linear",
}: {
	points: readonly RetimeSpeedPoint[];
	easing?: RetimeEasing;
}): RetimeConfig {
	const ramp: RetimeRamp = {
		easing: readEasing({ easing }),
		points: points.map((point) => ({ at: point.at, rate: point.rate })),
	};
	const retime: RetimeConfig = {
		rate: DEFAULT_RETIME_RATE,
		maintainPitch: false,
		ramp,
	};
	if (!isRampedRetime({ retime })) {
		// Degenerate input (all-equal rates): store a plain constant retime so
		// nothing downstream has to special-case a flat ramp.
		const profile = normalizeRetimeRamp({ ramp });
		const rate = profile?.points[0]?.rate ?? DEFAULT_RETIME_RATE;
		return { rate: clampRetimeRate({ rate }), maintainPitch: false };
	}
	return {
		...retime,
		rate: getRetimeRampMeanRate({ retime }),
	};
}

/**
 * Slice a ramp to the normalized window [from, to] and re-normalize it to the
 * new clip's own 0..1. Point rates at the cut boundaries are interpolated from
 * the current profile, so the slice always contains exactly the speed the
 * original played across that window.
 */
export function sliceRetimeRamp({
	retime,
	from,
	to,
}: {
	retime?: RetimeConfig | null;
	from: number;
	to: number;
}): RetimeConfig | undefined {
	if (!retime) return undefined;
	if (!isRampedRetime({ retime })) return retime;
	const start = clampFraction({ value: from });
	const end = clampFraction({ value: to });
	if (end - start <= RETIME_RAMP_EPSILON) return undefined;

	const profile = normalizeRetimeRamp({ ramp: retime.ramp });
	if (!profile) return retime;

	const points: RetimeSpeedPoint[] = [
		{ at: 0, rate: retimeRateAtClipFraction({ retime, u: start }) },
	];
	for (const point of profile.points) {
		if (point.at <= start || point.at >= end) continue;
		points.push({ at: (point.at - start) / (end - start), rate: point.rate });
	}
	points.push({ at: 1, rate: retimeRateAtClipFraction({ retime, u: end }) });

	return buildRampRetime({ points, easing: profile.easing });
}

/**
 * Canonicalize a retime config coming from a patch, a saved project or a
 * restored archive: clamps the constant rate, clamps every ramp point, drops a
 * flat ramp and enforces the pitch policy. Returns `undefined` for "no retime"
 * so callers can strip it from the element.
 */
export function normalizeRetimeConfig({
	retime,
}: {
	retime?: RetimeConfig | null;
}): RetimeConfig | undefined {
	if (!retime) return undefined;
	const profile = normalizeRetimeRamp({ ramp: retime.ramp });
	if (!profile || !isRampedRetime({ retime })) {
		const rate = clampRetimeRate({ rate: retime.rate ?? DEFAULT_RETIME_RATE });
		const maintainPitch = retime.maintainPitch === true;
		if (rate === DEFAULT_RETIME_RATE && !maintainPitch) return undefined;
		return { rate, maintainPitch };
	}
	return {
		rate: getRetimeRampMeanRate({ retime }),
		maintainPitch: false,
		ramp: {
			easing: profile.easing,
			points: profile.points.map((point) => ({ ...point })),
		},
	};
}

/**
 * Pitch policy, in one place:
 *  - constant retime keeps the historical opt-in pitch preservation;
 *  - a ramped retime NEVER claims pitch preservation — both renderers play it
 *    as pitch-changing speed, which is the documented policy until a
 *    formant-preserving ramped path exists.
 */
export function shouldMaintainPitchForRetime({
	retime,
}: {
	retime?: RetimeConfig | null;
}): boolean {
	if (!retime) return false;
	if (isRampedRetime({ retime })) return false;
	return retime.maintainPitch === true;
}
