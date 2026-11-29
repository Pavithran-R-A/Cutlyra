import { calculateTotalDuration } from "@cutlyra/editor-core/timeline";
import type { EditorCore } from "@cutlyra/editor-core";
import { mediaTimeToSeconds, mediaTimeFromSeconds } from "@cutlyra/editor-core/wasm";
import { stepFrameSeconds } from "./frame-step-math";

export function stepFrameForward({ editor }: { editor: EditorCore }): void {
	const scene = editor.scenes.getActiveSceneOrNull();
	const tracks = scene?.tracks;
	const fps = editor.project.getActiveOrNull()?.settings.fps;
	const fpsFloat = fps ? fps.numerator / fps.denominator : 30;
	const currentSec = mediaTimeToSeconds({ time: editor.playback.getCurrentTime() });
	const totalSec = tracks
		? mediaTimeToSeconds({ time: calculateTotalDuration({ tracks }) })
		: currentSec;
	const next = stepFrameSeconds({
		currentSec,
		totalSec,
		fps: fpsFloat,
		direction: "forward",
	});
	editor.playback.seek({ time: mediaTimeFromSeconds({ seconds: Math.max(0, next) }) });
}

export function stepFrameBackward({ editor }: { editor: EditorCore }): void {
	const scene = editor.scenes.getActiveSceneOrNull();
	const tracks = scene?.tracks;
	const fps = editor.project.getActiveOrNull()?.settings.fps;
	const fpsFloat = fps ? fps.numerator / fps.denominator : 30;
	const currentSec = mediaTimeToSeconds({ time: editor.playback.getCurrentTime() });
	const totalSec = tracks
		? mediaTimeToSeconds({ time: calculateTotalDuration({ tracks }) })
		: currentSec;
	const next = stepFrameSeconds({
		currentSec,
		totalSec,
		fps: fpsFloat,
		direction: "backward",
	});
	editor.playback.seek({ time: mediaTimeFromSeconds({ seconds: Math.max(0, next) }) });
}