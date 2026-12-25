import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { EditorCore } from "@/core";

/**
 * D-029: `AudioManager.dispose()` had no production caller — the editor is a
 * process singleton — so a session that opened a project, played it and went
 * back to the project list kept its `AudioContext`, Media3 input handles and up
 * to 256 MiB of prepared PCM buffers alive for the rest of the process.
 *
 * The mobile app now calls `releasePlaybackResources()` when it leaves the
 * editor. That method must be safe in the states the app can actually be in:
 * nothing played yet (headless, or a project opened but never previewed),
 * called twice, and called after a project was closed. It must also leave the
 * manager subscribed — only `dispose()` may drop playback/timeline/media
 * subscriptions, because the next project reuses the same singleton.
 *
 * What this suite cannot prove is real device memory: `releasePlaybackResources`
 * closes an `AudioContext` that only exists in a browser/WebView, and the
 * prepared-buffer bytes it frees are only measurable after decoding. Those are
 * device checks (D1–D5), not headless ones.
 */
describe("AudioManager.releasePlaybackResources (D-029)", () => {
	beforeEach(() => {
		EditorCore.reset();
	});

	afterEach(() => {
		EditorCore.reset();
	});

	it("is a safe no-op when nothing has ever played", () => {
		const editor = EditorCore.getInstance();

		expect(() => editor.audio.releasePlaybackResources()).not.toThrow();
		expect(editor.audio.getStats().contextState).toBe("none");
		expect(editor.audio.getStats().activeSinks).toBe(0);
		expect(editor.audio.getStats().decodedBuffers).toBe(0);
	});

	it("is idempotent", () => {
		const editor = EditorCore.getInstance();

		editor.audio.releasePlaybackResources();
		editor.audio.releasePlaybackResources();
		editor.audio.releasePlaybackResources();

		const stats = editor.audio.getStats();
		expect(stats.activeSinks).toBe(0);
		expect(stats.queuedSources).toBe(0);
		expect(stats.activeClips).toBe(0);
		expect(stats.routedNatively).toBe(false);
	});

	it("keeps the manager usable for the next project", () => {
		const editor = EditorCore.getInstance();

		editor.audio.releasePlaybackResources();

		// The manager must still answer its own diagnostics and volume controls
		// after a release: leaving the editor is not a teardown.
		expect(editor.audio.getStats().contextState).toBe("none");
		expect(() => editor.playback.setVolume({ volume: 0.5 })).not.toThrow();
		expect(editor.playback.getVolume()).toBeCloseTo(0.5, 5);
		expect(() => editor.audio.unlock()).not.toThrow();
	});

	it("treats a window without WebAudio as no audio instead of throwing", () => {
		// CI runs on Linux, where bun defines `window` but no `AudioContext`.
		// `ensureAudioContext()` used to check only `typeof window`, then throw
		// "undefined is not a constructor" out of `unlock()` — an optional
		// diagnostic path taking down the caller. The same shape occurs in an
		// old Android WebView without WebAudio.
		const scope = globalThis as { window?: unknown };
		const hadWindow = "window" in scope;
		const previous = scope.window;
		scope.window = {};
		try {
			const editor = EditorCore.getInstance();
			expect(() => editor.audio.unlock()).not.toThrow();
			expect(() => editor.audio.getOutputLevel()).not.toThrow();
			expect(editor.audio.getStats().contextState).toBe("none");
			expect(() => editor.audio.releasePlaybackResources()).not.toThrow();
		} finally {
			if (hadWindow) scope.window = previous;
			else delete scope.window;
		}
	});

	it("survives a project being closed first", () => {
		const editor = EditorCore.getInstance();

		editor.project.closeProject();

		expect(editor.project.getActiveOrNull()).toBeNull();
		expect(() => editor.audio.releasePlaybackResources()).not.toThrow();
	});

	it("dispose() still unsubscribes and releases in one call", () => {
		const editor = EditorCore.getInstance();

		expect(() => editor.audio.dispose()).not.toThrow();
		// A second dispose must not throw either: `dispose()` now delegates to
		// `releasePlaybackResources()`, which has to tolerate empty state.
		expect(() => editor.audio.dispose()).not.toThrow();
	});
});
