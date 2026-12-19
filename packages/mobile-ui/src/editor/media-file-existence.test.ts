/**
 * Missing-media detection for a LOST CUSTODY FILE.
 *
 * QA step 11 (POCO, 2026-12-17): renaming a project's media file in app
 * custody left the Edit panel showing "Replace" instead of "Relink media",
 * and the export preflight accepted the project (the export then failed in
 * native with the vague "Export failed: Asset loader error").
 *
 * Root cause: `isClipMediaMissing` only checked whether the clip's mediaId
 * was present in the project's asset metadata, and `buildNativeEdlAssetResolver`
 * built a `sourceUri` from the persisted custody-relative path without
 * checking that the file exists. A lost backing file leaves the metadata row
 * intact, so both checks said "fine".
 *
 * The host probes the custody file through the playback URL
 * (`fetch(url, { method: "HEAD" })` — 200 vs 404 on device). These tests pin:
 *   - a failed probe marks the path missing even though the asset row exists;
 *   - `isClipMediaMissing` reports the clip as missing (Edit → Relink media);
 *   - the EDL resolver returns null for that asset (sourceUri null → export
 *     preflight refuses with "file is no longer available");
 *   - a missing original with a readable proxy is NOT missing and falls back
 *     to the proxy;
 *   - with no native resolver registered (web / test) nothing is marked
 *     missing.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { EditorCore } from "@cutlyra/editor-core";
import type { EdlAssetResolver } from "@cutlyra/editor-core/edl";
import {
	__resetNativeMediaPathResolverForTests,
	registerNativeMediaPathResolver,
} from "@cutlyra/editor-core/media/native-paths";
import {
	__resetMissingMediaFileCacheForTests,
	buildNativeEdlAssetResolver,
	isClipMediaMissing,
	probeMissingMediaFiles,
} from "./actions";

const ROOT = "/data/user/0/app.cutlyra.editor.qa3/no_backup";

type EdlAsset = Parameters<EdlAssetResolver>[0]["asset"];
type ProbeAsset = EdlAsset & { name: string; type: "video" };

function videoAsset(
	overrides: Partial<ProbeAsset> & { id: string },
): ProbeAsset {
	return {
		name: "clip.mp4",
		type: "video",
		size: 1_000_000,
		lastModified: 0,
		...overrides,
	};
}

function isEditorCore(value: unknown): value is EditorCore {
	return (
		typeof value === "object" &&
		value !== null &&
		"scenes" in value &&
		"media" in value
	);
}

function editorWithClip(asset: ProbeAsset): EditorCore {
	const candidate: unknown = {
		scenes: {
			getActiveSceneOrNull: () => ({
				tracks: {
					main: {
						id: "main",
						type: "video",
						name: "Main",
						elements: [
							{
								id: "clip-1",
								name: asset.name,
								type: "video",
								mediaId: asset.id,
								startTime: 0,
								duration: 120_000,
								trimStart: 0,
								trimEnd: 0,
								params: {},
							},
						],
					},
					overlay: [],
					audio: [],
				},
			}),
		},
		media: { getAssets: () => [asset] },
	};
	if (!isEditorCore(candidate)) throw new Error("invalid editor fixture");
	return candidate;
}

beforeEach(() => {
	registerNativeMediaPathResolver({
		root: ROOT,
		toPlaybackUri: (uri: string) => uri,
	});
});

afterEach(() => {
	__resetNativeMediaPathResolverForTests();
	__resetMissingMediaFileCacheForTests();
});

describe("missing custody file detection", () => {
	test("a failed file probe marks the asset missing even though its metadata row exists", async () => {
		const asset = videoAsset({ id: "asset-gone", nativeRelativePath: "proxies/gone.mp4" });
		const missing = await probeMissingMediaFiles({
			assets: [asset],
			exists: async () => false,
		});
		expect(missing).toEqual(["asset-gone"]);

		// The EDL resolver now refuses to hand native a dead sourceUri.
		const resolved = buildNativeEdlAssetResolver()({
			mediaId: asset.id,
			asset,
		});
		expect(resolved).toBeNull();
	});

	test("isClipMediaMissing reports the clip after a failed probe (Edit shows Relink media)", async () => {
		const asset = videoAsset({ id: "asset-gone", nativeRelativePath: "proxies/gone.mp4" });
		const editor = editorWithClip(asset);
		const ref = { trackId: "main", elementId: "clip-1" };

		// Metadata-only check (the old behaviour): the asset row exists, so false.
		expect(isClipMediaMissing({ editor, ref })).toBe(false);

		await probeMissingMediaFiles({ assets: [asset], exists: async () => false });
		expect(isClipMediaMissing({ editor, ref })).toBe(true);
	});

	test("a readable custody file stays resolvable and not missing", async () => {
		const asset = videoAsset({ id: "asset-ok", nativeRelativePath: "proxies/ok.mp4" });
		const probed: string[] = [];
		const missing = await probeMissingMediaFiles({
			assets: [asset],
			exists: async (url) => {
				probed.push(url);
				return url === `${ROOT}/proxies/ok.mp4`;
			},
		});
		expect(missing).toEqual([]);
		expect(probed).toEqual([`${ROOT}/proxies/ok.mp4`]);

		const resolved = buildNativeEdlAssetResolver()({
			mediaId: asset.id,
			asset,
		});
		expect(resolved?.sourceUri).toBe(`${ROOT}/proxies/ok.mp4`);
	});

	test("a missing original with a readable proxy is not missing and falls back to the proxy", async () => {
		const asset = videoAsset({
			id: "asset-proxy",
			sourceNativeRelativePath: "media/orig.mp4",
			nativeRelativePath: "proxies/proxy.mp4",
		});
		const missing = await probeMissingMediaFiles({
			assets: [asset],
			exists: async (url) => url === `${ROOT}/proxies/proxy.mp4`,
		});
		expect(missing).toEqual([]);

		const editor = editorWithClip(asset);
		expect(
			isClipMediaMissing({ editor, ref: { trackId: "main", elementId: "clip-1" } }),
		).toBe(false);
		const resolved = buildNativeEdlAssetResolver()({
			mediaId: asset.id,
			asset,
		});
		expect(resolved?.sourceUri).toBe(`${ROOT}/proxies/proxy.mp4`);
		expect(resolved?.proxyUri).toBe(`${ROOT}/proxies/proxy.mp4`);
		expect(resolved?.rotationDegrees).toBe(0);
	});

	test("no native resolver registered: unknown, never a false missing", async () => {
		__resetNativeMediaPathResolverForTests();
		const asset = videoAsset({ id: "asset-web", nativeRelativePath: "proxies/web.mp4" });
		const missing = await probeMissingMediaFiles({
			assets: [asset],
			exists: async () => false,
		});
		expect(missing).toEqual([]);

		const editor = editorWithClip(asset);
		expect(
			isClipMediaMissing({ editor, ref: { trackId: "main", elementId: "clip-1" } }),
		).toBe(false);
	});
});
