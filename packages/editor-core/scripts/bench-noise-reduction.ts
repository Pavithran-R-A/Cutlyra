/**
 * Denoiser memory and throughput benchmark.
 *
 *   cd packages/editor-core
 *   bun scripts/bench-noise-reduction.ts            # 1/5/10/30 min, mono+stereo
 *   bun scripts/bench-noise-reduction.ts 1 5        # selected durations
 *
 * Each case runs in a FRESH child process, so "peak RSS" is that case's own
 * high-water mark rather than the high-water mark of everything before it.
 * Reports: input PCM size, peak resident memory, wall time, and the measured
 * broadband attenuation. Input/output PCM dominate RSS at long durations by
 * construction — that is the caller's audio, not the denoiser; the algorithm's
 * own working set is printed once and is constant for any clip length.
 *
 * WHY NOT `setInterval`. `denoisePcm` is a synchronous run of the event loop,
 * so a timer can never fire during it and sampled RSS only ever sees the
 * before/after values. The peak below comes from the operating system's own
 * high-water mark (/proc/self/status VmHWM, or `ru_maxrss` where that is all
 * that exists), which is recorded by the kernel regardless of what the process
 * is doing — including during a single uninterrupted call.
 */
import { readFileSync } from "node:fs";
import { denoisePcm, estimateDenoiseWorkingBytes } from "../src/audio/noise-reduction";

const SAMPLE_RATE = 48000;

function whiteNoise({
	length,
	seed = 0x1234_5678,
}: {
	length: number;
	seed?: number;
}): Float32Array {
	const samples = new Float32Array(length);
	let state = seed >>> 0;
	for (let i = 0; i < length; i++) {
		state = (1664525 * state + 1013904223) >>> 0;
		samples[i] = ((state / 0xffff_ffff) * 2 - 1) * 0.1;
	}
	return samples;
}

function rms(samples: Float32Array): number {
	let sum = 0;
	for (const sample of samples) sum += sample * sample;
	return Math.sqrt(sum / Math.max(1, samples.length));
}

function mb(bytes: number): string {
	return (bytes / (1024 * 1024)).toFixed(1);
}

/** OS-recorded peak resident set size in bytes. */
function peakResidentBytes(): number {
	try {
		const status = readFileSync("/proc/self/status", "utf8");
		const match = /VmHWM:\s+(\d+)\s+kB/.exec(status);
		if (match) return Number(match[1]) * 1024;
	} catch {
		// Not Linux; fall through to the portable counters.
	}
	try {
		const { maxRSS } = process.resourceUsage();
		if (Number.isFinite(maxRSS) && maxRSS > 0) {
			// Linux/macOS report KiB through Bun; a raw byte count is far larger
			// than the RSS of this process, so the unit is unambiguous.
			return process.platform === "darwin" || process.platform === "freebsd"
				? maxRSS
				: maxRSS * 1024;
		}
	} catch {
		// Unsupported platform; fall back to the instantaneous RSS below.
	}
	return process.memoryUsage.rss();
}

function runCase({ minutes, channels }: { minutes: number; channels: number }) {
	const length = Math.round(minutes * 60 * SAMPLE_RATE);
	const baseline = process.memoryUsage.rss();
	const base = whiteNoise({ length });
	const samples = channels === 1 ? [base] : [base, whiteNoise({ length, seed: 7 })];
	const started = performance.now();
	const result = denoisePcm({ samples, params: { enabled: true, strengthDb: 12 } });
	const elapsed = (performance.now() - started) / 1000;
	const peak = peakResidentBytes();
	const reductionDb = 20 * Math.log10(rms(base) / Math.max(1e-12, rms(result.samples[0])));
	console.log(
		`CASE ${JSON.stringify({
			minutes,
			channels,
			samplesPerChannel: length,
			inputBytes: length * 4 * channels,
			outputBytes: length * 4 * channels,
			baselineBytes: baseline,
			peakRssBytes: peak,
			elapsedSeconds: Number(elapsed.toFixed(2)),
			reductionDb: Number(reductionDb.toFixed(2)),
			workingBytes: estimateDenoiseWorkingBytes({}),
		})}`,
	);
}

if (process.argv[2] === "case") {
	runCase({ minutes: Number(process.argv[3]), channels: Number(process.argv[4]) });
} else {
	const requested = process.argv.slice(2).map(Number).filter((n) => n > 0);
	const durations = requested.length ? requested : [1, 5, 10, 30];
	const workingBytes = estimateDenoiseWorkingBytes({});
	console.log(`algorithm working set: ${mb(workingBytes)} MB (constant for any clip length)`);
	console.log("peak RSS: OS high-water mark (VmHWM / ru_maxrss), fresh process per case");
	console.log("");
	console.log(
		"| Clip | Channels | Samples/ch | Input MB | Peak RSS MB | Time s | Reduction dB |",
	);
	console.log("| --- | --- | --- | --- | --- | --- | --- |");
	for (const minutes of durations) {
		for (const channels of [1, 2]) {
			const child = Bun.spawnSync({
				cmd: [process.execPath, import.meta.path, "case", String(minutes), String(channels)],
				stdout: "pipe",
				stderr: "inherit",
			});
			const line = child.stdout
				?.toString()
				.split("\n")
				.find((entry) => entry.startsWith("CASE "));
			if (!line) {
				console.log(`| ${minutes} min | ${channels} | failed | | | | |`);
				continue;
			}
			const result = JSON.parse(line.slice(5));
			console.log(
				`| ${result.minutes} min | ${result.channels} | ${result.samplesPerChannel} | ${mb(result.inputBytes)} | ${mb(result.peakRssBytes)} | ${result.elapsedSeconds} | ${result.reductionDb} |`,
			);
		}
	}
}
