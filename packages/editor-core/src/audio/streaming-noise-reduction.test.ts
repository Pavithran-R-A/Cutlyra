import { describe, expect, test } from "bun:test";

import { denoisePcm } from "./noise-reduction";
import { denoisePcmStreaming } from "./streaming-noise-reduction";

function makeSignal({ frames, channels }: { frames: number; channels: number }) {
	return Array.from({ length: channels }, (_, channel) => {
		const data = new Float32Array(frames);
		let state = (0x9e37_79b9 + channel * 7919) >>> 0;
		for (let i = 0; i < frames; i++) {
			state = (1664525 * state + 1013904223) >>> 0;
			const noise = (state / 0xffff_ffff) * 2 - 1;
			const speech = Math.sin((2 * Math.PI * (220 + channel * 37) * i) / 48_000);
			data[i] =
				(i % 4800 < 3200 ? 0.5 * speech : 0) + 0.05 * noise;
		}
		return data;
	});
}

/** Source backed by arrays that records how much it handed out at once. */
function arraySource({ samples }: { samples: Float32Array[] }) {
	let inFlight = 0;
	let peakRead = 0;
	const source = {
		channelCount: samples.length,
		frameCount: samples[0].length,
		async read({
			channel,
			startFrame,
			frameCount,
		}: {
			channel: number;
			startFrame: number;
			frameCount: number;
		}) {
			const out = new Float32Array(frameCount);
			const data = samples[channel];
			const from = Math.max(0, startFrame);
			const to = Math.min(data.length, startFrame + frameCount);
			if (to > from) out.set(data.subarray(from, to), from - startFrame);
			peakRead = Math.max(peakRead, frameCount);
			inFlight += 1;
			return out;
		},
	};
	return {
		source,
		get peakRead() {
			return peakRead;
		},
		get reads() {
			return inFlight;
		},
	};
}

function arraySink({ channels, frames }: { channels: number; frames: number }) {
	const out = Array.from({ length: channels }, () => new Float32Array(frames));
	const seen = Array.from({ length: channels }, () => new Uint8Array(frames));
	return {
		sink: {
			async write({
				channel,
				startFrame,
				samples,
			}: {
				channel: number;
				startFrame: number;
				samples: Float32Array;
			}) {
				if (startFrame < 0) throw new Error("sink: negative start");
				if (startFrame + samples.length > frames) {
					throw new Error("sink: wrote past the end");
				}
				out[channel].set(samples, startFrame);
				for (let i = 0; i < samples.length; i++) {
					if (seen[channel][startFrame + i]) {
						throw new Error("sink: hop written twice");
					}
					seen[channel][startFrame + i] = 1;
				}
			},
		},
		out,
		seen,
	};
}

