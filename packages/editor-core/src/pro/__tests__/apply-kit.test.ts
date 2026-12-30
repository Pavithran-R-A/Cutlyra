/**
 * Brand-kit application, driven through the REAL editor.
 *
 * The pure projection in `brand-kit.test.ts` proves the maths; this file proves
 * the wiring the user actually touches: the selection is read from
 * `EditorCore`, only text clips are written, unknown params survive, the write
 * is a single undo step for a multi-clip selection, and undo/redo behave.
 */

// First import: installs the wasm stub before `@/wasm` evaluates.
import "@/test-support/wasm-stub";

import { afterEach, describe, expect, test } from "bun:test";
import { EditorCore } from "@/core";
import { buildFixtureProject } from "@/edl/__tests__/fixture";
import { createBrandKit } from "@/pro/brand-kit";
import { applyKitToSelection, selectedTextElementRefs } from "@/pro/apply-kit";
import { buildDefaultScene } from "@/timeline/scenes";
import type { SceneTracks, TextElement, TextTrack, VideoElement, VideoTrack } from "@/timeline";
import { ZERO_MEDIA_TIME, mediaTime } from "@/wasm";

const kit = createBrandKit({
	id: "kit-1",
	name: "Brand A",
	fontFamily: "Inter",
	color: "#0f62fe",
	backgroundColor: "#000000",
	now: 1,
});

const kitNoPlate = createBrandKit({
	id: "kit-2",
	name: "Brand B",
	fontFamily: "Albert Sans",
	color: "#ff0000",
	now: 2,
});

function textElement({ id, params }: { id: string; params?: Record<string, string> }): TextElement {
	return {
		id,
		name: id,
		type: "text",
		startTime: ZERO_MEDIA_TIME,
		duration: mediaTime({ ticks: 120_000 }),
		trimStart: ZERO_MEDIA_TIME,
		trimEnd: ZERO_MEDIA_TIME,
		params: { text: "Hello", fontSize: 48, ...(params ?? {}) },
	};
}

function videoElement({ id }: { id: string }): VideoElement {
	return {
		id,
		name: id,
		type: "video",
		mediaId: "media-1",
		startTime: ZERO_MEDIA_TIME,
		duration: mediaTime({ ticks: 120_000 }),
		trimStart: ZERO_MEDIA_TIME,
		trimEnd: ZERO_MEDIA_TIME,
		params: {},
	};
}

type Harness = { editor: EditorCore; tracks: SceneTracks };

function harness(): Harness {
	EditorCore.reset();
	const editor = EditorCore.getInstance();
	editor.project.setActiveProject({ project: buildFixtureProject() });

	const textTrack: TextTrack = {
		id: "track-text",
		name: "Text 1",
		type: "text",
		hidden: false,
		elements: [textElement({ id: "text-a" }), textElement({ id: "text-b" })],
	};
	const videoTrack: VideoTrack = {
		id: "track-video",
		name: "Video 1",
		type: "video",
		muted: false,
		hidden: false,
		elements: [videoElement({ id: "video-a" })],
	};
	const scene = {
		...buildDefaultScene({ name: "Main scene", isMain: true }),
		id: "scene-apply-kit",
		tracks: { overlay: [textTrack], main: videoTrack, audio: [] },
	};
	editor.scenes.initializeScenes({ scenes: [scene], currentSceneId: scene.id });
	return { editor, tracks: editor.scenes.getActiveScene().tracks };
}

function textParams({ editor, id }: { editor: EditorCore; id: string }): Record<string, unknown> {
	const track = editor.scenes
		.getActiveScene()
		.tracks.overlay.find((t) => t.id === "track-text");
	const element = track?.elements.find((e) => e.id === id);
	if (!element) throw new Error(`missing text element ${id}`);
	return element.params;
}

