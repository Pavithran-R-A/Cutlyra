import { Window } from "happy-dom";

/**
 * Component-level regression tests for the EQ panel.
 *
 * These run against the real EqPanel/CcSlider components (happy-dom + React
 * Testing Library), not the pure EQ model. They pin the three interface
 * defects this branch fixes:
 *
 *  - the preset segment is derived from the element's params (including
 *    Custom), instead of always highlighting Flat;
 *  - the displayed params follow project state when the element changes
 *    (undo/redo or selecting another clip), instead of a stale local draft;
 *  - one slider gesture produces one undoable commit, while the live
 *    onChange path stays separate for preview/graph updates.
 */
const window = new Window({ url: "http://localhost/" });
const globals = globalThis as Record<string, unknown>;
globals.window = window;
globals.document = window.document;
globals.navigator = window.navigator;
globals.HTMLElement = window.HTMLElement;
globals.Element = window.Element;
globals.Node = window.Node;
globals.MutationObserver = window.MutationObserver;
globals.ResizeObserver = window.ResizeObserver;
globals.getComputedStyle = window.getComputedStyle.bind(window);

import { beforeEach, describe, expect, test, mock } from "bun:test";
import type { EditorCore } from "@cutlyra/editor-core";
import type { EqParams } from "@cutlyra/editor-core/audio/eq";
import type { ElementRef, TimelineElement } from "@cutlyra/editor-core/timeline";

type Commit = { ref: ElementRef; value: unknown };
const commits: Commit[] = [];

mock.module("../../editor/actions", () => ({
	setElementEq: ({ ref, value }: Commit) => {
		commits.push({ ref, value });
	},
}));

// Imported after the DOM globals are installed: Testing Library registers
// hooks at module load and needs `document` to already exist.
const { render, screen, fireEvent, cleanup } = await import("@testing-library/react");
const { EqPanel } = await import("./eq-panel");
const { CcSlider } = await import("../slider");

const ref: ElementRef = { trackId: "track-audio", elementId: "clip-audio" };

function isTimelineElement(value: unknown): value is TimelineElement {
	return typeof value === "object" && value !== null && "params" in value && "id" in value;
}

function elementWithEq({ eq, elementId = "clip-audio" }: { eq?: EqParams; elementId?: string }): TimelineElement {
	const candidate: unknown = {
		id: elementId,
		name: "Audio",
		type: "audio",
		params: { eq },
	};
	if (!isTimelineElement(candidate)) throw new Error("invalid element fixture");
	return candidate;
}

function isEditorCore(value: unknown): value is EditorCore {
	return typeof value === "object" && value !== null && "command" in value;
}

function fakeEditor(): EditorCore {
	const candidate: unknown = {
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

function checkedPreset(): string | null {
	for (const name of ["Flat", "Warm", "Bright", "Vocal", "Custom"]) {
		if (screen.getByRole("radio", { name }).getAttribute("aria-checked") === "true") return name;
	}
	return null;
}

beforeEach(() => {
	commits.length = 0;
	cleanup();
});

describe("EqPanel — preset selection follows params", () => {
	test("highlighting is derived from the element's actual EQ params", () => {
		render(
			<EqPanel
				editor={fakeEditor()}
				elementRef={ref}
				element={elementWithEq({ eq: { bass: 3, mid: -1, treble: -2, bypass: false } })}
				onClose={() => {}}
			/>,
		);
		expect(checkedPreset()).toBe("Warm");
		expect(screen.getByText("+3.0 dB")).toBeDefined();
		expect(screen.getByText("-1.0 dB")).toBeDefined();
		expect(screen.getByText("-2.0 dB")).toBeDefined();
	});

	test("non-preset params select Custom rather than falling back to Flat", () => {
		render(
			<EqPanel
				editor={fakeEditor()}
				elementRef={ref}
				element={elementWithEq({ eq: { bass: 1.5, mid: 0, treble: 0, bypass: false } })}
				onClose={() => {}}
			/>,
		);
		expect(checkedPreset()).toBe("Custom");
	});

	test("selecting a preset commits it and updates the highlighted segment", () => {
		render(
			<EqPanel editor={fakeEditor()} elementRef={ref} element={elementWithEq({})} onClose={() => {}} />,
		);
		expect(checkedPreset()).toBe("Flat");
		fireEvent.click(screen.getByRole("radio", { name: "Bright" }));
		expect(commits.at(-1)?.value).toEqual({ bass: -2, mid: 0, treble: 4, bypass: false });
		expect(checkedPreset()).toBe("Bright");
	});
});

describe("EqPanel — displayed params follow project state", () => {
	test("an element change (undo/redo or another clip) discards the in-flight draft", () => {
		const { rerender } = render(
			<EqPanel editor={fakeEditor()} elementRef={ref} element={elementWithEq({})} onClose={() => {}} />,
		);
		expect(screen.getAllByText("0.0 dB")).toHaveLength(3);

		// The panel commits a preset; project state changes afterwards.
		fireEvent.click(screen.getByRole("radio", { name: "Vocal" }));
		expect(commits.at(-1)?.value).toEqual({ bass: -1, mid: 3, treble: 1, bypass: false });

		// Project state changes underneath the panel (undo, or another clip).
		rerender(
			<EqPanel
				editor={fakeEditor()}
				elementRef={{ trackId: "track-audio", elementId: "clip-other" }}
				element={elementWithEq({ eq: { bass: 6, mid: 0, treble: 0, bypass: false }, elementId: "clip-other" })}
				onClose={() => {}}
			/>,
		);
		expect(screen.getByText("+6.0 dB")).toBeDefined();
		expect(checkedPreset()).toBe("Custom");
	});

	test("bypass commits a single normalized EQ value and highlights Custom", () => {
		render(
			<EqPanel editor={fakeEditor()} elementRef={ref} element={elementWithEq({})} onClose={() => {}} />,
		);
		fireEvent.click(screen.getByRole("button", { name: /Bypass/ }));
		expect(commits.at(-1)?.value).toEqual({ bass: 0, mid: 0, treble: 0, bypass: true });
		expect(checkedPreset()).toBe("Custom");
	});
});

describe("CcSlider — one undoable commit per gesture", () => {
	test("a keyboard step reports the live change and exactly one commit", () => {
		const changes: number[] = [];
		const committed: number[] = [];
		render(
			<CcSlider
				value={0}
				min={-12}
				max={12}
				step={0.5}
				onChange={(v) => changes.push(v)}
				onValueCommit={(v) => committed.push(v)}
				aria-label="Bass"
			/>,
		);
		const thumb = screen.getByRole("slider");
		fireEvent.keyDown(thumb, { key: "ArrowRight" });

		expect(changes).toEqual([0.5]);
		expect(committed).toEqual([0.5]);
	});
});
