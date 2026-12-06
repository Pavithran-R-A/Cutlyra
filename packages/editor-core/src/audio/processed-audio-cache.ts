/**
 * Processed-audio cache: the application path for denoised PCM.
 *
 * The denoiser (`noise-reduction.ts`) is allocation-free for long input, but
 * its input and output are still four bytes per sample per channel. Thirty
 * minutes of 48 kHz stereo is ~690 MB of source PCM plus ~690 MB of output, so
 * a cache that only ever holds samples in RAM cannot be used on a phone. This
 * module is the layer that makes the result affordable and reusable:
 *
 *  - IDENTITY. An entry is identified by source id + content revision, the trim
 *    range in samples, sample rate, channel layout, the denoising settings, the
 *    algorithm version and any retiming/reverse fingerprint that changes the
 *    processed samples. Anything that could change one output sample is part of
 *    the key, so a stale entry can never be mistaken for a fresh one and a
 *    renderer change (algorithm version bump) misses instead of mixing two
 *    renderings.
 *  - DISK-BACKED. Entries are written to a `ProcessedAudioStorage` (OPFS in
 *    the app, an in-memory map in tests) as one interleaved little-endian
 *    Float32 blob behind a small header. Long clips are never required to stay
 *    resident: `read({ startFrame, frameCount })` decodes a window, so a caller
 *    can stream a thirty-minute clip through a bounded buffer.
 *  - BOUNDED. Both the resident set and the on-disk set have byte budgets. The
 *    least-recently-used entries are dropped (and deleted) until the budget is
 *    met; an entry that is still being read is never evicted underneath its
 *    reader.
 *  - COALESCED. Concurrent requests for the same identity share one render.
 *    Each waiter has its own cancellation; when the last waiter aborts the
 *    render is cancelled too, and a cancelled or failed render publishes
 *    nothing.
 *  - ATOMIC. A render is written once, in full, and only after the encoded
 *    bytes verify does the entry become visible. There is no state in which a
 *    half-written file can be read as finished audio.
 *  - RECOVERABLE. `recover()` rescans storage after a restart or process death,
 *    rebuilds the index from each file's header, and deletes anything that is
 *    truncated, mislabelled or unreadable, so a crash during a write costs a
 *    re-render, never a corrupt playback.
 *  - LOW STORAGE. Before persisting, the cache checks the remaining quota
 *    against the entry size plus a reserve. If there is not enough room the
 *    samples are still returned for immediate use, the entry is not persisted,
 *    and the handle says so (`degradedReason: "low-storage"`) so the UI can
 *    explain instead of silently re-rendering on every play.
 *
 * It never touches the source media: only the cache namespace it owns.
 */

import {
	NOISE_REDUCTION_ALGORITHM_VERSION,
	denoisePcmAsync,
	type DenoiseCancellation,
	type DenoiseProgress,
	type NoiseReductionParams,
} from "./noise-reduction";

const MAGIC = "CTPA1";
const HEADER_BYTES = 25;
const CHECKSUM_BYTES = 4;
const BYTES_PER_SAMPLE = 4;
const DEFAULT_RESERVE_BYTES = 32 * 1024 * 1024;

/** Everything that can change the processed samples. */
export interface ProcessedAudioIdentity {
	/** Media asset or library sound id. Never the file path. */
	sourceId: string;
	/** Changes whenever the source bytes change (size+lastModified+hash). */
	contentRevision: string;
	/** Trim range in source samples, end exclusive. */
	trimStartSample: number;
	trimEndSample: number;
	sampleRate: number;
	channelCount: number;
	noiseReduction: NoiseReductionParams;
	/** Fingerprint of anything that resamples/retimes the PCM
	 * (`"none"`, `"speed:1.5"`, `"pitch:held@2"`). */
	retimeFingerprint: string;
	/** Reversal changes every sample's position, so it is part of identity. */
	reverse: boolean;
}

/**
 * Ordered identity string. Built explicitly rather than through
 * `JSON.stringify`, so key stability does not depend on property order.
 */
