/**
 * Freeze Frame / Reverse source path anchoring.
 *
 * On device, tapping Freeze/Reverse on a custody-imported clip refused with
 * native's "Source media is not a local file: proxies/….mp4": the persisted
 * asset identities (`sourceNativeRelativePath` / `nativeRelativePath`) are
 * custody-RELATIVE, and the callers passed them verbatim to native, whose
 * `fileFromNativeUri` accepts only an absolute path or a `file://` URI.
 * Export and captions already anchor via `resolveNativeMediaRawPath`;
 * `resolveNativeSourceRawPath` is the same rule shared by Freeze/Reverse.
 * These tests pin: original-first preference, root anchoring, absolute
 * passthrough (legacy assets), and the honest null refusals.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
	__resetNativeMediaPathResolverForTests,
	registerNativeMediaPathResolver,
} from "@cutlyra/editor-core/media/native-paths";
import { resolveNativeSourceRawPath } from "./actions";

const ROOT = "/data/user/0/app.cutlyra.editor.qa3/no_backup";

function registerRoot(): void {
	registerNativeMediaPathResolver({
		root: ROOT,
		toPlaybackUri: (uri: string) => uri,
	});
}

beforeEach(() => {
	registerRoot();
});

afterEach(() => {
	__resetNativeMediaPathResolverForTests();
});

describe("resolveNativeSourceRawPath", () => {
	test("anchors the ORIGINAL custody path to the registered root", () => {
		expect(
			resolveNativeSourceRawPath({
				asset: {
					sourceNativeRelativePath: "Media/abc.mp4",
					nativeRelativePath: "proxies/abc.mp4",
				},
			}),
		).toBe(`${ROOT}/Media/abc.mp4`);
	});

	test("anchors the proxy path when no original is known (the on-device case)", () => {
		expect(
			resolveNativeSourceRawPath({
				asset: { nativeRelativePath: "proxies/697fe88a.mp4" },
			}),
		).toBe(`${ROOT}/proxies/697fe88a.mp4`);
	});

	test("passes an already-absolute legacy path through unchanged", () => {
		expect(
			resolveNativeSourceRawPath({
				asset: { sourceNativeRelativePath: "/legacy/Media/abc.mp4" },
			}),
		).toBe("/legacy/Media/abc.mp4");
	});

	test("returns null when the asset has no custody path", () => {
		expect(resolveNativeSourceRawPath({ asset: {} })).toBeNull();
	});

	test("returns null when no custody root is registered (web / pre-root)", () => {
		__resetNativeMediaPathResolverForTests();
		expect(
			resolveNativeSourceRawPath({
				asset: { nativeRelativePath: "proxies/abc.mp4" },
			}),
		).toBeNull();
		// An absolute path needs no resolver and still resolves.
		expect(
			resolveNativeSourceRawPath({
				asset: { nativeRelativePath: "/legacy/proxies/abc.mp4" },
			}),
		).toBe("/legacy/proxies/abc.mp4");
	});
});
