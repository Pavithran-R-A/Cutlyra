import { Window } from "happy-dom";

/**
 * Component-level regression tests for the Android noise-reduction panel.
 *
 * These pin the interface contracts the mission calls out, against the real
 * panel/slider/toggle components:
 *
 *  - enabling and strength changes commit ONE normalized engine value;
 *  - the status line is the engine's per-clip state, and a state belonging to
 *    another clip can never render here (stale-callback guard);
 *  - Cancel is offered while work is running and calls the engine's cancel;
 *  - a failure shows the actionable message and offers Retry;
 *  - "Hold for original" previews the bypass and discards it on release, so a
 *    comparison never reaches the persisted project.
 */
// Bun runs every test file in ONE process, so `@testing-library/react` and
// react-dom are shared with the other DOM test in this package. Replacing the
// globals a second time leaves React bound to the first window while queries
// look at the second one (renders then appear empty). Install the DOM only if
// it is not already there.
const globals = globalThis as Record<string, unknown>;
if (typeof globals.document === "undefined") {
	const window = new Window({ url: "http://localhost/" });
	globals.window = window;
	globals.document = window.document;
	globals.navigator = window.navigator;
	globals.HTMLElement = window.HTMLElement;
	globals.Element = window.Element;
	globals.Node = window.Node;
	globals.MutationObserver = window.MutationObserver;
	globals.ResizeObserver = window.ResizeObserver;
	globals.getComputedStyle = window.getComputedStyle.bind(window);
}

import { beforeEach, describe, expect, test, mock } from "bun:test";
import type { EditorCore } from "@cutlyra/editor-core";
import type { NoiseReductionProcessingState } from "@cutlyra/editor-core/audio/noise-reduction-status";
import type { ElementRef, TimelineElement } from "@cutlyra/editor-core/timeline";

type Commit = { ref: ElementRef; value: unknown };
const commits: Commit[] = [];

// A dedicated module, not `../../editor/actions`: Bun mocks modules for the
// whole process, and the EQ panel's tests mock the shared actions module.
mock.module("./noise-reduction-commit", () => ({
	commitNoiseReduction: ({ ref, value }: Commit) => {
		commits.push({ ref, value });
	},
}));

const { render, screen, fireEvent, cleanup, act } = await import(
	"@testing-library/react"
);
const { NoiseReductionPanel } = await import("./noise-reduction-panel");

const ref: ElementRef = { trackId: "track-audio", elementId: "clip-audio" };

function isTimelineElement(value: unknown): value is TimelineElement {
	return typeof value === "object" && value !== null && "params" in value && "id" in value;
}

function elementWithNoiseReduction({
	noiseReduction,
	elementId = "clip-audio",
}: {
	noiseReduction?: { enabled: boolean; strengthDb: number };
	elementId?: string;
}): TimelineElement {
	const candidate: unknown = {
		id: elementId,
		name: "Audio",
		type: "audio",
		params: { noiseReduction },
	};
	if (!isTimelineElement(candidate)) throw new Error("invalid element fixture");
	return candidate;
}

type Call = { name: string; elementId: string };
const audioCalls: Call[] = [];
let listeners: Array<(state: NoiseReductionProcessingState & { elementId: string }) => void> = [];
const IDLE_STATE: NoiseReductionProcessingState = {
	status: "idle",
	progress: 0,
	pass: null,
	error: null,
	generation: 0,
};
// The panel reads state through useSyncExternalStore, so the fake engine has to
// behave like the real one: publish a new snapshot per clip and notify.
let states = new Map<string, NoiseReductionProcessingState>();
type PreviewArg = {
	updates: Array<{ updates: { params: Record<string, unknown> } }>;
};
const previewCalls: PreviewArg[] = [];
let discardCount = 0;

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
		timeline: {
			previewElements: (args: PreviewArg) => {
				previewCalls.push(args);
			},
			discardPreview: () => {
				discardCount += 1;
			},
		},
		audio: {
			getNoiseReductionStatus: ({ elementId }: { elementId: string }) =>
				states.get(elementId) ?? IDLE_STATE,
			subscribeNoiseReduction: (
				listener: (state: NoiseReductionProcessingState & { elementId: string }) => void,
			) => {
				listeners.push(listener);
				return () => {
					listeners = listeners.filter((entry) => entry !== listener);
				};
			},
			prepareNoiseReduction: ({ elementId }: { elementId: string }) => {
				audioCalls.push({ name: "prepare", elementId });
				return Promise.resolve();
			},
			cancelNoiseReduction: ({ elementId }: { elementId: string }) => {
				audioCalls.push({ name: "cancel", elementId });
			},
			retryNoiseReduction: ({ elementId }: { elementId: string }) => {
				audioCalls.push({ name: "retry", elementId });
				return Promise.resolve();
			},
			resetNoiseReduction: ({ elementId }: { elementId: string }) => {
				audioCalls.push({ name: "reset", elementId });
			},
		},
	};
	if (!isEditorCore(candidate)) throw new Error("invalid editor fixture");
	return candidate;
}

function emit({
	state,
	elementId = "clip-audio",
}: {
	state: NoiseReductionProcessingState;
	elementId?: string;
}) {
	act(() => {
		states.set(elementId, state);
		for (const listener of listeners) listener({ elementId, ...state });
	});
}

beforeEach(() => {
	commits.length = 0;
	audioCalls.length = 0;
	previewCalls.length = 0;
	discardCount = 0;
	listeners = [];
	states = new Map();
	cleanup();
});

