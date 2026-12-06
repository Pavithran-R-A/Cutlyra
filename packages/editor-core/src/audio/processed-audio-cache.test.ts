import { describe, expect, test } from "bun:test";
import {
	ProcessedAudioCache,
	ProcessedAudioCorruptError,
	type ProcessedAudioIdentity,
	type ProcessedAudioStorage,
	createMemoryProcessedAudioStorage,
	createProcessedAudioKey,
	describeProcessedAudioIdentity,
} from "./processed-audio-cache";
import { NOISE_REDUCTION_ALGORITHM_VERSION } from "./noise-reduction";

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

function identity(
	overrides: Partial<ProcessedAudioIdentity> = {},
): ProcessedAudioIdentity {
	return {
		sourceId: "asset-1",
		contentRevision: "1024:1700000000",
		trimStartSample: 0,
		trimEndSample: 8192,
		sampleRate: 44100,
		channelCount: 1,
		noiseReduction: { enabled: true, strengthDb: 12 },
		retimeFingerprint: "none",
		reverse: false,
		...overrides,
	};
}

function source({
	frames = 8192,
	channels = 1,
}: { frames?: number; channels?: number } = {}): Float32Array[] {
	return Array.from({ length: channels }, (_, index) =>
		whiteNoise({ length: frames, seed: 0x1000 + index }),
	);
}

/**
 * Counting renderer so coalescing and cancellation are observable. It polls
 * its cancellation exactly like a real renderer and always checks before it
 * finishes, so the outcome does not depend on timer jitter.
 */
function countingRenderer({
	finishAfterMs = 0,
	abortAware = false,
}: { finishAfterMs?: number; abortAware?: boolean } = {}) {
	let calls = 0;
	let aborted = 0;
	const render = async ({
		samples,
		cancellation,
	}: {
		samples: Float32Array[];
		cancellation: { readonly aborted: boolean };
	}) => {
		calls += 1;
		const deadline = Date.now() + finishAfterMs;
		for (;;) {
			if (abortAware && cancellation.aborted) {
				aborted += 1;
				const error = new Error("cancelled");
				error.name = "AbortError";
				throw error;
			}
			if (Date.now() >= deadline) break;
			await new Promise((resolve) => setTimeout(resolve, 5));
		}
		return samples.map((channel) => new Float32Array(channel));
	};
	return {
		render,
		calls: () => calls,
		aborted: () => aborted,
	};
}

describe("processed audio identity", () => {
	test("is stable for the same inputs and sensitive to every field", () => {
		const base = createProcessedAudioKey({ identity: identity() });
		expect(createProcessedAudioKey({ identity: identity() })).toBe(base);

		const variations: Array<Partial<ProcessedAudioIdentity>> = [
			{ sourceId: "asset-2" },
			{ contentRevision: "2048:1700000001" },
			{ trimStartSample: 1 },
			{ trimEndSample: 8000 },
			{ sampleRate: 48000 },
			{ channelCount: 2 },
			{ noiseReduction: { enabled: true, strengthDb: 15 } },
			{ noiseReduction: { enabled: false, strengthDb: 12 } },
			{ retimeFingerprint: "speed:1.5" },
			{ reverse: true },
		];
		const seen = new Set([base]);
		for (const variation of variations) {
			const key = createProcessedAudioKey({ identity: identity(variation) });
			expect(key).not.toBe(base);
			expect(seen.has(key)).toBe(false);
			seen.add(key);
		}
	});

	test("carries the algorithm version so a renderer change misses", () => {
		const description = describeProcessedAudioIdentity({ identity: identity() });
		expect(description).toContain(`alg:${NOISE_REDUCTION_ALGORITHM_VERSION}`);
		expect(description).toContain("strength:12.0000");
	});

	test("keys are filename-safe", () => {
		const key = createProcessedAudioKey({ identity: identity() });
		// Two 64-bit halves: source namespace, then the identity digest.
		expect(key).toMatch(/^[0-9a-f]{16}-[0-9a-f]{16}$/);
	});
});

