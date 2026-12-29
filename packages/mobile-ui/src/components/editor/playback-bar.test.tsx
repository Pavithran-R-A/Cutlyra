/**
 * D-033: aria-pressed toggles must be named by a real text node, not by
 * aria-label.
 *
 * Measured on the POCO M4 Pro 5G (Android 13, WebView 159, rc3 candidate
 * 2026-12-25): the editor's fullscreen toggle carried a correct `aria-label`
 * in the DOM, yet the accessibility tree reported it as `NAF="true"` with an
 * empty content-desc and no text, while Play, Undo and Redo (no aria-pressed)
 * kept their labels. Chromium maps `<button aria-pressed>` to Android's
 * ToggleButton role, which does not support naming with child content, so an
 * attribute-derived name goes to the supplemental description instead of the
 * node name. The robust fix is to drop `aria-label` and let a real (sr-only)
 * text node supply the name; these tests assert exactly that, because an
 * aria-label left on the element would silently win the name computation.
 */
import { installDom } from "../../test-support/install-dom";

installDom();

import { afterEach, describe, expect, test } from "bun:test";

const { render, screen, cleanup } = await import("@testing-library/react");
const { PlaybackBar } = await import("./playback-bar");

afterEach(() => {
	cleanup();
});

const noop = () => {};

function renderBar(overrides: { isPlaying?: boolean; isPreviewFullscreen?: boolean } = {}) {
	return render(
		<PlaybackBar
			isPlaying={overrides.isPlaying ?? false}
			onPlayPause={noop}
			isPreviewFullscreen={overrides.isPreviewFullscreen ?? false}
			onToggleFullscreen={noop}
		/>,
	);
}

describe("D-033 playback bar accessible names", () => {
	test("fullscreen toggle is named by its text node and carries no aria-label", () => {
		renderBar();
		const toggle = screen.getByRole("button", { name: "Fullscreen preview" });
		expect(toggle.getAttribute("aria-pressed")).toBe("false");
		expect(toggle.hasAttribute("aria-label")).toBe(false);
		const textNode = toggle.querySelector(".cc-sr-only");
		expect(textNode).not.toBeNull();
		expect(textNode?.textContent).toBe("Fullscreen preview");
	});

	test("fullscreen toggle relabels when the preview is expanded", () => {
		renderBar({ isPreviewFullscreen: true });
		const toggle = screen.getByRole("button", { name: "Exit fullscreen preview" });
		expect(toggle.getAttribute("aria-pressed")).toBe("true");
		expect(toggle.hasAttribute("aria-label")).toBe(false);
		expect(toggle.querySelector(".cc-sr-only")?.textContent).toBe("Exit fullscreen preview");
	});

	test("every aria-pressed control in the bar carries text and no aria-label", () => {
		renderBar({ isPreviewFullscreen: true });
		const pressed = document.querySelectorAll("[aria-pressed]");
		expect(pressed.length).toBeGreaterThan(0);
		for (const node of Array.from(pressed)) {
			expect((node.textContent ?? "").trim().length).toBeGreaterThan(0);
			expect(node.hasAttribute("aria-label")).toBe(false);
		}
	});
});
