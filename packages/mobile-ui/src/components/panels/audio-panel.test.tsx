/**
 * Component-level acceptance tests for the Audio panel's bundled sound library.
 *
 * The catalogue itself is covered by `local-sounds.test.ts` (grouping, search,
 * provenance). What was never asserted is the behaviour a customer experiences:
 *
 *  - a Preview tap really starts playback of the bundled WAV bytes, through an
 *    `<audio>` element the panel owns;
 *  - only one preview plays at a time, and starting another stops the first;
 *  - a second tap stops it, and leaving the sheet stops it;
 *  - a WebView that refuses playback (autoplay policy, missing codec) clears the
 *    button instead of leaving it claiming to play silence;
 *  - Inserting is still one tap on the sound's own name.
 *
 * `globalThis.Audio` is replaced with a recorder, because jsdom implements
 * `HTMLMediaElement` but never actually decodes anything — the assertion we can
 * make honestly is "the right URL was handed to an element and it was played",
 * not "a speaker made noise". Real audible playback is listed as unverified in
 * `docs/qa/RELEASE_QUALIFICATION_2026-12-08.md`.
 */
import { installDom } from "../../test-support/install-dom";

installDom();

import { beforeEach, describe, expect, test, mock } from "bun:test";
import type { EditorCore } from "@cutlyra/editor-core";
import { getLocalSounds } from "@cutlyra/editor-core/sounds/local-sounds";

class FakeAudio {
	static instances: FakeAudio[] = [];
	static nextPlay: () => Promise<void> = () => Promise.resolve();

	readonly assignedUrls: string[] = [];
	playCalls = 0;
	pauseCalls = 0;
	paused = true;
	currentTime = 0;
	onended: (() => void) | null = null;
	private currentSrc = "";

	constructor(src: string) {
		this.currentSrc = src;
		this.assignedUrls.push(src);
		FakeAudio.instances.push(this);
	}

	get src(): string {
		return this.currentSrc;
	}

	set src(value: string) {
		this.currentSrc = value;
		this.assignedUrls.push(value);
	}

	play(): Promise<void> {
		this.playCalls += 1;
		this.paused = false;
		return FakeAudio.nextPlay();
	}

	pause(): void {
		this.pauseCalls += 1;
		this.paused = true;
	}
}

function installFakeAudio(): void {
	FakeAudio.instances = [];
	FakeAudio.nextPlay = () => Promise.resolve();
	Reflect.set(globalThis, "Audio", FakeAudio);
}

const inserted: Array<{ name: string; sourceUrl: string }> = [];
const insertedRefs: Array<{ trackId: string; elementId: string }> = [];

// Spread the real module so every other export stays exactly as shipped; only
// the two native-touching actions are replaced.
const actualActions = await import("../../editor/actions");
mock.module("../../editor/actions", () => ({
	...actualActions,
	insertLocalSound: ({
		sourceUrl,
		name,
	}: {
		sourceUrl: string;
		name: string;
	}) => {
		inserted.push({ name, sourceUrl });
		return Promise.resolve({ trackId: "track-audio", elementId: "clip-1" });
	},
	importAndPlaceAudio: () => Promise.resolve(0),
}));

const actualVoiceover = await import("../../editor/voiceover-recorder");
mock.module("../../editor/voiceover-recorder", () => ({
	...actualVoiceover,
	useVoiceoverRecorder: () => ({
		phase: "idle",
		elapsedMs: 0,
		error: null,
		start: () => {},
		stop: () => {},
		cancel: () => {},
	}),
}));

const { render, screen, fireEvent, cleanup, act } = await import("@testing-library/react");
const { AudioPanel } = await import("./audio-panel");

const sounds = getLocalSounds();
const chime = sounds.find((sound) => sound.name === "Soft Chime");
const pulse = sounds.find((sound) => sound.name === "Deep Pulse");
if (!chime || !pulse) throw new Error("the bundled catalogue lost Soft Chime / Deep Pulse");

/** The mocked actions never touch the editor, so an opaque object is enough. */
function isEditorCore(value: unknown): value is EditorCore {
	return typeof value === "object" && value !== null;
}