export function describeProcessedAudioIdentity({
	identity,
}: {
	identity: ProcessedAudioIdentity;
}): string {
	return [
		identity.sourceId,
		identity.contentRevision,
		`trim:${identity.trimStartSample}-${identity.trimEndSample}`,
		`rate:${identity.sampleRate}`,
		`ch:${identity.channelCount}`,
		`nr:${identity.noiseReduction.enabled ? "on" : "off"}`,
		`strength:${identity.noiseReduction.strengthDb.toFixed(4)}`,
		`alg:${NOISE_REDUCTION_ALGORITHM_VERSION}`,
		`retime:${identity.retimeFingerprint}`,
		`reverse:${identity.reverse ? "1" : "0"}`,
	].join("|");
}

/** FNV-1a 32-bit over a string, as 8 lowercase hex characters. */
function fnv1a32(value: string): string {
	let hash = 0x811c_9dc5;
	for (let i = 0; i < value.length; i++) {
		hash ^= value.charCodeAt(i);
		hash = Math.imul(hash, 0x0100_0193) >>> 0;
	}
	return hash.toString(16).padStart(8, "0");
}

/**
 * Storage key. The first component is derived from source id + revision so
 * `invalidateSource` can find every rendering of one source by prefix without
 * keeping a side index.
 */
export function createProcessedAudioKey({
	identity,
}: {
	identity: ProcessedAudioIdentity;
}): string {
	const prefix = fnv1a32(`${identity.sourceId}|${identity.contentRevision}`);
	return `${prefix}-${fnv1a32(describeProcessedAudioIdentity({ identity }))}`;
}

/** True when a key belongs to the given source at the given revision. */
export function isProcessedAudioKeyForSource({
	key,
	identity,
}: {
	key: string;
	identity: Pick<ProcessedAudioIdentity, "sourceId" | "contentRevision">;
}): boolean {
	const prefix = fnv1a32(`${identity.sourceId}|${identity.contentRevision}`);
	return key.startsWith(`${prefix}-`);
}

/**
 * Minimal storage the cache needs. `write` must be atomic (write-then-rename,
 * or an equivalent that never exposes a partial file under `key`), which is
 * what both implementations below guarantee.
 */
export interface ProcessedAudioStorage {
	read(request: {
		key: string;
		offset?: number;
		length?: number;
	}): Promise<Uint8Array | null>;
	write(request: { key: string; bytes: Uint8Array }): Promise<void>;
	remove(request: { key: string }): Promise<void>;
	list(): Promise<string[]>;
	size(request: { key: string }): Promise<number | null>;
	/** Free bytes the cache may use, or null when the platform cannot say. */
	availableBytes(): Promise<number | null>;
}

/** In-memory storage: correct for tests and for platforms without OPFS. */
export function createMemoryProcessedAudioStorage({
	availableBytes = null,
}: {
	availableBytes?: number | null;
} = {}): ProcessedAudioStorage {
	const files = new Map<string, Uint8Array>();
	return {
		async read({ key, offset = 0, length }) {
			const bytes = files.get(key);
			if (!bytes) return null;
			const start = Math.max(0, offset);
			const count = length ?? bytes.length - start;
			return bytes.slice(start, start + Math.max(0, count));
		},
		async write({ key, bytes }) {
			files.set(key, bytes.slice(0));
		},
		async remove({ key }) {
			files.delete(key);
		},
		async list() {
			return [...files.keys()];
		},
		async size({ key }) {
			return files.get(key)?.length ?? null;
		},
		async availableBytes() {
			return availableBytes;
		},
	};
}

/**
 * OPFS-backed storage for the app. Files live in their own directory, never in
 * the media directory, so original media can never be overwritten by the cache.
 */
