/**
 * D-047 / D-048 regression guard: the trim handles are focusable sliders, so
 * they must be operable from the keyboard and announce a distinct value, and
 * the trim duration readout must actually be visible.
 *
 * Before D-047 both handles were `role="slider"` with `tabIndex={0}` but no
 * `aria-valuemin`/`aria-valuemax` and no key handler at all: they took focus
 * and ignored every key, which is a WCAG 2.1.1 (Level A) failure and also left
 * TalkBack's adjust gesture with nothing behind it.
 *
 * Before D-048 `.cc-timeline__trim-readout` was `top: -22px` inside
 * `.cc-timeline__clip`, which set `overflow: hidden`, so the readout was
 * clipped away entirely - while also clipping half of each overhanging trim
 * handle.
 */
import { installDom } from "../../test-support/install-dom";

installDom();

import { afterEach, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const { cleanup, fireEvent, render, screen } = await import(
	"@testing-library/react"
);
const { TimelineClip, MIN_CLIP_DURATION_SEC } = await import(
	"./timeline-clip"
);

afterEach(() => {
	cleanup();
});

const CLIP_DURATION_SEC = 11.2;

const clip = {
	id: "clip-1",
	trackId: "track-1",
	kind: "video" as const,
	name: "1000219589.mp4",
	startSec: 0,
	durationSec: CLIP_DURATION_SEC,
	colorHue: 200,
};

type TrimEdge = "start" | "end";

type TrimParams = {
	clipId: string;
	trackId: string;
	edge: TrimEdge;
	boundarySec: number;
};

const makeTrimMock = () => mock((_params: TrimParams) => {});

function renderClip({
	effectiveStartSec = 0,
	onTrimCommit = makeTrimMock(),
	onTrimPreview = makeTrimMock(),
}: {
	effectiveStartSec?: number;
	onTrimCommit?: ReturnType<typeof makeTrimMock>;
	onTrimPreview?: ReturnType<typeof makeTrimMock>;
} = {}) {
	const duration = CLIP_DURATION_SEC - effectiveStartSec;
	render(
		<TimelineClip
			clip={clip}
			effectiveStartSec={effectiveStartSec}
			effectiveDurationSec={duration}
			pixelsPerSecond={40}
			viewStartSec={0}
			viewEndSec={12}
			isSelected={true}
			onSelect={mock((_params: { clipId: string }) => {})}
			onTrimPreview={onTrimPreview}
			onTrimCommit={onTrimCommit}
			minStartBoundSec={0}
			maxEndBoundSec={CLIP_DURATION_SEC}
			snapTargets={[]}
			snapThresholdSec={0.1}
		/>,
	);
	return { onTrimCommit, onTrimPreview };
}

describe("D-047 trim handle keyboard operation", () => {
	test("each handle exposes a bounded value with a distinct, edge-specific value text", () => {
		renderClip();

		const start = screen.getByRole("slider", { name: "Trim clip start" });
		const end = screen.getByRole("slider", { name: "Trim clip end" });

		// role=slider requires the full range, not just the current value.
		expect(start.getAttribute("aria-valuemin")).toBe("0");
		expect(Number(start.getAttribute("aria-valuemax"))).toBeCloseTo(
			CLIP_DURATION_SEC - MIN_CLIP_DURATION_SEC,
			5,
		);
		expect(end.getAttribute("aria-valuemax")).toBe(String(CLIP_DURATION_SEC));
		expect(Number(end.getAttribute("aria-valuemin"))).toBeCloseTo(
			MIN_CLIP_DURATION_SEC,
			5,
		);

		// The two handles must never announce the same value text.
		expect(start.getAttribute("aria-valuetext")).toBe("Start 0.00 seconds");
		expect(end.getAttribute("aria-valuetext")).toBe("End 11.20 seconds");
		expect(start.getAttribute("aria-valuetext")).not.toBe(
			end.getAttribute("aria-valuetext"),
		);
	});

	test("ArrowRight on the start handle commits one fine step", () => {
		const { onTrimCommit } = renderClip();
		const start = screen.getByRole("slider", { name: "Trim clip start" });

		fireEvent.keyDown(start, { key: "ArrowRight" });

		expect(onTrimCommit).toHaveBeenCalledTimes(1);
		expect(onTrimCommit.mock.calls[0][0]).toMatchObject({
			clipId: "clip-1",
			edge: "start",
		});
		expect(onTrimCommit.mock.calls[0][0].boundarySec).toBeCloseTo(0.1, 5);
	});

	test("Shift+ArrowLeft uses the coarse step", () => {
		// The fixture's end handle already sits at maxEndBoundSec, so the only
		// direction it can move is left.
		const { onTrimCommit } = renderClip();
		const end = screen.getByRole("slider", { name: "Trim clip end" });

		fireEvent.keyDown(end, { key: "ArrowLeft", shiftKey: true });

		expect(onTrimCommit.mock.calls[0][0].boundarySec).toBeCloseTo(
			CLIP_DURATION_SEC - 1,
			5,
		);
	});

	test("Home and End jump to the handle's own limits, clamped", () => {
		const { onTrimCommit } = renderClip({ effectiveStartSec: 2 });
		const start = screen.getByRole("slider", { name: "Trim clip start" });

		fireEvent.keyDown(start, { key: "Home" });
		expect(onTrimCommit.mock.calls[0][0].boundarySec).toBeCloseTo(0, 5);

		fireEvent.keyDown(start, { key: "End" });
		// 11.2 total, starts at 2 => start may not pass the minimum clip length.
		expect(onTrimCommit.mock.calls[1][0].boundarySec).toBeCloseTo(
			CLIP_DURATION_SEC - MIN_CLIP_DURATION_SEC,
			5,
		);
	});

	test("a step that would break the minimum duration commits nothing", () => {
		// Start already sits at the upper limit for the start edge.
		const { onTrimCommit } = renderClip({
			effectiveStartSec: CLIP_DURATION_SEC - MIN_CLIP_DURATION_SEC,
		});
		const start = screen.getByRole("slider", { name: "Trim clip start" });

		fireEvent.keyDown(start, { key: "ArrowRight" });

		expect(onTrimCommit).not.toHaveBeenCalled();
	});

	test("the handle owns its key events instead of letting them escape", () => {
		// The timeline and the editor also listen for keys. A trimmed handle must
		// consume Arrow/Home/End so one press cannot both trim and seek.
		const { onTrimCommit } = renderClip();
		const start = screen.getByRole("slider", { name: "Trim clip start" });
		const escaped = mock(() => {});
		document.addEventListener("keydown", escaped);

		try {
			// Right, not left: the start handle sits at its minimum, where a
			// leftward step correctly commits nothing.
			fireEvent.keyDown(start, { key: "ArrowRight" });
		} finally {
			document.removeEventListener("keydown", escaped);
		}

		expect(escaped).not.toHaveBeenCalled();
		expect(onTrimCommit).toHaveBeenCalledTimes(1);
	});

	test("unrelated keys are left alone", () => {
		const { onTrimCommit } = renderClip();
		const start = screen.getByRole("slider", { name: "Trim clip start" });

		fireEvent.keyDown(start, { key: "Tab" });
		fireEvent.keyDown(start, { key: "a" });

		expect(onTrimCommit).not.toHaveBeenCalled();
	});
});

describe("D-048 trim readout visibility", () => {
	test("the readout is rendered while a trim gesture is active", () => {
		renderClip();
		const start = screen.getByRole("slider", { name: "Trim clip start" });

		fireEvent.pointerDown(start, { pointerId: 1, clientX: 10 });

		expect(document.querySelector(".cc-timeline__trim-readout")).not.toBeNull();
	});

	test("nothing in the clip box clips the readout or the handle", () => {
		// jsdom computes no layout, so assert the CSS contract that makes the
		// readout visible: the clip must not clip, and the layer that replaced
		// its clipping (the toggle, inset:0) must clip and keep the radius.
		const here = dirname(fileURLToPath(import.meta.url));
		const css = readFileSync(
			resolve(here, "../../components.css"),
			"utf8",
		);

		const clipRule = css.slice(
			css.indexOf(".cc-timeline__clip {"),
			css.indexOf(".cc-timeline__clip-toggle {"),
		);
		const toggleRule = css.slice(
			css.indexOf(".cc-timeline__clip-toggle {"),
			css.indexOf(".cc-timeline__clip-toggle {") + 300,
		);

		expect(clipRule).toContain("overflow: visible");
		expect(clipRule).not.toContain("overflow: hidden");
		expect(toggleRule).toContain("overflow: hidden");
		expect(toggleRule).toContain("border-radius: inherit");
	});
});
