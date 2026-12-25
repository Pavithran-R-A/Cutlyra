/**
 * D-033: icon-only toggles must expose an accessible name that survives
 * Android's WebView.
 *
 * Measured on the POCO M4 Pro 5G (Android 13, rc3 candidate 2026-12-25): the
 * editor's fullscreen toggle carried a correct `aria-label` in the DOM, yet
 * the accessibility tree reported it as `NAF="true"` with an empty
 * content-desc and no text — TalkBack announced an unnamed button. Chromium
 * drops the name of a button that also sets `aria-pressed`, while Play, Undo
 * and Redo (no `aria-pressed`) kept their labels. The fix is a real text node
 * inside the button, so these tests assert the text node itself rather than
 * only the aria attribute.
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
	test("fullscreen toggle carries a text node, not only aria-label", () => {
		renderBar();
		const toggle = screen.getByRole("button", { name: "Fullscreen preview" });
		expect(toggle.getAttribute("aria-pressed")).toBe("false");
		const textNode = toggle.querySelector(".cc-sr-only");
		expect(textNode).not.toBeNull();
		expect(textNode?.textContent).toBe("Fullscreen preview");
	});

	test("fullscreen toggle relabels when the preview is expanded", () => {
		renderBar({ isPreviewFullscreen: true });
		const toggle = screen.getByRole("button", { name: "Exit fullscreen preview" });
		expect(toggle.getAttribute("aria-pressed")).toBe("true");
		expect(toggle.querySelector(".cc-sr-only")?.textContent).toBe("Exit fullscreen preview");
	});

	test("every aria-pressed control in the bar also carries text", () => {
		renderBar({ isPreviewFullscreen: true });
		const pressed = document.querySelectorAll("[aria-pressed]");
		expect(pressed.length).toBeGreaterThan(0);
		for (const node of Array.from(pressed)) {
			expect((node.textContent ?? "").trim().length).toBeGreaterThan(0);
		}
	});
});
