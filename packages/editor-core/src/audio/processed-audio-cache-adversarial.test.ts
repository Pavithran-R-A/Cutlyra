import { describe, expect, test } from "bun:test";
import {
	PROCESSED_AUDIO_BLOCK_BYTES,
	ProcessedAudioCache,
	ProcessedAudioCorruptError,
	type ProcessedAudioIdentity,
	ProcessedAudioRenderError,
	type ProcessedAudioStorage,
	ProcessedAudioStorageError,
	createMemoryProcessedAudioStorage,
	createProcessedAudioKey,
} from "./processed-audio-cache";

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

/** Passthrough renderer that records how many renders ran. */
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
	return { render, calls: () => calls, aborted: () => aborted };
}

/** Memory storage with a hook on reads. */
function storageWithReadHook({
	onRead,
}: {
	onRead?: (request: {
		key: string;
		offset?: number;
		length?: number;
	}) => Promise<void>;
} = {}): { storage: ProcessedAudioStorage; memory: ProcessedAudioStorage } {
	const memory = createMemoryProcessedAudioStorage();
	const storage: ProcessedAudioStorage = {
		read: async (request) => {
			await onRead?.(request);
			return await memory.read(request);
		},
		write: memory.write,
		openWrite: memory.openWrite,
		remove: memory.remove,
		list: memory.list,
		size: memory.size,
		availableBytes: memory.availableBytes,
	};
	return { storage, memory };
}

