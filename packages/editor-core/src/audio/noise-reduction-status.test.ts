import { describe, expect, test } from "bun:test";
import { NoiseReductionStatusTracker } from "./noise-reduction-status";

const elementId = "clip-1";

describe("NoiseReductionStatusTracker — explicit states", () => {
	test("a new job is queued under a fresh generation", () => {
		const tracker = new NoiseReductionStatusTracker();
		expect(tracker.get({ elementId }).status).toBe("idle");

		const generation = tracker.begin({ elementId });
		expect(generation).toBe(1);
		expect(tracker.get({ elementId })).toMatchObject({
			status: "queued",
			progress: 0,
			generation: 1,
		});
	});

	test("progress is monotonic and never reports 1 before the result is usable", () => {
		const tracker = new NoiseReductionStatusTracker();
		const generation = tracker.begin({ elementId });

		tracker.progress({ elementId, generation, fraction: 0.4, pass: 1 });
		tracker.progress({ elementId, generation, fraction: 0.2, pass: 1 });
		expect(tracker.get({ elementId })).toMatchObject({
			status: "processing",
			progress: 0.4,
			pass: 1,
		});

		// A denoiser report of exactly 1 must not claim readiness on its own.
		tracker.progress({ elementId, generation, fraction: 1, pass: 2 });
		expect(tracker.get({ elementId }).progress).toBe(0.4);
		expect(tracker.get({ elementId }).status).toBe("processing");

		tracker.ready({ elementId, generation });
		expect(tracker.get({ elementId })).toMatchObject({
			status: "ready",
			progress: 1,
		});
	});

	test("cancellation is its own outcome and is never reported as a failure", () => {
		const tracker = new NoiseReductionStatusTracker();
		const generation = tracker.begin({ elementId });
		tracker.progress({ elementId, generation, fraction: 0.5, pass: 2 });

		tracker.cancel({ elementId });
		expect(tracker.get({ elementId }).status).toBe("cancelled");
		expect(tracker.get({ elementId }).error).toBeNull();

		// The cancelled job finishing afterwards must not publish anything.
		tracker.ready({ elementId, generation });
		tracker.fail({ elementId, generation, error: "late" });
		expect(tracker.get({ elementId }).status).toBe("cancelled");
	});

	test("a stale generation cannot overwrite the job that replaced it", () => {
		const tracker = new NoiseReductionStatusTracker();
		const first = tracker.begin({ elementId });
		tracker.cancel({ elementId });
		const second = tracker.begin({ elementId });

		expect(second).toBeGreaterThan(first);
		tracker.progress({ elementId, generation: first, fraction: 0.9, pass: 2 });
		expect(tracker.get({ elementId }).progress).toBe(0);

		tracker.progress({ elementId, generation: second, fraction: 0.25, pass: 1 });
		expect(tracker.get({ elementId })).toMatchObject({
			status: "processing",
			progress: 0.25,
			generation: second,
		});
	});

	test("failure keeps an actionable message, and reset clears it", () => {
		const tracker = new NoiseReductionStatusTracker();
		const generation = tracker.begin({ elementId });
		tracker.fail({
			elementId,
			generation,
			error: "Not enough memory to process this clip.",
		});
		expect(tracker.get({ elementId })).toMatchObject({
			status: "failed",
			error: "Not enough memory to process this clip.",
		});

		const reset = tracker.reset({ elementId });
		expect(tracker.get({ elementId })).toMatchObject({
			status: "idle",
			error: null,
			progress: 0,
			generation: reset,
		});
	});

	test("listeners receive the owning element and can unsubscribe", () => {
		const tracker = new NoiseReductionStatusTracker();
		const seen: string[] = [];
		const unsubscribe = tracker.subscribe((state) => {
			seen.push(`${state.elementId}:${state.status}`);
		});
		tracker.begin({ elementId });
		unsubscribe();
		tracker.begin({ elementId: "clip-2" });

		expect(seen).toEqual(["clip-1:queued"]);
	});
});
