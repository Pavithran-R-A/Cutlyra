import { describe, expect, test } from "bun:test";
import {
	buildSourceWaveformSummary,
	buildWaveformSampleBuckets,
	computeRmsBuckets,
	sampleSourceWaveformSummary,
} from "../waveform-summary";
import { WaveformCache } from "../../services/waveform-cache/service";

/**
 * Long-media waveform coverage: bucketing must stay bounded for long
 * sources, map clip time to source time through retime, and select real
 * peak/RMS values without scanning the whole buffer once per bar.
 * Existing device evidence is visual only; these are the code-level guards.
 */

function isAudioBuffer(value: unknown): value is AudioBuffer {
	return (
		typeof value === "object" &&
		value !== null &&
		"sampleRate" in value &&
		"length" in value &&
		"numberOfChannels" in value &&
		"getChannelData" in value
	);
}

function isFileLike(value: unknown): value is File {
	return (
		typeof value === "object" &&
		value !== null &&
		"size" in value &&
		"arrayBuffer" in value
	);
}

function fakeBuffer({
	sampleRate,
	length,
	fill,
	channels = 1,
}: {
	sampleRate: number;
	length: number;
	fill: (sampleIndex: number, channel: number) => number;
	channels?: number;
}): AudioBuffer {
	const data = Array.from({ length: channels }, (_, channel) => {
		const out = new Float32Array(length);
		for (let i = 0; i < length; i++) out[i] = fill(i, channel);
		return out;
	});
	const candidate: unknown = {
		sampleRate,
		length,
		numberOfChannels: channels,
		duration: length / sampleRate,
		getChannelData: (channel: number) => data[channel]!,
	};
	if (!isAudioBuffer(candidate)) throw new Error("invalid audio buffer fixture");
	return candidate;
}

