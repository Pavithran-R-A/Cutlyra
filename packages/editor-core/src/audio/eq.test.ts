import { describe, expect, test } from "bun:test";
import {
	EQ_GAIN_MAX_DB,
	EQ_GAIN_MIN_DB,
	EQ_PRESETS,
	eqPresetId,
	clampEqGain,
	eqMagnitudeDbAt,
	highShelfCoefficients,
	isEqDefault,
	lowShelfCoefficients,
	normalizeEqParams,
	peakingCoefficients,
} from "./eq";

describe("eq model", () => {
	test("clampEqGain clamps to range and rejects non-finite", () => {
		expect(clampEqGain(0)).toBe(0);
		expect(clampEqGain(100)).toBe(EQ_GAIN_MAX_DB);
		expect(clampEqGain(-100)).toBe(EQ_GAIN_MIN_DB);
		expect(clampEqGain(Number.NaN)).toBe(0);
		expect(clampEqGain(Number.POSITIVE_INFINITY)).toBe(0);
	});

	test("normalizeEqParams defaults and clamps", () => {
		const n = normalizeEqParams(undefined);
		expect(n).toEqual({ bass: 0, mid: 0, treble: 0, bypass: false });
		const c = normalizeEqParams({ bass: 50, mid: -50, treble: 3, bypass: true });
		expect(c.bass).toBe(EQ_GAIN_MAX_DB);
		expect(c.mid).toBe(EQ_GAIN_MIN_DB);
		expect(c.treble).toBe(3);
		expect(c.bypass).toBe(true);
	});

	test("isEqDefault", () => {
		expect(isEqDefault({ bass: 0, mid: 0, treble: 0, bypass: false })).toBe(true);
		expect(isEqDefault({ bass: 1, mid: 0, treble: 0, bypass: false })).toBe(false);
		expect(isEqDefault({ bass: 0, mid: 0, treble: 0, bypass: true })).toBe(false);
	});

	test("presets exist and are in range", () => {
		for (const [name, p] of Object.entries(EQ_PRESETS)) {
			expect(p.bass).toBeGreaterThanOrEqual(EQ_GAIN_MIN_DB);
			expect(p.bass).toBeLessThanOrEqual(EQ_GAIN_MAX_DB);
			expect(p.mid).toBeGreaterThanOrEqual(EQ_GAIN_MIN_DB);
			expect(p.mid).toBeLessThanOrEqual(EQ_GAIN_MAX_DB);
			expect(p.treble).toBeGreaterThanOrEqual(EQ_GAIN_MIN_DB);
			expect(p.treble).toBeLessThanOrEqual(EQ_GAIN_MAX_DB);
		}
		expect(EQ_PRESETS.flat).toEqual({ bass: 0, mid: 0, treble: 0, bypass: false });
	});

	test("flat params yield ~0 dB magnitude at all frequencies", () => {
		const params = { bass: 0, mid: 0, treble: 0, bypass: false };
		for (const f of [50, 200, 1000, 4000, 8000]) {
			expect(Math.abs(eqMagnitudeDbAt({ frequency: f, sampleRate: 48000, params }))).toBeLessThan(1e-6);
		}
	});

	test("bypass yields 0 dB", () => {
		const params = { bass: 6, mid: 4, treble: -3, bypass: true };
		expect(eqMagnitudeDbAt({ frequency: 1000, sampleRate: 48000, params })).toBe(0);
	});

	test("low shelf boosts low frequencies", () => {
		const params = { bass: 6, mid: 0, treble: 0, bypass: false };
		const low = eqMagnitudeDbAt({ frequency: 100, sampleRate: 48000, params });
		const high = eqMagnitudeDbAt({ frequency: 10000, sampleRate: 48000, params });
		expect(low).toBeGreaterThan(high);
		expect(low).toBeGreaterThan(3);
	});

	test("peaking boosts mid frequencies", () => {
		const params = { bass: 0, mid: 6, treble: 0, bypass: false };
		const mid = eqMagnitudeDbAt({ frequency: 1000, sampleRate: 48000, params });
		const low = eqMagnitudeDbAt({ frequency: 100, sampleRate: 48000, params });
		expect(mid).toBeGreaterThan(low);
	});

	test("high shelf boosts high frequencies", () => {
		const params = { bass: 0, mid: 0, treble: 6, bypass: false };
		const high = eqMagnitudeDbAt({ frequency: 10000, sampleRate: 48000, params });
		const low = eqMagnitudeDbAt({ frequency: 100, sampleRate: 48000, params });
		expect(high).toBeGreaterThan(low);
	});

	test("coefficients finite for supported sample rates", () => {
		for (const sr of [22050, 44100, 48000, 96000]) {
			for (const c of [
				lowShelfCoefficients({ gainDb: 6, sampleRate: sr }),
				peakingCoefficients({ gainDb: -3, sampleRate: sr }),
				highShelfCoefficients({ gainDb: 4, sampleRate: sr }),
			]) {
				for (const v of Object.values(c)) {
					expect(Number.isFinite(v)).toBe(true);
				}
			}
		}
	});

	test("max boost does not produce NaN/Infinity magnitude", () => {
		const params = { bass: 12, mid: 12, treble: 12, bypass: false };
		const m = eqMagnitudeDbAt({ frequency: 1000, sampleRate: 48000, params });
		expect(Number.isFinite(m)).toBe(true);
	});

	test("nyquist safety: coefficients finite at high sample rate edge", () => {
		const c = lowShelfCoefficients({ gainDb: 6, sampleRate: 48000, frequency: 200 });
		expect(Number.isFinite(c.b0)).toBe(true);
	});

	test("eqPresetId derives preset or custom", () => {
		expect(eqPresetId({ bass: 0, mid: 0, treble: 0, bypass: false })).toBe("flat");
		expect(eqPresetId(EQ_PRESETS.warm)).toBe("warm");
		expect(eqPresetId({ bass: 1, mid: 0, treble: 0, bypass: false })).toBe("custom");
		expect(eqPresetId({ bass: 0, mid: 0, treble: 0, bypass: true })).toBe("custom");
	});
});
