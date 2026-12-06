/**
 * Browser harness for the REAL OPFS-backed processed-audio storage.
 *
 * The Bun tests use the in-memory adapter, which cannot prove that the file
 * format, ranged reads, atomic publication or recovery behave on an actual
 * `FileSystemDirectoryHandle`. This module is bundled for the browser and
 * inlined into `qa-evidence/opfs-smoke.html`; the page exposes its result on
 * `window.__OPFS_RESULT__` so the run can be inspected from the preview.
 */
import {
	ProcessedAudioCache,
	ProcessedAudioCorruptError,
	type ProcessedAudioIdentity,
	createOpfsProcessedAudioStorage,
} from "../src/audio/processed-audio-cache";

interface SmokeResult {
	ok: boolean;
	checks: Array<{ name: string; ok: boolean; detail: string }>;
	error?: string;
}

const DIRECTORY = "cutlyra-opfs-smoke";

function identity(overrides: Partial<ProcessedAudioIdentity> = {}): ProcessedAudioIdentity {
	return {
		sourceId: "smoke-asset",
		contentRevision: "smoke-revision-1",
		trimStartSample: 0,
		trimEndSample: 300_000,
		sampleRate: 48000,
		channelCount: 2,
		noiseReduction: { enabled: true, strengthDb: 12 },
		retimeFingerprint: "none",
		reverse: false,
		...overrides,
	};
}

function makeSamples({ frames, channels }: { frames: number; channels: number }): Float32Array[] {
	return Array.from({ length: channels }, (_, channel) => {
		const data = new Float32Array(frames);
		let state = (0x1234_5678 + channel) >>> 0;
		for (let i = 0; i < frames; i++) {
			state = (1664525 * state + 1013904223) >>> 0;
			data[i] = ((state / 0xffff_ffff) * 2 - 1) * 0.1;
		}
		return data;
	});
}

async function run(): Promise<SmokeResult> {
	const checks: SmokeResult["checks"] = [];
	const record = ({ name, ok, detail }: { name: string; ok: boolean; detail: string }) => {
		checks.push({ name, ok, detail });
	};

	const storage = createOpfsProcessedAudioStorage({ directoryName: DIRECTORY });
	for (const key of await storage.list()) await storage.remove({ key });
	record({
		name: "opfs-available",
		ok: typeof navigator.storage?.getDirectory === "function",
		detail: `getDirectory=${typeof navigator.storage?.getDirectory}`,
	});

	const frames = 300_000;
	const samples = makeSamples({ frames, channels: 2 });
	const renderer = async ({ samples: input }: { samples: Float32Array[] }) =>
		input.map((channel) => new Float32Array(channel));
	const cache = new ProcessedAudioCache({
		storage,
		renderer,
		residentThresholdBytes: 0,
		byteBudget: 256 * 1024 * 1024,
	});

	const handle = await cache.ensure({ identity: identity(), samples });
	record({
		name: "publishes",
		ok: handle.persisted && handle.frameCount === frames,
		detail: `persisted=${handle.persisted} frames=${handle.frameCount}`,
	});

	const window = await handle.read({ startFrame: 250_000, frameCount: 500 });
	let mismatch = -1;
	for (let i = 0; i < 500; i++) {
		if (window[0][i] !== samples[0][250_000 + i] || window[1][i] !== samples[1][250_000 + i]) {
			mismatch = i;
			break;
		}
	}
	record({
		name: "ranged-read-exact",
		ok: window[0].length === 500 && mismatch === -1,
		detail: `length=${window[0].length} firstMismatch=${mismatch}`,
	});

	const firstTail = await handle.read({ startFrame: frames - 3 });
	record({
		name: "clamps-at-end",
		ok: firstTail[0].length === 3,
		detail: `length=${firstTail[0].length}`,
	});

	const files = await storage.list();
	const size = files[0] ? await storage.size({ key: files[0] }) : null;
	record({
		name: "one-file-published",
		ok: files.length === 1 && size !== null && size > 0,
		detail: `files=${files.length} size=${size}`,
	});

	// Corrupt one payload byte on the real file, then confirm the block
	// checksum refuses it and the entry is deleted.
	const key = handle.key;
	const bytes = await storage.read({ key });
	if (bytes) {
		bytes[bytes.length - 40] = bytes[bytes.length - 40] ^ 0xff;
		await storage.write({ key, bytes });
	}
	let corrupt: unknown;
	try {
		// The corrupted byte is in the LAST block, so the read has to cover it:
		// a window at the start of the clip legitimately never touches it.
		await handle.read({ startFrame: frames - 64, frameCount: 64 });
	} catch (error) {
		corrupt = error;
	}
	record({
		name: "detects-corruption",
		ok: corrupt instanceof ProcessedAudioCorruptError,
		detail: `${corrupt instanceof Error ? corrupt.name : String(corrupt)} files=${(await storage.list()).length}`,
	});

	// Recovery on a fresh instance adopts a good file written by this one.
	const second = identity({ noiseReduction: { enabled: true, strengthDb: 18 } });
	await cache.invalidate({ identity: identity() });
	const published = await cache.ensure({ identity: second, samples });
	const recoveredCache = new ProcessedAudioCache({ storage, renderer });
	const recovered = await recoveredCache.recover();
	const adopted = await recoveredCache.get({ identity: second });
	const adoptedWindow = adopted
		? await adopted.read({ startFrame: 1000, frameCount: 32 })
		: null;
	record({
		name: "recovers",
		ok:
			recovered.adopted === 1 &&
			adopted !== null &&
			adoptedWindow !== null &&
			adoptedWindow[0][0] === samples[0][1000],
		detail: `adopted=${recovered.adopted} discarded=${recovered.discarded} published=${published.persisted}`,
	});

	await cache.invalidate({ identity: second });
	record({
		name: "cleanup",
		ok: (await storage.list()).length === 0,
		detail: `files=${(await storage.list()).length}`,
	});

	return { ok: checks.every((check) => check.ok), checks };
}

run()
	.then((result) => {
		(globalThis as { __OPFS_RESULT__?: SmokeResult }).__OPFS_RESULT__ = result;
	})
	.catch((error: unknown) => {
		(globalThis as { __OPFS_RESULT__?: SmokeResult }).__OPFS_RESULT__ = {
			ok: false,
			checks: [],
			error: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
		};
	});