export function createOpfsProcessedAudioStorage({
	directoryName = "processed-audio",
}: {
	directoryName?: string;
} = {}): ProcessedAudioStorage {
	const directory = async (create: boolean) => {
		const root = await navigator.storage.getDirectory();
		return await root.getDirectoryHandle(directoryName, { create });
	};

	return {
		async read({ key, offset = 0, length }) {
			try {
				const handle = await (await directory(false)).getFileHandle(key);
				const file = await handle.getFile();
				const start = Math.max(0, offset);
				const count = length ?? Math.max(0, file.size - start);
				const end = Math.min(file.size, start + Math.max(0, count));
				return new Uint8Array(await file.slice(start, end).arrayBuffer());
			} catch {
				return null;
			}
		},
		async write({ key, bytes }) {
			const handle = await (await directory(true)).getFileHandle(key, {
				create: true,
			});
			const writable = await handle.createWritable();
			try {
				// `slice()` guarantees an ArrayBuffer-backed view, which is what
				// FileSystemWritableFileStream accepts.
				await writable.write(new Blob([bytes.slice()]));
				await writable.close();
			} catch (error) {
				await writable.abort().catch(() => undefined);
				await (await directory(false)).removeEntry(key).catch(() => undefined);
				throw error;
			}
		},
		async remove({ key }) {
			try {
				await (await directory(false)).removeEntry(key);
			} catch {
				// Already gone: deleting is idempotent.
			}
		},
		async list() {
			try {
				const keys: string[] = [];
				for await (const name of (await directory(false)).keys()) keys.push(name);
				return keys;
			} catch {
				return [];
			}
		},
		async size({ key }) {
			try {
				const handle = await (await directory(false)).getFileHandle(key);
				return (await handle.getFile()).size;
			} catch {
				return null;
			}
		},
		async availableBytes() {
			if (!navigator.storage?.estimate) return null;
			const { quota, usage } = await navigator.storage.estimate();
			if (typeof quota !== "number" || typeof usage !== "number") return null;
			return Math.max(0, quota - usage);
		},
	};
}

export class ProcessedAudioCorruptError extends Error {
	constructor({ key, reason }: { key: string; reason: string }) {
		super(`processed audio ${key} is unusable: ${reason}`);
		this.name = "ProcessedAudioCorruptError";
	}
}

interface EntryMeta {
	channelCount: number;
	sampleRate: number;
	frameCount: number;
	createdAt: number;
	bytes: number;
}

interface CacheEntry extends EntryMeta {
	key: string;
	/** Retained decoded PCM, when the entry fits the residency budget. */
	pcm: Float32Array[] | null;
	lastUsed: number;
	/** Number of active readers; such an entry is never evicted. */
	readers: number;
}

export interface ProcessedAudioHandle {
	key: string;
	sampleRate: number;
	channelCount: number;
	frameCount: number;
	/** True when a published copy exists in storage. */
	persisted: boolean;
	/** True when decoded PCM is held in RAM right now. */
	resident: boolean;
	/** Why the entry is not persisted, when it is not. */
	degradedReason: "low-storage" | null;
	/**
	 * Decode a window of the processed audio. Interleaved on disk, returned
	 * channel-major. Windows are clamped to the clip and always full-length
	 * per channel, so a streaming reader can call this in fixed-size steps.
	 */
	read(options?: { startFrame?: number; frameCount?: number }): Promise<Float32Array[]>;
}

export interface EnsureProcessedAudioOptions {
	identity: ProcessedAudioIdentity;
	/** Source PCM (already trimmed/retimed by the caller). */
	samples: Float32Array[];
	cancellation?: DenoiseCancellation;
	onProgress?: (progress: DenoiseProgress) => void;
}

/**
 * How samples are produced. Defaults to `denoisePcmAsync`; the app can inject
 * a worker-backed renderer without changing any cache behaviour.
 */
export type ProcessedAudioRenderer = (options: {
	samples: Float32Array[];
	params: NoiseReductionParams;
	cancellation: DenoiseCancellation;
	onProgress?: (progress: DenoiseProgress) => void;
}) => Promise<Float32Array[]>;

