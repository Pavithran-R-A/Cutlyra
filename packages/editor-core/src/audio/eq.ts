export interface EqParams {
	bass: number; // dB
	mid: number; // dB
	treble: number; // dB
	bypass: boolean;
}

export const DEFAULT_EQ_PARAMS: EqParams = {
	bass: 0,
	mid: 0,
	treble: 0,
	bypass: false,
};

export const EQ_GAIN_MIN_DB = -12;
export const EQ_GAIN_MAX_DB = 12;

export const EQ_PRESETS: Record<string, EqParams> = {
	flat: { bass: 0, mid: 0, treble: 0, bypass: false },
	warm: { bass: 3, mid: -1, treble: -2, bypass: false },
	bright: { bass: -2, mid: 0, treble: 4, bypass: false },
	vocal: { bass: -1, mid: 3, treble: 1, bypass: false },
};

export function clampEqGain(value: number): number {
	if (!Number.isFinite(value)) return 0;
	return Math.max(EQ_GAIN_MIN_DB, Math.min(EQ_GAIN_MAX_DB, value));
}

export function normalizeEqParams(input: Partial<EqParams> | undefined): EqParams {
	return {
		bass: clampEqGain(input?.bass ?? DEFAULT_EQ_PARAMS.bass),
		mid: clampEqGain(input?.mid ?? DEFAULT_EQ_PARAMS.mid),
		treble: clampEqGain(input?.treble ?? DEFAULT_EQ_PARAMS.treble),
		bypass: input?.bypass === true,
	};
}

export function isEqDefault(params: EqParams): boolean {
	return (
		params.bass === 0 &&
		params.mid === 0 &&
		params.treble === 0 &&
		params.bypass === false
	);
}

/**
 * Derive the preset id that matches the given params, or "custom" when no
 * preset (including flat) matches exactly. Used by the EQ panel to keep the
 * SegmentedControl selection in sync with the actual parameters instead of
 * being hardcoded.
 */
export function eqPresetId(params: Partial<EqParams> | EqParams | undefined): string {
	const normalized = normalizeEqParams(params as Partial<EqParams> | undefined);
	for (const [id, preset] of Object.entries(EQ_PRESETS)) {
		if (
			preset.bass === normalized.bass &&
			preset.mid === normalized.mid &&
			preset.treble === normalized.treble &&
			preset.bypass === normalized.bypass
		) {
			return id;
		}
	}
	return "custom";
}

/**
 * Deterministic biquad coefficient computation (Audio EQ Cookbook, RBJ).
 * Returns coefficients for a given filter type and sample rate.
 */
export interface BiquadCoefficients {
	b0: number;
	b1: number;
	b2: number;
	a1: number;
	a2: number;
}

export function lowShelfCoefficients({
	gainDb,
	sampleRate,
	frequency = 200,
	q = 0.7071,
}: {
	gainDb: number;
	sampleRate: number;
	frequency?: number;
	q?: number;
}): BiquadCoefficients {
	const A = Math.pow(10, gainDb / 40);
	const w0 = (2 * Math.PI * frequency) / sampleRate;
	const cosw0 = Math.cos(w0);
	const sinw0 = Math.sin(w0);
	const alpha = sinw0 / (2 * q);
	const sqrtA = Math.sqrt(A);
	const b0 = A * ((A + 1) - (A - 1) * cosw0 + 2 * sqrtA * alpha);
	const b1 = 2 * A * ((A - 1) - (A + 1) * cosw0);
	const b2 = A * ((A + 1) - (A - 1) * cosw0 - 2 * sqrtA * alpha);
	const a0 = (A + 1) + (A - 1) * cosw0 + 2 * sqrtA * alpha;
	const a1 = -2 * ((A - 1) + (A + 1) * cosw0);
	const a2 = (A + 1) + (A - 1) * cosw0 - 2 * sqrtA * alpha;
	return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
}

export function peakingCoefficients({
	gainDb,
	sampleRate,
	frequency = 1000,
	q = 1,
}: {
	gainDb: number;
	sampleRate: number;
	frequency?: number;
	q?: number;
}): BiquadCoefficients {
	const A = Math.pow(10, gainDb / 40);
	const w0 = (2 * Math.PI * frequency) / sampleRate;
	const cosw0 = Math.cos(w0);
	const sinw0 = Math.sin(w0);
	const alpha = sinw0 / (2 * q);
	const b0 = 1 + alpha * A;
	const b1 = -2 * cosw0;
	const b2 = 1 - alpha * A;
	const a0 = 1 + alpha / A;
	const a1 = -2 * cosw0;
	const a2 = 1 - alpha / A;
	return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
}

export function highShelfCoefficients({
	gainDb,
	sampleRate,
	frequency = 6000,
	q = 0.7071,
}: {
	gainDb: number;
	sampleRate: number;
	frequency?: number;
	q?: number;
}): BiquadCoefficients {
	const A = Math.pow(10, gainDb / 40);
	const w0 = (2 * Math.PI * frequency) / sampleRate;
	const cosw0 = Math.cos(w0);
	const sinw0 = Math.sin(w0);
	const alpha = sinw0 / (2 * q);
	const sqrtA = Math.sqrt(A);
	const b0 = A * ((A + 1) + (A - 1) * cosw0 + 2 * sqrtA * alpha);
	const b1 = -2 * A * ((A - 1) + (A + 1) * cosw0);
	const b2 = A * ((A + 1) + (A - 1) * cosw0 - 2 * sqrtA * alpha);
	const a0 = (A + 1) - (A - 1) * cosw0 + 2 * sqrtA * alpha;
	const a1 = 2 * ((A - 1) - (A + 1) * cosw0);
	const a2 = (A + 1) - (A - 1) * cosw0 - 2 * sqrtA * alpha;
	return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
}

/**
 * Compute the combined magnitude response (in dB) of the three-band EQ at
 * a given frequency, for visualization.
 */
export function eqMagnitudeDbAt({
	frequency,
	sampleRate,
	params,
}: {
	frequency: number;
	sampleRate: number;
	params: EqParams;
}): number {
	if (params.bypass) return 0;
	const w = (2 * Math.PI * frequency) / sampleRate;
	const z1 = Math.cos(w);
	const z2 = Math.cos(2 * w);
	const magFor = (c: BiquadCoefficients) => {
		const num = Math.sqrt(
			c.b0 * c.b0 + c.b1 * c.b1 + c.b2 * c.b2 + 2 * (c.b0 * c.b1 + c.b1 * c.b2) * z1 + 2 * c.b0 * c.b2 * z2,
		);
		const den = Math.sqrt(
			1 + c.a1 * c.a1 + c.a2 * c.a2 + 2 * (c.a1 + c.a1 * c.a2) * z1 + 2 * c.a2 * z2,
		);
		return num / Math.max(1e-12, den);
	};
	const low = lowShelfCoefficients({ gainDb: params.bass, sampleRate });
	const mid = peakingCoefficients({ gainDb: params.mid, sampleRate });
	const high = highShelfCoefficients({ gainDb: params.treble, sampleRate });
	const mag = magFor(low) * magFor(mid) * magFor(high);
	return 20 * Math.log10(Math.max(1e-12, mag));
}
