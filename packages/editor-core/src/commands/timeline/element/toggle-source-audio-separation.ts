import { EditorCore } from "@/core";
import { Command, type CommandResult } from "@/commands/base-command";
import {
	buildSeparatedAudioElement,
	canExtractSourceAudio,
	isSourceAudioSeparated,
} from "@/timeline/audio-separation";
import {
	applyPlacement,
	resolveTrackPlacement,
} from "@/timeline/placement";
import { updateElementInSceneTracks } from "@/timeline/track-element-update";
import type {
	SceneTracks,
	TimelineElement,
	VideoElement,
	AudioElement,
} from "@/timeline/types";
import { generateUUID } from "@/utils/id";

export class ToggleSourceAudioSeparationCommand extends Command {
	private savedState: SceneTracks | null = null;

	constructor(
		private readonly params: {
			trackId: string;
			elementId: string;
		},
	) {
		super();
	}

	execute(): CommandResult | undefined {
		const editor = EditorCore.getInstance();
		this.savedState = editor.scenes.getActiveScene().tracks;

		const sourceTrack = [
			...this.savedState.overlay,
			this.savedState.main,
			...this.savedState.audio,
		].find((track) => track.id === this.params.trackId);
		if (!sourceTrack) {
			return;
		}
		const sourceElement = sourceTrack.elements.find(
			(element) => element.id === this.params.elementId,
		) as TimelineElement | undefined;
		if (!sourceElement || sourceElement.type !== "video") {
			return;
		}
		const videoElement: VideoElement = sourceElement;

		if (isSourceAudioSeparated({ element: videoElement })) {
			this.recoverSourceAudio({
				editor,
				savedState: this.savedState,
				videoElement,
			});
			return;
		}

		const mediaAsset = editor.media
			.getAssets()
			.find((asset) => asset.id === videoElement.mediaId);
		if (!canExtractSourceAudio(videoElement, mediaAsset)) {
			return;
		}
		if (videoElement.duration <= 0) {
			return;
		}

		// Avoid creating a duplicate separated audio element if one already
		// exists for this source (e.g. a previous partial extraction).
		const existingSeparated = findSeparatedAudioElement({
			tracks: this.savedState,
			videoElement,
		});
		if (existingSeparated) {
			editor.timeline.updateTracks(
				updateSourceAudioEnabled({
					tracks: this.savedState,
					trackId: this.params.trackId,
					elementId: this.params.elementId,
					isSourceAudioEnabled: false,
				}),
			);
			return;
		}

		const separatedAudioElement = {
			...buildSeparatedAudioElement({
				sourceElement: videoElement,
			}),
			id: generateUUID(),
		};
		const placementResult = resolveTrackPlacement({
			tracks: this.savedState,
			trackType: "audio",
			timeSpans: [
				{
					startTime: separatedAudioElement.startTime,
					duration: separatedAudioElement.duration,
				},
			],
			strategy: { type: "firstAvailable" },
		});
		if (!placementResult) {
			return;
		}
		const appliedPlacement = applyPlacement({
			tracks: this.savedState,
			placementResult,
			elements: [separatedAudioElement],
		});
		if (!appliedPlacement) {
			return;
		}

		editor.timeline.updateTracks(
			updateSourceAudioEnabled({
				tracks: appliedPlacement.updatedTracks,
				trackId: this.params.trackId,
				elementId: this.params.elementId,
				isSourceAudioEnabled: false,
			}),
		);
	}

	private recoverSourceAudio({
		editor,
		savedState,
		videoElement,
	}: {
		editor: ReturnType<typeof EditorCore.getInstance>;
		savedState: SceneTracks;
		videoElement: VideoElement;
	}): void {
		const separated = findSeparatedAudioElement({
			tracks: savedState,
			videoElement,
		});

		// If the separated audio element was independently edited, keep it and
		// leave the original source audio muted to avoid doubled playback.
		if (separated && isSeparatedAudioEdited({ separated, source: videoElement })) {
			// Do not re-enable original audio: the edited track remains the
			// authoritative audio for this clip.
			return;
		}

		// Remove the (unedited) separated audio element, if present, and
		// restore the original source audio.
		let tracks = savedState;
		if (separated) {
			tracks = removeAudioElement({ tracks, elementId: separated.id });
		}
		tracks = updateSourceAudioEnabled({
			tracks,
			trackId: this.params.trackId,
			elementId: this.params.elementId,
			isSourceAudioEnabled: true,
		});
		editor.timeline.updateTracks(tracks);
	}

	undo(): void {
		if (!this.savedState) {
			return;
		}

		const editor = EditorCore.getInstance();
		editor.timeline.updateTracks(this.savedState);
	}
}

function updateSourceAudioEnabled({
	tracks,
	trackId,
	elementId,
	isSourceAudioEnabled,
}: {
	tracks: SceneTracks;
	trackId: string;
	elementId: string;
	isSourceAudioEnabled: boolean;
}): SceneTracks {
	return updateElementInSceneTracks({
		tracks,
		trackId,
		elementId,
		elementPredicate: (element): element is VideoElement =>
			element.type === "video",
		update: (element) => ({
			...element,
			isSourceAudioEnabled,
		}),
	});
}

function findSeparatedAudioElement({
	tracks,
	videoElement,
}: {
	tracks: SceneTracks;
	videoElement: VideoElement;
}): AudioElement | null {
	for (const track of tracks.audio) {
		for (const element of track.elements) {
			if (element.type !== "audio" || element.sourceType !== "upload") {
				continue;
			}
			// Prefer the persistent link when present (handles moved/trimmed
			// audio better than timing heuristics).
			if (element.sourceElementId) {
				if (element.sourceElementId === videoElement.id) {
					return element as AudioElement;
				}
				continue;
			}
			// Backward-compatible fallback for older projects.
			if (
				element.mediaId === videoElement.mediaId &&
				Math.abs(element.startTime - videoElement.startTime) < 1e-6 &&
				Math.abs(element.duration - videoElement.duration) < 1e-6
			) {
				return element as AudioElement;
			}
		}
	}
	return null;
}

function isSeparatedAudioEdited({
	separated,
	source,
}: {
	separated: AudioElement;
	source: VideoElement;
}): boolean {
	const rebuilt = buildSeparatedAudioElement({ sourceElement: source });
	return (
		separated.trimStart !== rebuilt.trimStart ||
		separated.trimEnd !== rebuilt.trimEnd ||
		separated.duration !== rebuilt.duration ||
		separated.startTime !== rebuilt.startTime ||
		separated.sourceDuration !== rebuilt.sourceDuration ||
		separated.params?.volume !== rebuilt.params?.volume ||
		separated.params?.muted !== rebuilt.params?.muted ||
		JSON.stringify(separated.retime) !== JSON.stringify(rebuilt.retime) ||
		JSON.stringify(separated.animations) !==
			JSON.stringify(rebuilt.animations)
	);
}

function removeAudioElement({
	tracks,
	elementId,
}: {
	tracks: SceneTracks;
	elementId: string;
}): SceneTracks {
	return {
		...tracks,
		audio: tracks.audio.map((track) => ({
			...track,
			elements: track.elements.filter((el) => el.id !== elementId),
		})),
	};
}
