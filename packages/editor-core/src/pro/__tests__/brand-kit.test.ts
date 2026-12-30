import { describe, expect, it } from "bun:test";
import {
	applyBrandKit,
	brandKitDiffKeys,
	brandKitValidationError,
	createBrandKit,
	isValidBrandKit,
} from "@/pro/brand-kit";

const NOW = 1_800_000_000_000;

const kit = createBrandKit({
	id: "kit-1",
	name: "Aria Studio",
	fontFamily: "Inter",
	color: "#f2c14e",
	backgroundColor: "#1b1b1b",
	now: NOW,
});

describe("brand kits", () => {
	it("rejects a kit without a usable name or colour", () => {
		expect(isValidBrandKit({ name: "  ", fontFamily: "Inter", color: "#ffffff" })).toBe(false);
		expect(isValidBrandKit({ name: "Ok", fontFamily: "", color: "#ffffff" })).toBe(false);
		expect(isValidBrandKit({ name: "Ok", fontFamily: "Inter", color: "white" })).toBe(false);
		expect(isValidBrandKit({ name: "Ok", fontFamily: "Inter", color: "#0a0b0c" })).toBe(true);
		expect(() =>
			createBrandKit({ id: "x", name: "", fontFamily: "Inter", color: "#ffffff", now: NOW }),
		).toThrow();
	});

	it("applies only the kit's own params and preserves everything else", () => {
		const params = {
			content: "Hello",
			fontSize: 42,
			fontFamily: "Arial",
			color: "#ffffff",
			"background.enabled": false,
			"background.color": "#000000",
			"transform.scaleX": 1.25,
		};
		const next = applyBrandKit({ params, kit });
		expect(next.fontFamily).toBe("Inter");
		expect(next.color).toBe("#f2c14e");
		expect(next["background.enabled"]).toBe(true);
		expect(next["background.color"]).toBe("#1b1b1b");
		// untouched
		expect(next.content).toBe("Hello");
		expect(next.fontSize).toBe(42);
		expect(next["transform.scaleX"]).toBe(1.25);
	});

	it("does not enable a background when the kit has none", () => {
		const plain = createBrandKit({
			id: "kit-2",
			name: "Plain",
			fontFamily: "Inter",
			color: "#ffffff",
			now: NOW,
		});
		const next = applyBrandKit({
			params: { "background.enabled": false, "background.color": "#123456" },
			kit: plain,
		});
		expect(next["background.enabled"]).toBe(false);
		expect(next["background.color"]).toBe("#123456");
	});

	it("does not mutate the params it was given", () => {
		const params = { fontFamily: "Arial", color: "#ffffff" };
		applyBrandKit({ params, kit });
		expect(params.fontFamily).toBe("Arial");
		expect(params.color).toBe("#ffffff");
	});

	it("reports a diff outside the kit's keys as a defect", () => {
		const before = { fontFamily: "Arial", color: "#ffffff", content: "Hello" };
		const after = applyBrandKit({ params: before, kit });
		expect(brandKitDiffKeys({ before, after })).toEqual([]);

		const tampered = { ...after, content: "Changed" };
		expect(brandKitDiffKeys({ before, after: tampered })).toEqual(["content"]);
	});

	it("is idempotent: applying twice equals applying once", () => {
		const params = { fontFamily: "Arial", color: "#ffffff" };
		const once = applyBrandKit({ params, kit });
		const twice = applyBrandKit({ params: once, kit });
		expect(twice).toEqual(once);
	});

	it("accepts only fonts bundled with the app", () => {
		expect(isValidBrandKit({ name: "Ok", fontFamily: "Inter", color: "#ffffff" })).toBe(true);
		expect(isValidBrandKit({ name: "Ok", fontFamily: "Albert Sans", color: "#ffffff" })).toBe(true);
		// An unbundled face would silently fall back to the system font on device.
		expect(isValidBrandKit({ name: "Ok", fontFamily: "Georgia", color: "#ffffff" })).toBe(false);
		expect(brandKitValidationError({ name: "Ok", fontFamily: "Arial", color: "#ffffff", backgroundColor: null })).toContain("font");
	});

	it("validates the optional background colour as #rrggbb or null", () => {
		expect(
			isValidBrandKit({ name: "Ok", fontFamily: "Inter", color: "#ffffff", backgroundColor: null }),
		).toBe(true);
		expect(
			isValidBrandKit({ name: "Ok", fontFamily: "Inter", color: "#ffffff", backgroundColor: "#0A0b0C" }),
		).toBe(true);
		expect(
			isValidBrandKit({ name: "Ok", fontFamily: "Inter", color: "#ffffff", backgroundColor: "black" }),
		).toBe(false);
		expect(
			isValidBrandKit({ name: "Ok", fontFamily: "Inter", color: "#ffffff", backgroundColor: "#fff" }),
		).toBe(false);
		expect(() =>
			createBrandKit({
				id: "x",
				name: "Ok",
				fontFamily: "Inter",
				color: "#ffffff",
				backgroundColor: "transparent",
				now: NOW,
			}),
		).toThrow(/background/);
	});

	it("rejects a missing id or timestamp, trims the name, and returns friendly validation errors", () => {
		expect(() =>
			createBrandKit({ id: "  ", name: "Ok", fontFamily: "Inter", color: "#ffffff", now: NOW }),
		).toThrow();
		expect(() =>
			createBrandKit({ id: "x", name: "Ok", fontFamily: "Inter", color: "#ffffff", now: Number.NaN }),
		).toThrow();
		expect(kit.name).toBe("Aria Studio");
		expect(
			brandKitValidationError({ name: "   ", fontFamily: "Inter", color: "#ffffff", backgroundColor: null }),
		).toContain("name");
		expect(
			brandKitValidationError({ name: "Ok", fontFamily: "Inter", color: "red", backgroundColor: null }),
		).toContain("hex");
		expect(
			brandKitValidationError({ name: "x".repeat(41), fontFamily: "Inter", color: "#ffffff", backgroundColor: null }),
		).toContain("40");
	});
});
