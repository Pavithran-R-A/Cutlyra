/**
 * D-020: the bottom-sheet dialog must expose an accessible name so TalkBack
 * and VoiceOver announce which panel opened instead of an unnamed "dialog".
 */
import { installDom } from "../test-support/install-dom";

installDom();

import { afterEach, describe, expect, test } from "bun:test";

const { render, screen, cleanup } = await import("@testing-library/react");
const { PanelSheet } = await import("./panel-sheet");

afterEach(() => {
	cleanup();
});

describe("PanelSheet accessible name", () => {
	test("dialog exposes the given label as its accessible name and stays modal", () => {
		render(
			<PanelSheet label="Equalizer">
				<p>Body</p>
			</PanelSheet>,
		);
		const dialog = screen.getByRole("dialog", { name: "Equalizer" });
		expect(dialog.getAttribute("aria-modal")).toBe("true");
		expect(dialog.getAttribute("aria-label")).toBe("Equalizer");
	});

	test("label changes with the sheet that opens", () => {
		const first = render(
			<PanelSheet label="Aspect ratio">
				<p>Body</p>
			</PanelSheet>,
		);
		expect(screen.getByRole("dialog", { name: "Aspect ratio" })).toBeTruthy();
		first.unmount();
		render(
			<PanelSheet label="Background">
				<p>Body</p>
			</PanelSheet>,
		);
		expect(screen.getByRole("dialog", { name: "Background" })).toBeTruthy();
		expect(screen.queryByRole("dialog", { name: "Aspect ratio" })).toBeNull();
	});
});