describe("brand kit application", () => {
	afterEach(() => {
		EditorCore.reset();
	});

	test("writes the kit's keys onto the selected text clip", () => {
		const { editor } = harness();
		editor.selection.setSelectedElements({
			elements: [{ trackId: "track-text", elementId: "text-a" }],
		});

		const result = applyKitToSelection({ kit, editor });

		expect(result).toEqual({ status: "applied", applied: 1 });
		const params = textParams({ editor, id: "text-a" });
		expect(params.fontFamily).toBe("Inter");
		expect(params.color).toBe("#0f62fe");
		expect(params["background.enabled"]).toBe(true);
		expect(params["background.color"]).toBe("#000000");
	});

	test("preserves params the kit does not own", () => {
		const { editor } = harness();
		editor.selection.setSelectedElements({
			elements: [{ trackId: "track-text", elementId: "text-a" }],
		});

		applyKitToSelection({ kit, editor });

		const params = textParams({ editor, id: "text-a" });
		expect(params.text).toBe("Hello");
		expect(params.fontSize).toBe(48);
	});

	test("a kit without a plate does not invent a background", () => {
		const { editor } = harness();
		editor.selection.setSelectedElements({
			elements: [{ trackId: "track-text", elementId: "text-a" }],
		});

		applyKitToSelection({ kit: kitNoPlate, editor });

		const params = textParams({ editor, id: "text-a" });
		expect(params["background.enabled"]).toBeUndefined();
		expect(params["background.color"]).toBeUndefined();
	});

	test("multi-clip apply is ONE undo step that restores every clip", () => {
		const { editor } = harness();
		editor.selection.setSelectedElements({
			elements: [
				{ trackId: "track-text", elementId: "text-a" },
				{ trackId: "track-text", elementId: "text-b" },
			],
		});

		const result = applyKitToSelection({ kit, editor });
		expect(result).toEqual({ status: "applied", applied: 2 });

		editor.command.undo();

		expect(textParams({ editor, id: "text-a" }).fontFamily).toBeUndefined();
		expect(textParams({ editor, id: "text-b" }).fontFamily).toBeUndefined();
	});

	test("redo re-applies the kit", () => {
		const { editor } = harness();
		editor.selection.setSelectedElements({
			elements: [{ trackId: "track-text", elementId: "text-a" }],
		});
		applyKitToSelection({ kit, editor });
		editor.command.undo();

		editor.command.redo();

		expect(textParams({ editor, id: "text-a" }).color).toBe("#0f62fe");
	});

	test("the apply notifies listeners, which is what repaints the timeline", () => {
		const { editor } = harness();
		editor.selection.setSelectedElements({
			elements: [{ trackId: "track-text", elementId: "text-a" }],
		});
		let notifications = 0;
		const unsubscribe = editor.timeline.subscribe(() => {
			notifications += 1;
		});

		applyKitToSelection({ kit, editor });
		unsubscribe();

		expect(notifications).toBeGreaterThan(0);
	});

	test("a video-only selection applies nothing and writes nothing", () => {
		const { editor } = harness();
		editor.selection.setSelectedElements({
			elements: [{ trackId: "track-video", elementId: "video-a" }],
		});

		const result = applyKitToSelection({ kit, editor });

		expect(result).toEqual({ status: "no-text-selection", applied: 0 });
		expect(selectedTextElementRefs({ editor })).toEqual([]);
	});

	test("a mixed selection styles only the text clips", () => {
		const { editor } = harness();
		editor.selection.setSelectedElements({
			elements: [
				{ trackId: "track-video", elementId: "video-a" },
				{ trackId: "track-text", elementId: "text-b" },
			],
		});

		const result = applyKitToSelection({ kit, editor });

		expect(result).toEqual({ status: "applied", applied: 1 });
		expect(textParams({ editor, id: "text-b" }).fontFamily).toBe("Inter");
		const video = editor.scenes
			.getActiveScene()
			.tracks.main.elements.find((e) => e.id === "video-a");
		expect(Object.keys(video?.params ?? {})).toEqual([]);
	});

	test("an empty selection is reported, not treated as a failure", () => {
		const { editor } = harness();
		editor.selection.setSelectedElements({ elements: [] });

		expect(applyKitToSelection({ kit, editor })).toEqual({
			status: "no-selection",
			applied: 0,
		});
	});

	test("the panel's enablement check agrees with the command", () => {
		const { editor } = harness();
		editor.selection.setSelectedElements({
			elements: [{ trackId: "track-text", elementId: "text-a" }],
		});
		expect(selectedTextElementRefs({ editor }).length).toBe(1);

		editor.selection.setSelectedElements({ elements: [] });
		expect(selectedTextElementRefs({ editor })).toEqual([]);
	});
});