describe("streaming noise reduction", () => {
	const cases = [
		{ frames: 1000, channels: 1, frameSize: 1024 },
		{ frames: 4096, channels: 2, frameSize: 1024 },
		{ frames: 30_000, channels: 1, frameSize: 512 },
		{ frames: 250_000, channels: 2, frameSize: 1024, strengthDb: 24 },
	];

	for (const testCase of cases) {
		test(`matches the in-memory denoiser exactly at ${testCase.frames} frames / ${testCase.channels}ch`, async () => {
			const samples = makeSignal({
				frames: testCase.frames,
				channels: testCase.channels,
			});
			const params = { enabled: true, strengthDb: testCase.strengthDb ?? 12 };
			const expected = denoisePcm({
				samples,
				params,
				frameSize: testCase.frameSize,
			});

			const { source } = arraySource({ samples });
			const { sink, out, seen } = arraySink({
				channels: testCase.channels,
				frames: testCase.frames,
			});
			const result = await denoisePcmStreaming({
				source,
				sink,
				params,
				frameSize: testCase.frameSize,
			});

			expect(result.frames).toBe(expected.frames);
			expect(result.profileFrames).toBe(expected.profileFrames);
			expect(result.profileStride).toBe(expected.profileStride);

			for (let channel = 0; channel < testCase.channels; channel++) {
				expect(out[channel].every((value, index) => seen[channel][index] === 1)).toBe(
					true,
				);
				let firstMismatch = -1;
				for (let i = 0; i < testCase.frames; i++) {
					if (out[channel][i] !== expected.samples[channel][i]) {
						firstMismatch = i;
						break;
					}
				}
				expect(firstMismatch).toBe(-1);
			}
		});
	}

	test("never reads more of the source than one block at a time", async () => {
		const frames = 400_000;
		const samples = makeSignal({ frames, channels: 1 });
		const harness = arraySource({ samples });
		const { sink } = arraySink({ channels: 1, frames });
		const result = await denoisePcmStreaming({
			source: harness.source,
			sink,
			params: { enabled: true, strengthDb: 12 },
			frameSize: 1024,
			blockFrames: 4096,
		});
		// Reader cache is bounded by block size and slot count, not clip length.
		expect(result.peakResidentFrames).toBeLessThanOrEqual(4096 * 4);
		expect(harness.peakRead).toBeLessThanOrEqual(4096);
		expect(frames).toBeGreaterThan(result.peakResidentFrames * 20);
	});

	test("bypass returns exact copies through the sink", async () => {
		const frames = 12_000;
		const samples = makeSignal({ frames, channels: 2 });
		const { sink, out } = arraySink({ channels: 2, frames });
		await denoisePcmStreaming({
			source: arraySource({ samples }).source,
			sink,
			params: { enabled: false, strengthDb: 0 },
		});
		for (let channel = 0; channel < 2; channel++) {
			expect(Array.from(out[channel])).toEqual(Array.from(samples[channel]));
		}
	});

	test("rejects a source that returns the wrong window shape", async () => {
		let error: unknown;
		try {
			await denoisePcmStreaming({
				source: {
					channelCount: 1,
					frameCount: 8192,
					read: ({ frameCount }: { frameCount: number }) =>
						Promise.resolve(new Float32Array(frameCount - 1)),
				},
				sink: { write: async () => {} },
				params: { enabled: true, strengthDb: 12 },
			});
		} catch (thrown) {
			error = thrown;
		}
		expect(error instanceof Error ? error.message : "").toContain("wrong shape");
	});

	test("cancellation stops before publishing the whole clip", async () => {
		const frames = 200_000;
		const samples = makeSignal({ frames, channels: 1 });
		const controller = new AbortController();
		const { sink } = arraySink({ channels: 1, frames });
		const written: number[] = [];
		let error: unknown;
		try {
			await denoisePcmStreaming({
				source: arraySource({ samples }).source,
				sink: {
					write: async (request: {
						channel: number;
						startFrame: number;
						samples: Float32Array;
					}) => {
						written.push(request.startFrame);
						if (written.length === 5) controller.abort();
						await sink.write(request);
					},
				},
				params: { enabled: true, strengthDb: 12 },
				cancellation: controller.signal,
			});
		} catch (thrown) {
			error = thrown;
		}
		expect(error instanceof Error ? error.name : "").toBe("AbortError");
		expect(written.length).toBeLessThan(50);
	});

	test("progress is monotonic and only reaches 1 at the end", async () => {
		const frames = 60_000;
		const samples = makeSignal({ frames, channels: 2 });
		const fractions: number[] = [];
		await denoisePcmStreaming({
			source: arraySource({ samples }).source,
			sink: arraySink({ channels: 2, frames }).sink,
			params: { enabled: true, strengthDb: 12 },
			onProgress: ({ fraction }) => fractions.push(fraction),
		});
		for (let i = 1; i < fractions.length; i++) {
			expect(fractions[i]).toBeGreaterThanOrEqual(fractions[i - 1]);
		}
		const beforeFinish = fractions.slice(0, -1);
		expect(beforeFinish.every((value) => value < 1)).toBe(true);
		expect(fractions.at(-1)).toBe(1);
	});
});
