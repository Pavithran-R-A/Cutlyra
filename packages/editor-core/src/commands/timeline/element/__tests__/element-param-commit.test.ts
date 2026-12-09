/**
 * The noise-reduction panel's toggle is a single engine write:
 * `setElementNoiseReduction` (mobile-ui) → `UpdateElementsCommand` with a
 * `params.noiseReduction` patch. Nothing pinned that seam with the REAL
 * engine: the panel's component tests replace the commit module, and the
 * export suites build EDLs directly, so a write that silently missed the
 * element would have stayed invisible until a device run.
 *
 * These tests drive the real `EditorCore` and the real command, and assert the
 * three things the panel depends on: the element's params carry the setting,
 * the timeline notifies (that notification is what re-renders `useEditor`,
 * `useSelectedElement` and therefore the panel), and undo puts the untreated
 * params back.
 */

// First import: installs the wasm stub before `@/wasm` evaluates.
import "@/test-support/wasm-stub";

import { afterEach, describe, expect, test } from "bun:test";
import { EditorCore } from "@/core";
import { buildDefaultScene } from "@/timeline/scenes";
import { buildFixtureProject } from "@/edl/__tests__/fixture";
import { UpdateElementsCommand } from "@/commands/timeline/element/update-elements";
import type { AudioElement, AudioTrack, ElementRef } from "@/timeline";
import { ZERO_MEDIA_TIME, mediaTime } from "@/wasm";

type Harness = { editor: EditorCore; ref: ElementRef };

function harness(): Harness {
	EditorCore.reset();
	const editor = EditorCore.getInstance();

	const project = buildFixtureProject();
	editor.project.setActiveProject({ project });

	const scene = {
		...buildDefaultScene({ name: "Main scene", isMain: true }),
		id: "scene-param-commit",
	};
	const element: AudioElement = {
		id: "clip-noise",
		name: "voice.wav",
		type: "audio",
		sourceType: "library",
		sourceUrl: "https://example.test/voice.wav",
		startTime: ZERO_MEDIA_TIME,
		duration: mediaTime({ ticks: 120_000 }),
		trimStart: ZERO_MEDIA_TIME,
		trimEnd: ZERO_MEDIA_TIME,
		params: {},
	};
	const track: AudioTrack = {
		id: "track-audio",
		name: "Audio 1",
		type: "audio",
		elements: [element],
		muted: false,
	};
	scene.tracks.audio = [track];
	editor.scenes.initializeScenes({ scenes: [scene], currentSceneId: scene.id });

	return { editor, ref: { trackId: track.id, elementId: element.id } };
}

function elementParams({ editor, ref }: Harness): Record<string, unknown> {
	const element = editor.scenes
		.getActiveScene()
		.tracks.audio.find((track) => track.id === ref.trackId)
		?.elements.find((candidate) => candidate.id === ref.elementId);
	if (!element) throw new Error("the fixture clip disappeared");
	return element.params as Record<string, unknown>;
}

function commitNoiseReduction({
	editor,
	ref,
	value,
}: Harness & { value: unknown }): void {
	const element = editor.scenes
		.getActiveScene()
		.tracks.audio.find((track) => track.id === ref.trackId)
		?.elements.find((candidate) => candidate.id === ref.elementId);
	if (!element) throw new Error("the fixture clip disappeared");
	editor.command.execute({
		command: new UpdateElementsCommand({
			updates: [
				{
					trackId: ref.trackId,
					elementId: ref.elementId,
					patch: {
						// One confined cast, mirroring the panel's own write: the
						// engine stores noise reduction as an object param.
						params: {
							...element.params,
							noiseReduction: { enabled: true, strengthDb: 12 },
						} as unknown as typeof element.params,
					},
				},
			],
		}),
	});
}

describe("noise-reduction commit", () => {
	afterEach(() => {
		EditorCore.reset();
	});

	test("the setting reaches the selected clip's params", () => {
		const state = harness();
		expect(elementParams(state).noiseReduction).toBeUndefined();

		commitNoiseReduction({ ...state, value: null });

		expect(elementParams(state).noiseReduction).toEqual({
			enabled: true,
			strengthDb: 12,
		});
	});

	test("the write notifies, which is what re-renders the panel", () => {
		const state = harness();
		let notifications = 0;
		const unsubscribe = state.editor.timeline.subscribe(() => {
			notifications += 1;
		});

		commitNoiseReduction({ ...state, value: null });
		unsubscribe();

		expect(notifications).toBeGreaterThan(0);
	});

	test("undo restores the untreated params", () => {
		const state = harness();
		commitNoiseReduction({ ...state, value: null });
		expect(elementParams(state).noiseReduction).toBeDefined();

		state.editor.command.undo();

		expect(elementParams(state).noiseReduction).toBeUndefined();
	});

	test("redo puts the setting back", () => {
		const state = harness();
		commitNoiseReduction({ ...state, value: null });
		state.editor.command.undo();

		state.editor.command.redo();

		expect(elementParams(state).noiseReduction).toEqual({
			enabled: true,
			strengthDb: 12,
		});
	});
});