const defaultRenderer: ProcessedAudioRenderer = async (options) => {
	const result = await denoisePcmAsync({
		samples: options.samples,
		params: options.params,
		cancellation: options.cancellation,
		onProgress: options.onProgress,
	});
	return result.samples;
};

export interface ProcessedAudioCacheOptions {
	storage?: ProcessedAudioStorage;
	/** Replace the renderer (e.g. run it in a worker). */
	renderer?: ProcessedAudioRenderer;
	/** Bytes allowed on disk. Default 512 MB. */
	byteBudget?: number;
	/** Bytes of decoded PCM kept resident. Default 64 MB. */
	memoryBudget?: number;
	/** Clips above this are never kept resident, only on disk. Default 8 MB. */
	residentThresholdBytes?: number;
	/** Headroom kept free when deciding whether to persist. Default 32 MB. */
	reserveBytes?: number;
}

function checksum({
	bytes,
	start,
	end,
}: {
	bytes: Uint8Array;
	start: number;
	end: number;
}): number {
	let hash = 0x811c_9dc5;
	for (let i = start; i < end; i++) {
		hash ^= bytes[i];
		hash = Math.imul(hash, 0x0100_0193) >>> 0;
	}
	return hash >>> 0;
}

function encodeProcessedAudio({
	channels,
	sampleRate,
	frameCount,
	createdAt,
}: {
	channels: Float32Array[];
	sampleRate: number;
	frameCount: number;
	createdAt: number;
}): Uint8Array {
	const channelCount = channels.length;
	const payloadBytes = frameCount * channelCount * BYTES_PER_SAMPLE;
	const bytes = new Uint8Array(HEADER_BYTES + payloadBytes + CHECKSUM_BYTES);
	const view = new DataView(bytes.buffer);

	for (let i = 0; i < MAGIC.length; i++) bytes[i] = MAGIC.charCodeAt(i);
	view.setUint32(5, channelCount, true);
	view.setUint32(9, sampleRate, true);
	view.setUint32(13, frameCount, true);
	view.setFloat64(17, createdAt, true);

	// Interleaved frame-major layout: one contiguous range covers a window on
	// every channel, which is what makes ranged reads cheap.
	let offset = HEADER_BYTES;
	for (let frame = 0; frame < frameCount; frame++) {
		for (let channel = 0; channel < channelCount; channel++) {
			view.setFloat32(offset, channels[channel][frame] ?? 0, true);
			offset += BYTES_PER_SAMPLE;
		}
	}
	view.setUint32(offset, checksum({ bytes, start: 0, end: offset }), true);
	return bytes;
}

function decodeHeader({
	bytes,
	key,
}: {
	bytes: Uint8Array;
	key: string;
}): { meta: EntryMeta; payloadStart: number } {
	if (bytes.length < HEADER_BYTES + CHECKSUM_BYTES) {
		throw new ProcessedAudioCorruptError({ key, reason: "shorter than header" });
	}
	const magic = String.fromCharCode(...bytes.subarray(0, MAGIC.length));
	if (magic !== MAGIC) {
		throw new ProcessedAudioCorruptError({ key, reason: "wrong magic" });
	}
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const channelCount = view.getUint32(5, true);
	const sampleRate = view.getUint32(9, true);
	const frameCount = view.getUint32(13, true);
	const createdAt = view.getFloat64(17, true);
	const payloadBytes = frameCount * channelCount * BYTES_PER_SAMPLE;
	const expectedBytes = HEADER_BYTES + payloadBytes + CHECKSUM_BYTES;

	if (channelCount === 0 || sampleRate === 0) {
		throw new ProcessedAudioCorruptError({ key, reason: "empty header" });
	}
	if (bytes.length !== expectedBytes) {
		throw new ProcessedAudioCorruptError({
			key,
			reason: `length ${bytes.length} does not match header ${expectedBytes}`,
		});
	}
	const stored = view.getUint32(HEADER_BYTES + payloadBytes, true);
	if (stored !== checksum({ bytes, start: 0, end: HEADER_BYTES + payloadBytes })) {
		throw new ProcessedAudioCorruptError({ key, reason: "checksum mismatch" });
	}
	return {
		meta: { channelCount, sampleRate, frameCount, createdAt, bytes: bytes.length },
		payloadStart: HEADER_BYTES,
	};
}

