/**
 * Processed-audio cache: the application path for denoised PCM.
 *
 * The denoiser (`noise-reduction.ts`) is allocation-free for long input, but
 * its input and output are still four bytes per sample per channel. Thirty
 * minutes of 48 kHz stereo is ~690 MB of source PCM plus ~690 MB of output, so
 * nothing here may assume a clip fits in memory. This module is the layer that
 * makes the result affordable, verifiable and reusable:
 *
 *  - IDENTITY. An entry is identified by source id + content revision, the trim
 *    range in samples, sample rate, channel layout, the denoising settings, the
 *    algorithm version and any retiming/reverse fingerprint that changes the
 *    processed samples. The canonical identity STRING is stored in the file and
 *    compared on every read, so a key collision can never serve another clip's
 *    audio: it is detected and the entry re-rendered.
 *  - RANGED READS. The payload is a sequence of independently checksummed
 *    blocks. `read({ startFrame, frameCount })` fetches only the blocks that
 *    intersect the window (plus at most one block of slack), verifies exactly
 *    those blocks, and never touches the rest of the file — a thirty-minute clip
 *    streams through a bounded buffer.
 *  - INCREMENTAL WRITES. The encoder hands the storage one block at a time, so
 *    publishing never allocates a second full-size copy of the clip and OPFS
 *    never sees a single giant blob write.
 *  - TWO INDEPENDENT BUDGETS. On-disk bytes and resident decoded bytes are
 *    accounted and evicted separately; an entry with an active reader is never
 *    evicted underneath it.
 *  - COALESCED. Concurrent requests for the same identity share one render.
 *    Each waiter has its own cancellation; the last waiter to abort cancels the
 *    render, and a cancelled render publishes nothing. The shared render stays
 *    registered until it settles, so a later joiner cannot start a duplicate
 *    and an older job can never delete a newer registration.
 *  - ATOMIC + VERIFIED. A render is written to completion before it is indexed,
 *    the encoded header is verified against what was rendered, and every read
 *    verifies the blocks it decodes. A corrupt or truncated file is deleted and
 *    re-rendered rather than being played.
 *  - RECOVERABLE. `recover()` rescans storage after a restart or process death,
 *    rebuilds the index from each file's header and deletes anything that is
 *    truncated, mislabelled or unreadable.
 *  - BOUNDED DEGRADATION. When the entry cannot be persisted, it is either held
 *    inside the resident budget (and counted against it) or the call fails with
 *    an actionable `ProcessedAudioStorageError`. It never parks an unbounded
 *    decoded clip outside the budget.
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
import {
	denoisePcmStreaming,
	type DenoisePcmSink,
	type DenoisePcmSource,
} from "./streaming-noise-reduction";

const MAGIC = "CTPA2";
/** magic(5) + channels(4) + rate(4) + frames(4) + createdAt(8) + idLength(4) */
const HEADER_FIXED_BYTES = 29;
const HEADER_CRC_BYTES = 4;
const BLOCK_CHECKSUM_BYTES = 4;
const BYTES_PER_SAMPLE = 4;
/** Payload block size. One block is the granularity of a ranged read and of
 * an incremental write, so it also bounds a corrupt-file blast radius. */
export const PROCESSED_AUDIO_BLOCK_BYTES = 64 * 1024;
const DEFAULT_RESERVE_BYTES = 32 * 1024 * 1024;
/**
 * Hard ceiling on frames in one entry (~12.4 h at 48 kHz). A frame count past
 * this cannot be addressed by the 32-bit header or by a JS typed array, so it
 * is refused instead of silently wrapping.
 */
export const PROCESSED_AUDIO_MAX_FRAMES = 0x7fff_ffff;
/** Hard ceiling for one streaming read block (4 194 304 frames). */
export const PROCESSED_AUDIO_MAX_BLOCK_FRAMES = 1 << 22;
/** Ceiling on channels an entry may declare. */
export const PROCESSED_AUDIO_MAX_CHANNELS = 32;
/** Suffix of the bounded per-channel spill files used by streaming publication. */
const STREAM_SPILL_SUFFIX = ".spill";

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
 * `JSON.stringify`, so key stability does not depend on property order. It is
 * also the canonical value stored in the file and compared on read.
 */