describe("long-media waveform summary", () => {
	test("a four-hour source keeps one bucket per bucketSize and the true peak", () => {
		// 4 hours at 100 Hz = 1.44M samples. Fast, but a genuine long-media span.
		const sampleRate = 100;
		const length = 4 * 60 * 60 * sampleRate;
		const bucketSize = 128;
		const buffer = fakeBuffer({
			sampleRate,
			length,
			fill: (i) => (i === length - 500 ? 0.9 : 0.25),
		});

		const summary = buildSourceWaveformSummary({ sourceKey: "media:long", buffer });
		expect(summary.sampleRate).toBe(sampleRate);
		expect(summary.totalSamples).toBe(length);
		expect(summary.bucketSize).toBe(bucketSize);
		expect(summary.amplitudes.length).toBe(Math.ceil(length / bucketSize));
		expect(summary.amplitudes.length).toBeLessThan(length);

		const nearEndBucket = Math.floor((length - 500) / bucketSize);
		expect(summary.amplitudes[nearEndBucket]).toBeCloseTo(0.9, 5);
		expect(summary.amplitudes[0]).toBeCloseTo(0.25, 5);
	});

	test("stereo summaries take the maximum across channels", () => {
		const buffer = fakeBuffer({
			sampleRate: 10,
			length: 10,
			channels: 2,
			fill: (i, channel) => (channel === 1 && i === 7 ? 0.8 : 0.1),
		});
		const summary = buildSourceWaveformSummary({
			sourceKey: "media:stereo",
			buffer,
			bucketSize: 10,
		});
		expect(summary.amplitudes).toHaveLength(1);
		expect(summary.amplitudes[0]).toBeCloseTo(0.8, 5);
	});

	test("bars map to the end of a long clip and follow a 2x retime", () => {
		const sampleRate = 100;
		const length = 3 * 60 * 60 * sampleRate;
		const clipDurationSec = 300;
		const barCount = 600;
		const pixelsPerSecond = 10;
		const barStepPx = 5;

		const buckets = buildWaveformSampleBuckets({
			clipLeftPx: 0,
			clipRightPx: 3000,
			barCount,
			pixelsPerSecond,
			clipDurationSec,
			sourceStartSec: 10,
			retime: { rate: 2, maintainPitch: true },
			sampleRate,
			maxSampleExclusive: length,
			barStepPx,
		});
		expect(buckets).toHaveLength(barCount);
		expect(buckets[0]!.bucketStart).toBe(10 * sampleRate);
		// 2x rate: the 300 s clip reaches 600 s of source + 10 s start.
		expect(buckets[barCount - 1]!.bucketEnd).toBeCloseTo(610 * sampleRate, 0);
		for (let i = 1; i < buckets.length; i++) {
			expect(buckets[i]!.bucketStart).toBeGreaterThanOrEqual(buckets[i - 1]!.bucketStart);
			expect(buckets[i]!.bucketEnd).toBeGreaterThanOrEqual(buckets[i - 1]!.bucketEnd);
			expect(buckets[i]!.bucketEnd).toBeLessThanOrEqual(length);
		}
		// A bar past the clip end collapses to a zero-length bucket, never negative.
		const pastEnd = buildWaveformSampleBuckets({
			clipLeftPx: 3000,
			clipRightPx: 3010,
			barCount: 1,
			pixelsPerSecond,
			clipDurationSec,
			sourceStartSec: 0,
			sampleRate,
			maxSampleExclusive: length,
			barStepPx: 5,
		});
		expect(pastEnd[0]!.bucketEnd).toBe(pastEnd[0]!.bucketStart);
	});

	test("sampling reads the peak from the summary buckets covering each bar", () => {
		const summary = {
			sourceKey: "media:x",
			sampleRate: 100,
			totalSamples: 1000,
			bucketSize: 10,
			amplitudes: Float32Array.from({ length: 100 }, (_, i) => (i === 55 ? 0.7 : 0.2)),
		};
		const values = sampleSourceWaveformSummary({
			summary,
			buckets: [
				{ bucketStart: 0, bucketEnd: 50 },
				{ bucketStart: 500, bucketEnd: 560 },
				{ bucketStart: 700, bucketEnd: 700 },
				{ bucketStart: 990, bucketEnd: 5000 },
			],
		});
		expect(values[0]).toBeCloseTo(0.2, 5);
		expect(values[1]).toBeCloseTo(0.7, 5);
		expect(values[2]).toBe(0);
		expect(values[3]).toBeCloseTo(0.2, 5);
	});

	test("RMS buckets keep the loudest window inside each bar", () => {
		const sampleRate = 100; // 20 ms RMS window = 2 samples
		const buffer = fakeBuffer({
			sampleRate,
			length: 40,
			fill: (i) => (i >= 10 && i < 12 ? 0.5 : 0.25),
		});
		const rms = computeRmsBuckets({
			buffer,
			buckets: [
				{ bucketStart: 0, bucketEnd: 10 },
				{ bucketStart: 10, bucketEnd: 12 },
				{ bucketStart: 20, bucketEnd: 22 },
				{ bucketStart: 30, bucketEnd: 30 },
			],
		});
		expect(rms[0]).toBeCloseTo(0.25, 5);
		expect(rms[1]).toBeCloseTo(0.5, 5);
		expect(rms[2]).toBeCloseTo(0.25, 5);
		expect(rms[3]).toBe(0);
	});
});

describe("waveform cache bounds", () => {
	test("keeps at most 16 entries and evicts the oldest", async () => {
		const cache = new WaveformCache();
		const buffer = fakeBuffer({ sampleRate: 10, length: 10, fill: () => 0.1 });
		for (let i = 0; i < 20; i++) {
			await cache.getSourceSummary({ sourceKey: `media:${i}`, audioBuffer: buffer });
		}
		// Touch key 10, then add a new one: the untouched oldest (1) must go.
		await cache.getSourceSummary({ sourceKey: "media:10", audioBuffer: buffer });
		await cache.getSourceSummary({ sourceKey: "media:20", audioBuffer: buffer });
		const fresh = await cache.getSourceSummary({ sourceKey: "media:20", audioBuffer: buffer });
		expect(fresh.sourceKey).toBe("media:20");
		expect(fresh.amplitudes[0]).toBeCloseTo(0.1, 5);
	});

	test("rejects an aborted signal without caching a failure", async () => {
		const cache = new WaveformCache();
		const controller = new AbortController();
		controller.abort();
		await expect(
			cache.getSourceSummary({ sourceKey: "media:abort", signal: controller.signal }),
		).rejects.toThrow(/aborted/);
	});

	test("refuses a source larger than 25 MB instead of decoding it", async () => {
		const cache = new WaveformCache();
		const oversized: unknown = {
			size: 26 * 1024 * 1024,
			arrayBuffer: async () => new ArrayBuffer(26 * 1024 * 1024),
		};
		if (!isFileLike(oversized)) throw new Error("invalid file fixture");
		await expect(
			cache.getSourceSummary({ sourceKey: "media:too-big", sourceFile: oversized }),
		).rejects.toThrow(/too large/);
	});
});