describe("processed audio cache", () => {
	test("renders once and serves later reads from the cache", async () => {
		const storage = createMemoryProcessedAudioStorage();
		const renderer = countingRenderer();
		const cache = new ProcessedAudioCache({ storage, renderer: renderer.render });
		const samples = source();

		const first = await cache.ensure({ identity: identity(), samples });
		expect(first.persisted).toBe(true);
		expect(first.resident).toBe(true);
		expect(renderer.calls()).toBe(1);

		const cached = await cache.get({ identity: identity() });
		expect(cached).not.toBeNull();
		const channels = await cached!.read();
		expect(Array.from(channels[0])).toEqual(Array.from(samples[0]));
		expect(renderer.calls()).toBe(1);
	});

	test("different identities render separately", async () => {
		const renderer = countingRenderer();
		const cache = new ProcessedAudioCache({ renderer: renderer.render });
		await cache.ensure({ identity: identity(), samples: source() });
		await cache.ensure({
			identity: identity({ noiseReduction: { enabled: true, strengthDb: 18 } }),
			samples: source(),
		});
		expect(renderer.calls()).toBe(2);
		expect(cache.stats().entries).toBe(2);
	});

	test("coalesces concurrent requests for one identity", async () => {
		const renderer = countingRenderer({ finishAfterMs: 20 });
		const cache = new ProcessedAudioCache({ renderer: renderer.render });
		const samples = source();
		const results = await Promise.all([
			cache.ensure({ identity: identity(), samples }),
			cache.ensure({ identity: identity(), samples }),
			cache.ensure({ identity: identity(), samples }),
		]);
		expect(renderer.calls()).toBe(1);
		expect(new Set(results.map((handle) => handle.key)).size).toBe(1);
	});

	test("publishes nothing when every waiter cancels", async () => {
		const renderer = countingRenderer({ finishAfterMs: 400, abortAware: true });
		const storage = createMemoryProcessedAudioStorage();
		const cache = new ProcessedAudioCache({ storage, renderer: renderer.render });
		const controller = new AbortController();
		const first = cache.ensure({
			identity: identity(),
			samples: source(),
			cancellation: controller.signal,
		});
		const second = cache.ensure({
			identity: identity(),
			samples: source(),
			cancellation: controller.signal,
		});
		await new Promise((resolve) => setTimeout(resolve, 25));
		controller.abort();

		for (const pending of [first, second]) {
			let error: unknown;
			try {
				await pending;
			} catch (thrown) {
				error = thrown;
			}
			expect(error instanceof Error ? error.name : "").toBe("AbortError");
		}
		expect(await storage.list()).toEqual([]);
		expect(cache.stats().entries).toBe(0);
		expect(renderer.calls()).toBe(1);
		// The renderer polls its cancellation, like the real one; give it a tick
		// to observe the abort before asserting it stopped early.
		await new Promise((resolve) => setTimeout(resolve, 60));
		expect(renderer.aborted()).toBe(1);
	});

	test("one waiter cancelling does not cancel the others", async () => {
		const renderer = countingRenderer({ finishAfterMs: 150, abortAware: true });
		const cache = new ProcessedAudioCache({ renderer: renderer.render });
		const samples = source();
		const controller = new AbortController();

		const cancelled = cache.ensure({
			identity: identity(),
			samples,
			cancellation: controller.signal,
		});
		const kept = cache.ensure({ identity: identity(), samples });
		await new Promise((resolve) => setTimeout(resolve, 25));
		controller.abort();

		let error: unknown;
		try {
			await cancelled;
		} catch (thrown) {
			error = thrown;
		}
		expect(error instanceof Error ? error.name : "").toBe("AbortError");
		const handle = await kept;
		expect(handle.persisted).toBe(true);
		expect(renderer.calls()).toBe(1);
	});

	test("reads a window without loading the whole clip", async () => {
		const storage = createMemoryProcessedAudioStorage();
		// A resident threshold of zero forces the disk path.
		const passthrough = countingRenderer();
		const cache = new ProcessedAudioCache({
			storage,
			residentThresholdBytes: 0,
			renderer: passthrough.render,
		});
		const samples = source({ frames: 4096, channels: 2 });
		const handle = await cache.ensure({ identity: identity({ channelCount: 2 }), samples });
		expect(handle.resident).toBe(false);

		const window = await handle.read({ startFrame: 100, frameCount: 50 });
		expect(window).toHaveLength(2);
		expect(window[0]).toHaveLength(50);
		expect(Array.from(window[0])).toEqual(
			Array.from(samples[0].slice(100, 150)),
		);
		expect(Array.from(window[1])).toEqual(
			Array.from(samples[1].slice(100, 150)),
		);

		// Windows clamp instead of throwing at the edges.
		const tail = await handle.read({ startFrame: 4090, frameCount: 100 });
		expect(tail[0]).toHaveLength(6);
		const empty = await handle.read({ startFrame: 9999 });
		expect(empty[0]).toHaveLength(0);
	});

	test("evicts least-recently-used entries to stay inside the byte budget", async () => {
		const storage = createMemoryProcessedAudioStorage();
		const frames = 4096;
		const bytesPerEntry = 25 + frames * 4 + 4;
		const cache = new ProcessedAudioCache({
			storage,
			byteBudget: bytesPerEntry * 2,
			memoryBudget: 0,
			residentThresholdBytes: 0,
		});
		const first = identity({ trimEndSample: frames });

		await cache.ensure({ identity: first, samples: source({ frames }) });
		await cache.ensure({
			identity: identity({ trimEndSample: frames, noiseReduction: { enabled: true, strengthDb: 9 } }),
			samples: source({ frames }),
		});
		await cache.ensure({
			identity: identity({ retimeFingerprint: "speed:2" }),
			samples: source({ frames }),
		});

		expect(cache.stats().entries).toBeLessThanOrEqual(2);
		expect(await cache.get({ identity: first })).toBeNull();
		expect((await storage.list()).length).toBeLessThanOrEqual(2);
	});

	test("does not persist when storage is nearly full", async () => {
		const storage = createMemoryProcessedAudioStorage({ availableBytes: 1024 });
		const cache = new ProcessedAudioCache({ storage });
		const handle = await cache.ensure({ identity: identity(), samples: source() });
		expect(handle.persisted).toBe(false);
		expect(handle.degradedReason).toBe("low-storage");
		expect(await storage.list()).toEqual([]);
		// The caller still gets usable audio immediately.
		const channels = await handle.read();
		expect(channels[0].length).toBe(8192);
	});

	test("detects a corrupt file, drops it and re-renders", async () => {
		const storage = createMemoryProcessedAudioStorage();
		const cache = new ProcessedAudioCache({ storage });
		await cache.ensure({ identity: identity(), samples: source() });
		const [key] = await storage.list();

		// Flip a payload byte: the header still looks right, so this is exactly
		// the corruption a partial write or a bad disk would produce.
		const bytes = await storage.read({ key });
		expect(bytes).not.toBeNull();
		if (!bytes) throw new Error("expected the rendered entry to exist");
		bytes[bytes.length - 8] = bytes[bytes.length - 8] ^ 0xff;
		await storage.write({ key, bytes });

		const recovered = new ProcessedAudioCache({ storage });
		const handle = await recovered.get({ identity: identity() });
		expect(handle).not.toBeNull();
		let error: unknown;
		try {
			await handle!.read();
		} catch (thrown) {
			error = thrown;
		}
		expect(error).toBeInstanceOf(ProcessedAudioCorruptError);
		expect(await storage.list()).toEqual([]);
		expect(await recovered.get({ identity: identity() })).toBeNull();
	});

	test("recover adopts good files and deletes truncated ones", async () => {
		const storage = createMemoryProcessedAudioStorage();
		const writer = new ProcessedAudioCache({ storage });
		await writer.ensure({ identity: identity(), samples: source() });
		const [goodKey] = await storage.list();
		await storage.write({ key: "deadbeef-00000000", bytes: new Uint8Array(64) });

		const cache = new ProcessedAudioCache({ storage });
		const recovered = await cache.recover();
		expect(recovered.adopted).toBe(1);
		expect(recovered.discarded).toBe(1);
		expect(await storage.list()).toEqual([goodKey]);

		// Adopted entries serve audio without a render.
		const handle = await cache.get({ identity: identity() });
		expect(handle).not.toBeNull();
		const channels = await handle!.read({ startFrame: 0, frameCount: 8 });
		expect(channels[0]).toHaveLength(8);
	});

	test("invalidateSource removes every rendering of one revision only", async () => {
		const storage = createMemoryProcessedAudioStorage();
		const cache = new ProcessedAudioCache({ storage });
		await cache.ensure({ identity: identity(), samples: source() });
		await cache.ensure({
			identity: identity({ noiseReduction: { enabled: true, strengthDb: 20 } }),
			samples: source(),
		});
		await cache.ensure({
			identity: identity({ contentRevision: "new-revision" }),
			samples: source(),
		});
		expect(cache.stats().entries).toBe(3);

		const removed = await cache.invalidateSource({ identity: identity() });
		expect(removed).toBe(2);
		expect(await cache.get({ identity: identity() })).toBeNull();
		expect(
			await cache.get({ identity: identity({ contentRevision: "new-revision" }) }),
		).not.toBeNull();
		expect((await storage.list()).length).toBe(1);
	});

	test("never writes outside its own namespace or over source media", async () => {
		const writes: string[] = [];
		const memory = createMemoryProcessedAudioStorage();
		const storage: ProcessedAudioStorage = {
			read: memory.read,
			write: memory.write,
			openWrite: async ({ key }) => {
				writes.push(key);
				return await memory.openWrite({ key });
			},
			remove: memory.remove,
			list: memory.list,
			size: memory.size,
			availableBytes: memory.availableBytes,
		};
		const cache = new ProcessedAudioCache({ storage });
		await cache.ensure({ identity: identity(), samples: source() });
		expect(writes).toHaveLength(1);
		expect(writes[0]).toMatch(/^[0-9a-f]{16}-[0-9a-f]{16}$/);
	});
});
