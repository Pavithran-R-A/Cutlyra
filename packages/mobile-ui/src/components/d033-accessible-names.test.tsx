/**
 * D-033 regression guard: aria-pressed toggles and sliders must be named by
 * text, not by aria-label or aria-labelledby.
 *
 * Measured on the POCO M4 Pro 5G (Android 13, WebView 159.0.8154.107,
 * 2026-12-29) with uiautomator dumps of the installed rc3 candidate and of a
 * Chrome 159 probe page (same Chromium as the WebView):
 *   - a ToggleButton (aria-pressed) or role=slider carrying aria-labelledby
 *     is exposed UNNAMED (text="", NAF="true" for sliders);
 *   - aria-label alone does not name either role;
 *   - a ToggleButton's node text is the concatenated text of its descendants
 *     (sr-only spans included), so it must carry no aria-label and no
 *     aria-labelledby;
 *   - a role=slider is named by BOTH an aria-label and a real text child
 *     (the child text becomes the node name);
 *   - a role=slider nested inside a ToggleButton leaks its value text into
 *     the toggle's name, so sliders must not be descendants of a toggle.
 *
 * 1. Component tests assert the name comes from text and that no
 *    aria-label / aria-labelledby overrides it, and that the timeline clip's
 *    trim sliders are siblings of the clip toggle rather than children.
 * 2. A source guard rejects any JSX opening tag that combines aria-pressed
 *    with aria-label or aria-labelledby, and any role="slider" that lacks
 *    aria-label, uses aria-labelledby, or is self-closing (no text child).
 */
import { installDom } from "../test-support/install-dom";

installDom();

import { afterEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const { render, screen, cleanup } = await import("@testing-library/react");
const { KeyframeControl } = await import("./timeline/keyframe-control");
const { TimelineClip } = await import("./timeline/timeline-clip");
const { CcSlider } = await import("./slider");

afterEach(() => {
	cleanup();
});

const noop = () => {};

describe("D-033 KeyframeControl toggle", () => {
	test("is named by a text node, not aria-label, and exposes pressed state", () => {
		render(
			<KeyframeControl
				isOnKeyframe={false}
				canPrevious={false}
				canNext={false}
				onToggle={noop}
				onPrevious={noop}
				onNext={noop}
			/>,
		);
		const toggle = screen.getByRole("button", { name: "Add keyframe" });
		expect(toggle.getAttribute("aria-pressed")).toBe("false");
		expect(toggle.hasAttribute("aria-label")).toBe(false);
		expect(toggle.hasAttribute("aria-labelledby")).toBe(false);
		expect(toggle.querySelector(".cc-sr-only")?.textContent).toBe("Add keyframe");
		cleanup();

		render(
			<KeyframeControl
				isOnKeyframe={true}
				canPrevious={true}
				canNext={true}
				onToggle={noop}
				onPrevious={noop}
				onNext={noop}
			/>,
		);
		const active = screen.getByRole("button", { name: "Remove keyframe" });
		expect(active.getAttribute("aria-pressed")).toBe("true");
		expect(active.hasAttribute("aria-label")).toBe(false);
		expect(active.hasAttribute("aria-labelledby")).toBe(false);
		expect(active.querySelector(".cc-sr-only")?.textContent).toBe("Remove keyframe");
	});
});

describe("D-033 CcSlider thumb naming", () => {
	test("the role=slider thumb carries aria-label and its own sr-only text child", () => {
		render(<CcSlider value={50} aria-label="Volume" onChange={noop} />);
		const thumb = screen.getByRole("slider", { name: "Volume" });
		expect(thumb.getAttribute("aria-label")).toBe("Volume");
		expect(thumb.hasAttribute("aria-labelledby")).toBe(false);
		const textNode = thumb.querySelector(".cc-sr-only");
		expect(textNode).not.toBeNull();
		expect(textNode?.textContent).toBe("Volume");
	});
});

describe("D-033 TimelineClip toggle and trim sliders", () => {
	const clip = {
		id: "clip-1",
		trackId: "track-1",
		kind: "video" as const,
		name: "1000219589.mp4",
		startSec: 0,
		durationSec: 11.2,
		colorHue: 200,
	};

	function renderClip() {
		return render(
			<TimelineClip
				clip={clip}
				effectiveStartSec={0}
				effectiveDurationSec={11.2}
				pixelsPerSecond={40}
				viewStartSec={0}
				viewEndSec={12}
				isSelected={true}
				onSelect={noop}
				onTrimPreview={noop}
				onTrimCommit={noop}
				minStartBoundSec={0}
				maxEndBoundSec={11.2}
				snapTargets={[]}
				snapThresholdSec={0.1}
			/>,
		);
	}

	test("the clip toggle is named by its own text, with no aria-label or aria-labelledby", () => {
		renderClip();
		const toggle = screen.getByRole("button", { name: /1000219589\.mp4/ });
		expect(toggle.getAttribute("aria-pressed")).toBe("true");
		expect(toggle.hasAttribute("aria-label")).toBe(false);
		expect(toggle.hasAttribute("aria-labelledby")).toBe(false);
		expect(toggle.textContent).toContain("1000219589.mp4");
		expect(toggle.textContent).toContain("11.2s, selected");
		expect(toggle.textContent).not.toContain("Trim clip");
	});

	test("the trim sliders are named siblings of the toggle, never descendants", () => {
		renderClip();
		const toggle = screen.getByRole("button", { name: /1000219589\.mp4/ });
		const start = screen.getByRole("slider", { name: "Trim clip start" });
		const end = screen.getByRole("slider", { name: "Trim clip end" });
		for (const handle of [start, end]) {
			const label = handle.getAttribute("aria-label");
			expect(label).toBeTruthy();
			expect(handle.hasAttribute("aria-labelledby")).toBe(false);
			expect(handle.querySelector(".cc-sr-only")?.textContent).toBe(label ?? undefined);
			expect(toggle.contains(handle)).toBe(false);
			expect(handle.contains(toggle)).toBe(false);
		}
	});
});

/* ------------------------------------------------------------------ */
/* Source guard                                                        */
/* ------------------------------------------------------------------ */

const COMPONENTS_DIR = dirname(fileURLToPath(import.meta.url));
const UI_ROOT = resolve(COMPONENTS_DIR, "..");
const COMPONENT_ROOT = resolve(COMPONENTS_DIR, "..", "..", "..", "..", "apps", "mobile", "src");

function tsxFiles({ dir, out = [] }: { dir: string; out?: string[] }): string[] {
	for (const name of readdirSync(dir)) {
		const full = join(dir, name);
		if (statSync(full).isDirectory()) {
			if (name === "node_modules" || name === "dist" || name === "__tests__") continue;
			tsxFiles({ dir: full, out });
		} else if ((name.endsWith(".tsx") || name.endsWith(".ts")) && !/\.test\./.test(name)) {
			out.push(full);
		}
	}
	return out;
}

/** Returns the JSX opening tag containing `index`, tolerating `>` inside
 *  arrows and quotes by tracking braces. */
function enclosingTag({ src, index }: { src: string; index: number }): string {
	let start = src.lastIndexOf("<", index);
	while (start >= 0 && !/^[A-Za-z]/.test(src.slice(start + 1))) {
		start = src.lastIndexOf("<", start - 1);
	}
	if (start < 0) return src.slice(index, index + 80);
	let depth = 0;
	let quote: string | null = null;
	for (let i = start + 1; i < src.length; i++) {
		const c = src[i];
		if (quote) {
			if (c === quote && src[i - 1] !== "\\") quote = null;
			continue;
		}
		if (c === '"' || c === "'" || c === "`") {
			quote = c;
			continue;
		}
		if (c === "{") depth++;
		else if (c === "}") depth--;
		else if (c === ">" && depth === 0) return src.slice(start, i + 1);
	}
	return src.slice(start);
}

function occurrences({ src, needle }: { src: string; needle: string }): number[] {
	const hits: number[] = [];
	let at = src.indexOf(needle);
	while (at >= 0) {
		hits.push(at);
		at = src.indexOf(needle, at + needle.length);
	}
	return hits;
}

function isComment({ src, index }: { src: string; index: number }): boolean {
	const lineStart = src.lastIndexOf("\n", index);
	const before = src.slice(lineStart + 1, index);
	return before.trimStart().startsWith("//") || before.trimStart().startsWith("*") || before.trimStart().startsWith("/*");
}

describe("D-033 source guard (toggles named by text; sliders aria-label + text child)", () => {
	const files = [...tsxFiles({ dir: UI_ROOT }), ...tsxFiles({ dir: COMPONENT_ROOT })];

	test("every aria-pressed toggle takes its name from text, never aria-label or aria-labelledby", () => {
		const violations: string[] = [];
		for (const file of files) {
			const src = readFileSync(file, "utf8");
			for (const at of occurrences({ src, needle: "aria-pressed" })) {
				if (isComment({ src, index: at })) continue;
				const tag = enclosingTag({ src, index: at });
				const line = src.slice(0, at).split("\n").length;
				if (/\baria-label\s*=/.test(tag)) violations.push(`${relative(UI_ROOT, file)}:${line} aria-label`);
				if (/\baria-labelledby\s*=/.test(tag)) violations.push(`${relative(UI_ROOT, file)}:${line} aria-labelledby`);
			}
		}
		expect(violations).toEqual([]);
	});

	test("every role=slider carries aria-label plus a real text child, never aria-labelledby", () => {
		const violations: string[] = [];
		for (const file of files) {
			const src = readFileSync(file, "utf8");
			for (const at of occurrences({ src, needle: 'role="slider"' })) {
				if (isComment({ src, index: at })) continue;
				const tag = enclosingTag({ src, index: at });
				const line = src.slice(0, at).split("\n").length;
				if (!/\baria-label\s*=/.test(tag)) violations.push(`${relative(UI_ROOT, file)}:${line} no aria-label`);
				if (/\baria-labelledby\s*=/.test(tag)) violations.push(`${relative(UI_ROOT, file)}:${line} aria-labelledby`);
				if (/\/\s*>$/.test(tag.trim())) violations.push(`${relative(UI_ROOT, file)}:${line} self-closing (no text child)`);
			}
		}
		expect(violations).toEqual([]);
	});

	test("the guard actually detects the anti-pattern", () => {
		const bad = [
			'<button aria-pressed={on} aria-label="Nope">x</button>',
			'<button aria-pressed={on} aria-labelledby="id">x</button>',
			'<div role="slider" aria-labelledby="id">x</div>',
			'<div role="slider" aria-label="Nope" />',
			'<div role="slider">x</div>',
		].join("\n");
		const pressedAt = bad.indexOf("aria-pressed");
		const pressedTag = enclosingTag({ src: bad, index: pressedAt });
		expect(/\baria-label\s*=/.test(pressedTag)).toBe(true);
		const pressedByAt = bad.indexOf("aria-pressed", pressedAt + 1);
		expect(/\baria-labelledby\s*=/.test(enclosingTag({ src: bad, index: pressedByAt }))).toBe(true);

		const sliderTags = occurrences({ src: bad, needle: 'role="slider"' }).map((at) =>
			enclosingTag({ src: bad, index: at }),
		);
		expect(sliderTags).toHaveLength(3);
		expect(/\baria-labelledby\s*=/.test(sliderTags[0])).toBe(true);
		expect(/\/\s*>$/.test(sliderTags[1].trim())).toBe(true);
		expect(/\baria-label\s*=/.test(sliderTags[2])).toBe(false);
	});
});
