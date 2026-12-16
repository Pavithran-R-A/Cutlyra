/**
 * Missing-media recovery UI contract: when a clip's media reference is gone,
 * the Edit panel's Replace action is relabelled "Relink media" and invokes
 * the repair callback. The engine-side repair is covered by
 * `replace-clip-media.test.ts`; this pins the user-facing entry point.
 */
import { installDom } from "../../test-support/install-dom";

installDom();

import { afterEach, describe, expect, test, mock } from "bun:test";
import type { EditorCore } from "@cutlyra/editor-core";
import type { TimelineElement } from "@cutlyra/editor-core/timeline";

const commits: unknown[] = [];
mock.module("../../editor/actions", () => ({
	setElementParam: ({ ref, key, value }: { ref: unknown; key: string; value: unknown }) => {
		commits.push({ ref, key, value });
	},
	FREEZE_HOLD_LIMITS: { min: 0.2, max: 10 },
}));

const { render, screen, fireEvent, cleanup } = await import("@testing-library/react");
const { EditPanel } = await import("./edit-panel");

function isEditorCore(value: unknown): value is EditorCore {
	return typeof value === "object" && value !== null && "command" in value;
}

function fakeEditor(): EditorCore {
	const candidate = {
		command: {
			canUndo: () => true,
			canRedo: () => false,
			undo: () => {},
			redo: () => {},
		},
	};
	if (!isEditorCore(candidate)) throw new Error("invalid editor fixture");
	return candidate;
}

function isTimelineElement(value: unknown): value is TimelineElement {
	return (
		typeof value === "object" &&
		value !== null &&
		"id" in value &&
		"type" in value &&
		"params" in value
	);
}

function videoElement(): TimelineElement {
	const candidate: unknown = {
		id: "clip-video",
		name: "intro.mp4",
		type: "video",
		mediaId: "missing-asset",
		startTime: 0,
		duration: 4 * 120_000,
		trimStart: 0,
		trimEnd: 0,
		params: {},
	};
	if (!isTimelineElement(candidate)) throw new Error("invalid element fixture");
	return candidate;
}

function renderPanel({
	replaceLabel,
	onReplace,
}: {
	replaceLabel?: string;
	onReplace: () => void;
}) {
	const noop = () => {};
	render(
		<EditPanel
			editor={fakeEditor()}
			elementRef={{ trackId: "track-main", elementId: "clip-video" }}
			element={videoElement()}
			onClose={noop}
			onSplit={noop}
			onDelete={noop}
			onDuplicate={noop}
			onSetSpeed={noop}
			onSetVolume={noop}
			onReplace={onReplace}
			{...(replaceLabel !== undefined ? { replaceLabel } : {})}
		/>,
	);
}

afterEach(() => {
	commits.length = 0;
	cleanup();
});

describe("EditPanel — missing-media relink", () => {
	test("shows Relink media and calls the repair callback", () => {
		let calls = 0;
		renderPanel({ replaceLabel: "Relink media", onReplace: () => (calls += 1) });
		const button = screen.getByRole("button", { name: "Relink media" });
		fireEvent.click(button);
		expect(calls).toBe(1);
	});

	test("defaults to Replace when the clip's media is present", () => {
		let calls = 0;
		renderPanel({ onReplace: () => (calls += 1) });
		const button = screen.getByRole("button", { name: "Replace" });
		fireEvent.click(button);
		expect(calls).toBe(1);
	});
});