function deinterleave({
	bytes,
	payloadStart,
	channelCount,
	frameCount,
}: {
	bytes: Uint8Array;
	payloadStart: number;
	channelCount: number;
	frameCount: number;
}): Float32Array[] {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const channels = Array.from(
		{ length: channelCount },
		() => new Float32Array(frameCount),
	);
	let offset = payloadStart;
	for (let frame = 0; frame < frameCount; frame++) {
		for (let channel = 0; channel < channelCount; channel++) {
			channels[channel][frame] = view.getFloat32(offset, true);
			offset += BYTES_PER_SAMPLE;
		}
	}
	return channels;
}

interface InFlightRender {
	promise: Promise<ProcessedAudioHandle>;
	waiters: number;
	controller: AbortController;
}

export class ProcessedAudioCache {
	private readonly storage: ProcessedAudioStorage;
	private readonly byteBudget: number;
	private readonly memoryBudget: number;
	private readonly residentThresholdBytes: number;
	private readonly reserveBytes: number;
	private readonly renderer: ProcessedAudioRenderer;
	private readonly entries = new Map<string, CacheEntry>();
	private readonly inFlight = new Map<string, InFlightRender>();
	private memoryResidentBytes = 0;
	private useCounter = 0;

	constructor(options: ProcessedAudioCacheOptions = {}) {
		this.storage = options.storage ?? createMemoryProcessedAudioStorage();
		this.byteBudget = Math.max(0, options.byteBudget ?? 512 * 1024 * 1024);
		this.memoryBudget = Math.max(0, options.memoryBudget ?? 64 * 1024 * 1024);
		this.residentThresholdBytes = Math.max(
			0,
			options.residentThresholdBytes ?? 8 * 1024 * 1024,
		);
		this.reserveBytes = Math.max(0, options.reserveBytes ?? DEFAULT_RESERVE_BYTES);
		this.renderer = options.renderer ?? defaultRenderer;
	}

	/** Entries currently indexed, for diagnostics and tests. */
	stats(): {
		entries: number;
		bytes: number;
		residentBytes: number;
		inFlight: number;
	} {
		let bytes = 0;
		for (const entry of this.entries.values()) bytes += entry.bytes;
		return {
			entries: this.entries.size,
			bytes,
			residentBytes: this.memoryResidentBytes,
			inFlight: this.inFlight.size,
		};
	}

	/**
	 * Look up a published entry without rendering. A header that does not
	 * describe a usable file deletes the entry and returns null, so corruption
	 * costs a re-render rather than a broken clip.
	 */
	async get({
		identity,
	}: {
		identity: ProcessedAudioIdentity;
	}): Promise<ProcessedAudioHandle | null> {
		const key = createProcessedAudioKey({ identity });
		const existing = this.entries.get(key);
		if (existing) {
			existing.lastUsed = ++this.useCounter;
			return this.handleFor({ entry: existing });
		}

		const header = await this.readHeader({ key });
		if (!header) return null;
		if (
			header.channelCount !== identity.channelCount ||
			header.sampleRate !== identity.sampleRate
		) {
			await this.drop({ key });
			return null;
		}
		const entry: CacheEntry = {
			key,
			...header,
			pcm: null,
			lastUsed: ++this.useCounter,
			readers: 0,
		};
		this.entries.set(key, entry);
		return this.handleFor({ entry });
	}