function fakeEditor(): EditorCore {
	const candidate: unknown = {};
	if (!isEditorCore(candidate)) throw new Error("invalid editor fixture");
	return candidate;
}

function renderPanel() {
	const view = render(
		<AudioPanel
			editor={fakeEditor()}
			onClose={() => {}}
			onInserted={(ref) => {
				insertedRefs.push(ref);
			}}
		/>,
	);
	return view;
}

const previewButton = (name: string) => screen.getByRole("button", { name: `Preview ${name}` });

beforeEach(() => {
	inserted.length = 0;
	insertedRefs.length = 0;
	installFakeAudio();
	cleanup();
});

describe("AudioPanel — bundled sound preview", () => {
	test("previewing a sound plays that sound's own WAV bytes", () => {
		renderPanel();
		fireEvent.click(previewButton("Soft Chime"));

		expect(FakeAudio.instances).toHaveLength(1);
		const audio = FakeAudio.instances[0];
		expect(audio.src).toBe(chime.sourceUrl);
		expect(audio.playCalls).toBe(1);
		expect(
			screen.getByRole("button", { name: "Stop previewing Soft Chime" }).getAttribute(
				"aria-pressed",
			),
		).toBe("true");
	});

	test("starting a second preview stops the first one", () => {
		renderPanel();
		fireEvent.click(previewButton("Soft Chime"));
		const first = FakeAudio.instances[0];

		fireEvent.click(previewButton("Deep Pulse"));

		expect(FakeAudio.instances).toHaveLength(2);
		expect(first.pauseCalls).toBe(1);
		expect(first.src).toBe("");
		const second = FakeAudio.instances[1];
		expect(second.src).toBe(pulse.sourceUrl);
		expect(second.playCalls).toBe(1);
	});

	test("a second tap stops the preview", () => {
		renderPanel();
		fireEvent.click(previewButton("Soft Chime"));
		const audio = FakeAudio.instances[0];

		fireEvent.click(screen.getByRole("button", { name: "Stop previewing Soft Chime" }));

		expect(audio.pauseCalls).toBe(1);
		expect(audio.src).toBe("");
		expect(screen.getByRole("button", { name: "Preview Soft Chime" })).toBeDefined();
	});

	test("leaving the sheet stops playback", () => {
		const view = renderPanel();
		fireEvent.click(previewButton("Soft Chime"));
		const audio = FakeAudio.instances[0];

		act(() => view.unmount());

		expect(audio.pauseCalls).toBe(1);
	});

	test("a refused play() clears the button instead of claiming to play", async () => {
		FakeAudio.nextPlay = () => Promise.reject(new Error("NotAllowedError"));
		renderPanel();
		fireEvent.click(previewButton("Soft Chime"));

		await act(async () => {
			await Promise.resolve();
			await Promise.resolve();
		});

		expect(
			screen.getByRole("button", { name: "Preview Soft Chime" }).getAttribute("aria-pressed"),
		).toBe("false");
		expect(FakeAudio.instances[0].src).toBe("");
	});
});

describe("AudioPanel — insert and filter", () => {
	test("inserting is one tap on the sound name and reports the new clip", async () => {
		renderPanel();
		fireEvent.click(screen.getByRole("button", { name: "Soft Chime" }));

		await act(async () => {
			await Promise.resolve();
		});

		expect(inserted).toEqual([{ name: "Soft Chime", sourceUrl: chime.sourceUrl }]);
		expect(insertedRefs).toEqual([{ trackId: "track-audio", elementId: "clip-1" }]);
	});

	test("a category chip narrows the list to that category", () => {
		renderPanel();
		expect(screen.queryByRole("button", { name: "Soft Chime" })).not.toBeNull();

		// Category chips are a radiogroup (one active category), not buttons.
		fireEvent.click(screen.getByRole("radio", { name: "Beat" }));

		expect(screen.queryByRole("button", { name: "Soft Chime" })).toBeNull();
		expect(screen.queryByRole("button", { name: "Deep Pulse" })).not.toBeNull();
	});
});
