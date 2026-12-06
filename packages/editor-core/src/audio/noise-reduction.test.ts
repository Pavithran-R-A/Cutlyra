import { describe, expect, test } from "bun:test";
import {
	DEFAULT_NOISE_REDUCTION,
	NOISE_REDUCTION_MAX_FRAME_SIZE,
	NOISE_REDUCTION_MAX_PROFILE_FRAMES,
	NOISE_REDUCTION_PROFILE_SAMPLE_BUDGET,
	clampNoiseReductionStrength,
	denoisePcm,
	denoisePcmAsync,
	estimateDenoiseWorkingBytes,
	normalizeNoiseReductionParams,
} from "./noise-reduction";

const SAMPLE_RATE = 44100;

/** Deterministic white noise; Math.random would make these tests flaky. */
function whiteNoise({
	length,
	amplitude = 0.1,
	seed = 0x1234_5678,
}: {
	length: number;
	amplitude?: number;
	seed?: number;
}): Float32Array {
	const samples = new Float32Array(length);
	let state = seed >>> 0;
	for (let i = 0; i < length; i++) {
		state = (1664525 * state + 1013904223) >>> 0;
		samples[i] = ((state / 0xffff_ffff) * 2 - 1) * amplitude;
	}
	return samples;
}

function sine({
	length,
	frequency,
	amplitude = 0.1,
}: {
	length: number;
	frequency: number;
	amplitude?: number;
}): Float32Array {
	const samples = new Float32Array(length);
	for (let i = 0; i < length; i++) {
		samples[i] = amplitude * Math.sin((2 * Math.PI * frequency * i) / SAMPLE_RATE);
	}
	return samples;
}

function rms(samples: Float32Array): number {
	let sum = 0;
	for (const sample of samples) sum += sample * sample;
	return Math.sqrt(sum / Math.max(1, samples.length));
}

/** Single-bin DFT amplitude at `frequency`. */
function toneAmplitude({
	samples,
	frequency,
}: {
	samples: Float32Array;
	frequency: number;
}): number {
	let real = 0;
	let imaginary = 0;
	for (let i = 0; i < samples.length; i++) {
		const angle = (2 * Math.PI * frequency * i) / SAMPLE_RATE;
		real += samples[i] * Math.cos(angle);
		imaginary += samples[i] * Math.sin(angle);
	}
	return (2 * Math.sqrt(real * real + imaginary * imaginary)) / samples.length;
}

describe("noise reduction params", () => {
	test("defaults are off and strength is clamped to the documented range", () => {
		expect(normalizeNoiseReductionParams(undefined)).toEqual(DEFAULT_NOISE_REDUCTION);
		expect(clampNoiseReductionStrength(99)).toBe(24);
		expect(clampNoiseReductionStrength(-4)).toBe(0);
		expect(clampNoiseReductionStrength(Number.NaN)).toBe(12);
		expect(normalizeNoiseReductionParams({ enabled: true, strengthDb: 99 })).toEqual({
			enabled: true,
			strengthDb: 24,
		});
	});
});