export function describeProcessedAudioIdentity({
	identity,
}: {
	identity: ProcessedAudioIdentity;
}): string {
	return [
		`src:${identity.sourceId}`,
		`rev:${identity.contentRevision}`,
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

/** FNV-1a 32-bit over a string, seeded. */
function fnv1a32({ value, seed = 0x811c_9dc5 }: { value: string; seed?: number }): string {
	let hash = seed >>> 0;
	for (let i = 0; i < value.length; i++) {
		hash ^= value.charCodeAt(i);
		hash = Math.imul(hash, 0x0100_0193) >>> 0;
	}
	return hash.toString(16).padStart(8, "0");
}

/**
 * 64-bit key from two independently seeded 32-bit hashes, so accidental
 * collisions are ~2^-64 rather than 2^-32. A collision is not fatal anyway: the
 * stored identity string is compared on read and a mismatch re-renders.
 */
function hash64(value: string): string {
	return `${fnv1a32({ value, seed: 0x811c_9dc5 })}${fnv1a32({ value, seed: 0x0100_0193 })}`;
}

/** Namespace of one source revision, so a whole source can be invalidated by
 * prefix without a side index. */
function sourcePrefix({
	identity,
}: {
	identity: Pick<ProcessedAudioIdentity, "sourceId" | "contentRevision">;
}): string {
	return hash64(`${identity.sourceId}\u0000${identity.contentRevision}`);
}

export function createProcessedAudioKey({
	identity,
}: {
	identity: ProcessedAudioIdentity;
}): string {
	return `${sourcePrefix({ identity })}-${hash64(describeProcessedAudioIdentity({ identity }))}`;
}

/** True when a key belongs to the given source at the given revision. */
export function isProcessedAudioKeyForSource({
	key,
	identity,
}: {
	key: string;
	identity: Pick<ProcessedAudioIdentity, "sourceId" | "contentRevision">;
}): boolean {
	return key.startsWith(`${sourcePrefix({ identity })}-`);
}

/** Incremental writer handed to the encoder. `close()` is what publishes: a
 * writer that is aborted never becomes visible under its key. */
export interface ProcessedAudioWriter {
	write({ bytes }: { bytes: Uint8Array }): Promise<void>;
	close(): Promise<void>;
	abort(): Promise<void>;
}

/**
 * Minimal storage the cache needs. `openWrite` must publish atomically (a
 * temp file swapped on close, or an equivalent), which is what both
 * implementations below guarantee.
 */
export interface ProcessedAudioStorage {
	read(request: {
		key: string;
		offset?: number;
		length?: number;
	}): Promise<Uint8Array | null>;
	write(request: { key: string; bytes: Uint8Array }): Promise<void>;
	openWrite(request: { key: string }): Promise<ProcessedAudioWriter>;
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
	const storage: ProcessedAudioStorage = {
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
		async openWrite({ key }) {
			const chunks: Uint8Array[] = [];
			let settled = false;
			return {
				async write({ bytes }) {
					if (settled) throw new Error("processed audio: writer already closed");
					chunks.push(bytes.slice(0));
				},
				async close() {
					if (settled) return;
					settled = true;
					let total = 0;
					for (const chunk of chunks) total += chunk.length;
					const joined = new Uint8Array(total);
					let offset = 0;
					for (const chunk of chunks) {
						joined.set(chunk, offset);
						offset += chunk.length;
					}
					files.set(key, joined);
				},
				async abort() {
					settled = true;
				},
			};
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
	return storage;
}

/**
 * OPFS-backed storage for the app. Files live in their own directory, never in
 * the media directory, so original media can never be overwritten by the cache.
 * `createWritable()` writes to a temporary file and swaps it in on `close()`,
 * which is the atomic publication the cache relies on.
 */
export function createOpfsProcessedAudioStorage({
	directoryName = "processed-audio",
}: {
	directoryName?: string;
} = {}): ProcessedAudioStorage {
	const directory = async ({ create }: { create: boolean }) => {
		const root = await navigator.storage.getDirectory();
		return await root.getDirectoryHandle(directoryName, { create });
	};

	const openWrite = async ({
		key,
	}: {
		key: string;
	}): Promise<ProcessedAudioWriter> => {
		const handle = await (await directory({ create: true })).getFileHandle(key, {
			create: true,
		});
		const writable = await handle.createWritable();
		let settled = false;
		return {
			async write({ bytes }) {
				if (settled) throw new Error("processed audio: writer already closed");
				await writable.write(new Blob([bytes.slice()]));
			},
			async close() {
				if (settled) return;
				settled = true;
				await writable.close();
			},
			async abort() {
				if (settled) return;
				settled = true;
				try {
					await writable.abort();
				} catch {
					// Aborting an already-failed stream is not an error here.
				}
				try {
					await (await directory({ create: false })).removeEntry(key);
				} catch {
					// Nothing to remove.
				}
			},
		};
	};

	return {
		async read({ key, offset = 0, length }) {
			try {
				const handle = await (await directory({ create: false })).getFileHandle(key);
				const file = await handle.getFile();
				const start = Math.max(0, offset);
				const count = length ?? Math.max(0, file.size - start);
				const end = Math.min(file.size, start + Math.max(0, count));
				// Only the requested range is materialised: a window read of a
				// long clip never allocates the whole file.
				return new Uint8Array(await file.slice(start, end).arrayBuffer());
			} catch {
				return null;
			}
		},
		async write({ key, bytes }) {
			const writable = await openWrite({ key });
			try {
				await writable.write({ bytes });
				await writable.close();
			} catch (error) {
				await writable.abort();
				throw error;
			}
		},
		openWrite,
		async remove({ key }) {
			try {
				await (await directory({ create: false })).removeEntry(key);
			} catch {
				// Already gone: deleting is idempotent.
			}
		},
		async list() {
			try {
				const keys: string[] = [];
				for await (const name of (await directory({ create: false })).keys()) {
					keys.push(name);
				}
				return keys;
			} catch {
				return [];
			}
		},
		async size({ key }) {
			try {
				const handle = await (await directory({ create: false })).getFileHandle(key);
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

/** A render whose decoded output cannot be trusted. */
export class ProcessedAudioRenderError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "ProcessedAudioRenderError";
	}
}

/** Actionable refusal when the cache cannot hold or store the result. */
export class ProcessedAudioStorageError extends Error {
	readonly code: "insufficient-storage" | "exceeds-budget" | "write-failed";
	constructor({
		code,
		message,
	}: {
		code: "insufficient-storage" | "exceeds-budget" | "write-failed";
		message: string;
	}) {
		super(message);
		this.name = "ProcessedAudioStorageError";
		this.code = code;
	}
}

interface EntryMeta {
	channelCount: number;
	sampleRate: number;
	frameCount: number;
	createdAt: number;
	bytes: number;
	/** Byte offset of the first payload block. */
	payloadStart: number;
}

interface CacheEntry extends EntryMeta {
	key: string;
	/** Canonical identity string as stored in the file; compared on every hit. */
	identityText: string;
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
	degradedReason: "low-storage" | "exceeds-budget" | null;
	/**
	 * Release unpersisted (degraded) PCM this handle holds. A no-op for a
	 * persisted entry other than dropping its resident copy; the disk copy
	 * always stays. Safe to call more than once.
	 */
	release(): void;
	/**
	 * Decode a window of the processed audio. Interleaved on disk, returned
	 * channel-major. Windows are clamped to the clip and always full-length
	 * per channel, so a streaming reader can call this in fixed-size steps.
	 */
	read(options?: { startFrame?: number; frameCount?: number }): Promise<Float32Array[]>;
}

/**
 * Streaming render request: the caller hands over a bounded random-access
 * source instead of whole-clip PCM. Nothing here ever materialises the clip.
 */
export interface EnsureProcessedAudioStreamOptions {
	identity: ProcessedAudioIdentity;
	source: DenoisePcmSource;
	/** Frames per source read (clamped to a finite range). */
	blockFrames?: number;
	cancellation?: DenoiseCancellation;
	onProgress?: (progress: DenoiseProgress) => void;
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

function payloadBytesOf({ meta }: { meta: Pick<EntryMeta, "frameCount" | "channelCount"> }): number {
	return meta.frameCount * meta.channelCount * BYTES_PER_SAMPLE;
}

function blockCountOf({ payloadBytes }: { payloadBytes: number }): number {
	return Math.ceil(payloadBytes / PROCESSED_AUDIO_BLOCK_BYTES);
}

function blockDataBytes({
	block,
	payloadBytes,
}: {
	block: number;
	payloadBytes: number;
}): number {
	return Math.max(
		0,
		Math.min(PROCESSED_AUDIO_BLOCK_BYTES, payloadBytes - block * PROCESSED_AUDIO_BLOCK_BYTES),
	);
}

function headerBytesFor({
	identityLength,
}: {
	identityLength: number;
}): number {
	return HEADER_FIXED_BYTES + identityLength + HEADER_CRC_BYTES;
}

function totalBytesFor({
	identityLength,
	channelCount,
	frameCount,
}: {
	identityLength: number;
	channelCount: number;
	frameCount: number;
}): number {
	const payload = frameCount * channelCount * BYTES_PER_SAMPLE;
	return (
		headerBytesFor({ identityLength }) +
		payload +
		blockCountOf({ payloadBytes: payload }) * BLOCK_CHECKSUM_BYTES
	);
}

function encodeHeader({
	identity,
	channelCount,
	sampleRate,
	frameCount,
	createdAt,
}: {
	identity: string;
	channelCount: number;
	sampleRate: number;
	frameCount: number;
	createdAt: number;
}): Uint8Array {
	const identityBytes = new TextEncoder().encode(identity);
	const headerBytes = headerBytesFor({ identityLength: identityBytes.length });
	const bytes = new Uint8Array(headerBytes);
	const view = new DataView(bytes.buffer);
	for (let i = 0; i < MAGIC.length; i++) bytes[i] = MAGIC.charCodeAt(i);
	view.setUint32(5, channelCount, true);
	view.setUint32(9, sampleRate, true);
	view.setUint32(13, frameCount, true);
	view.setFloat64(17, createdAt, true);
	view.setUint32(25, identityBytes.length, true);
	bytes.set(identityBytes, HEADER_FIXED_BYTES);
	view.setUint32(
		headerBytes - HEADER_CRC_BYTES,
		checksum({ bytes, start: 0, end: headerBytes - HEADER_CRC_BYTES }),
		true,
	);
	return bytes;
}

interface DecodedHeader {
	meta: EntryMeta;
	identity: string;
}

function decodeHeader({
	bytes,
	key,
	expectedSize,
}: {
	bytes: Uint8Array;
	key: string;
	expectedSize?: number;
}): DecodedHeader {
	if (bytes.length < headerBytesFor({ identityLength: 0 })) {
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
	const identityLength = view.getUint32(25, true);
	const headerBytes = headerBytesFor({ identityLength });
	if (bytes.length < headerBytes) {
		throw new ProcessedAudioCorruptError({ key, reason: "truncated identity" });
	}
	const storedHeaderCrc = view.getUint32(headerBytes - HEADER_CRC_BYTES, true);
	if (
		storedHeaderCrc !==
		checksum({ bytes, start: 0, end: headerBytes - HEADER_CRC_BYTES })
	) {
		throw new ProcessedAudioCorruptError({ key, reason: "header checksum mismatch" });
	}
	if (channelCount === 0 || sampleRate === 0) {
		throw new ProcessedAudioCorruptError({ key, reason: "empty header" });
	}
	const totalBytes = totalBytesFor({ identityLength, channelCount, frameCount });
	if (expectedSize !== undefined && totalBytes !== expectedSize) {
		throw new ProcessedAudioCorruptError({
			key,
			reason: `length ${expectedSize} does not match header ${totalBytes}`,
		});
	}
	return {
		meta: { channelCount, sampleRate, frameCount, createdAt, bytes: totalBytes, payloadStart: headerBytes },
		identity: new TextDecoder().decode(bytes.subarray(HEADER_FIXED_BYTES, headerBytes - HEADER_CRC_BYTES)),
	};
}

/**
 * Shared mutable state of one render. It exists before the promise does, which
 * is what lets the renderer check invalidation without the cache handing it a
 * half-built registration.
 */
interface RenderToken {
	controller: AbortController;
	/** Set by invalidate/invalidateSource: a result published after that point
	 * would resurrect audio the caller already discarded. */
	invalidated: boolean;
}

interface InFlightRender {
	key: string;
	promise: Promise<ProcessedAudioHandle>;
	waiters: number;
	token: RenderToken;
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
	/**
	 * Aggregate accounting for DEGRADED handles: PCM that could not be
	 * persisted and is therefore held in RAM by its caller. Each handle is
	 * counted here until it is released, so several low-storage clips cannot
	 * each take `memoryBudget` and add up to an unbounded resident set.
	 */
	private readonly degraded = new Map<string, number>();
	private degradedBytes = 0;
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
		degradedBytes: number;
		degradedHandles: number;
	} {
		let bytes = 0;
		for (const entry of this.entries.values()) bytes += entry.bytes;
		return {
			entries: this.entries.size,
			bytes,
			residentBytes: this.memoryResidentBytes,
			inFlight: this.inFlight.size,
			degradedBytes: this.degradedBytes,
			degradedHandles: this.degraded.size,
		};
	}

	/**
	 * Look up a published entry without rendering. A header that does not
	 * describe a usable file (or describes a different identity under this key)
	 * deletes the entry and returns null, so corruption costs a re-render.
	 */
	async get({
		identity,
	}: {
		identity: ProcessedAudioIdentity;
	}): Promise<ProcessedAudioHandle | null> {
		const key = createProcessedAudioKey({ identity });
		const identityText = describeProcessedAudioIdentity({ identity });
		const existing = this.entries.get(key);
		if (existing) {
			// An INDEXED hit is verified too. The file's stored identity is kept
			// on the entry, so a key that already resolved once can never serve a
			// different identity that happens to hash to the same key.
			if (existing.identityText !== identityText) {
				await this.drop({ key });
				return null;
			}
			existing.lastUsed = ++this.useCounter;
			return this.handleFor({ entry: existing });
		}

		const header = await this.readHeader({
			key,
			identity: describeProcessedAudioIdentity({ identity }),
		});
		if (!header) return null;
		if (
			header.meta.channelCount !== identity.channelCount ||
			header.meta.sampleRate !== identity.sampleRate
		) {
			await this.drop({ key });
			return null;
		}
		const entry: CacheEntry = {
			key,
			identityText: header.identity,
			...header.meta,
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
			return await this.awaitRender({ pending, cancellation: options.cancellation });
		}

		const token: RenderToken = {
			controller: new AbortController(),
			invalidated: false,
		};
		const promise = this.render({ options, key, token });
		const render: InFlightRender = { key, promise, waiters: 1, token };
		// The render stays registered until it SETTLES, not until a waiter
		// leaves: a second caller arriving mid-render must join it, and a
		// settled job only removes itself if it is still the registered one.
		promise
			.catch(() => undefined)
			.finally(() => {
				if (this.inFlight.get(key) === render) this.inFlight.delete(key);
			});
		this.inFlight.set(key, render);
		return await this.awaitRender({
			pending: render,
			cancellation: options.cancellation,
		});
	}

	private async awaitRender({
		pending,
		cancellation,
	}: {
		pending: InFlightRender;
		cancellation?: DenoiseCancellation;
	}): Promise<ProcessedAudioHandle> {
		// `DenoiseCancellation` is structural, so there is no event to subscribe
		// to: poll while waiting. This is the same contract the renderer uses,
		// and it keeps a UI abort effective without a listener API.
		let released = false;
		// `cancel` is only set on the abort paths: a waiter that simply
		// finished must not mark a completed render invalidated.
		const release = ({ cancel }: { cancel: boolean }) => {
			if (released) return;
			released = true;
			pending.waiters -= 1;
			if (cancel && pending.waiters <= 0) {
				pending.token.invalidated = true;
				pending.token.controller.abort();
			}
		};

		if (cancellation?.aborted) {
			release({ cancel: true });
			throw abortError();
		}

		let rejectAbort: (error: Error) => void = () => undefined;
		const aborted = new Promise<never>((_, reject) => {
			rejectAbort = reject;
		});
		const watcher = cancellation
			? setInterval(() => {
					if (!released && cancellation.aborted) {
						release({ cancel: true });
						rejectAbort(abortError());
					}
				}, 10)
			: null;

		try {
			return await Promise.race([pending.promise, aborted]);
		} finally {
			if (watcher !== null) clearInterval(watcher);
			release({ cancel: false });
		}
	}

	private async render({
		options,
		key,
		token,
	}: {
		options: EnsureProcessedAudioOptions;
		key: string;
		token: RenderToken;
	}): Promise<ProcessedAudioHandle> {
		const { identity } = options;
		const channelCount = options.samples.length;
		if (channelCount !== identity.channelCount) {
			throw new ProcessedAudioRenderError(
				`processed audio: identity declares ${identity.channelCount} channels but ${channelCount} were supplied`,
			);
		}
		const frameCount = options.samples[0]?.length ?? 0;
		if (frameCount === 0) {
			throw new ProcessedAudioRenderError(
				"processed audio: cannot cache an empty clip",
			);
		}
		for (const channel of options.samples) {
			if (channel.length !== frameCount) {
				throw new ProcessedAudioRenderError(
					"processed audio: every source channel must have the same length",
				);
			}
		}

		const rendered = await this.renderer({
			samples: options.samples,
			params: identity.noiseReduction,
			cancellation: token.controller.signal,
			onProgress: options.onProgress,
		});
		this.assertRenderShape({ rendered, channelCount, frameCount });
		this.assertNotObsolete({ token });

		const identityText = describeProcessedAudioIdentity({ identity });
		const createdAt = Date.now();
		const requiredBytes = totalBytesFor({
			identityLength: new TextEncoder().encode(identityText).length,
			channelCount,
			frameCount,
		});

		// Decide whether this entry can be held at all BEFORE writing anything.
		// An entry larger than the disk budget could never be evicted into
		// compliance, and parking it in RAM outside the memory budget is the
		// unbounded fallback this cache exists to prevent.
		if (requiredBytes > this.byteBudget) {
			return this.degrade({
				key,
				identity,
				frameCount,
				rendered,
				requiredBytes,
				reason: "exceeds-budget",
				message: `processed audio for ${identity.sourceId} needs ${requiredBytes} bytes, which is larger than the cache budget of ${this.byteBudget} bytes; increase the budget or shorten the clip`,
			});
		}
		const available = await this.storage.availableBytes();
		if (available !== null && available < requiredBytes + this.reserveBytes) {
			return this.degrade({
				key,
				identity,
				frameCount,
				rendered,
				requiredBytes,
				reason: "low-storage",
				message: `not enough free storage to cache the processed audio for ${identity.sourceId}: needs ${requiredBytes + this.reserveBytes} bytes including reserve, ${available} available`,
			});
		}

		// Admission: an entry may only be added if the bytes it needs can be
		// made room for. An entry pinned by an ACTIVE READER cannot be
		// evicted, so a cache full of clips someone is playing refuses the
		// write (or degrades to RAM) instead of quietly overrunning its own
		// budget by writing past the limit.
		const admission = this.admissionFor({ key, requiredBytes, identity });
		if (!admission.ok) {
			return this.degrade({
				key,
				identity,
				frameCount,
				rendered,
				requiredBytes,
				reason: "exceeds-budget",
				message: admission.message,
			});
		}

		await this.publishBlocks({
			key,
			identityText,
			channelCount,
			frameCount,
			sampleRate: identity.sampleRate,
			createdAt,
			rendered,
			token,
		});
		this.assertNotObsolete({ token });

		const resident =
			requiredBytes <= this.residentThresholdBytes &&
			requiredBytes <= this.memoryBudget;

		const entry: CacheEntry = {
			key,
			identityText,
			channelCount,
			sampleRate: identity.sampleRate,
			frameCount,
			createdAt,
			bytes: requiredBytes,
			payloadStart: headerBytesFor({ identityLength: new TextEncoder().encode(identityText).length }),
			pcm: resident ? rendered : null,
			lastUsed: ++this.useCounter,
			readers: 0,
		};
		this.entries.set(key, entry);
		if (resident) this.memoryResidentBytes += entry.bytes;
		await this.enforceBudgets({ keepKey: key });

		return this.handleFor({ entry });
	}

	/**
	 * Fall back for an entry that cannot be persisted. It is only ever held
	 * inside the resident budget; anything larger is refused with an
	 * actionable error rather than parked in memory.
	 */
	private degrade({
		key,
		identity,
		frameCount,
		rendered,
		requiredBytes,
		reason,
		message,
	}: {
		key: string;
		identity: ProcessedAudioIdentity;
		frameCount: number;
		rendered: Float32Array[];
		requiredBytes: number;
		reason: "low-storage" | "exceeds-budget";
		message: string;
	}): ProcessedAudioHandle {
		if (requiredBytes > this.memoryBudget) {
			throw new ProcessedAudioStorageError({
				code: reason === "low-storage" ? "insufficient-storage" : "exceeds-budget",
				message,
			});
		}
		// DEGRADED HANDLES ARE ACCOUNTED IN AGGREGATE. Each one is bounded by
		// the whole memory budget on its own, so without this a handful of
		// low-storage clips would each pass that check and together hold many
		// times the budget. They are registered here and only released when the
		// caller says so (`handle.release()`), at which point the RAM copy is
		// genuinely dropped.
		if (this.degradedBytes + requiredBytes > this.memoryBudget) {
			throw new ProcessedAudioStorageError({
				code: reason === "low-storage" ? "insufficient-storage" : "exceeds-budget",
				message: `${message} (and ${this.degradedBytes} bytes of unpersisted processed audio are already held in memory, against a ${this.memoryBudget}-byte budget)`,
			});
		}
		const handleId = `${key}:${++this.useCounter}`;
		this.degraded.set(handleId, requiredBytes);
		this.degradedBytes += requiredBytes;
		let released = false;
		// `held` is nulled by `release()`; the alias keeps the closure typed while
		// still allowing the drop.
		let held: Float32Array[] | null = rendered;
		const dropHeld = () => {
			held = null;
		};
		return {
			key,
			sampleRate: identity.sampleRate,
			channelCount: identity.channelCount,
			frameCount,
			persisted: false,
			resident: true,
			degradedReason: reason,
			release: () => {
				if (released) return;
				released = true;
				dropHeld();
				this.degraded.delete(handleId);
				this.degradedBytes -= requiredBytes;
			},
			read: async (readOptions) => {
				if (held === null) {
					throw new ProcessedAudioStorageError({
						code: "write-failed",
						message: "processed audio: this handle was released, so its unpersisted PCM is gone; request it again",
					});
				}
				return slicePcm({ channels: held, ...readOptions });
			},
		};
	}

	private assertRenderShape({
		rendered,
		channelCount,
		frameCount,
	}: {
		rendered: Float32Array[];
		channelCount: number;
		frameCount: number;
	}): void {
		if (rendered.length !== channelCount) {
			throw new ProcessedAudioRenderError(
				`processed audio: renderer returned ${rendered.length} channels, expected ${channelCount}`,
			);
		}
		for (let channel = 0; channel < rendered.length; channel++) {
			if (rendered[channel].length !== frameCount) {
				throw new ProcessedAudioRenderError(
					`processed audio: renderer returned ${rendered[channel].length} frames for channel ${channel}, expected ${frameCount}`,
				);
			}
		}
		for (const channel of rendered) {
			for (let i = 0; i < channel.length; i++) {
				if (!Number.isFinite(channel[i])) {
					throw new ProcessedAudioRenderError(
						"processed audio: renderer produced a non-finite sample",
					);
				}
			}
		}
	}

	private assertNotObsolete({ token }: { token: RenderToken }): void {
		if (token.invalidated || token.controller.signal.aborted) throw abortError();
	}

	/**
	 * Encode and write one block at a time. Cancellation and invalidation are
	 * checked between blocks, so an aborted or invalidated render aborts the
	 * writer and publishes nothing.
	 */
	private async publishBlocks({
		key,
		identityText,
		channelCount,
		frameCount,
		sampleRate,
		createdAt,
		rendered,
		token,
	}: {
		key: string;
		identityText: string;
		channelCount: number;
		frameCount: number;
		sampleRate: number;
		createdAt: number;
		rendered: Float32Array[];
		token: RenderToken;
	}): Promise<void> {
		const writer = await this.storage.openWrite({ key });
		try {
			await writer.write({
				bytes: encodeHeader({
					identity: identityText,
					channelCount,
					sampleRate,
					frameCount,
					createdAt,
				}),
			});
			const framesPerBlock = Math.max(
				1,
				Math.floor(PROCESSED_AUDIO_BLOCK_BYTES / (channelCount * BYTES_PER_SAMPLE)),
			);
			const blockBytes = framesPerBlock * channelCount * BYTES_PER_SAMPLE;
			const block = new Uint8Array(blockBytes + BLOCK_CHECKSUM_BYTES);
			const view = new DataView(block.buffer);

			for (let start = 0; start < frameCount; start += framesPerBlock) {
				this.assertNotObsolete({ token });
				const frames = Math.min(framesPerBlock, frameCount - start);
				let offset = 0;
				for (let frame = start; frame < start + frames; frame++) {
					for (let channel = 0; channel < channelCount; channel++) {
						view.setFloat32(offset, rendered[channel][frame], true);
						offset += BYTES_PER_SAMPLE;
					}
				}
				view.setUint32(offset, checksum({ bytes: block, start: 0, end: offset }), true);
				await writer.write({
					bytes: block.subarray(0, offset + BLOCK_CHECKSUM_BYTES),
				});
			}
			this.assertNotObsolete({ token });
			await writer.close();
		} catch (error) {
			await writer.abort();
			// A file produced by an aborted or invalidated render must not
			// survive: the next request has to re-render rather than trust it.
			await this.storage.remove({ key });
			throw error;
		}
	}

	/** Delete one entry (memory and storage) and cancel any active render. */
	async invalidate({
		identity,
	}: {
		identity: ProcessedAudioIdentity;
	}): Promise<boolean> {
		const key = createProcessedAudioKey({ identity });
		const pending = this.inFlight.get(key);
		if (pending) {
			pending.token.invalidated = true;
			pending.token.controller.abort();
		}
		const existed =
			this.entries.has(key) || (await this.storage.size({ key })) !== null;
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
		for (const [key, render] of this.inFlight) {
			if (isProcessedAudioKeyForSource({ key, identity })) {
				render.token.invalidated = true;
				render.token.controller.abort();
				keys.add(key);
			}
		}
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
			// Streaming publication spills each channel to its own file before
			// interleaving. A spill is never a completed entry, so it is always
			// discarded — including one left behind by process death.
			if (key.includes(STREAM_SPILL_SUFFIX)) {
				await this.storage.remove({ key });
				discarded += 1;
				continue;
			}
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
						identityText: header.identity,
						...header.meta,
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
		await this.enforceBudgets({ keepKey: null });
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
			release: () => this.release({ key: entry.key }),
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
		if (count === 0) return Array.from({ length: entry.channelCount }, () => new Float32Array(0));

		entry.readers += 1;
		entry.lastUsed = ++this.useCounter;
		try {
			if (entry.pcm) {
				return entry.pcm.map((channel) => channel.slice(start, start + count));
			}
			const bytesPerFrame = entry.channelCount * BYTES_PER_SAMPLE;
			const byteStart = start * bytesPerFrame;
			const byteEnd = (start + count) * bytesPerFrame;
			return await this.readBlockRange({
				entry,
				byteStart,
				byteEnd,
				frameCount: count,
			});
		} finally {
			entry.readers -= 1;
		}
	}

	/**
	 * Read and verify exactly the blocks covering [byteStart, byteEnd). Nothing
	 * outside that range is fetched or allocated, so the read cost tracks the
	 * window, not the clip.
	 */
	private async readBlockRange({
		entry,
		byteStart,
		byteEnd,
		frameCount,
	}: {
		entry: CacheEntry;
		byteStart: number;
		byteEnd: number;
		frameCount: number;
	}): Promise<Float32Array[]> {
		const payloadBytes = payloadBytesOf({ meta: entry });
		const firstBlock = Math.floor(byteStart / PROCESSED_AUDIO_BLOCK_BYTES);
		const lastBlock = Math.floor((byteEnd - 1) / PROCESSED_AUDIO_BLOCK_BYTES);
		let offset = entry.payloadStart;
		for (let block = 0; block < firstBlock; block++) {
			offset += blockDataBytes({ block, payloadBytes }) + BLOCK_CHECKSUM_BYTES;
		}

		let length = 0;
		for (let block = firstBlock; block <= lastBlock; block++) {
			length += blockDataBytes({ block, payloadBytes }) + BLOCK_CHECKSUM_BYTES;
		}
		const bytes = await this.storage.read({ key: entry.key, offset, length });
		if (!bytes) {
			await this.drop({ key: entry.key });
			throw new ProcessedAudioCorruptError({
				key: entry.key,
				reason: "missing from storage",
			});
		}

		// Reassemble only the intersection, verifying each block's checksum.
		const windowStart = byteStart - firstBlock * PROCESSED_AUDIO_BLOCK_BYTES;
		const windowBytes = new Uint8Array(byteEnd - byteStart);
		let cursor = 0;
		let copied = 0;
		for (let block = firstBlock; block <= lastBlock; block++) {
			const dataBytes = blockDataBytes({ block, payloadBytes });
			const available = bytes.subarray(cursor, cursor + dataBytes);
			if (available.length !== dataBytes) {
				await this.drop({ key: entry.key });
				throw new ProcessedAudioCorruptError({
					key: entry.key,
					reason: `truncated block ${block}`,
				});
			}
			const stored = new DataView(
				bytes.buffer,
				bytes.byteOffset + cursor + dataBytes,
				BLOCK_CHECKSUM_BYTES,
			).getUint32(0, true);
			if (stored !== checksum({ bytes, start: cursor, end: cursor + dataBytes })) {
				await this.drop({ key: entry.key });
				throw new ProcessedAudioCorruptError({
					key: entry.key,
					reason: `block ${block} checksum mismatch`,
				});
			}
			const from = block === firstBlock ? windowStart : 0;
			const to = Math.min(dataBytes, from + (windowBytes.length - copied));
			if (to > from) {
				windowBytes.set(available.subarray(from, to), copied);
				copied += to - from;
			}
			cursor += dataBytes + BLOCK_CHECKSUM_BYTES;
		}

		const view = new DataView(windowBytes.buffer);
		const channels = Array.from(
			{ length: entry.channelCount },
			() => new Float32Array(frameCount),
		);
		let position = 0;
		for (let frame = 0; frame < frameCount; frame++) {
			for (let channel = 0; channel < entry.channelCount; channel++) {
				// The window was sized from the verified block lengths, so a
				// short read is a bug in this function, not something to pad.
				if (position + BYTES_PER_SAMPLE > windowBytes.length) {
					throw new ProcessedAudioCorruptError({
						key: entry.key,
						reason: "window shorter than the requested frame count",
					});
				}
				channels[channel][frame] = view.getFloat32(position, true);
				position += BYTES_PER_SAMPLE;
			}
		}
		return channels;
	}

	private async readHeader({
		key,
		identity,
	}: {
		key: string;
		identity?: string;
	}): Promise<DecodedHeader | null> {
		const size = await this.storage.size({ key });
		if (size === null || size < headerBytesFor({ identityLength: 0 })) {
			if (size !== null) await this.storage.remove({ key });
			return null;
		}
		const fixed = await this.storage.read({ key, offset: 0, length: HEADER_FIXED_BYTES });
		if (!fixed || fixed.length < HEADER_FIXED_BYTES) return null;
		try {
			const magic = String.fromCharCode(...fixed.subarray(0, MAGIC.length));
			if (magic !== MAGIC) {
				await this.storage.remove({ key });
				return null;
			}
			const identityLength = new DataView(
				fixed.buffer,
				fixed.byteOffset,
				fixed.byteLength,
			).getUint32(25, true);
			const headerBytes = headerBytesFor({ identityLength });
			const rest = await this.storage.read({
				key,
				offset: HEADER_FIXED_BYTES,
				length: headerBytes - HEADER_FIXED_BYTES,
			});
			if (!rest || rest.length !== headerBytes - HEADER_FIXED_BYTES) {
				await this.storage.remove({ key });
				return null;
			}
			const header = new Uint8Array(headerBytes);
			header.set(fixed, 0);
			header.set(rest, HEADER_FIXED_BYTES);
			const decoded = decodeHeader({ bytes: header, key, expectedSize: size });
			// A key collision must never serve another clip's audio.
			if (identity !== undefined && decoded.identity !== identity) {
				await this.storage.remove({ key });
				return null;
			}
			return decoded;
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

	/** Enforce both budgets independently: bytes on disk and resident PCM. */
	private async enforceBudgets({ keepKey }: { keepKey: string | null }): Promise<void> {
		this.enforceResidentBudget({ keepKey });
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

	/**
	 * Drop decoded PCM in LRU order until the resident set is inside its own
	 * budget. Disk copies stay; only the RAM copy is released.
	 */
	private enforceResidentBudget({ keepKey }: { keepKey: string | null }): void {
		if (this.memoryResidentBytes <= this.memoryBudget) return;
		const residents = [...this.entries.values()]
			.filter((entry) => entry.pcm !== null && entry.readers === 0)
			.sort(
				(a, b) =>
					(a.key === keepKey ? 1 : 0) - (b.key === keepKey ? 1 : 0) ||
					a.lastUsed - b.lastUsed ||
					a.createdAt - b.createdAt,
			);
		for (const entry of residents) {
			if (this.memoryResidentBytes <= this.memoryBudget) break;
			this.release({ key: entry.key });
		}
	}

	/**
	 * Whether an entry of `requiredBytes` may be added without breaking the
	 * disk budget. Entries pinned by an active reader cannot be evicted, so the
	 * answer depends on how much of the current footprint is evictable.
	 */
	private admissionFor({
		key,
		requiredBytes,
		identity,
	}: {
		key: string;
		requiredBytes: number;
		identity: Pick<ProcessedAudioIdentity, "sourceId">;
	}): { ok: boolean; message: string } {
		if (requiredBytes > this.byteBudget) {
			// Handled (and refused) by the size check the caller already ran.
			return { ok: true, message: "" };
		}
		let bytes = 0;
		let freeable = 0;
		let pinned = 0;
		for (const entry of this.entries.values()) {
			bytes += entry.bytes;
			if (entry.key === key) continue;
			if (entry.readers === 0) freeable += entry.bytes;
			else pinned += entry.bytes;
		}
		if (bytes + requiredBytes - freeable <= this.byteBudget) {
			return { ok: true, message: "" };
		}
		return {
			ok: false,
			message:
				`cannot cache the processed audio for ${identity.sourceId}: it needs ${requiredBytes} bytes and the cache holds ${bytes} of ${this.byteBudget}, ` +
				`with only ${freeable} evictable (${pinned} bytes are pinned by active readers); finish or release the clips being read, or raise the cache budget`,
		};
	}

	/**
	 * Render, denoise and publish a clip WITHOUT holding its PCM.
	 *
	 * This is the long-clip path: `ensure` requires the caller to hand over a
	 * whole decoded `Float32Array[]`, which for thirty minutes of 48 kHz stereo
	 * is ~659 MiB per copy — larger than the disk budget, let alone the resident
	 * one. Here the source is read in bounded blocks, pass 1 keeps only the
	 * profile, and pass 2 hands completed hops to a sink that writes them
	 * straight to storage.
	 *
	 * The sink is fired CHANNEL-MAJOR (channel 0's whole timeline, then channel
	 * 1's) while the stored payload is interleaved. Rather than buffer a channel
	 * in RAM to reconcile the two — which is the allocation this path exists to
	 * avoid — each channel is spilled to its own bounded file and the
	 * interleaved payload is assembled one 64 KiB block at a time by reading
	 * matching windows back from the spills. Resident cost is O(block), not
	 * O(clip), and the spill files are deleted as soon as the entry publishes.
	 *
	 * There is deliberately no degraded fallback here: a clip too large for the
	 * cache is refused with an actionable error rather than parked in RAM.
	 */
	async ensureStreaming(
		options: EnsureProcessedAudioStreamOptions,
	): Promise<ProcessedAudioHandle> {
		assertStreamBounds({
			identity: options.identity,
			source: options.source,
			blockFrames: options.blockFrames,
		});
		const key = createProcessedAudioKey({ identity: options.identity });
		const cached = await this.get({ identity: options.identity });
		if (cached) return cached;

		const pending = this.inFlight.get(key);
		if (pending) {
			pending.waiters += 1;
			return await this.awaitRender({
				pending,
				cancellation: options.cancellation,
			});
		}

		const token: RenderToken = {
			controller: new AbortController(),
			invalidated: false,
		};
		const promise = this.streamRender({ options, key, token });
		const render: InFlightRender = { key, promise, waiters: 1, token };
		promise
			.catch(() => undefined)
			.finally(() => {
				if (this.inFlight.get(key) === render) this.inFlight.delete(key);
			});
		this.inFlight.set(key, render);
		return await this.awaitRender({
			pending: render,
			cancellation: options.cancellation,
		});
	}

	private async streamRender({
		options,
		key,
		token,
	}: {
		options: EnsureProcessedAudioStreamOptions;
		key: string;
		token: RenderToken;
	}): Promise<ProcessedAudioHandle> {
		const { identity, source } = options;
		const channelCount = identity.channelCount;
		const frameCount = source.frameCount;
		const identityText = describeProcessedAudioIdentity({ identity });
		const requiredBytes = totalBytesFor({
			identityLength: new TextEncoder().encode(identityText).length,
			channelCount,
			frameCount,
		});
		if (requiredBytes > this.byteBudget) {
			throw new ProcessedAudioStorageError({
				code: "exceeds-budget",
				message:
					`processed audio for ${identity.sourceId} needs ${requiredBytes} bytes ` +
					`(${frameCount} frames x ${channelCount} channels), more than the ${this.byteBudget}-byte cache budget; ` +
					`a streaming render holds no PCM in memory, so this clip needs a larger disk budget or a shorter trim`,
			});
		}
		const available = await this.storage.availableBytes();
		if (available !== null && available < requiredBytes + this.reserveBytes) {
			throw new ProcessedAudioStorageError({
				code: "insufficient-storage",
				message:
					`not enough free storage to cache the processed audio for ${identity.sourceId}: ` +
					`needs ${requiredBytes + this.reserveBytes} bytes including reserve, ${available} available`,
			});
		}
		const admission = this.admissionFor({ key, requiredBytes, identity });
		if (!admission.ok) {
			throw new ProcessedAudioStorageError({
				code: "exceeds-budget",
				message: admission.message,
			});
		}

		const createdAt = Date.now();
		await this.publishStreamed({
			key,
			identityText,
			channelCount,
			frameCount,
			sampleRate: identity.sampleRate,
			params: identity.noiseReduction,
			createdAt,
			source,
			blockFrames: options.blockFrames,
			onProgress: options.onProgress,
			token,
		});
		this.assertNotObsolete({ token });

		// Verify what actually landed: header, identity and shape. A streaming
		// render is published incrementally, so this is the one place that
		// proves the finished file is the entry it is about to be indexed as.
		const verified = await this.readHeader({ key, identity: identityText });
		if (
			!verified ||
			verified.meta.frameCount !== frameCount ||
			verified.meta.channelCount !== channelCount ||
			verified.meta.sampleRate !== identity.sampleRate
		) {
			await this.drop({ key });
			throw new ProcessedAudioRenderError(
				"processed audio: the published streaming file did not verify against its header",
			);
		}

		const entry: CacheEntry = {
			key,
			identityText,
			channelCount,
			sampleRate: identity.sampleRate,
			frameCount,
			createdAt,
			bytes: requiredBytes,
			payloadStart: headerBytesFor({
				identityLength: new TextEncoder().encode(identityText).length,
			}),
			// Never resident: the whole point of this path is that the clip was
			// never in memory. Ranged reads stream it back in blocks instead.
			pcm: null,
			lastUsed: ++this.useCounter,
			readers: 0,
		};
		this.entries.set(key, entry);
		await this.enforceBudgets({ keepKey: key });
		return this.handleFor({ entry });
	}

	private async publishStreamed({
		key,
		identityText,
		channelCount,
		frameCount,
		sampleRate,
		params,
		createdAt,
		source,
		blockFrames,
		onProgress,
		token,
	}: {
		key: string;
		identityText: string;
		channelCount: number;
		frameCount: number;
		sampleRate: number;
		params: NoiseReductionParams;
		createdAt: number;
		source: DenoisePcmSource;
		blockFrames?: number;
		onProgress?: (progress: DenoiseProgress) => void;
		token: RenderToken;
	}): Promise<void> {
		const spillKeys = Array.from(
			{ length: channelCount },
			(_, channel) => `${key}${STREAM_SPILL_SUFFIX}${channel}`,
		);
		const writers: ProcessedAudioWriter[] = [];
		let published = false;
		try {
			for (const spillKey of spillKeys) {
				writers.push(await this.storage.openWrite({ key: spillKey }));
			}
			const written = new Array<number>(channelCount).fill(0);
			const sink: DenoisePcmSink = {
				write: async ({ channel, startFrame, samples }) => {
					this.assertNotObsolete({ token });
					if (channel < 0 || channel >= channelCount) {
						throw new ProcessedAudioRenderError(
							`processed audio: renderer wrote channel ${channel}, outside 0..${channelCount - 1}`,
						);
					}
					if (startFrame !== written[channel]) {
						throw new ProcessedAudioRenderError(
							`processed audio: channel ${channel} arrived out of order (expected frame ${written[channel]}, got ${startFrame})`,
						);
					}
					if (!(samples instanceof Float32Array)) {
						throw new ProcessedAudioRenderError(
							"processed audio: renderer wrote a non-Float32Array window",
						);
					}
					if (written[channel] + samples.length > frameCount) {
						throw new ProcessedAudioRenderError(
							`processed audio: channel ${channel} wrote past the declared ${frameCount} frames`,
						);
					}
					written[channel] += samples.length;
					if (samples.length === 0) return;
					await writers[channel].write({ bytes: float32Bytes({ samples }) });
				},
			};

			await denoisePcmStreaming({
				source,
				sink,
				params,
				blockFrames,
				// The token's signal is what makes `invalidate` abort a streaming
				// render mid-flight; cancelling waiters are handled by awaitRender.
				cancellation: token.controller.signal,
				onProgress,
			});
			this.assertNotObsolete({ token });

			for (let channel = 0; channel < channelCount; channel++) {
				if (written[channel] !== frameCount) {
					throw new ProcessedAudioRenderError(
						`processed audio: channel ${channel} produced ${written[channel]} frames, expected ${frameCount}`,
					);
				}
				// Publish each spill atomically before it is read back.
				await writers[channel].close();
			}

			const framesPerBlock = Math.max(
				1,
				Math.floor(PROCESSED_AUDIO_BLOCK_BYTES / (channelCount * BYTES_PER_SAMPLE)),
			);
			const blockBytes = framesPerBlock * channelCount * BYTES_PER_SAMPLE;
			const block = new Uint8Array(blockBytes + BLOCK_CHECKSUM_BYTES);
			const blockView = new DataView(block.buffer);
			const channelBuffers = Array.from(
				{ length: channelCount },
				() => new Float32Array(framesPerBlock),
			);

			const final = await this.storage.openWrite({ key });
			try {
				await final.write({
					bytes: encodeHeader({
						identity: identityText,
						channelCount,
						sampleRate,
						frameCount,
						createdAt,
					}),
				});
				for (let start = 0; start < frameCount; start += framesPerBlock) {
					this.assertNotObsolete({ token });
					const frames = Math.min(framesPerBlock, frameCount - start);
					for (let channel = 0; channel < channelCount; channel++) {
						const bytes = await this.storage.read({
							key: spillKeys[channel],
							offset: start * BYTES_PER_SAMPLE,
							length: frames * BYTES_PER_SAMPLE,
						});
						if (!bytes || bytes.length !== frames * BYTES_PER_SAMPLE) {
							throw new ProcessedAudioRenderError(
								`processed audio: channel ${channel} spill is short at frame ${start}`,
							);
						}
						const data = new DataView(
							bytes.buffer,
							bytes.byteOffset,
							bytes.byteLength,
						);
						const buffered = channelBuffers[channel];
						for (let i = 0; i < frames; i++) {
							buffered[i] = data.getFloat32(i * BYTES_PER_SAMPLE, true);
						}
					}
					// Channel-major spills -> interleaved payload, one bounded
					// block at a time.
					let offset = 0;
					for (let frame = 0; frame < frames; frame++) {
						for (let channel = 0; channel < channelCount; channel++) {
							blockView.setFloat32(
								offset,
								channelBuffers[channel][frame],
								true,
							);
							offset += BYTES_PER_SAMPLE;
						}
					}
					blockView.setUint32(
						offset,
						checksum({ bytes: block, start: 0, end: offset }),
						true,
					);
					await final.write({
						bytes: block.subarray(0, offset + BLOCK_CHECKSUM_BYTES),
					});
				}
				this.assertNotObsolete({ token });
				await final.close();
				published = true;
			} catch (error) {
				await final.abort();
				await this.storage.remove({ key });
				throw error;
			}
		} finally {
			// Spills are transient: present only while a render is in flight, and
			// never indexed, so they can never be served as a clip.
			for (let channel = 0; channel < writers.length; channel++) {
				try {
					if (!published) await writers[channel].abort();
				} catch {
					// Aborting an already-settled writer is not an error here.
				}
				await this.storage.remove({ key: spillKeys[channel] });
			}
		}
	}
}

/**
 * Strict structural bounds for a streaming render. Every one of these is a
 * finite upper bound: an infinite or NaN block size would otherwise reach an
 * allocation, and an absurd frame count would wrap the 32-bit on-disk header.
 */
function assertStreamBounds({
	identity,
	source,
	blockFrames,
}: {
	identity: ProcessedAudioIdentity;
	source: DenoisePcmSource;
	blockFrames?: number;
}): void {
	const channelCount = identity.channelCount;
	if (
		!Number.isInteger(channelCount) ||
		channelCount < 1 ||
		channelCount > PROCESSED_AUDIO_MAX_CHANNELS
	) {
		throw new RangeError(
			`processed audio: identity must declare 1..${PROCESSED_AUDIO_MAX_CHANNELS} channels, received ${channelCount}`,
		);
	}
	if (source.channelCount !== channelCount) {
		throw new ProcessedAudioRenderError(
			`processed audio: identity declares ${channelCount} channels but the source has ${source.channelCount}`,
		);
	}
	const frameCount = source.frameCount;
	if (
		!Number.isInteger(frameCount) ||
		frameCount < 1 ||
		frameCount > PROCESSED_AUDIO_MAX_FRAMES
	) {
		throw new RangeError(
			`processed audio: source frame count must be an integer in 1..${PROCESSED_AUDIO_MAX_FRAMES}, received ${frameCount}`,
		);
	}
	if (!Number.isInteger(identity.sampleRate) || identity.sampleRate < 1) {
		throw new RangeError(
			`processed audio: sample rate must be a positive integer, received ${identity.sampleRate}`,
		);
	}
	if (blockFrames !== undefined) {
		if (!Number.isFinite(blockFrames) || !Number.isInteger(blockFrames)) {
			throw new RangeError(
				`processed audio: blockFrames must be a finite integer, received ${blockFrames}`,
			);
		}
		if (blockFrames < 1 || blockFrames > PROCESSED_AUDIO_MAX_BLOCK_FRAMES) {
			throw new RangeError(
				`processed audio: blockFrames must be in 1..${PROCESSED_AUDIO_MAX_BLOCK_FRAMES}, received ${blockFrames}`,
			);
		}
	}
}

/** Little-endian float32 bytes for a window, copied out of the caller's view. */
function float32Bytes({ samples }: { samples: Float32Array }): Uint8Array {
	const bytes = new Uint8Array(samples.length * BYTES_PER_SAMPLE);
	const view = new DataView(bytes.buffer);
	for (let i = 0; i < samples.length; i++) {
		view.setFloat32(i * BYTES_PER_SAMPLE, samples[i], true);
	}
	return bytes;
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
