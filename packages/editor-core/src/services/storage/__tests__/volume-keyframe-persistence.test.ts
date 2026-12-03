/**
 * D1 — a clip's volume envelope must survive SAVE/REOPEN and reach the EDL the
 * native exporter reads, not just the session that authored it.
 *
 * Same harness as transform-persistence-roundtrip.test.ts: the REAL
 * `storageService.saveProject()` / `loadProject()` pair with an in-memory
 * IndexedDB backend, then the real `buildEdl`, asserting the `volume` channel
 * and its keyframes are all still there.
 */

import { describe, expect, it, mock } from "bun:test";
import type { TProject } from "@/project/types";
import type { AudioElement } from "@/timeline/types";

const backingStore = new Map<string, unknown>();

class FakeIndexedDBAdapter {
	constructor(_options: unknown) {}

	async set({ key, value }: { key: string; value: unknown }): Promise<void> {
		backingStore.set(key, structuredClone(value));
	}

	async get(key: string): Promise<unknown> {
		const stored = backingStore.get(key);
		return stored === undefined ? undefined : structuredClone(stored);
	}

	async list(): Promise<string[]> {
		return [...backingStore.keys()];
	}
}

mock.module("../indexeddb-adapter", () => ({
	IndexedDBAdapter: FakeIndexedDBAdapter,
}));
mock.module("@/services/storage/migrations", () => ({
	migrations: [],
	runStorageMigrations: async () => {},
}));

const { StorageService } = await import("@/services/storage/service");
const storageService = new StorageService();
const { mediaTime, TICKS_PER_SECOND, ZERO_MEDIA_TIME } = await import("@/wasm");
const { DEFAULT_CANVAS_SIZE } = await import("@/canvas/sizes");
const { buildDefaultScene } = await import("@/timeline/scenes");
const { buildEdl } = await import("@/edl/build");
const fixture = await import("@/edl/__tests__/fixture");
const { generateUUID } = await import("@/utils/id");
const { resolveAnimationTarget } = await import("@/timeline/animation-targets");
const { upsertPathKeyframe } = await import("@/animation/keyframes");

const TPS = TICKS_PER_SECOND;

function audioClip(): AudioElement {
	const element: AudioElement = {
		id: "clip-audio",
		type: "audio",
		name: "tone.wav",
		mediaId: "asset-audio-1",
		sourceType: "upload",
		startTime: ZERO_MEDIA_TIME,
		duration: mediaTime({ ticks: 2 * TPS }),
		trimStart: ZERO_MEDIA_TIME,
		trimEnd: ZERO_MEDIA_TIME,
		params: { volume: 0, muted: false },
		animations: undefined,
	};

	const target = resolveAnimationTarget({ element, path: "volume" });
	if (!target) throw new Error("volume is not an animatable param");

	let animations = element.animations;
	for (const [ticks, db] of [
		[0, 0],
		[2 * TPS, -24],
	] as const) {
		animations = upsertPathKeyframe({
			animations,
			propertyPath: "volume",
			time: mediaTime({ ticks }),
			value: db,
			channelLayout: target.channelLayout,
			coerceValue: target.coerceValue,
			keyframeId: `volume-${ticks}`,
		});
	}
	return { ...element, animations };
}

function makeProject(element: AudioElement): TProject {
	const scene = buildDefaultScene({ name: "Main scene", isMain: true });
	// The default scene ships no audio track; add the one the clip lives on.
	scene.tracks.audio = [
		{
			id: "track-audio",
			name: "Audio",
			type: "audio",
			muted: false,
			elements: [element],
		},
	];
	return {
		metadata: {
			id: generateUUID(),
			name: "volume round-trip",
			duration: mediaTime({ ticks: 2 * TPS }),
			createdAt: new Date("2026-12-03T00:00:00.000Z"),
			updatedAt: new Date("2026-12-03T00:00:00.000Z"),
		},
		scenes: [scene],
		currentSceneId: scene.id,
		settings: {
			fps: { numerator: 30, denominator: 1 },
			canvasSize: { ...DEFAULT_CANVAS_SIZE },
			canvasSizeMode: "preset",
			lastCustomCanvasSize: null,
			originalCanvasSize: null,
			background: { type: "color", color: "#000000" },
		},
		version: 31,
	};
}

function exportVolumeChannel(project: TProject) {
	const edl = buildEdl({
		project,
		scene: project.scenes[0],
		mediaAssets: fixture.buildFixtureMediaAssets(),
		output: fixture.FIXTURE_OUTPUT,
		resolveAsset: fixture.fixtureAssetResolver,
	});
	const clip = edl.tracks
		.flatMap((track) => track.clips)
		.find((candidate) => candidate.clipId === "clip-audio");
	if (!clip) throw new Error("clip-audio missing from EDL");
	return clip.animations.find((channel) => channel.propertyPath === "volume");
}

describe("volume envelope survives save/reopen (D1)", () => {
	it("keeps every volume keyframe through the real save/load pair", async () => {
		const project = makeProject(audioClip());
		await storageService.saveProject({ project });
		const loaded = await storageService.loadProject({ id: project.metadata.id });

		expect(loaded).not.toBeNull();
		const element = loaded?.project.scenes[0].tracks.audio[0].elements[0];
		const channel = exportVolumeChannel(loaded!.project);
		expect(channel).toBeDefined();
		expect(channel?.keyframes.map((key) => [key.timeTicks, key.value])).toEqual([
			[0, 0],
			[2 * TPS, -24],
		]);
		expect(element?.params.volume).toBe(0);
	});

	it("emits the same volume channel before saving and after reopening", async () => {
		const project = makeProject(audioClip());
		const beforeSave = exportVolumeChannel(project);
		await storageService.saveProject({ project });
		const loaded = await storageService.loadProject({ id: project.metadata.id });

		expect(exportVolumeChannel(loaded!.project)).toEqual(beforeSave);
	});
});