describe("denoisePcm", () => {
	test("bypassed and zero-strength passes are sample-identical copies", () => {
		const input = whiteNoise({ length: 4096 });
		const bypassed = denoisePcm({ samples: [input], params: { enabled: false, strengthDb: 12 } });
		expect(bypassed.frames).toBe(0);
		expect(bypassed.profileFrames).toBe(0);
		expect(Array.from(bypassed.samples[0])).toEqual(Array.from(input));

		const zero = denoisePcm({ samples: [input], params: { enabled: true, strengthDb: 0 } });
		expect(Array.from(zero.samples[0])).toEqual(Array.from(input));
		expect(zero.samples[0]).not.toBe(input);
	});

	test("reduces steady white noise by at least 6 dB", () => {
		const input = whiteNoise({ length: SAMPLE_RATE });
		const { samples, frames } = denoisePcm({
			samples: [input],
			params: { enabled: true, strengthDb: 12 },
		});
		expect(frames).toBeGreaterThan(1);
		const reductionDb = 20 * Math.log10(rms(input) / Math.max(1e-12, rms(samples[0])));
		expect(reductionDb).toBeGreaterThan(6);
	});

	test("preserves a 1 kHz tone within 2 dB while removing the noise bed", () => {
		const tone = sine({ length: SAMPLE_RATE, frequency: 1000, amplitude: 0.1 });
		const noise = whiteNoise({ length: SAMPLE_RATE, amplitude: 0.05 });
		const input = new Float32Array(SAMPLE_RATE);
		// Half a second of noise-only lead-in gives the estimator a noise
		// profile; the tone then starts and must survive the subtraction.
		for (let i = 0; i < input.length; i++) input[i] = noise[i] + (i >= SAMPLE_RATE / 2 ? tone[i] : 0);

		const { samples } = denoisePcm({
			samples: [input],
			params: { enabled: true, strengthDb: 12 },
		});
		const before = toneAmplitude({ samples: input.slice(SAMPLE_RATE / 2), frequency: 1000 });
		const after = toneAmplitude({
			samples: samples[0].slice(SAMPLE_RATE / 2),
			frequency: 1000,
		});
		const retainedDb = 20 * Math.log10(after / Math.max(1e-12, before));
		expect(retainedDb).toBeGreaterThan(-2);
		expect(retainedDb).toBeLessThan(2);
	});

	test("stronger settings remove more noise (monotonic residual)", () => {
		const input = whiteNoise({ length: SAMPLE_RATE });
		const light = denoisePcm({ samples: [input], params: { enabled: true, strengthDb: 6 } });
		const strong = denoisePcm({ samples: [input], params: { enabled: true, strengthDb: 24 } });
		expect(rms(strong.samples[0])).toBeLessThan(rms(light.samples[0]));
	});

	test("is deterministic across runs", () => {
		const input = whiteNoise({ length: 8192, amplitude: 0.2, seed: 7 });
		const a = denoisePcm({ samples: [input], params: { enabled: true, strengthDb: 12 } });
		const b = denoisePcm({ samples: [input], params: { enabled: true, strengthDb: 12 } });
		expect(Array.from(a.samples[0])).toEqual(Array.from(b.samples[0]));
	});

	test("denoises clips shorter than the zero padding span", () => {
		// Regression: the padding frames used to enter the noise percentile, so
		// for a short clip the quietest "frame" was silence, the profile came
		// out all zeros and the pass returned its input untouched (0 dB).
		for (const length of [1024, 2048, 4096]) {
			const input = whiteNoise({ length });
			const { samples, frames } = denoisePcm({
				samples: [input],
				params: { enabled: true, strengthDb: 12 },
			});
			expect(frames).toBeGreaterThan(0);
			const reductionDb = 20 * Math.log10(rms(input) / Math.max(1e-12, rms(samples[0])));
			expect(reductionDb).toBeGreaterThan(3);
		}
	});

	test("preserves length and silence, and never emits NaN", () => {
		const silence = new Float32Array(1000);
		const { samples } = denoisePcm({
			samples: [silence],
			params: { enabled: true, strengthDb: 12 },
		});
		expect(samples[0].length).toBe(1000);
		for (const sample of samples[0]) {
			expect(Number.isFinite(sample)).toBe(true);
			expect(sample).toBe(0);
		}
	});

	test("keeps stereo channels independent", () => {
		const left = whiteNoise({ length: SAMPLE_RATE, amplitude: 0.1, seed: 1 });
		const right = new Float32Array(SAMPLE_RATE);
		const { samples } = denoisePcm({
			samples: [left, right],
			params: { enabled: true, strengthDb: 12 },
		});
		expect(samples).toHaveLength(2);
		expect(rms(samples[1])).toBe(0);
		expect(rms(samples[0])).toBeLessThan(rms(left));
	});

	test("rejects mismatched channel lengths", () => {
		expect(() =>
			denoisePcm({
				samples: [new Float32Array(10), new Float32Array(9)],
				params: { enabled: true, strengthDb: 12 },
			}),
		).toThrow();
	});
});

