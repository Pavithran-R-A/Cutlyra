import { describe, expect, test } from "bun:test";
import type { AudioDuckingSettings } from "@/timeline/audio-ducking";
import type { TProject } from "@/project/types";
import { buildEdl } from "../build";
import { validateEdl } from "../validate";
import {
	FIXTURE_OUTPUT,
	buildFixtureMediaAssets,
	buildFixtureProject,
	buildFixtureScene,
	fixtureAssetResolver,
} from "./fixture";

function buildProject({
	role = null,
	ducking,
}: {
	role?: "dialogue" | "music" | null;
	ducking?: AudioDuckingSettings;
} = {}) {
	const project: TProject = structuredClone(buildFixtureProject());
	if (ducking) project.settings.audioDucking = ducking;
	const scene = structuredClone(buildFixtureScene());
	const bed = scene.tracks.audio[0].elements[0];
	bed.params = {
		...bed.params,
		...(role ? { audioRole: role } : {}),
	};
	return { project, scene };
}

function build({
	role,
	ducking,
}: {
	role?: "dialogue" | "music" | null;
	ducking?: AudioDuckingSettings;
} = {}) {
	const { project, scene } = buildProject({ role, ducking });
	return buildEdl({
		project,
		scene,
		mediaAssets: buildFixtureMediaAssets(),
		output: FIXTURE_OUTPUT,
		resolveAsset: fixtureAssetResolver,
	});
}

describe("EDL audio roles and ducking", () => {
	test("an unassigned project is byte-identical to the pre-ducking descriptor", () => {
		const edl = build();
		const bed = edl.tracks
			.flatMap((track) => track.clips)
			.find((clip) => clip.clipId === "clip-music");
		expect(bed?.audioRole).toBeUndefined();
		expect(edl.output.audioDucking).toBeUndefined();
		expect(validateEdl({ edl }).ok).toBe(true);
	});

	test("a music bed emits its role and the project ducking defaults", () => {
		const edl = build({
			role: "music",
			ducking: { enabled: true, reductionDb: 12, attackMs: 150, releaseMs: 400 },
		});
		const bed = edl.tracks
			.flatMap((track) => track.clips)
			.find((clip) => clip.clipId === "clip-music");
		expect(bed?.audioRole).toBe("music");
		expect(edl.output.audioDucking).toEqual({
			enabled: true,
			reductionDb: 12,
			attackMs: 150,
			releaseMs: 400,
		});
		expect(validateEdl({ edl }).ok).toBe(true);
	});

	test("a dialogue clip is emitted but never turns ducking on by itself", () => {
		const edl = build({ role: "dialogue" });
		const bed = edl.tracks
			.flatMap((track) => track.clips)
			.find((clip) => clip.clipId === "clip-music");
		expect(bed?.audioRole).toBe("dialogue");
		expect(edl.output.audioDucking).toBeUndefined();
	});

	test("disabled ducking is not emitted even with a music bed", () => {
		const edl = build({
			role: "music",
			ducking: { enabled: false, reductionDb: 12, attackMs: 150, releaseMs: 400 },
		});
		expect(edl.output.audioDucking).toBeUndefined();
	});

	test("settings are clamped to the exporter's supported ranges", () => {
		const edl = build({
			role: "music",
			ducking: { enabled: true, reductionDb: 99, attackMs: -5, releaseMs: 9_000 },
		});
		expect(edl.output.audioDucking).toEqual({
			enabled: true,
			reductionDb: 40,
			attackMs: 0,
			releaseMs: 4_000,
		});
	});

	test("a role survives a save/reopen round trip", () => {
		const { project, scene } = buildProject({ role: "music" });
		const reopened: TProject = JSON.parse(JSON.stringify(project));
		const reopenedScene = JSON.parse(JSON.stringify(scene));
		const edl = buildEdl({
			project: reopened,
			scene: reopenedScene,
			mediaAssets: buildFixtureMediaAssets(),
			output: FIXTURE_OUTPUT,
			resolveAsset: fixtureAssetResolver,
		});
		const bed = edl.tracks
			.flatMap((track) => track.clips)
			.find((clip) => clip.clipId === "clip-music");
		expect(bed?.audioRole).toBe("music");
	});

	test("validate rejects an unknown role and out-of-range ducking", () => {
		const edl = build({ role: "music" });
		const bed = edl.tracks
			.flatMap((track) => track.clips)
			.find((clip) => clip.clipId === "clip-music");
		Object.assign(bed ?? {}, { audioRole: "voiceover" });
		edl.output.audioDucking = {
			enabled: true,
			reductionDb: -1,
			attackMs: 150,
			releaseMs: 400,
		};
		const result = validateEdl({ edl });
		expect(result.ok).toBe(false);
		expect(result.errors.map((issue) => issue.path)).toContain("output.audioDucking.reductionDb");
		expect(result.errors.some((issue) => issue.path.endsWith(".audioRole"))).toBe(true);
	});
});
