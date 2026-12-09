import { describe, expect, test } from "bun:test";
import {
	nearestResolutionOptionId,
	outputSizeForResolutionId,
	RESOLUTION_OPTIONS,
	resolutionForPreset,
} from "../components/panels/export-resolution";

describe("export resolution presets (short-side rule)", () => {
	test("720p on a 20:9 canvas is exactly 1600x720", () => {
		expect(
			resolutionForPreset({ canvasSize: { width: 1920, height: 864 }, shortSide: 720 }),
		).toEqual({ width: 1600, height: 720 });
	});

	test("720p on a 16:9 canvas is exactly 1280x720", () => {
		expect(
			resolutionForPreset({ canvasSize: { width: 1920, height: 1080 }, shortSide: 720 }),
		).toEqual({ width: 1280, height: 720 });
	});

	test("1080p on a 20:9 canvas is exactly 2400x1080", () => {
		expect(
			outputSizeForResolutionId({
				canvasSize: { width: 1920, height: 864 },
				resolutionId: "1080p",
			}),
		).toEqual({ width: 2400, height: 1080 });
	});

	test("1080p on a portrait canvas is 1080x1920 (short side, not height)", () => {
		expect(
			resolutionForPreset({ canvasSize: { width: 1080, height: 1920 }, shortSide: 1080 }),
		).toEqual({ width: 1080, height: 1920 });
	});

	test("720p on a portrait canvas is 720x1280", () => {
		expect(
			resolutionForPreset({ canvasSize: { width: 1080, height: 1920 }, shortSide: 720 }),
		).toEqual({ width: 720, height: 1280 });
	});

	test("aspect ratio is preserved for odd sizes (even rounding only)", () => {
		const size = resolutionForPreset({
			canvasSize: { width: 1920, height: 864 },
			shortSide: 480,
		});
		expect(size.height).toBe(480);
		expect(Math.abs(size.width / size.height - 1920 / 864)).toBeLessThan(0.01);
	});

	test("480p and 4K presets map to their short sides", () => {
		expect(RESOLUTION_OPTIONS.map((o) => o.shortSide)).toEqual([480, 720, 1080, 2160]);
		expect(
			outputSizeForResolutionId({
				canvasSize: { width: 1920, height: 1080 },
				resolutionId: "4k",
			}),
		).toEqual({ width: 3840, height: 2160 });
	});

	test("an unknown preset id falls back to the canvas size, never a guess", () => {
		expect(
			outputSizeForResolutionId({
				canvasSize: { width: 1920, height: 864 },
				resolutionId: "nope",
			}),
		).toEqual({ width: 1920, height: 864 });
	});

	test("a broken canvas falls back to itself", () => {
		expect(
			resolutionForPreset({ canvasSize: { width: 0, height: 0 }, shortSide: 720 }),
		).toEqual({ width: 0, height: 0 });
	});
});

describe("nearest preset for the sheet's starting chip", () => {
	test("a 1920x864 canvas starts on 720p (short side 864 is nearest to 720)", () => {
		expect(nearestResolutionOptionId({ canvasSize: { width: 1920, height: 864 } })).toBe(
			"720p",
		);
	});

	test("a 1920x1080 canvas starts on 1080p", () => {
		expect(nearestResolutionOptionId({ canvasSize: { width: 1920, height: 1080 } })).toBe(
			"1080p",
		);
	});

	test("ties go to the lower preset", () => {
		// Short side 900 is equidistant from 720 and 1080.
		expect(nearestResolutionOptionId({ canvasSize: { width: 1600, height: 900 } })).toBe(
			"720p",
		);
	});
});
