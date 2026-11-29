import { describe, expect, test } from "bun:test";
import { stepFrameSeconds } from "../editor/frame-step-math";

describe("stepFrameSeconds", () => {
	test("advances one frame at 30 fps", () => {
		expect(
			stepFrameSeconds({ currentSec: 0, totalSec: 10, fps: 30, direction: "forward" }),
		).toBeCloseTo(1 / 30, 10);
	});

	test("rewinds one frame at 30 fps", () => {
		expect(
			stepFrameSeconds({ currentSec: 1, totalSec: 10, fps: 30, direction: "backward" }),
		).toBeCloseTo(1 - 1 / 30, 10);
	});

	test("uses the project frame rate, not a fixed 30", () => {
		expect(
			stepFrameSeconds({ currentSec: 0, totalSec: 10, fps: 24, direction: "forward" }),
		).toBeCloseTo(1 / 24, 10);
		expect(
			stepFrameSeconds({ currentSec: 1, totalSec: 10, fps: 60, direction: "forward" }),
		).toBeCloseTo(1 + 1 / 60, 10);
	});

	test("clamps backward steps at zero", () => {
		expect(
			stepFrameSeconds({ currentSec: 0, totalSec: 10, fps: 30, direction: "backward" }),
		).toBe(0);
	});

	test("clamps forward steps at the project end", () => {
		expect(
			stepFrameSeconds({ currentSec: 9.99, totalSec: 10, fps: 30, direction: "forward" }),
		).toBe(10);
	});

	test("does not overshoot the end from exactly the last frame", () => {
		expect(
			stepFrameSeconds({ currentSec: 10, totalSec: 10, fps: 30, direction: "forward" }),
		).toBe(10);
	});

	test("falls back to 30 fps for a non-positive or non-finite frame rate", () => {
		expect(
			stepFrameSeconds({ currentSec: 0, totalSec: 10, fps: 0, direction: "forward" }),
		).toBeCloseTo(1 / 30, 10);
		expect(
			stepFrameSeconds({ currentSec: 0, totalSec: 10, fps: Number.NaN, direction: "forward" }),
		).toBeCloseTo(1 / 30, 10);
	});

	test("an unknown total does not clamp positive steps", () => {
		expect(
			stepFrameSeconds({
				currentSec: 100,
				totalSec: Number.POSITIVE_INFINITY,
				fps: 30,
				direction: "forward",
			}),
		).toBeCloseTo(100 + 1 / 30, 10);
	});
});
