import { describe, expect, test } from "bun:test";
import { denoisePcm } from "./noise-reduction";
import {
	PROCESSED_AUDIO_MAX_FRAMES,
	ProcessedAudioCache,
	ProcessedAudioStorageError,
	type ProcessedAudioIdentity,
	type ProcessedAudioStorage,
	createMemoryProcessedAudioStorage,
	createProcessedAudioKey,
} from "./processed-audio-cache";
import type { DenoisePcmSource } from "./streaming-noise-reduction";

function speechLikeNoise({ length, seed }: { length: number; seed: number }): Float32Array {
	const samples = new Float32Array(length);
	let state = seed >>> 0;
	for (let i = 0; i < length; i++) {
		state = (1664525 * state + 1013904223) >>> 0;
		const noise = ((state / 0xffff_ffff) * 2 - 1) * 0.05;
		// A tone that comes and goes, so the profile is not a flat floor.
		const tone = Math.sin((2 * Math.PI * 220 * i) / 44100) * 0.3;
		samples[i] = noise + (i % 4000 < 1200 ? tone : 0);
	}
	return samples;
}

function identity(overrides: Partial<ProcessedAudioIdentity> = {}): ProcessedAudioIdentity {
	return {
		sourceId: "asset-streaming",
		contentRevision: "2048:1700000001",
		trimStartSample: 0,
		trimEndSample: 4096,
		sampleRate: 44100,
		channelCount: 1,
		noiseReduction: { enabled: true, strengthDb: 12 },
		retimeFingerprint: "none",
		reverse: false,
		...overrides,
	};
}

/** A bounded random-access view over channel-major PCM. Records the largest
 *  window it was ever asked for, which is how "bounded" is measured. */
function sourceOf({
	channels,
	yieldEvery,
}: {
	channels: Float32Array[];
	yieldEvery?: number;
}): {
	source: DenoisePcmSource;
	maxRequested: () => number;
	reads: () => number;
	onRead?: () => void;
} {
	const frames = channels[0]?.length ?? 0;
	let maxRequested = 0;
	let reads = 0;
	const state: {
		source: DenoisePcmSource;
		maxRequested: () => number;
		reads: () => number;
		onRead?: () => void;
	} = {
		source: {
			channelCount: channels.length,
			frameCount: frames,
			async read({ channel, startFrame, frameCount }) {
				reads += 1;
				maxRequested = Math.max(maxRequested, frameCount);
				state.onRead?.();
				if (yieldEvery && reads % yieldEvery === 0) {
					await new Promise((resolve) => setTimeout(resolve, 0));
				}
				const channelData = channels[channel];
				const out = new Float32Array(frameCount);
				for (let i = 0; i < frameCount; i++) {
					const index = startFrame + i;
					out[i] = index >= 0 && index < frames ? channelData[index] : 0;
				}
				return out;
			},
		},
		maxRequested: () => maxRequested,
		reads: () => reads,
	};
	return state;
}

