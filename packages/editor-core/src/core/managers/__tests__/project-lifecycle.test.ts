/**
 * Project duplicate / delete lifecycle — the last engine surface the
 * capability matrix still listed as VERIFY ("no dedicated test found").
 *
 * `ProjectManager.duplicateProjects` and `deleteProjects` sit on top of the
 * storage service; storage is stubbed with an in-memory fake so these tests
 * pin the manager's contract only:
 *   - duplicate gives the copy a fresh id, a "(n) Name" label, and its own
 *     media under the new project id (the original is never touched);
 *   - duplicating a missing id fails closed (no copy is written);
 *   - duplicate numbering skips past existing "(n)" copies of the same name;
 *   - deleting removes project + media, drops the saved-list row, and
 *     clears the active editor state only when the active project goes;
 *   - an empty id list is a no-op (no storage call, no toast).
 *
 * Real IndexedDB/OPFS round-trips stay with the storage/backup suites.
 */

/* eslint-disable @typescript-eslint/no-unsafe-type-assertion -- test-only casts: the saved-projects list is private state with no setter, so seeding it (the way loadAllProjects would) needs a narrow cast onto the manager; same rationale as the other test files with file-level disables. */
// First import: installs the wasm stub before `@/wasm` evaluates.
import "@/test-support/wasm-stub";

import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { EditorCore } from "@/core";
import { buildFixtureProject } from "@/edl/__tests__/fixture";
import { buildDefaultScene } from "@/timeline/scenes";
import { storageService } from "@/services/storage/service";
import type { TProject, TProjectMetadata } from "@/project/types";
import type { MediaAsset } from "@/media/types";

const SOURCE_ID = "proj-lifecycle-source";

function fixtureProject(): TProject {
	const project = buildFixtureProject();
	project.metadata = {
		...project.metadata,
		id: SOURCE_ID,
		name: "Lifecycle Reel",
	};
	const scene = buildDefaultScene({ name: "Main scene", isMain: true });
	project.scenes = [scene];
	project.currentSceneId = scene.id;
	return project;
}

function mediaAsset(id: string): MediaAsset {
	return {
		id,
		name: `${id}.mp4`,
		type: "video",
		file: new File([], `${id}.mp4`),
		duration: 4,
		width: 1080,
		height: 1920,
	} as MediaAsset;
}

type SavedCall = { project: TProject };
type SavedMediaCall = { projectId: string; mediaAsset: MediaAsset };

function boot() {
	EditorCore.reset();
	const editor = EditorCore.getInstance();
	const source = fixtureProject();
	editor.project.setActiveProject({ project: source });

	const savedProjects: SavedCall[] = [];
	const savedMedia: SavedMediaCall[] = [];
	const deletedProjects: string[] = [];
	const deletedMedia: string[] = [];
	const sourceMedia = [mediaAsset("asset-a"), mediaAsset("asset-b")];

	const spies = [
		spyOn(storageService, "loadProject").mockImplementation(async ({ id }) =>
			id === SOURCE_ID ? { project: structuredClone(source) } : null,
		),
		spyOn(storageService, "saveProject").mockImplementation(
			async ({ project }: SavedCall) => {
				savedProjects.push({ project });
			},
		),
		spyOn(storageService, "loadAllMediaAssets").mockImplementation(
			async ({ projectId }) => (projectId === SOURCE_ID ? sourceMedia : []),
		),
		spyOn(storageService, "saveMediaAsset").mockImplementation(
			async (args: SavedMediaCall) => {
				savedMedia.push(args);
			},
		),
		spyOn(storageService, "deleteProject").mockImplementation(async ({ id }) => {
			deletedProjects.push(id);
		}),
		spyOn(storageService, "deleteProjectMedia").mockImplementation(
			async ({ projectId }) => {
				deletedMedia.push(projectId);
			},
		),
		// D-045: the delete path now writes a cleanup intent first and checks
		// that no live project references the media before clearing it.
		spyOn(storageService, "markMediaCleanupPending").mockImplementation(
			async () => undefined,
		),
		spyOn(storageService, "clearMediaCleanupPending").mockImplementation(
			async () => undefined,
		),
		spyOn(storageService, "listProjectMediaAssetIds").mockImplementation(
			async () => [],
		),
		spyOn(storageService, "listReferencedMediaAssetIds").mockImplementation(
			async () => new Set<string>(),
		),
	];

	// Seed the saved-projects list the way loadAllProjects() would.
	const metadata: TProjectMetadata[] = [
		{
			...source.metadata,
		},
	];
	(editor.project as unknown as { savedProjects: TProjectMetadata[] }).savedProjects =
		metadata;

	return { editor, source, savedProjects, savedMedia, deletedProjects, deletedMedia, spies };
}