describe("bounded memory", () => {
	test("working set is a small constant, not proportional to clip length", () => {
		// The old implementation retained every frame's spectrum (~230 MB per
		// stereo minute). The streaming one must stay within a few megabytes.
		const monoStereo = estimateDenoiseWorkingBytes({});
		expect(monoStereo).toBeLessThan(4 * 1024 * 1024);
		expect(estimateDenoiseWorkingBytes({})).toBe(monoStereo);
		expect(estimateDenoiseWorkingBytes({ frameSize: 2048 })).toBeLessThan(8 * 1024 * 1024);
	});

	test("caps profile samples and still attenuates on a long clip", () => {
		// ~25 s at 44.1 kHz: far more analysis frames than the profile cap.
		const input = whiteNoise({ length: 1_100_000 });
		const { samples, frames, profileFrames, profileStride } = denoisePcm({
			samples: [input],
			params: { enabled: true, strengthDb: 12 },
		});
		expect(frames).toBeGreaterThan(NOISE_REDUCTION_MAX_PROFILE_FRAMES);
		// Uniform stride selection keeps at most the cap; the exact count is
		// ceil(analysisFrames / stride), so it can come in under the cap.
		expect(profileFrames).toBeLessThanOrEqual(NOISE_REDUCTION_MAX_PROFILE_FRAMES);
		expect(profileFrames).toBeGreaterThan(64);
		expect(profileStride).toBeGreaterThan(1);
		expect(samples[0].length).toBe(input.length);
		const reductionDb = 20 * Math.log10(rms(input) / Math.max(1e-12, rms(samples[0])));
		expect(reductionDb).toBeGreaterThan(6);
	});

	test("subsampled profile tracks the full-resolution profile", () => {
		// The stride is a documented approximation; it must not change the
		// audible result by a meaningful amount.
		const input = whiteNoise({ length: 300_000 });
		const sampled = denoisePcm({
			samples: [input],
			params: { enabled: true, strengthDb: 12 },
		});
		const full = denoisePcm({
			samples: [input],
			params: { enabled: true, strengthDb: 12 },
			maxProfileFrames: 8192,
		});
		expect(full.profileStride).toBe(1);
		const sampledDb = 20 * Math.log10(rms(input) / Math.max(1e-12, rms(sampled.samples[0])));
		const fullDb = 20 * Math.log10(rms(input) / Math.max(1e-12, rms(full.samples[0])));
		expect(Math.abs(sampledDb - fullDb)).toBeLessThan(1.5);
	});

	test("clamps a maxProfileFrames of zero to one", () => {
		const input = whiteNoise({ length: 8192 });
		const { profileFrames } = denoisePcm({
			samples: [input],
			params: { enabled: true, strengthDb: 12 },
			maxProfileFrames: 0,
		});
		expect(profileFrames).toBe(1);
	});
});

describe("cancellation and progress", () => {
	test("reports bounded, monotonic progress up to 1", () => {
		const input = whiteNoise({ length: 400_000 });
		const fractions: number[] = [];
		denoisePcm({
			samples: [input],
			params: { enabled: true, strengthDb: 12 },
			onProgress: ({ fraction }) => fractions.push(fraction),
		});
		expect(fractions.length).toBeGreaterThan(2);
		expect(fractions.length).toBeLessThan(1000);
		expect(fractions.at(-1)).toBe(1);
		for (let i = 1; i < fractions.length; i++) {
			expect(fractions[i]).toBeGreaterThanOrEqual(fractions[i - 1]);
		}
	});

	test("throws a named AbortError and leaves the input untouched", () => {
		const input = whiteNoise({ length: 400_000 });
		const controller = new AbortController();
		let error: unknown;
		try {
			denoisePcm({
				samples: [input],
				params: { enabled: true, strengthDb: 12 },
				cancellation: controller.signal,
				onProgress: () => controller.abort(),
			});
		} catch (thrown) {
			error = thrown;
		}
		expect(error).toBeInstanceOf(Error);
		// `name` is what the UI switches on to offer "retry" rather than an error.
		expect(error instanceof Error ? error.name : "").toBe("AbortError");
		expect(rms(input)).toBeGreaterThan(0.01);
	});

	test("reports monotonic progress across stereo channels exactly once at 1", () => {
		// Regression: each channel used to restart its own 0..1 report, so the
		// bar jumped back to 0 % at the second channel and reached 100 % twice.
		const left = whiteNoise({ length: 120_000, seed: 3 });
		const right = whiteNoise({ length: 120_000, seed: 4 });
		const fractions: number[] = [];
		denoisePcm({
			samples: [left, right],
			params: { enabled: true, strengthDb: 12 },
			onProgress: ({ fraction }) => fractions.push(fraction),
		});
		expect(fractions.length).toBeGreaterThan(10);
		for (let i = 1; i < fractions.length; i++) {
			expect(fractions[i]).toBeGreaterThanOrEqual(fractions[i - 1]);
		}
		// Only the final report may be 1, and it must be the last one.
		expect(fractions.filter((fraction) => fraction === 1)).toHaveLength(1);
		expect(fractions.at(-1)).toBe(1);
		expect(fractions.at(-2)).toBeLessThan(1);
		// The second channel starts where the first one ended, not at zero.
		expect(fractions.some((fraction) => fraction >= 0.5 && fraction < 0.6)).toBe(
			true,
		);
	});

	test("cancels during reconstruction as well as analysis", () => {
		const input = whiteNoise({ length: 200_000 });
		for (const abortAbove of [0.1, 0.7]) {
			const controller = new AbortController();
			let error: unknown;
			try {
				denoisePcm({
					samples: [input],
					params: { enabled: true, strengthDb: 12 },
					cancellation: controller.signal,
					onProgress: ({ fraction }) => {
						if (fraction > abortAbove) controller.abort();
					},
				});
			} catch (thrown) {
				error = thrown;
			}
			expect(error instanceof Error ? error.name : "").toBe("AbortError");
		}
	});
});