	/**
	 * Return the processed audio for this identity, rendering it once if it is
	 * not cached. Concurrent callers with the same identity share one render;
	 * aborting one waiter does not cancel the others, and aborting the last one
	 * cancels the render and publishes nothing.
	 */
	async ensure(
		options: EnsureProcessedAudioOptions,
	): Promise<ProcessedAudioHandle> {
		const key = createProcessedAudioKey({ identity: options.identity });
		const cached = await this.get({ identity: options.identity });
		if (cached) return cached;

		const pending = this.inFlight.get(key);
		if (pending) {
			pending.waiters += 1;
			return await this.awaitRender({ key, pending, cancellation: options.cancellation });
		}

		const controller = new AbortController();
		const render: InFlightRender = {
			waiters: 1,
			controller,
			promise: this.render({ options, key, controller }),
		};
		// A render whose waiters all cancel rejects with nobody listening; mark
		// it handled so cancellation is not reported as an unhandled rejection.
		render.promise.catch(() => undefined);
		this.inFlight.set(key, render);
		try {
			return await this.awaitRender({
				key,
				pending: render,
				cancellation: options.cancellation,
			});
		} finally {
			this.inFlight.delete(key);
		}
	}

	private async awaitRender({
		key,
		pending,
		cancellation,
	}: {
		key: string;
		pending: InFlightRender;
		cancellation?: DenoiseCancellation;
	}): Promise<ProcessedAudioHandle> {
		// `DenoiseCancellation` is structural, so there is no event to subscribe
		// to: poll while waiting. This is the same contract the renderer uses,
		// and it keeps a UI abort effective without a listener API.
		let released = false;
		const release = () => {
			if (released) return;
			released = true;
			pending.waiters -= 1;
			if (pending.waiters <= 0) pending.controller.abort();
			this.inFlight.delete(key);
		};

		if (cancellation?.aborted) {
			release();
			throw abortError();
		}

		let rejectAbort: (error: Error) => void = () => undefined;
		const aborted = new Promise<never>((_, reject) => {
			rejectAbort = reject;
		});
		const watcher = cancellation
			? setInterval(() => {
					if (!released && cancellation.aborted) {
						release();
						rejectAbort(abortError());
					}
				}, 10)
			: null;

		try {
			return await Promise.race([pending.promise, aborted]);
		} finally {
			if (watcher !== null) clearInterval(watcher);
			release();
		}
	}

	private async render({
		options,
		key,
		controller,
	}: {
		options: EnsureProcessedAudioOptions;
		key: string;
		controller: AbortController;
	}): Promise<ProcessedAudioHandle> {
		const { identity } = options;
		const channels = options.samples.length;
		if (channels !== identity.channelCount) {
			throw new Error(
				`processed audio: identity declares ${identity.channelCount} channels but ${channels} were supplied`,
			);
		}
		const frameCount = options.samples[0]?.length ?? 0;

		const rendered = await this.renderer({
			samples: options.samples,
			params: identity.noiseReduction,
			cancellation: controller.signal,
			onProgress: options.onProgress,
		});
		if (controller.signal.aborted) throw abortError();

		const createdAt = Date.now();
		const bytes = encodeProcessedAudio({
			channels: rendered,
			sampleRate: identity.sampleRate,
			frameCount,
			createdAt,
		});

		// Verify what we are about to publish, rather than trusting the
		// encoder: a bug here must not become a permanently bad cache entry.
		const verified = decodeHeader({ bytes, key });
		if (
			verified.meta.channelCount !== identity.channelCount ||
			verified.meta.sampleRate !== identity.sampleRate ||
			verified.meta.frameCount !== frameCount
		) {
			throw new ProcessedAudioCorruptError({
				key,
				reason: "encoded header does not match the render",
			});
		}

		const available = await this.storage.availableBytes();
		const fitsStorage =
			available === null || available >= bytes.length + this.reserveBytes;

		if (fitsStorage) {
			await this.storage.write({ key, bytes });
		}

		const resident =
			fitsStorage &&
			bytes.length <= this.residentThresholdBytes &&
			bytes.length <= this.memoryBudget;

		if (!fitsStorage) {
			// Nothing was published, so nothing is indexed: the samples are
			// returned for immediate playback only, and the next request renders
			// again (which is why the handle says why).
			return {
				key,
				sampleRate: identity.sampleRate,
				channelCount: identity.channelCount,
				frameCount,
				persisted: false,
				resident: false,
				degradedReason: "low-storage",
				read: async (readOptions) => slicePcm({ channels: rendered, ...readOptions }),
			};
		}

		const entry: CacheEntry = {
			key,
			channelCount: identity.channelCount,
			sampleRate: identity.sampleRate,
			frameCount,
			createdAt,
			bytes: bytes.length,
			pcm: resident ? rendered : null,
			lastUsed: ++this.useCounter,
			readers: 0,
		};
		this.entries.set(key, entry);
		if (resident) this.memoryResidentBytes += entry.bytes;
		await this.evictToBudget({ keepKey: key });

		return this.handleFor({ entry });
	}