describe("ProcessedAudioCache streaming publication", () => {
	test("publishes denoised audio that matches the in-memory renderer bit for bit", async () => {
		const samples = [speechLikeNoise({ length: 4096, seed: 1 })];
		const cache = new ProcessedAudioCache({ storage: createMemoryProcessedAudioStorage() });
		const handle = await cache.ensureStreaming({
			identity: identity(),
			source: sourceOf({ channels: samples }).source,
		});

		expect(handle.persisted).toBe(true);
		expect(handle.resident).toBe(false);
		expect(handle.frameCount).toBe(4096);
		expect(handle.degradedReason).toBeNull();

		const expected = denoisePcm({ samples, params: identity().noiseReduction }).samples;
		const actual = await handle.read();
		expect(actual).toHaveLength(1);
		expect(Array.from(actual[0])).toEqual(Array.from(expected[0]));
	});

	test("stereo channel-major hops land in the interleaved payload on the right channels", async () => {
		const left = new Float32Array(2048).fill(0.25);
		const right = new Float32Array(2048).fill(-0.5);
		const cache = new ProcessedAudioCache({ storage: createMemoryProcessedAudioStorage() });
		const handle = await cache.ensureStreaming({
			// Bypass: a disabled pass copies samples exactly, so any channel swap
			// or interleave mistake shows up as a wrong constant.
			identity: identity({
				channelCount: 2,
				trimEndSample: 2048,
				noiseReduction: { enabled: false, strengthDb: 12 },
			}),
			source: sourceOf({ channels: [left, right] }).source,
		});

		const window = await handle.read({ startFrame: 512, frameCount: 256 });
		expect(window).toHaveLength(2);
		for (const value of window[0]) expect(value).toBeCloseTo(0.25, 6);
		for (const value of window[1]) expect(value).toBeCloseTo(-0.5, 6);

		// Boundaries: crossing a 64 KiB block edge must stay exact.
		const crossing = await handle.read({ startFrame: 2048 - 8, frameCount: 8 });
		expect(crossing[0][7]).toBeCloseTo(0.25, 6);
		expect(crossing[1][7]).toBeCloseTo(-0.5, 6);
	});

	test("never asks the source for more than one bounded block", async () => {
		const samples = [speechLikeNoise({ length: 200_000, seed: 7 })];
		const tracked = sourceOf({ channels: samples });
		const cache = new ProcessedAudioCache({ storage: createMemoryProcessedAudioStorage() });
		await cache.ensureStreaming({
			identity: identity({ trimEndSample: 200_000 }),
			source: tracked.source,
			blockFrames: 1024,
		});

		expect(tracked.maxRequested()).toBe(1024);
		// A two-pass, two-hop-per-frame driver over 200k frames is a few hundred
		// reads; the point is that none of them scales with the clip.
		expect(tracked.reads()).toBeGreaterThan(0);
	});

	test("an already-cancelled request never starts a render", async () => {
		// Deterministic form of the cancellation contract: a waiter that is
		// already aborted must reject before any work, and publish nothing.
		// Aborting one waiter mid-render is covered by the invalidate case below,
		// which drives the same shared token without depending on timing.
		const samples = [speechLikeNoise({ length: 8192, seed: 3 })];
		const storage = createMemoryProcessedAudioStorage();
		const cache = new ProcessedAudioCache({ storage });
		const tracked = sourceOf({ channels: samples });

		await expect(
			cache.ensureStreaming({
				identity: identity({ trimEndSample: 8192 }),
				source: tracked.source,
				cancellation: { aborted: true },
			}),
		).rejects.toThrow();

		expect(tracked.reads()).toBe(0);
		expect(cache.stats().entries).toBe(0);
		expect(await storage.list()).toEqual([]);
	});

	test("invalidate aborts an active streaming render and publishes nothing", async () => {
		const samples = [speechLikeNoise({ length: 8192, seed: 5 })];
		const storage = createMemoryProcessedAudioStorage();
		const cache = new ProcessedAudioCache({ storage });
		const tracked = sourceOf({ channels: samples, yieldEvery: 1 });
		const pending = cache.ensureStreaming({
			identity: identity({ trimEndSample: 8192 }),
			source: tracked.source,
		});

		for (let attempt = 0; attempt < 200 && cache.stats().inFlight === 0; attempt++) {
			await new Promise((resolve) => setTimeout(resolve, 1));
		}
		expect(cache.stats().inFlight).toBe(1);
		await cache.invalidate({ identity: identity({ trimEndSample: 8192 }) });

		await expect(pending).rejects.toThrow();
		expect(await storage.list()).toEqual([]);
		expect(cache.stats().entries).toBe(0);
	});

	test("a clip that cannot fit the disk budget is refused, never parked in RAM", async () => {
		const samples = [speechLikeNoise({ length: 8192, seed: 9 })];
		const storage = createMemoryProcessedAudioStorage();
		const cache = new ProcessedAudioCache({ storage, byteBudget: 2048 });

		await expect(
			cache.ensureStreaming({
				identity: identity({ trimEndSample: 8192 }),
				source: sourceOf({ channels: samples }).source,
			}),
		).rejects.toThrow(ProcessedAudioStorageError);

		expect(cache.stats().entries).toBe(0);
		expect(cache.stats().residentBytes).toBe(0);
		expect(await storage.list()).toEqual([]);
	});

	test("admission is refused when active readers pin the bytes that would need evicting", async () => {
		const storage = createMemoryProcessedAudioStorage();
		let releaseGate: () => void = () => undefined;
		const gate = new Promise<void>((resolve) => {
			releaseGate = resolve;
		});
		let gatedKey: string | null = null;
		const gatedStorage: ProcessedAudioStorage = {
			...storage,
			async read(request) {
				// Only the pinned entry's payload read is held open; header reads for
				// the second request must stay fast or the test would deadlock.
				if (gatedKey !== null && request.key === gatedKey) await gate;
				return await storage.read(request);
			},
		};
		const cache = new ProcessedAudioCache({
			storage: gatedStorage,
			byteBudget: 20_000,
			residentThresholdBytes: 0,
		});
		const first = identity({ sourceId: "asset-pinned", trimEndSample: 4096 });
		const handle = await cache.ensureStreaming({
			identity: first,
			source: sourceOf({ channels: [speechLikeNoise({ length: 4096, seed: 11 })] }).source,
		});

		gatedKey = createProcessedAudioKey({ identity: first });
		const reading = handle.read({ startFrame: 0, frameCount: 64 });
		await new Promise((resolve) => setTimeout(resolve, 0));

		let error: unknown = null;
		try {
			await cache.ensureStreaming({
				identity: identity({ sourceId: "asset-second", trimEndSample: 4096 }),
				source: sourceOf({ channels: [speechLikeNoise({ length: 4096, seed: 13 })] }).source,
			});
		} catch (caught) {
			error = caught;
		}
		expect(error).toBeInstanceOf(ProcessedAudioStorageError);
		const failure = error instanceof ProcessedAudioStorageError ? error : null;
		expect(failure?.code).toBe("exceeds-budget");
		expect(failure?.message).toContain("active readers");

		releaseGate();
		await reading;
	});

	test("recover discards half-written spill files instead of adopting them", async () => {
		const storage = createMemoryProcessedAudioStorage();
		const key = createProcessedAudioKey({ identity: identity() });
		await storage.write({ key: `${key}.spill0`, bytes: new Uint8Array(64) });
		const cache = new ProcessedAudioCache({ storage });

		const result = await cache.recover();
		expect(result.discarded).toBe(1);
		expect(result.adopted).toBe(0);
		expect(await storage.list()).toEqual([]);
	});

	test("an already-indexed entry is verified against its stored identity", async () => {
		const storage = createMemoryProcessedAudioStorage();
		const first = identity({ noiseReduction: { enabled: true, strengthDb: 6 } });
		const second = identity({ noiseReduction: { enabled: true, strengthDb: 18 } });
		const cache = new ProcessedAudioCache({ storage });
		await cache.ensureStreaming({
			identity: first,
			source: sourceOf({ channels: [speechLikeNoise({ length: 4096, seed: 17 })] }).source,
		});

		// Simulate a key collision: a valid file for `first` sitting under
		// `second`'s key. `recover` indexes it by key, which is exactly the state
		// the indexed-hit check has to catch.
		const firstKey = createProcessedAudioKey({ identity: first });
		const secondKey = createProcessedAudioKey({ identity: second });
		const bytes = await storage.read({ key: firstKey });
		if (bytes === null) throw new Error("expected the first entry to be persisted");
		await storage.write({ key: secondKey, bytes });

		const reopened = new ProcessedAudioCache({ storage });
		await reopened.recover();
		expect(reopened.stats().entries).toBe(2);

		expect(await reopened.get({ identity: second })).toBeNull();
		expect(await storage.read({ key: secondKey })).toBeNull();
		// The genuine entry is untouched.
		expect(await reopened.get({ identity: first })).not.toBeNull();
	});

	test("non-finite and out-of-range bounds are refused before any allocation", async () => {
		const cache = new ProcessedAudioCache({ storage: createMemoryProcessedAudioStorage() });
		const source = sourceOf({ channels: [new Float32Array(32)] }).source;

		await expect(
			cache.ensureStreaming({
				identity: identity({ trimEndSample: 32 }),
				source: { ...source, frameCount: Number.NaN },
			}),
		).rejects.toThrow(RangeError);

		await expect(
			cache.ensureStreaming({
				identity: identity({ trimEndSample: 32 }),
				source: { ...source, frameCount: PROCESSED_AUDIO_MAX_FRAMES + 1 },
			}),
		).rejects.toThrow(RangeError);

		await expect(
			cache.ensureStreaming({
				identity: identity({ trimEndSample: 32 }),
				source,
				blockFrames: Number.POSITIVE_INFINITY,
			}),
		).rejects.toThrow(RangeError);
	});

	test("a persisted entry releases its resident copy without losing the disk copy", async () => {
		const storage = createMemoryProcessedAudioStorage();
		const cache = new ProcessedAudioCache({
			storage,
			residentThresholdBytes: 32 * 1024 * 1024,
		});
		const samples = [speechLikeNoise({ length: 1024, seed: 19 })];
		const handle = await cache.ensureStreaming({
			identity: identity({ trimEndSample: 1024 }),
			source: sourceOf({ channels: samples }).source,
		});
		expect(cache.stats().residentBytes).toBe(0);
		handle.release();
		const window = await handle.read({ startFrame: 0, frameCount: 16 });
		expect(window[0]).toHaveLength(16);
	});
});
