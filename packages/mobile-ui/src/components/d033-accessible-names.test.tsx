/**
 * D-033 regression guard: aria-pressed toggles and sliders must be named by
 * text, not by aria-label.
 *
 * On Android WebView 159 (POCO M4 Pro 5G, 2026-12-25) `<button aria-pressed>`
 * is exposed as a ToggleButton role, which Chromium does not treat as
 * supporting naming with child content, so an aria-label-derived name is
 * routed to the supplemental description instead of the node name. The same
 * applies to role="slider". TalkBack therefore met controls with no node
 * name. Real text nodes (for toggles) and aria-labelledby -> text node (for
 * sliders) keep the name on the node itself, on every WebView version.
 *
 * 1. Component tests assert the name is computed from text and that no
 *    aria-label overrides it.
 * 2. A source guard rejects any JSX opening tag that combines aria-pressed
 *    with aria-label, and any role="slider" that uses aria-label instead of
 *    aria-labelledby.
 */
import { installDom } from "../test-support/install-dom";

installDom();

import { afterEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const { render, screen, cleanup } = await import("@testing-library/react");
const { KeyframeControl } = await import("./timeline/keyframe-control");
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
		expect(active.querySelector(".cc-sr-only")?.textContent).toBe("Remove keyframe");
	});
});

describe("D-033 CcSlider thumb naming", () => {
	test("the role=slider thumb is named through aria-labelledby -> text node", () => {
		const { container } = render(
			<CcSlider value={50} aria-label="Volume" onChange={noop} />,
		);
		const thumb = screen.getByRole("slider", { name: "Volume" });
		expect(thumb.hasAttribute("aria-label")).toBe(false);
		const labelledBy = thumb.getAttribute("aria-labelledby");
		expect(labelledBy).toBeTruthy();
		const labelNode = container.querySelector(`[id="${labelledBy}"]`);
		expect(labelNode?.textContent).toBe("Volume");
		expect(labelNode?.classList.contains("cc-sr-only")).toBe(true);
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

describe("D-033 source guard (no aria-label on aria-pressed toggles or sliders)", () => {
	const files = [...tsxFiles({ dir: UI_ROOT }), ...tsxFiles({ dir: COMPONENT_ROOT })];

	test("every aria-pressed toggle takes its name from text, never aria-label", () => {
		const violations: string[] = [];
		for (const file of files) {
			const src = readFileSync(file, "utf8");
			for (const at of occurrences({ src, needle: "aria-pressed" })) {
				if (isComment({ src, index: at })) continue;
				const tag = enclosingTag({ src, index: at });
				if (/\baria-label\s*=/.test(tag)) {
					const line = src.slice(0, at).split("\n").length;
					violations.push(`${relative(UI_ROOT, file)}:${line}`);
				}
			}
		}
		expect(violations).toEqual([]);
	});

	test("every role=slider is named through aria-labelledby, not aria-label", () => {
		const violations: string[] = [];
		for (const file of files) {
			const src = readFileSync(file, "utf8");
			for (const at of occurrences({ src, needle: 'role="slider"' })) {
				if (isComment({ src, index: at })) continue;
				const tag = enclosingTag({ src, index: at });
				const line = src.slice(0, at).split("\n").length;
				if (/\baria-label\s*=/.test(tag)) violations.push(`${relative(UI_ROOT, file)}:${line} aria-label`);
				if (!/\baria-labelledby\s*=/.test(tag)) violations.push(`${relative(UI_ROOT, file)}:${line} no aria-labelledby`);
			}
		}
		expect(violations).toEqual([]);
	});

	test("the guard actually detects the anti-pattern", () => {
		const bad = '<button aria-pressed={on} aria-label="Nope">x</button>\n<div role="slider" aria-label="Nope" />';
		const pressedTag = enclosingTag({ src: bad, index: bad.indexOf("aria-pressed") });
		expect(/\baria-label\s*=/.test(pressedTag)).toBe(true);
		const sliderIdx = bad.indexOf('role="slider"');
		expect(/\baria-label\s*=/.test(enclosingTag({ src: bad, index: sliderIdx }))).toBe(true);
	});
});