describe("processed audio cache — adversarial", () => {
	test("reads only the blocks a window needs, not the whole file", async () => {
		const reads: number[] = [];
		const { storage } = storageWithReadHook({
			onRead: async (request) => {
				reads.push(request.length ?? 0);
			},
		});
		const cache = new ProcessedAudioCache({
			storage,
			renderer: countingRenderer().render,
			residentThresholdBytes: 0,
		});
		// 2,000,000 mono frames = 8 MB of payload, i.e. >120 blocks.
		const frames = 2_000_000;
		const samples = source({ frames });
		const handle = await cache.ensure({
			identity: identity({ trimEndSample: frames }),
			samples,
		});
		reads.length = 0;

		const window = await handle.read({ startFrame: 1_000_000, frameCount: 128 });
		expect(window[0]).toHaveLength(128);
		expect(Array.from(window[0])).toEqual(
			Array.from(samples[0].slice(1_000_000, 1_000_128)),
		);
		// Header reads plus at most one payload block.
		const payloadBytes = reads.reduce((total, length) => total + length, 0);
		expect(payloadBytes).toBeLessThanOrEqual(PROCESSED_AUDIO_BLOCK_BYTES + 4096);
		expect(reads.length).toBeLessThanOrEqual(3);
	});

	test("detects corruption in a block a window touches", async () => {
		const { storage } = storageWithReadHook();
		const cache = new ProcessedAudioCache({
			storage,
			renderer: countingRenderer().render,
			residentThresholdBytes: 0,
		});
		const frames = 400_000;
		const handle = await cache.ensure({
			identity: identity({ trimEndSample: frames }),
			samples: source({ frames }),
		});
		const bytes = await storage.read({ key: handle.key });
		if (!bytes) throw new Error("expected a published entry");
		// Corrupt a payload byte deep in the file, far from the header.
		bytes[bytes.length - 1000] = bytes[bytes.length - 1000] ^ 0xff;
		await storage.write({ key: handle.key, bytes });

		let error: unknown;
		try {
			await handle.read({ startFrame: frames - 200, frameCount: 100 });
		} catch (thrown) {
			error = thrown;
		}
		expect(error).toBeInstanceOf(ProcessedAudioCorruptError);
		expect(await storage.list()).toEqual([]);
	});

	test("never serves audio stored under a colliding key", async () => {
		const { storage, memory } = storageWithReadHook();
		const cache = new ProcessedAudioCache({
			storage,
			renderer: countingRenderer().render,
			residentThresholdBytes: 0,
		});
		const wanted = identity();
		const other = identity({
			noiseReduction: { enabled: true, strengthDb: 20 },
		});
		const otherHandle = await cache.ensure({ identity: other, samples: source() });
		const bytes = await memory.read({ key: otherHandle.key });
		if (!bytes) throw new Error("expected a published entry");

		// Same key, different identity — exactly what a hash collision looks like.
		const fresh = createMemoryProcessedAudioStorage();
		const key = createProcessedAudioKey({ identity: wanted });
		await fresh.write({ key, bytes });
		const collisionCache = new ProcessedAudioCache({ storage: fresh });
		expect(await collisionCache.get({ identity: wanted })).toBeNull();
		expect(await fresh.list()).toEqual([]);
	});

	test("handles an entry larger than the disk budget without evicting or growing unboundedly", async () => {
		const { storage } = storageWithReadHook();
		// Roomy RAM budget: the entry is never published, but it can be held
		// inside the resident budget and labelled for the UI.
		const cache = new ProcessedAudioCache({
			storage,
			byteBudget: 1024,
			memoryBudget: 64 * 1024 * 1024,
			residentThresholdBytes: 0,
		});
		const handle = await cache.ensure({ identity: identity(), samples: source() });
		expect(handle.persisted).toBe(false);
		expect(handle.degradedReason).toBe("exceeds-budget");
		expect(cache.stats().entries).toBe(0);
		expect(cache.stats().residentBytes).toBe(0);
		expect(await storage.list()).toEqual([]);
		expect((await handle.read())[0]).toHaveLength(8192);

		// A tight RAM budget makes the same request an actionable refusal.
		const tight = new ProcessedAudioCache({
			storage,
			byteBudget: 1024,
			memoryBudget: 4096,
			residentThresholdBytes: 0,
		});
		let error: unknown;
		try {
			await tight.ensure({ identity: identity(), samples: source() });
		} catch (thrown) {
			error = thrown;
		}
		expect(error).toBeInstanceOf(ProcessedAudioStorageError);
		expect(error instanceof ProcessedAudioStorageError ? error.code : "").toBe(
			"exceeds-budget",
		);
	});

	test("refuses an in-memory fallback larger than the memory budget", async () => {
		const memory = createMemoryProcessedAudioStorage({ availableBytes: 1024 });
		const cache = new ProcessedAudioCache({
			storage: memory,
			memoryBudget: 4096,
			residentThresholdBytes: 0,
		});
		let error: unknown;
		try {
			await cache.ensure({ identity: identity(), samples: source() });
		} catch (thrown) {
			error = thrown;
		}
		expect(error).toBeInstanceOf(ProcessedAudioStorageError);
		expect(error instanceof ProcessedAudioStorageError ? error.code : "").toBe(
			"insufficient-storage",
		);
		expect(await memory.list()).toEqual([]);
		expect(cache.stats().residentBytes).toBe(0);
	});

	test("keeps a downgraded fallback inside the memory budget", async () => {
		const memory = createMemoryProcessedAudioStorage({ availableBytes: 1024 });
		const cache = new ProcessedAudioCache({
			storage: memory,
			memoryBudget: 64 * 1024 * 1024,
			residentThresholdBytes: 0,
		});
		const handle = await cache.ensure({ identity: identity(), samples: source() });
		expect(handle.persisted).toBe(false);
		expect(handle.degradedReason).toBe("low-storage");
		// Nothing was published, so nothing is indexed or counted as cache bytes.
		expect(cache.stats().entries).toBe(0);
		expect(cache.stats().residentBytes).toBe(0);
		expect((await handle.read())[0]).toHaveLength(8192);
	});

	test("enforces the resident budget independently of the disk budget", async () => {
		const { storage } = storageWithReadHook();
		// Room for one 4096-frame entry in RAM, but not for four.
		const cache = new ProcessedAudioCache({
			storage,
			byteBudget: 64 * 1024 * 1024,
			memoryBudget: 40_000,
			residentThresholdBytes: 64 * 1024 * 1024,
		});
		const first = identity({ trimEndSample: 4096 });
		const handle = await cache.ensure({
			identity: first,
			samples: source({ frames: 4096 }),
		});
		expect(handle.resident).toBe(true);
		for (let index = 0; index < 3; index++) {
			await cache.ensure({
				identity: identity({
					trimEndSample: 4096,
					retimeFingerprint: `speed:${index}`,
				}),
				samples: source({ frames: 4096 }),
			});
		}
		// Resident PCM is released, but every file stays on disk.
		expect(cache.stats().residentBytes).toBeLessThanOrEqual(40_000);
		expect((await storage.list()).length).toBe(4);
		const reread = await cache.get({ identity: first });
		expect(reread).not.toBeNull();
		expect((await reread!.read({ startFrame: 0, frameCount: 4 }))[0]).toHaveLength(4);
	});

	test("does not evict an entry that has an active reader", async () => {
		let releaseRead: () => void = () => undefined;
		const readGate = new Promise<void>((resolve) => {
			releaseRead = resolve;
		});
		let gateKey: string | null = null;
		const { storage } = storageWithReadHook({
			onRead: async (request) => {
				if (gateKey !== null && request.key === gateKey) await readGate;
			},
		});
		const cache = new ProcessedAudioCache({
			storage,
			renderer: countingRenderer().render,
			byteBudget: 120 * 1024,
			memoryBudget: 0,
			residentThresholdBytes: 0,
		});
		const frames = 4096;
		const first = identity({ trimEndSample: frames });
		const handle = await cache.ensure({ identity: first, samples: source({ frames }) });
		gateKey = handle.key;

		const pending = handle.read({ startFrame: 0, frameCount: 8 });
		await new Promise((resolve) => setTimeout(resolve, 20));
		// Force eviction pressure while that read is still in flight.
		await cache.ensure({
			identity: identity({ trimEndSample: frames, retimeFingerprint: "speed:9" }),
			samples: source({ frames }),
		});

		expect(await cache.get({ identity: first })).not.toBeNull();
		releaseRead();
		expect((await pending)[0]).toHaveLength(8);
	});

	test("keeps a shared render registered until it settles", async () => {
		const renderer = countingRenderer({ finishAfterMs: 120, abortAware: true });
		const cache = new ProcessedAudioCache({ renderer: renderer.render });
		const samples = source();
		const controller = new AbortController();
		const first = cache.ensure({
			identity: identity(),
			samples,
			cancellation: controller.signal,
		});
		const second = cache.ensure({ identity: identity(), samples });
		await new Promise((resolve) => setTimeout(resolve, 25));
		controller.abort();

		let error: unknown;
		try {
			await first;
		} catch (thrown) {
			error = thrown;
		}
		expect(error instanceof Error ? error.name : "").toBe("AbortError");
		const handle = await second;
		expect(handle.persisted).toBe(true);
		expect(renderer.calls()).toBe(1);
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(cache.stats().inFlight).toBe(0);
		await cache.ensure({ identity: identity(), samples });
		expect(renderer.calls()).toBe(1);
	});

	test("an invalidation during writing unpublishes the render", async () => {
		const memory = createMemoryProcessedAudioStorage();
		let releaseWrite: () => void = () => undefined;
		const writeGate = new Promise<void>((resolve) => {
			releaseWrite = resolve;
		});
		const storage: ProcessedAudioStorage = {
			read: memory.read,
			write: memory.write,
			openWrite: async ({ key }) => {
				const inner = await memory.openWrite({ key });
				return {
					write: async ({ bytes }) => {
						await writeGate;
						await inner.write({ bytes });
					},
					close: inner.close,
					abort: inner.abort,
				};
			},
			remove: memory.remove,
			list: memory.list,
			size: memory.size,
			availableBytes: memory.availableBytes,
		};
		const cache = new ProcessedAudioCache({
			storage,
			renderer: countingRenderer().render,
		});
		const pending = cache.ensure({ identity: identity(), samples: source() });
		pending.catch(() => undefined);
		await new Promise((resolve) => setTimeout(resolve, 20));
		await cache.invalidate({ identity: identity() });
		releaseWrite();

		let error: unknown;
		try {
			await pending;
		} catch (thrown) {
			error = thrown;
		}
		expect(error instanceof Error ? error.name : "").toBe("AbortError");
		expect(await memory.list()).toEqual([]);
	});

	test("rejects a malformed render instead of zero-filling it", async () => {
		const malformed: Array<() => Float32Array[]> = [
			() => [new Float32Array(16), new Float32Array(16)],
			() => [new Float32Array(15)],
			() => [new Float32Array([0, Number.NaN, 0])],
		];
		for (const render of malformed) {
			const memory = createMemoryProcessedAudioStorage();
			const cache = new ProcessedAudioCache({
				storage: memory,
				renderer: async () => render(),
			});
			let error: unknown;
			try {
				await cache.ensure({
					identity: identity({ trimEndSample: 16 }),
					samples: [new Float32Array(16)],
				});
			} catch (thrown) {
				error = thrown;
			}
			expect(error).toBeInstanceOf(ProcessedAudioRenderError);
			expect(await memory.list()).toEqual([]);
		}
	});

	test("recovery discards a file that disappears mid-scan", async () => {
		const memory = createMemoryProcessedAudioStorage();
		const writer = new ProcessedAudioCache({ storage: memory });
		await writer.ensure({ identity: identity(), samples: source() });
		const [goodKey] = await memory.list();
		const vanished = "0000000000000000-0000000000000000";
		const storage: ProcessedAudioStorage = {
			read: memory.read,
			write: memory.write,
			openWrite: memory.openWrite,
			remove: memory.remove,
			list: async () => [...(await memory.list()), vanished],
			size: async ({ key }) =>
				key === vanished ? null : await memory.size({ key }),
			availableBytes: memory.availableBytes,
		};
		const cache = new ProcessedAudioCache({ storage });
		const recovered = await cache.recover();
		expect(recovered.adopted).toBe(1);
		expect(recovered.discarded).toBe(1);
		expect(await memory.list()).toEqual([goodKey]);
	});

	test("concurrent eviction keeps the index and budgets consistent", async () => {
		const { storage } = storageWithReadHook();
		const frames = 4096;
		// Room for exactly one 4096-frame entry plus its header.
		const budget = 25 + 200 + 4 + frames * 4 + 4 + 64;
		const cache = new ProcessedAudioCache({
			storage,
			byteBudget: budget,
			memoryBudget: 0,
			residentThresholdBytes: 0,
			renderer: countingRenderer({ finishAfterMs: 5 }).render,
		});
		await Promise.all(
			[0, 1, 2, 3].map((index) =>
				cache.ensure({
					identity: identity({
						trimEndSample: frames,
						retimeFingerprint: `speed:${index}`,
					}),
					samples: source({ frames }),
				}),
			),
		);
		const stats = cache.stats();
		expect(stats.entries).toBeLessThanOrEqual(1);
		expect(stats.bytes).toBeLessThanOrEqual(budget);
		expect((await storage.list()).length).toBeLessThanOrEqual(1);
	});
});
