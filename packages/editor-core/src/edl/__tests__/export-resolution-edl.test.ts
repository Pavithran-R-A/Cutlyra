import { describe, expect, test } from "bun:test";
import { buildEdl } from "../index";
import {
	buildFixtureMediaAssets,
	buildFixtureProject,
	buildFixtureScene,
	fixtureAssetResolver,
	FIXTURE_OUTPUT,
} from "./fixture";

/**
 * Regression coverage for the sheet-to-EDL resolution handoff.
 *
 * The mobile-ui sheet computes the chosen preset size itself (export-resolution.ts)
 * and passes it as `output.resolution`. The EDL builder must carry that size
 * verbatim into `edl.output.resolution` while `edl.meta.canvas` stays the
 * project canvas. Before PR #160 the sheet passed nothing, so the builder
 * fell back to the canvas and the shown preset chip lied.
 */
describe("EDL output resolution carries the sheet preset verbatim", () => {
	test("explicit output resolution wins over the canvas; canvas meta is untouched", () => {
		const project = buildFixtureProject();
		const edl = buildEdl({
			project,
			scene: buildFixtureScene(),
			mediaAssets: buildFixtureMediaAssets(),
			output: { ...FIXTURE_OUTPUT, resolution: { width: 1600, height: 720 } },
			resolveAsset: fixtureAssetResolver,
		});
		expect(edl.output.resolution).toEqual({ width: 1600, height: 720 });
		// Canvas stays the project canvas (1080x1920 in the fixture).
		expect(edl.meta.canvas).toEqual({ width: 1080, height: 1920 });
	});

	test("omitting output resolution still falls back to the canvas (legacy path)", () => {
		const edl = buildEdl({
			project: buildFixtureProject(),
			scene: buildFixtureScene(),
			mediaAssets: buildFixtureMediaAssets(),
			output: FIXTURE_OUTPUT,
			resolveAsset: fixtureAssetResolver,
		});
		expect(edl.output.resolution).toEqual({ width: 1080, height: 1920 });
	});

	test("1080p on a 20:9 canvas (2400x1080) passes through unchanged", () => {
		const project = buildFixtureProject();
		project.settings.canvasSize = { width: 1920, height: 864 };
		const edl = buildEdl({
			project,
			scene: buildFixtureScene(),
			mediaAssets: buildFixtureMediaAssets(),
			output: { ...FIXTURE_OUTPUT, resolution: { width: 2400, height: 1080 } },
			resolveAsset: fixtureAssetResolver,
		});
		expect(edl.output.resolution).toEqual({ width: 2400, height: 1080 });
		expect(edl.meta.canvas).toEqual({ width: 1920, height: 864 });
	});
});
