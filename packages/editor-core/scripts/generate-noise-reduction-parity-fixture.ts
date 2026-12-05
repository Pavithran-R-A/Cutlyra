/**
 * Regenerates the native denoiser parity fixtures.
 *
 * `NoiseReductionTest.kt` compares the Kotlin port against these files sample
 * by sample, so they are the contract that keeps preview (TypeScript) and
 * export (Kotlin) rendering the same audio. Run this only when the shared model
 * intentionally changes, then run the Android unit test.
 *
 *   cd packages/editor-core
 *   bun scripts/generate-noise-reduction-parity-fixture.ts
 */
import { writeFileSync } from "node:fs";
import { denoisePcm } from "../src/audio/noise-reduction";

const OUT =
	"../../apps/mobile/android/app/src/test/resources";

/** Deterministic white noise; identical to the generator in both test suites. */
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

function encode(samples: Float32Array): string {
	const bytes = Buffer.alloc(samples.length * 4);
	for (let i = 0; i < samples.length; i++) bytes.writeFloatLE(samples[i], i * 4);
	return bytes.toString("base64");
}

function rms(samples: Float32Array): number {
	let sum = 0;
	for (const sample of samples) sum += sample * sample;
	return Math.sqrt(sum / Math.max(1, samples.length));
}

function fixture({
	name,
	filePrefix,
	length,
	strengthDb,
	maxProfileFrames,
}: {
	name: string;
	filePrefix: string;
	length: number;
	strengthDb: number;
	maxProfileFrames?: number;
}): void {
	const input = whiteNoise({ length });
	const result = denoisePcm({
		samples: [input],
		params: { enabled: true, strengthDb },
		maxProfileFrames,
	});
	const reductionDb = 20 * Math.log10(rms(input) / Math.max(1e-12, rms(result.samples[0])));
	writeFileSync(`${OUT}/${filePrefix}-input.b64`, `${encode(input)}\n`);
	writeFileSync(`${OUT}/${filePrefix}-output.b64`, `${encode(result.samples[0])}\n`);
	writeFileSync(
		`${OUT}/${filePrefix}-meta.txt`,
		[
			`length=${length}`,
			`frames=${result.frames}`,
			`profileFrames=${result.profileFrames}`,
			`profileStride=${result.profileStride}`,
			`strengthDb=${strengthDb}`,
			`frameSize=1024`,
			`maxProfileFrames=${maxProfileFrames ?? "default"}`,
			`reductionDb=${reductionDb.toFixed(6)}`,
			"",
		].join("\n"),
	);
	console.log(
		`${name}: length=${length} frames=${result.frames} profile=${result.profileFrames} stride=${result.profileStride} reduction=${reductionDb.toFixed(3)} dB`,
	);
}

// Short clip (inside the profile cap): the case that used to slip through
// untouched before padding frames were excluded from the percentile.
fixture({
	name: "short",
	filePrefix: "noise-reduction",
	length: 2048,
	strengthDb: 12,
});
// Long clip with a deliberately tiny profile cap, so the Kotlin port has to
// reproduce the strided subsampling exactly, not just the all-frames path.
fixture({
	name: "strided",
	filePrefix: "noise-reduction-strided",
	length: 65536,
	strengthDb: 12,
	maxProfileFrames: 32,
});
