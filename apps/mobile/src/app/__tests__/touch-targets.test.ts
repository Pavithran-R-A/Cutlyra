/**
 * Accessibility regression guard (2026-12-23): the Projects screen delete
 * affordance (".kc-home__more", the "⋯" chip on each project card) measured
 * ~30 dp on device and was below the 48x48 dp Android touch-target minimum.
 * The visible chip must stay 32 px while the button box is at least 48 px.
 * App-shell controls (.kc-home__new, .kc-privacy__back, .kc-backup__action,
 * .kc-home__legal-link) keep the same 48 px floor.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const appDir = join(import.meta.dir, "..");
const css = readFileSync(join(appDir, "app-root.css"), "utf8");
const tsx = readFileSync(join(appDir, "app-root.tsx"), "utf8");

/** Return the declaration block for a single top-level selector. */
function block(source: string, selector: string): string {
	const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const match = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`).exec(source);
	if (!match) throw new Error(`selector not found: ${selector}`);
	return match[1];
}

function px(declarations: string, property: string): number {
	const escaped = property.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const match = new RegExp(`${escaped}\\s*:\\s*(\\d+)px`).exec(declarations);
	if (!match) throw new Error(`property not found: ${property}`);
	return Number(match[1]);
}

describe("project card delete touch target", () => {
	const button = block(css, ".kc-home__more");
	const glyph = block(css, ".kc-home__more-glyph");

	test("delete button box is at least 48x48 px", () => {
		expect(px(button, "width")).toBeGreaterThanOrEqual(48);
		expect(px(button, "height")).toBeGreaterThanOrEqual(48);
	});

	test("visible delete chip stays 32 px and is not the hit box", () => {
		expect(px(glyph, "width")).toBe(32);
		expect(px(glyph, "height")).toBe(32);
		expect(glyph).toContain("pointer-events: none");
	});

	test("visible chip stays at the original 6 px top/right corner", () => {
		// Button sits at -2 px with 8 px padding -> chip starts at 6 px.
		expect(button).toMatch(/top:\s*-2px/);
		expect(button).toMatch(/right:\s*-2px/);
		expect(px(button, "padding")).toBe(8);
	});

	test("delete button keeps its accessible name and inner glyph span", () => {
		expect(tsx).toContain('aria-label={`Delete ${name}`}');
		expect(tsx).toContain('className="kc-home__more-glyph"');
		expect(tsx).toMatch(/kc-home__more-glyph[^>]*>\s*⋯/);
	});
});

describe("app-shell touch targets", () => {
	for (const name of ["kc-home__new", "kc-privacy__back", "kc-backup__action"]) {
		test(`.${name} is at least 48 px high`, () => {
			const declarations = block(css, `.${name}`);
			expect(px(declarations, "min-height")).toBeGreaterThanOrEqual(48);
		});
	}

	test(".kc-home__legal-link shares the 48 px footer target", () => {
		expect(css).toMatch(/\.kc-home__legal-link,\s*\.kc-privacy__back\s*\{[^}]*min-height:\s*48px/);
	});
});