describe("project duplicate / delete lifecycle", () => {
	let state: ReturnType<typeof boot>;

	beforeEach(() => {
		state = boot();
	});

	afterEach(() => {
		for (const spy of state.spies) spy.mockRestore();
		EditorCore.reset();
	});

	test("duplicate writes a fresh-id copy with a numbered name and its own media", async () => {
		const newIds = await state.editor.project.duplicateProjects({
			ids: [SOURCE_ID],
		});

		expect(newIds).toHaveLength(1);
		const [newId] = newIds;
		expect(newId).not.toBe(SOURCE_ID);
		expect(state.savedProjects).toHaveLength(1);

		const copy = state.savedProjects[0]?.project;
		expect(copy?.metadata.id).toBe(newId);
		expect(copy?.metadata.name).toBe("(1) Lifecycle Reel");
		// The source project object is untouched.
		expect(state.source.metadata.id).toBe(SOURCE_ID);
		expect(state.source.metadata.name).toBe("Lifecycle Reel");

		// Media lands under the NEW project id, both assets, nothing else.
		expect(state.savedMedia.map((call) => call.projectId)).toEqual([newId, newId]);
		expect(state.savedMedia.map((call) => call.mediaAsset.id)).toEqual([
			"asset-a",
			"asset-b",
		]);

		// The saved list gains the copy; the source row stays.
		const names = state.editor.project.getSavedProjects().map((p) => p.name);
		expect(names).toContain("Lifecycle Reel");
		expect(names).toContain("(1) Lifecycle Reel");
	});

	test("duplicate numbering skips past an existing numbered copy", async () => {
		const listed = (
			state.editor.project as unknown as { savedProjects: TProjectMetadata[] }
		).savedProjects;
		listed.push({
			...state.source.metadata,
			id: "proj-lifecycle-copy-1",
			name: "(1) Lifecycle Reel",
		});

		const newIds = await state.editor.project.duplicateProjects({
			ids: [SOURCE_ID],
		});

		expect(state.savedProjects[0]?.project.metadata.name).toBe(
			"(2) Lifecycle Reel",
		);
		expect(newIds[0]).toBe(state.savedProjects[0]?.project.metadata.id);
	});

	test("duplicating a missing project writes nothing and returns no id", async () => {
		await expect(
			state.editor.project.duplicateProjects({ ids: ["proj-missing"] }),
		).rejects.toThrow(/Projects not found/);

		expect(state.savedProjects).toHaveLength(0);
		expect(state.savedMedia).toHaveLength(0);
	});

	test("an empty duplicate/delete request is a no-op", async () => {
		await expect(state.editor.project.duplicateProjects({ ids: [] })).resolves.toEqual(
			[],
		);
		await state.editor.project.deleteProjects({ ids: [] });

		expect(state.savedProjects).toHaveLength(0);
		expect(state.deletedProjects).toHaveLength(0);
		expect(state.deletedMedia).toHaveLength(0);
	});

	test("delete removes project and media and drops the saved-list row", async () => {
		await state.editor.project.deleteProjects({ ids: [SOURCE_ID] });

		expect(state.deletedProjects).toEqual([SOURCE_ID]);
		expect(state.deletedMedia).toEqual([SOURCE_ID]);
		expect(
			state.editor.project.getSavedProjects().some((p) => p.id === SOURCE_ID),
		).toBe(false);
		// The deleted project was active: editor state is cleared, not left
		// pointing at a project that no longer exists.
		expect(state.editor.project.getActiveOrNull()).toBeNull();
		expect(state.editor.media.getAssets()).toHaveLength(0);
	});

	test("deleting a non-active project keeps the active project open", async () => {
		const listed = (
			state.editor.project as unknown as { savedProjects: TProjectMetadata[] }
		).savedProjects;
		listed.push({
			...state.source.metadata,
			id: "proj-lifecycle-other",
			name: "Other Reel",
		});

		await state.editor.project.deleteProjects({ ids: ["proj-lifecycle-other"] });

		expect(state.deletedProjects).toEqual(["proj-lifecycle-other"]);
		expect(state.editor.project.getActiveOrNull()?.metadata.id).toBe(SOURCE_ID);
		expect(
			state.editor.project.getSavedProjects().map((p) => p.id),
		).toContain(SOURCE_ID);
	});
});