describe("NoiseReductionPanel — enable and strength", () => {
	test("toggling the feature commits one enabled value and starts processing", () => {
		render(
			<NoiseReductionPanel
				editor={fakeEditor()}
				elementRef={ref}
				element={elementWithNoiseReduction({})}
				onClose={() => {}}
			/>,
		);
		fireEvent.click(screen.getByRole("button", { name: /Noise reduction/ }));

		expect(commits).toHaveLength(1);
		expect(commits[0]?.value).toEqual({ enabled: true, strengthDb: 12 });
		expect(audioCalls).toEqual([{ name: "prepare", elementId: "clip-audio" }]);
	});

	test("a keyboard strength step shows the live value and commits exactly once", () => {
		render(
			<NoiseReductionPanel
				editor={fakeEditor()}
				elementRef={ref}
				element={elementWithNoiseReduction({
					noiseReduction: { enabled: true, strengthDb: 12 },
				})}
				onClose={() => {}}
			/>,
		);
		fireEvent.keyDown(screen.getByRole("slider"), { key: "ArrowRight" });

		expect(commits).toHaveLength(1);
		expect(commits[0]?.value).toEqual({ enabled: true, strengthDb: 13 });
		expect(screen.getByText("13 dB")).toBeDefined();
	});

	test("disabling cancels and clears the processing state", () => {
		render(
			<NoiseReductionPanel
				editor={fakeEditor()}
				elementRef={ref}
				element={elementWithNoiseReduction({
					noiseReduction: { enabled: true, strengthDb: 8 },
				})}
				onClose={() => {}}
			/>,
		);
		fireEvent.click(screen.getByRole("button", { name: /Noise reduction/ }));

		expect(commits.at(-1)?.value).toEqual({ enabled: false, strengthDb: 8 });
		expect(audioCalls.map((call) => call.name)).toEqual(["cancel", "reset"]);
	});
});

describe("NoiseReductionPanel — processing state", () => {
	test("progress from the engine is shown and reaches 100 % only when ready", () => {
		render(
			<NoiseReductionPanel
				editor={fakeEditor()}
				elementRef={ref}
				element={elementWithNoiseReduction({
					noiseReduction: { enabled: true, strengthDb: 12 },
				})}
				onClose={() => {}}
			/>,
		);
		emit({
			state: { status: "processing", progress: 0.42, pass: 1, error: null, generation: 2 },
		});
		expect(screen.getByText("Processing…")).toBeDefined();
		expect(screen.getByText("42%")).toBeDefined();
		expect(
			screen.getByRole("progressbar").getAttribute("aria-valuenow"),
		).toBe("42");

		emit({
			state: { status: "ready", progress: 1, pass: 2, error: null, generation: 2 },
		});
		expect(screen.getByText("Processed")).toBeDefined();
		expect(screen.getByText("100%")).toBeDefined();
	});

	test("a state belonging to another clip is ignored", () => {
		render(
			<NoiseReductionPanel
				editor={fakeEditor()}
				elementRef={ref}
				element={elementWithNoiseReduction({
					noiseReduction: { enabled: true, strengthDb: 12 },
				})}
				onClose={() => {}}
			/>,
		);
		emit({
			state: {
				status: "processing",
				progress: 0.7,
				pass: 2,
				error: null,
				generation: 3,
			},
			elementId: "clip-other",
		});
		expect(screen.getByText("Not processed")).toBeDefined();
		expect(screen.getByText("0%")).toBeDefined();
	});

	test("Cancel is offered while processing and retry after a failure", () => {
		render(
			<NoiseReductionPanel
				editor={fakeEditor()}
				elementRef={ref}
				element={elementWithNoiseReduction({
					noiseReduction: { enabled: true, strengthDb: 12 },
				})}
				onClose={() => {}}
			/>,
		);
		emit({
			state: { status: "processing", progress: 0.1, pass: 1, error: null, generation: 4 },
		});
		fireEvent.click(screen.getByRole("button", { name: /Cancel/ }));
		expect(audioCalls).toEqual([{ name: "cancel", elementId: "clip-audio" }]);

		emit({
			state: {
				status: "failed",
				progress: 0.1,
				pass: null,
				error:
					"Not enough memory to process this clip. Retry after closing other projects.",
				generation: 5,
			},
		});
		expect(
			screen.getByText(
				"Not enough memory to process this clip. Retry after closing other projects.",
			),
		).toBeDefined();
		fireEvent.click(screen.getByRole("button", { name: /Retry/ }));
		expect(audioCalls.at(-1)).toEqual({ name: "retry", elementId: "clip-audio" });
	});
});

describe("NoiseReductionPanel — A/B comparison", () => {
	test("hold previews the bypassed clip and release discards the preview", () => {
		render(
			<NoiseReductionPanel
				editor={fakeEditor()}
				elementRef={ref}
				element={elementWithNoiseReduction({
					noiseReduction: { enabled: true, strengthDb: 12 },
				})}
				onClose={() => {}}
			/>,
		);
		const button = screen.getByRole("button", { name: /Hold for original/ });
		fireEvent.pointerDown(button);

		expect(previewCalls).toHaveLength(1);
		expect(previewCalls[0]?.updates[0]?.updates.params.noiseReduction).toEqual({
			enabled: false,
			strengthDb: 12,
		});
		// The comparison is a preview only: nothing was committed.
		expect(commits).toHaveLength(0);
		expect(screen.getByRole("button", { name: "Original" })).toBeDefined();

		fireEvent.pointerUp(screen.getByRole("button", { name: "Original" }));
		expect(discardCount).toBe(1);
		expect(screen.getByRole("button", { name: /Hold for original/ })).toBeDefined();
	});
});
