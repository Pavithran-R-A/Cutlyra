import { Window } from "happy-dom";

/**
 * Install a happy-dom window for this process, once.
 *
 * Bun runs every test file in one process and caches `@testing-library/dom`'s
 * `screen` binding against the document that existed when it first loaded. A
 * second test file that installs its own window therefore renders into one
 * document while queries look at another, and every query fails. Installing the
 * DOM idempotently keeps render and queries on the same document regardless of
 * file order.
 */
export function installDom(): void {
	const globals = globalThis as Record<string, unknown>;
	if (typeof globals.document !== "undefined") return;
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