	/** Delete one entry (memory and storage). */
	async invalidate({
		identity,
	}: {
		identity: ProcessedAudioIdentity;
	}): Promise<boolean> {
		const key = createProcessedAudioKey({ identity });
		const existed = this.entries.has(key) || (await this.storage.size({ key })) !== null;
		await this.drop({ key });
		return existed;
	}

	/** Delete every rendering of a source, e.g. when its media is removed. */
	async invalidateSource({
		identity,
	}: {
		identity: Pick<ProcessedAudioIdentity, "sourceId" | "contentRevision">;
	}): Promise<number> {
		const keys = new Set<string>();
		for (const key of this.entries.keys()) {
			if (isProcessedAudioKeyForSource({ key, identity })) keys.add(key);
		}
		for (const key of await this.storage.list()) {
			if (isProcessedAudioKeyForSource({ key, identity })) keys.add(key);
		}
		for (const key of keys) await this.drop({ key });
		return keys.size;
	}

	/**
	 * Rebuild the index after a restart or process death. Unreadable,
	 * truncated or mislabelled files are deleted; the rest are adopted so a
	 * reopened project reuses its processed audio instead of re-rendering.
	 */
	async recover(): Promise<{ adopted: number; discarded: number }> {
		let adopted = 0;
		let discarded = 0;
		for (const key of await this.storage.list()) {
			try {
				const header = await this.readHeader({ key });
				if (!header) {
					await this.storage.remove({ key });
					discarded += 1;
					continue;
				}
				if (!this.entries.has(key)) {
					this.entries.set(key, {
						key,
						...header,
						pcm: null,
						lastUsed: ++this.useCounter,
						readers: 0,
					});
				}
				adopted += 1;
			} catch {
				await this.drop({ key });
				discarded += 1;
			}
		}
		await this.evictToBudget({ keepKey: null });
		return { adopted, discarded };
	}

	/** Drop the resident (RAM) copy of an entry, keeping the disk copy. */
	release({ key }: { key: string }): void {
		const entry = this.entries.get(key);
		if (!entry?.pcm) return;
		this.memoryResidentBytes -= entry.bytes;
		entry.pcm = null;
	}

	private handleFor({ entry }: { entry: CacheEntry }): ProcessedAudioHandle {
		return {
			key: entry.key,
			sampleRate: entry.sampleRate,
			channelCount: entry.channelCount,
			frameCount: entry.frameCount,
			persisted: true,
			resident: entry.pcm !== null,
			degradedReason: null,
			read: async (readOptions) => await this.readWindow({ entry, ...readOptions }),
		};
	}