describe("option validation", () => {
	test("rejects non-finite frame size, percentile and profile cap", () => {
		const input = whiteNoise({ length: 4096 });
		const params = { enabled: true, strengthDb: 12 };
		// NaN used to reach the profile as NaN and poison every output sample.
		expect(() =>
			denoisePcm({ samples: [input], params, noisePercentile: Number.NaN }),
		).toThrow(RangeError);
		expect(() =>
			denoisePcm({ samples: [input], params, frameSize: Number.POSITIVE_INFINITY }),
		).toThrow(RangeError);
		expect(() =>
			denoisePcm({ samples: [input], params, maxProfileFrames: Number.NaN }),
		).toThrow(RangeError);
	});

	test("clamps out-of-range finite frame sizes into the documented range", () => {
		const input = whiteNoise({ length: 4096 });
		const params = { enabled: true, strengthDb: 12 };
		const tiny = denoisePcm({ samples: [input], params, frameSize: 1 });
		expect(tiny.samples[0].length).toBe(input.length);
		const huge = denoisePcm({
			samples: [input],
			params,
			frameSize: 1_000_000,
		});
		expect(huge.samples[0].length).toBe(input.length);
	});

	test("keeps the working set under budget for the largest allowed frame", () => {
		// Application-level budgeting depends on this: no frame/cap combination
		// may allocate tens of megabytes of profile store.
		const worst = estimateDenoiseWorkingBytes({
			frameSize: NOISE_REDUCTION_MAX_FRAME_SIZE,
			maxProfileFrames: 8192,
		});
		const profileBudget = NOISE_REDUCTION_PROFILE_SAMPLE_BUDGET * 8;
		expect(worst).toBeLessThan(profileBudget + 2 * 1024 * 1024);
		expect(estimateDenoiseWorkingBytes({})).toBeLessThan(worst);
	});
});

describe("cooperative async processing", () => {
	test("produces bit-identical samples to the synchronous pass", async () => {
		const input = whiteNoise({ length: 90_000, amplitude: 0.1, seed: 9 });
		const params = { enabled: true, strengthDb: 14 };
		const sync = denoisePcm({ samples: [input], params });
		const async = await denoisePcmAsync({ samples: [input], params });
		expect(Array.from(async.samples[0])).toEqual(Array.from(sync.samples[0]));
		expect(async.frames).toBe(sync.frames);
		expect(async.profileFrames).toBe(sync.profileFrames);
	});

	test("yields between chunks so an abort can land mid-job", async () => {
		const input = whiteNoise({ length: 2_000_000 });
		const controller = new AbortController();
		const fractions: number[] = [];
		let timerFired = false;
		// Abort from a timer, i.e. from outside the processing path, while the
		// denoiser is suspended between chunks. If the driver never yielded, the
		// timer could only fire after the whole job and this flag would stay
		// false with progress already at 1.
		const timer = setTimeout(() => {
			timerFired = true;
			controller.abort();
		}, 0);
		let error: unknown;
		try {
			await denoisePcmAsync({
				samples: [input],
				params: { enabled: true, strengthDb: 12 },
				cancellation: controller.signal,
				onProgress: ({ fraction }) => fractions.push(fraction),
			});
		} catch (thrown) {
			error = thrown;
		} finally {
			clearTimeout(timer);
		}
		expect(error instanceof Error ? error.name : "").toBe("AbortError");
		expect(timerFired).toBe(true);
		expect(fractions.length).toBeGreaterThan(0);
		expect(fractions.at(-1)).toBeLessThan(1);
	});
});