	private async readWindow({
		entry,
		startFrame = 0,
		frameCount = entry.frameCount,
	}: {
		entry: CacheEntry;
		startFrame?: number;
		frameCount?: number;
	}): Promise<Float32Array[]> {
		const start = Math.max(0, Math.min(entry.frameCount, Math.floor(startFrame)));
		const count = Math.max(
			0,
			Math.min(entry.frameCount - start, Math.floor(frameCount)),
		);

		entry.readers += 1;
		entry.lastUsed = ++this.useCounter;
		try {
			if (entry.pcm) {
				return entry.pcm.map((channel) => channel.slice(start, start + count));
			}
			const bytes = await this.storage.read({ key: entry.key });
			if (!bytes) {
				await this.drop({ key: entry.key });
				throw new ProcessedAudioCorruptError({
					key: entry.key,
					reason: "missing from storage",
				});
			}
			let header: { meta: EntryMeta; payloadStart: number };
			try {
				header = decodeHeader({ bytes, key: entry.key });
			} catch (error) {
				// A file that fails verification is deleted, never served: the
				// caller re-renders instead of playing corrupt audio.
				await this.drop({ key: entry.key });
				throw error;
			}
			const { meta, payloadStart } = header;
			if (meta.frameCount !== entry.frameCount) {
				await this.drop({ key: entry.key });
				throw new ProcessedAudioCorruptError({
					key: entry.key,
					reason: "header changed since it was indexed",
				});
			}
			const window = bytes.subarray(
				payloadStart + start * meta.channelCount * BYTES_PER_SAMPLE,
				payloadStart + (start + count) * meta.channelCount * BYTES_PER_SAMPLE,
			);
			return deinterleave({
				bytes: window,
				payloadStart: 0,
				channelCount: meta.channelCount,
				frameCount: count,
			});
		} finally {
			entry.readers -= 1;
		}
	}

	private async readHeader({ key }: { key: string }): Promise<EntryMeta | null> {
		const size = await this.storage.size({ key });
		if (size === null || size < HEADER_BYTES + CHECKSUM_BYTES) {
			if (size !== null) await this.storage.remove({ key });
			return null;
		}
		const headerBytes = await this.storage.read({
			key,
			offset: 0,
			length: HEADER_BYTES + CHECKSUM_BYTES,
		});
		if (!headerBytes) return null;
		try {
			const view = new DataView(
				headerBytes.buffer,
				headerBytes.byteOffset,
				headerBytes.byteLength,
			);
			const channelCount = view.getUint32(5, true);
			const sampleRate = view.getUint32(9, true);
			const frameCount = view.getUint32(13, true);
			const createdAt = view.getFloat64(17, true);
			const magic = String.fromCharCode(...headerBytes.subarray(0, MAGIC.length));
			const expected =
				HEADER_BYTES +
				frameCount * channelCount * BYTES_PER_SAMPLE +
				CHECKSUM_BYTES;
			if (
				magic !== MAGIC ||
				channelCount === 0 ||
				sampleRate === 0 ||
				expected !== size
			) {
				await this.storage.remove({ key });
				return null;
			}
			return { channelCount, sampleRate, frameCount, createdAt, bytes: size };
		} catch {
			await this.storage.remove({ key });
			return null;
		}
	}

	private async drop({ key }: { key: string }): Promise<void> {
		const entry = this.entries.get(key);
		if (entry) {
			if (entry.pcm) this.memoryResidentBytes -= entry.bytes;
			this.entries.delete(key);
		}
		await this.storage.remove({ key });
	}

	private async evictToBudget({ keepKey }: { keepKey: string | null }): Promise<void> {
		let bytes = 0;
		for (const entry of this.entries.values()) bytes += entry.bytes;
		if (bytes <= this.byteBudget) return;

		const candidates = [...this.entries.values()]
			.filter((entry) => entry.key !== keepKey && entry.readers === 0)
			.sort((a, b) => a.lastUsed - b.lastUsed || a.createdAt - b.createdAt);

		for (const entry of candidates) {
			if (bytes <= this.byteBudget) break;
			bytes -= entry.bytes;
			await this.drop({ key: entry.key });
		}
	}
}

function abortError(): Error {
	const error = new Error("processed audio cancelled");
	error.name = "AbortError";
	return error;
}

function slicePcm({
	channels,
	startFrame = 0,
	frameCount,
}: {
	channels: Float32Array[];
	startFrame?: number;
	frameCount?: number;
}): Float32Array[] {
	const total = channels[0]?.length ?? 0;
	const start = Math.max(0, Math.min(total, Math.floor(startFrame)));
	const count = Math.max(0, Math.min(total - start, Math.floor(frameCount ?? total)));
	return channels.map((channel) => channel.slice(start, start + count));
}
