/**
 * M8 panel <-> engine bridge. Every function here wraps a REAL
 * `@cutlyra/editor-core` command and is called directly by panel
 * components (components/panels/*) — no mock layer, no local-only state
 * standing in for engine state. Each function returns nothing; callers
 * re-read state through `useEditor()` selectors (see use-selection.ts),
 * which is how the whole engine's React bridge is designed to be consumed
 * (see `@cutlyra/editor-core/react`'s own header comment).
 */
import type {
	EditorCore,
	MediaAsset,
	MediaType,
	NativeMediaSource,
	TCanvasSize,
} from "@cutlyra/editor-core";
import { referencedCustodyPaths } from "@cutlyra/editor-core";
import type { CaptionWord, ElementRef, RetimeConfig, TimelineElement } from "@cutlyra/editor-core/timeline";
import {
	DEFAULT_AUDIO_DUCKING,
	clampDuckingSettings,
	normalizeAudioRole,
	type AudioDuckingSettings,
	type AudioRole,
} from "@cutlyra/editor-core/timeline";
import type { ParamValues } from "@cutlyra/editor-core/params";
import type {
	Template,
	TemplateApplySummary,
	TemplateMediaAssignments,
	TemplateTextOverrides,
} from "@cutlyra/editor-core/templates";
import { applyTemplateToNewProject } from "@cutlyra/editor-core/templates";
import { toggleRefInSelection } from "../timeline/multi-select";
import {
	DuplicateElementsCommand,
	SplitElementsCommand,
	UpdateElementsCommand,
	InsertElementCommand,
	AddClipEffectCommand,
	UpdateClipEffectParamsCommand,
	RemoveClipEffectCommand,
	ToggleClipEffectCommand,
	UpdateProjectSettingsCommand,
	TransitionsSnapshotCommand,
	TracksSnapshotCommand,
	ReplaceClipMediaCommand,
	RemoveMediaAssetCommand,
} from "@cutlyra/editor-core/commands";
import {
	FREEZE_HOLD_DEFAULT_SECONDS,
	FREEZE_HOLD_MAX_SECONDS,
	FREEZE_HOLD_MIN_SECONDS,
	FreezeFrameError,
	clampFreezeHoldSeconds,
	freezeFrameConfigFromCapture,
	freezeSourceTimestampMicros,
	persistFreezeFrame,
} from "@cutlyra/editor-core/media/freeze-frame";
import {
	REVERSE_DEFAULT_FPS,
	REVERSE_SUBDIR,
	buildReversedElementPatch,
	reverseSourceRange,
	reversedAssetName,
} from "@cutlyra/editor-core/media/reverse";
import { storageService } from "@cutlyra/editor-core/services/storage/service";
import {
	buildTextElement,
	buildLibraryAudioElement,
	buildStickerElement,
	buildGraphicElement,
	findTrackInSceneTracks,
	calculateTotalDuration,
	isVisualElement,
	computeGroupResize,
	type GroupResizeMember,
} from "@cutlyra/editor-core/timeline";
import {
	addMediaTime,
	subMediaTime,
	maxMediaTime,
	mediaTime,
	mediaTimeToSeconds,
	roundFrameTicks,
} from "@cutlyra/editor-core/wasm";
import { registerDefaultGraphics } from "@cutlyra/editor-core/graphics";
import { buildElementFromMedia } from "@cutlyra/editor-core/timeline";
import {
	normalizeTransitionDirection,
	normalizeTransitionKind,
	TRANSITION_DEFINITIONS,
} from "@cutlyra/editor-core/timeline";
import { rewriteCaptionWords } from "./caption-text";
import { DEFAULT_TEXT_SHADOW } from "@cutlyra/editor-core/text/typography";
import { buildAudioFadeParamsPatch } from "@cutlyra/editor-core/timeline/audio-fades";
import {
	adjacentClipKeyframeTime,
	applyClipKeyframeEasing,
	buildClipKeyframeRemovals,
	buildClipKeyframeUpserts,
	clipLocalTime,
	findClipKeyframeAtTime,
	frameTicksFor,
	getClipKeyframeTimes,
	hasClipKeyframes,
	isClipKeyframePath,
	segmentKeyframeTimeAt,
	snapLocalTimeToFrame,
	type ClipKeyframeEasing,
} from "./keyframes";
import {
	buildVolumeAnimations,
	readVolumeInterpolation,
	readVolumeKeyframePoints,
	removeVolumeAnimations,
	resolveVolumeDbAtTime,
	type VolumeInterpolation,
	type VolumeKeyframePoint,
} from "./volume-keyframes";
import { getNativeBridge } from "@cutlyra/native-bridge";
import {
	ensureLibraryAudioAsset,
	importMediaFromNative,
	materializeLibraryAudio,
	mediaTimeFromSeconds,
	resolveNativeMediaPath,
	resolveNativeMediaRawPath,
	TICKS_PER_SECOND,
	ZERO_MEDIA_TIME,
	type MediaTime,
	type NativeImportProgress,
} from "@cutlyra/editor-core";
import type { EdlAssetResolver } from "@cutlyra/editor-core/edl";
import {
	DEFAULT_DEAD_SPACE_OPTIONS,
	detectDeadSpace,
	type DeadSpaceOptions,
	type DeadSpaceRefusal,
	type FrameFeatures,
} from "@cutlyra/editor-core/media/dead-space";
import { getSourceDeadSpaceFeatures } from "@cutlyra/editor-core/media/dead-space-analysis";
import {
	applyDeadSpaceCutToTracks,
	planDeadSpaceCut,
} from "@cutlyra/editor-core/timeline/dead-space-cut";
import {
	planClipMediaReplacement,
	type ReplaceMediaClampPreview,
	type ReplaceMediaPlanOk,
	type ReplaceMediaRejectionReason,
} from "@cutlyra/editor-core/timeline";
import { getSourceSpanAtClipTime } from "@cutlyra/editor-core/retime";
import { getMainTrackAppendTime } from "./main-track-append";

/**
 * Raw absolute sandbox path of a clip's source media for native consumers
 * (Freeze capture, Reverse generation): the ORIGINAL custody file first,
 * then the preview proxy — the same preference as the EDL resolver. The
 * persisted identities are custody-RELATIVE, so they must be anchored to
 * the registered custody root; passing the relative path verbatim makes
 * native `fileFromNativeUri` reject it ("Source media is not a local
 * file: proxies/…"), which broke Freeze/Reverse on device while export
 * and captions worked. Returns null when no custody path is known or no
 * resolver is registered (web / pre-root), so callers refuse honestly
 * instead of handing native an unresolvable path.
 */
export function resolveNativeSourceRawPath({
	asset,
}: {
	asset: Pick<MediaAsset, "sourceNativeRelativePath" | "nativeRelativePath">;
}): string | null {
	if (asset.sourceNativeRelativePath) {
		return asset.sourceNativeRelativePath.startsWith("/")
			? asset.sourceNativeRelativePath
			: resolveNativeMediaRawPath(asset.sourceNativeRelativePath);
	}
	if (asset.nativeRelativePath) {
		return asset.nativeRelativePath.startsWith("/")
			? asset.nativeRelativePath
			: resolveNativeMediaRawPath(asset.nativeRelativePath);
	}
	return null;
}

/**
 * Custody-relative paths that can back an asset, original first then proxy.
 * Deduplicated so an asset whose original and proxy are the same file is not
 * probed twice.
 */
function custodyRelativePaths(asset: {
	sourceNativeRelativePath?: string;
	nativeRelativePath?: string;
}): string[] {
	const paths: string[] = [];
	for (const path of [asset.sourceNativeRelativePath, asset.nativeRelativePath]) {
		if (typeof path === "string" && path.length > 0 && !paths.includes(path)) {
			paths.push(path);
		}
	}
	return paths;
}

/**
 * Custody-relative paths whose backing file a host file probe found missing.
 * Populated by `probeMissingMediaFiles`; read synchronously by the EDL
 * resolver and `isClipMediaMissing`. Empty until a probe runs, so hosts
 * without a native media filesystem (web, tests) behave exactly as before.
 */
const missingMediaPaths = new Set<string>();

/** Test hook: clear the probed-missing-path cache. */
export function __resetMissingMediaFileCacheForTests(): void {
	missingMediaPaths.clear();
}

async function defaultMediaFileExists(playbackUrl: string): Promise<boolean> {
	try {
		const response = await fetch(playbackUrl, { method: "HEAD" });
		return response.ok;
	} catch {
		return false;
	}
}

/**
 * Checks that each asset's persisted custody file(s) still exist, through the
 * host's playback URL (a HEAD against the Capacitor file server returns 200
 * for a present file and 404 for a lost one). A lost backing file leaves the
 * project's asset metadata intact, so metadata-only checks cannot see it.
 *
 * Updates the module cache used by `buildNativeEdlAssetResolver` and
 * `isClipMediaMissing`. A path with no registered host resolver is left
 * UNKNOWN (never marked missing). Returns the ids of assets for which every
 * resolvable candidate file is gone.
 */
export async function probeMissingMediaFiles({
	assets,
	exists = defaultMediaFileExists,
}: {
	assets: Array<{
		id: string;
		sourceNativeRelativePath?: string;
		nativeRelativePath?: string;
	}>;
	exists?: (playbackUrl: string) => Promise<boolean>;
}): Promise<string[]> {
	const missing: string[] = [];
	for (const asset of assets) {
		const paths = custodyRelativePaths(asset);
		let anyResolvable = false;
		let anyAvailable = false;
		for (const relativePath of paths) {
			const playbackUrl = resolveNativeMediaPath(relativePath);
			if (!playbackUrl) continue;
			anyResolvable = true;
			const available = await exists(playbackUrl);
			if (available) {
				missingMediaPaths.delete(relativePath);
				anyAvailable = true;
			} else {
				missingMediaPaths.add(relativePath);
			}
		}
		if (anyResolvable && !anyAvailable) missing.push(asset.id);
	}
	return missing;
}

/**
 * The EDL asset resolver for native exports (2026-08-20, fixes the on-device
 * "asset could not be resolved to a readable URL" failure): maps each
 * asset's persisted custody-relative paths back to RAW absolute sandbox
 * paths for the native exporter. Prefers the full-resolution ORIGINAL
 * (export quality never depends on the 540p preview proxy); falls back to
 * the proxy for assets imported before source-path persistence — degraded
 * output beats a failed export — and for an original file a probe found
 * missing. Returns null when neither path is known or every known file is
 * gone, so `findUnresolvedMediaClips`/`assertMediaReferencesResolved` refuse
 * the export with the clips named instead of dying in native with the vague
 * "Asset loader error".
 */
export function buildNativeEdlAssetResolver(): EdlAssetResolver {
	return ({ asset }) => {
		const sourceRelative =
			asset.sourceNativeRelativePath &&
			!missingMediaPaths.has(asset.sourceNativeRelativePath)
				? asset.sourceNativeRelativePath
				: null;
		const proxyRelative =
			asset.nativeRelativePath && !missingMediaPaths.has(asset.nativeRelativePath)
				? asset.nativeRelativePath
				: null;
		const source = sourceRelative
			? resolveNativeMediaRawPath(sourceRelative)
			: null;
		const proxy = proxyRelative ? resolveNativeMediaRawPath(proxyRelative) : null;
		const sourceUri = source ?? proxy;
		if (!sourceUri) return null;

		// Animated GIF: hand the exporter every decoded frame with its own
		// delay, so Media3 plays the animation rather than one still. A
		// missing frame is a hard error — silently exporting a still would
		// misrepresent the project.
		const gifFrames = asset.gif?.frames;
		const gif =
			gifFrames && gifFrames.length > 0
				? {
						loopCount: asset.gif?.loopCount ?? 0,
						frames: gifFrames.map((frame) => {
							const uri = resolveNativeMediaRawPath(frame.relativePath);
							if (!uri) {
								throw new Error(
									`GIF frame is missing from media custody: ${frame.relativePath}`,
								);
							}
							return {
								uri,
								durationTicks: mediaTimeFromSeconds({
									seconds: frame.delayMs / 1000,
								}),
							};
						}),
				  }
				: undefined;

		return {
			sourceUri,
			proxyUri: proxy,
			// The proxy is baked upright; only the original needs its
			// display rotation applied at export time.
			rotationDegrees: source ? (asset.sourceRotationDegrees ?? 0) : 0,
			...(gif ? { gif } : {}),
		};
	};
}

/**
 * Minimal bridge surface the GIF export preflight needs. Structural on
 * purpose: the real `NativeBridge` satisfies it, and tests can pass a fake
 * without constructing a shell.
 */
export interface GifExportPreflightBridge {
	prepareGifExport?(params: {
		assetId: string;
		frames: { relativePath: string; delayMs: number }[];
	}): Promise<unknown>;
}

/** A GIF cannot be exported as authored. `message` carries the native
 *  refusal VERBATIM (including the offending frame path), because that is
 *  what tells the user which file to re-import. */
export class GifExportPreflightError extends Error {
	readonly assetName: string;
	constructor({ assetName, message, cause }: { assetName: string; message: string; cause?: unknown }) {
		super(`GIF "${assetName}" can't be exported: ${message}`);
		this.name = "GifExportPreflightError";
		this.assetName = assetName;
		this.cause = cause;
	}
}

export interface GifExportPreflightSummary {
	/** GIF assets whose frames were actually decoded by the native side. */
	checkedAssets: number;
	checkedFrames: number;
	/** True when this platform/build has no native preflight (the exporter then
	 *  reports any frame problem itself). */
	skipped: boolean;
}

/**
 * Export preflight for animated-GIF assets.
 *
 * The exporter feeds the asset's decoded per-frame PNGs into the EDL, so a
 * missing or corrupt frame used to surface only as a generic Media3 "asset
 * loader error" after encoding had already started. Here every referenced
 * frame is decoded by the native side first; a refusal is raised as a typed
 * [GifExportPreflightError] whose text is the native message verbatim.
 */
export async function assertGifFramesExportable({
	editor,
	bridge,
}: {
	editor: EditorCore;
	bridge?: GifExportPreflightBridge | null;
}): Promise<GifExportPreflightSummary> {
	const gifAssets = editor.media
		.getAssets()
		.filter((asset) => (asset.gif?.frames?.length ?? 0) > 0);
	if (gifAssets.length === 0) {
		return { checkedAssets: 0, checkedFrames: 0, skipped: false };
	}

	const resolved = bridge === undefined ? await getNativeBridge() : bridge;
	const prepare = resolved?.prepareGifExport;
	if (!prepare) {
		return { checkedAssets: 0, checkedFrames: 0, skipped: true };
	}

	let checkedFrames = 0;
	for (const asset of gifAssets) {
		const frames = (asset.gif?.frames ?? []).map((frame) => ({
			relativePath: frame.relativePath,
			delayMs: frame.delayMs,
		}));
		if (frames.length === 0) continue;
		try {
			await prepare({ assetId: asset.id, frames });
			checkedFrames += frames.length;
		} catch (error) {
			throw new GifExportPreflightError({
				assetName: asset.name,
				message: error instanceof Error ? error.message : String(error),
				cause: error,
			});
		}
	}
	return { checkedAssets: gifAssets.length, checkedFrames, skipped: false };
}

export type NativeImportProgressHandler = (
	progress: NativeImportProgress,
) => void;
import type { FrameRate } from "opencut-wasm";

// --------------------------------- reads -----------------------------------

export function getElement({
	editor,
	ref,
}: {
	editor: EditorCore;
	ref: ElementRef;
}): TimelineElement | null {
	const tracks = editor.scenes.getActiveSceneOrNull()?.tracks;
	if (!tracks) return null;
	const track = findTrackInSceneTracks({ tracks, trackId: ref.trackId });
	return track?.elements.find((el) => el.id === ref.elementId) ?? null;
}

// -------------------------------- selection ---------------------------------

export function selectElement({ editor, ref }: { editor: EditorCore; ref: ElementRef | null }): void {
	editor.selection.setSelectedElements({ elements: ref ? [ref] : [] });
}

/**
 * Multi-select tap: adds the clip to the current element selection, or takes
 * it out when it is already in it. The engine already holds an ordered
 * `ElementRef[]`, so batch Delete/Duplicate work with no new command; this is
 * only the membership rule (see `timeline/multi-select.ts`).
 */
export function toggleElementSelection({
	editor,
	ref,
}: {
	editor: EditorCore;
	ref: ElementRef;
}): void {
	editor.selection.setSelectedElements({
		elements: toggleRefInSelection({ refs: editor.selection.getSelectedElements(), ref }),
	});
}

// ----------------------------- Edit panel (clip) ----------------------------

export function splitAtPlayhead({ editor, ref }: { editor: EditorCore; ref: ElementRef }): void {
	editor.command.execute({
		command: new SplitElementsCommand({
			elements: [ref],
			splitTime: editor.playback.getCurrentTime(),
		}),
	});
}

/**
 * MAGNETIC delete (founder, 2026-08-22: "split a clip twice and cut the
 * middle clip — the 2 clips don't snap together"): the main track never
 * keeps a hole. One TracksSnapshotCommand does the removal AND re-butts
 * the main track, so undo restores both in a single step. Overlay/audio
 * tracks are free-position — plain removal, no ripple. The generic
 * DeleteElementsCommand stays gap-preserving for the desktop timeline.
 */
export function deleteSelected({ editor, refs }: { editor: EditorCore; refs: ElementRef[] }): void {
	const before = editor.scenes.getActiveScene().tracks;
	const strip = <T extends { id: string; elements: TimelineElement[] }>(track: T): T => ({
		...track,
		elements: track.elements.filter(
			(el) => !refs.some((r) => r.trackId === track.id && r.elementId === el.id),
		),
	});
	const strippedMain = strip(before.main);
	let cursor = ZERO_MEDIA_TIME;
	const rebuttedElements = [...strippedMain.elements]
		.sort((a, b) => a.startTime - b.startTime)
		.map((el) => {
			const next = el.startTime === cursor ? el : { ...el, startTime: cursor };
			cursor = addMediaTime({ a: cursor, b: el.duration });
			return next;
		});
	const after = {
		main: { ...strippedMain, elements: rebuttedElements },
		overlay: before.overlay.map(strip),
		audio: before.audio.map(strip),
	};
	editor.command.execute({ command: new TracksSnapshotCommand({ before, after }) });
	editor.selection.setSelectedElements({ elements: [] });
}

export function duplicateSelected({ editor, refs }: { editor: EditorCore; refs: ElementRef[] }): void {
	editor.command.execute({ command: new DuplicateElementsCommand({ elements: refs }) });
}

/**
 * Timeline trim commit (the founder's "can't trim / can't extend back out
 * after split" fix): turns a finished handle drag into ONE undoable
 * UpdateElementsCommand through editor-core's `computeGroupResize` — the
 * same frame-snapped, source-extent-clamped math the desktop timeline uses
 * (trimStart/trimEnd move with the edge, so a split clip's cut-off material
 * can be pulled back out; extension stops at the real source extent).
 *
 * The MAIN track is magnetic, CapCut-style: the trimmed clip's neighbors
 * never bound the drag — instead every element at-or-after the clip's end
 * RIPPLES by the applied delta so the track stays butted. A left-edge trim
 * additionally pins the clip's startTime (the in-point changes, the clip
 * stays glued to its previous neighbor — magnetic-timeline semantics, not
 * the desktop's slide-the-start behavior). Free-position tracks keep their
 * neighbor bounds and don't ripple.
 */
export function commitElementTrim({
	editor,
	trackId,
	elementId,
	edge,
	boundarySec,
}: {
	editor: EditorCore;
	trackId: string;
	elementId: string;
	edge: "start" | "end";
	boundarySec: number;
}): void {
	// A trim drag scrubs through the engine's preview overlay
	// (scrubElementTrim) — the commit replaces it with the real command.
	editor.timeline.discardPreview();
	const result = computeTrimPatches({ editor, trackId, elementId, edge, boundarySec });
	if (!result || result.patches.length === 0) return;
	editor.command.execute({
		command: new UpdateElementsCommand({ updates: result.patches }),
	});
}

/**
 * Live trim scrub (round 27, founder: "the preview area should reflect
 * the frame that I'm trimming to"): every trim-preview tick pushes the
 * SAME patches the commit would make into the engine's preview overlay
 * (so the renderer composes the post-trim timeline — including the
 * main-track ripple, so nothing overlaps) and seeks to just inside the
 * dragged edge. The timeline STRIP keeps its own local preview; only the
 * renderer consumes the overlay (getRenderTracks).
 */
export function scrubElementTrim({
	editor,
	trackId,
	elementId,
	edge,
	boundarySec,
}: {
	editor: EditorCore;
	trackId: string;
	elementId: string;
	edge: "start" | "end";
	boundarySec: number;
}): void {
	const result = computeTrimPatches({ editor, trackId, elementId, edge, boundarySec });
	if (!result) return;
	if (result.patches.length > 0) {
		editor.timeline.previewElements({
			updates: result.patches.map((p) => ({
				trackId: p.trackId,
				elementId: p.elementId,
				updates: p.patch,
			})),
		});
	}
	seekToSeconds({ editor, seconds: result.seekSec });
}

function computeTrimPatches({
	editor,
	trackId,
	elementId,
	edge,
	boundarySec,
}: {
	editor: EditorCore;
	trackId: string;
	elementId: string;
	edge: "start" | "end";
	boundarySec: number;
}): {
	patches: Array<{ trackId: string; elementId: string; patch: Partial<TimelineElement> }>;
	/** Where the preview should sit to show the frame under the dragged
	 *  edge: one frame inside the (post-trim) clip. */
	seekSec: number;
} | null {
	const tracks = editor.scenes.getActiveScene().tracks;
	const track = findTrackInSceneTracks({ tracks, trackId });
	const element = track?.elements.find((el) => el.id === elementId);
	const fps = editor.project.getActive().settings.fps;
	if (!track || !element) return null;

	const isMainTrack = tracks.main.id === trackId;
	const side = edge === "start" ? ("left" as const) : ("right" as const);
	const originalEnd = addMediaTime({ a: element.startTime, b: element.duration });
	const boundary = mediaTimeFromSeconds({ seconds: boundarySec });
	const deltaTime =
		side === "left"
			? subMediaTime({ a: boundary, b: element.startTime })
			: subMediaTime({ a: boundary, b: originalEnd });

	let leftNeighborBound: MediaTime | null = null;
	let rightNeighborBound: MediaTime | null = null;
	if (isMainTrack && side === "left") {
		// Magnetic left-trim pins startTime, so the absolute-0 floor that a
		// null bound implies ("can't drag the start before time 0") does not
		// apply — extending the FIRST clip's in-point is legal and pushes
		// everything right. A far-left synthetic bound leaves the source
		// extent (or nothing, for unbounded elements) as the only clamp.
		leftNeighborBound = subMediaTime({
			a: element.startTime,
			b: mediaTime({ ticks: 2 ** 52 }),
		});
	}
	if (!isMainTrack) {
		for (const other of track.elements) {
			if (other.id === elementId) continue;
			const otherEnd = addMediaTime({ a: other.startTime, b: other.duration });
			if (otherEnd <= element.startTime) {
				leftNeighborBound =
					leftNeighborBound === null
						? otherEnd
						: maxMediaTime({ a: leftNeighborBound, b: otherEnd });
			}
			if (other.startTime >= originalEnd) {
				rightNeighborBound =
					rightNeighborBound === null || other.startTime < rightNeighborBound
						? other.startTime
						: rightNeighborBound;
			}
		}
	}

	const member: GroupResizeMember = {
		trackId,
		elementId,
		startTime: element.startTime,
		duration: element.duration,
		trimStart: element.trimStart,
		trimEnd: element.trimEnd,
		sourceDuration:
			element.type === "video" || element.type === "audio"
				? element.sourceDuration
				: undefined,
		retime: "retime" in element ? element.retime : undefined,
		leftNeighborBound,
		rightNeighborBound,
	};
	const { deltaTime: applied, updates } = computeGroupResize({
		members: [member],
		side,
		deltaTime,
		fps,
	});
	const frameSec = fps.denominator / fps.numerator;
	if (updates.length === 0 || applied === 0) {
		// No-op delta: still a valid scrub target — the frame just inside
		// the CURRENT edge.
		const startSec = mediaTimeToSeconds({ time: element.startTime });
		const endSec = mediaTimeToSeconds({ time: originalEnd });
		return {
			patches: [],
			seekSec:
				side === "right" ? Math.max(startSec, endSec - frameSec) : startSec,
		};
	}

	const patches: Array<{
		trackId: string;
		elementId: string;
		patch: Partial<TimelineElement>;
	}> = [
		{
			trackId,
			elementId,
			patch:
				isMainTrack && side === "left"
					? { ...updates[0].patch, startTime: element.startTime }
					: updates[0].patch,
		},
	];

	if (isMainTrack) {
		// Ripple: the clip's end edge moved by `applied` (right side) or by
		// `-applied` (left side, start pinned) — shift everything after it
		// by the same amount so the main track stays butted.
		const shift =
			side === "right" ? applied : subMediaTime({ a: ZERO_MEDIA_TIME, b: applied });
		if (shift !== 0) {
			for (const other of track.elements) {
				if (other.id === elementId || other.startTime < originalEnd) continue;
				patches.push({
					trackId,
					elementId: other.id,
					patch: {
						startTime: maxMediaTime({
							a: ZERO_MEDIA_TIME,
							b: addMediaTime({ a: other.startTime, b: shift }),
						}),
					},
				});
			}
		}
	}

	// Scrub target: one frame inside the post-trim clip at the dragged
	// edge. patches[0] always carries all four resize fields (main-left
	// pins startTime back to the original).
	const patched = patches[0].patch;
	const newStartSec = mediaTimeToSeconds({
		time: patched.startTime ?? element.startTime,
	});
	const newEndSec =
		newStartSec + mediaTimeToSeconds({ time: patched.duration ?? element.duration });
	const seekSec =
		side === "right"
			? Math.max(newStartSec, newEndSec - frameSec)
			: newStartSec;

	return { patches, seekSec };
}

/**
 * Timeline move commit (the founder's "can't move clips left and right"):
 * one finished clip-body drag → ONE undoable UpdateElementsCommand.
 *
 * Free-position tracks (audio/overlay/text) slide the clip inside the gap
 * between its neighbors. The MAIN track is magnetic: the drop position only
 * decides the clip's ORDER (sorted by midpoint, CapCut reorder semantics),
 * then the whole track re-lays out butted from 0 — which also heals any
 * gaps left by earlier deletes.
 */
export function commitElementMove({
	editor,
	trackId,
	elementId,
	startSec,
}: {
	editor: EditorCore;
	trackId: string;
	elementId: string;
	startSec: number;
}): void {
	const tracks = editor.scenes.getActiveScene().tracks;
	const track = findTrackInSceneTracks({ tracks, trackId });
	const element = track?.elements.find((el) => el.id === elementId);
	const fps = editor.project.getActive().settings.fps;
	if (!track || !element) return;

	const candidate = mediaTime({
		ticks: roundFrameTicks({
			ticks: Math.max(0, mediaTimeFromSeconds({ seconds: startSec })),
			fps,
		}),
	});
	const isMainTrack = tracks.main.id === trackId;

	if (!isMainTrack) {
		const originalEnd = addMediaTime({ a: element.startTime, b: element.duration });
		let lower = ZERO_MEDIA_TIME;
		let upper: MediaTime | null = null;
		for (const other of track.elements) {
			if (other.id === elementId) continue;
			const otherEnd = addMediaTime({ a: other.startTime, b: other.duration });
			if (otherEnd <= element.startTime) lower = maxMediaTime({ a: lower, b: otherEnd });
			if (other.startTime >= originalEnd) {
				const maxStart = subMediaTime({ a: other.startTime, b: element.duration });
				upper = upper === null || maxStart < upper ? maxStart : upper;
			}
		}
		let next = candidate < lower ? lower : candidate;
		if (upper !== null && next > upper) next = maxMediaTime({ a: lower, b: upper });
		if (next === element.startTime) return;
		editor.command.execute({
			command: new UpdateElementsCommand({
				updates: [{ trackId, elementId, patch: { startTime: next } }],
			}),
		});
		return;
	}

	// Main track: order by midpoint with the dragged clip at its candidate
	// position, then re-butt sequentially from 0 (see commitRebuttedMain). The
	// dragged clip's key is nudged half a tick toward its drag direction so
	// an exact midpoint tie (equal-duration clips with the candidate clamped
	// at 0) resolves in the direction the user pulled instead of silently
	// keeping the old order.
	const dragBias = candidate < element.startTime ? -0.5 : 0.5;
	const ordered = [...track.elements].sort((a, b) => {
		const aMid =
			a.id === elementId
				? candidate + a.duration / 2 + dragBias
				: a.startTime + a.duration / 2;
		const bMid =
			b.id === elementId
				? candidate + b.duration / 2 + dragBias
				: b.startTime + b.duration / 2;
		return aMid - bMid;
	});
	commitRebuttedMain({ editor, orderedIds: ordered.map((el) => el.id) });
}

/**
 * Re-lays the main track out in `orderedIds` order, butted from 0, in ONE
 * undoable TracksSnapshotCommand — and, critically, REWRITES THE ELEMENT
 * ARRAY in that order. Everything downstream assumes `main.elements` is
 * time-sorted (transition squares pair array-adjacent clips, trim bounds
 * read index neighbors, clip virtualization windows by index) — a commit
 * that only patched startTimes left the array stale, which is exactly why
 * the transition square vanished after a reorder (founder, 2026-08-22:
 * it rendered at the OLD array-neighbor boundary, off the end of the
 * timeline). Bails on a stale order (id missing/extra — e.g. an edit
 * landed mid-drag) rather than guessing.
 */
function commitRebuttedMain({
	editor,
	orderedIds,
}: {
	editor: EditorCore;
	orderedIds: readonly string[];
}): void {
	const before = editor.scenes.getActiveScene().tracks;
	if (orderedIds.length !== before.main.elements.length) return;
	const byId = new Map(before.main.elements.map((el) => [el.id, el]));
	let cursor = ZERO_MEDIA_TIME;
	let changed = false;
	const rebutted: typeof before.main.elements = [];
	for (const [index, id] of orderedIds.entries()) {
		const el = byId.get(id);
		if (!el) return;
		if (before.main.elements[index]?.id !== id) changed = true;
		const next = el.startTime === cursor ? el : { ...el, startTime: cursor };
		if (next !== el) changed = true;
		cursor = addMediaTime({ a: cursor, b: el.duration });
		rebutted.push(next);
	}
	if (!changed) return;
	editor.command.execute({
		command: new TracksSnapshotCommand({
			before,
			after: { ...before, main: { ...before.main, elements: rebutted } },
		}),
	});
}

/**
 * Hold-to-reorder commit (CapCut's long-press mode: clips collapse to
 * uniform tiles, the held one lifts, drop decides its slot). The view
 * hands over the final tile order; this re-butts the main track to it in
 * ONE undoable command. Bails on a stale order (an id missing or extra —
 * e.g. an edit landed mid-drag) rather than guessing.
 */
export function commitMainTrackReorder({
	editor,
	trackId,
	orderedElementIds,
}: {
	editor: EditorCore;
	trackId: string;
	orderedElementIds: string[];
}): void {
	const tracks = editor.scenes.getActiveScene().tracks;
	if (tracks.main.id !== trackId) return;
	commitRebuttedMain({ editor, orderedIds: orderedElementIds });
}

/** Round 21.4 — caption text edited as a plain string (see
 *  caption-text.ts for the timing-preserving rewrite rules). One undoable
 *  UpdateElementsCommand per change, same as every style row. */
export function setCaptionText({
	editor,
	ref,
	words,
	text,
}: {
	editor: EditorCore;
	ref: ElementRef;
	words: readonly CaptionWord[];
	text: string;
}): void {
	editor.command.execute({
		command: new UpdateElementsCommand({
			updates: [
				{
					trackId: ref.trackId,
					elementId: ref.elementId,
					patch: { words: rewriteCaptionWords({ words, newText: text }) },
				},
			],
		}),
	});
}

/**
 * Edit panel's Fade in / Fade out controls. One undoable patch for both
 * lengths, clamped against the clip's own duration by the shared engine rule
 * (`clampAudioFades`: each side to the clip length, then proportional scaling
 * when the two together would exceed it) — the same function `buildEdl`
 * applies, so what the slider shows and what the exporter ramps cannot drift.
 */
export function setAudioFades({
	editor,
	ref,
	fadeIn,
	fadeOut,
}: {
	editor: EditorCore;
	ref: ElementRef;
	fadeIn: number;
	fadeOut: number;
}): void {
	const element = getElement({ editor, ref });
	if (!element) return;
	editor.command.execute({
		command: new UpdateElementsCommand({
			updates: [
				{
					trackId: ref.trackId,
					elementId: ref.elementId,
					patch: {
						params: {
							...element.params,
							...buildAudioFadeParamsPatch({
								params: { fadeIn, fadeOut },
								durationTicks: element.duration,
							}),
						},
					},
				},
			],
		}),
	});
}

export function setElementEq({
	editor,
	ref,
	value,
}: {
	editor: EditorCore;
	ref: ElementRef;
	value: unknown;
}): void {
	const element = getElement({ editor, ref });
	if (!element) return;
	editor.command.execute({
		command: new UpdateElementsCommand({
			updates: [
				{
					trackId: ref.trackId,
					elementId: ref.elementId,
					patch: { params: { ...element.params, eq: value } as ParamValues },
				},
			],
		}),
	});
}

/**
 * Commit noise-reduction settings for one clip. Same shape as
 * `setElementEq`: `params.noiseReduction` is an object the engine reads in
 * preview (AudioManager) and in both exporters (EDL / Kotlin).
 */
export function setElementNoiseReduction({
	editor,
	ref,
	value,
}: {
	editor: EditorCore;
	ref: ElementRef;
	value: unknown;
}): void {
	const element = getElement({ editor, ref });
	if (!element) return;
	editor.command.execute({
		command: new UpdateElementsCommand({
			updates: [
				{
					trackId: ref.trackId,
					elementId: ref.elementId,
					patch: {
						// eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
						params: {
							...element.params,
							noiseReduction: value,
						} as ParamValues,
					},
				},
			],
		}),
	});
}

export function setElementParam({
	editor,
	ref,
	key,
	value,
}: {
	editor: EditorCore;
	ref: ElementRef;
	key: string;
	value: ParamValues[string];
}): void {
	const element = getElement({ editor, ref });
	if (!element) return;
	editor.command.execute({
		command: new UpdateElementsCommand({
			updates: [
				{
					trackId: ref.trackId,
					elementId: ref.elementId,
					patch: { params: { ...element.params, [key]: value } },
				},
			],
		}),
	});
}

/**
 * Text panel's Shadow toggle. One undoable patch: it flips `shadowEnabled`
 * and, when switching ON, seeds any missing shadow params with
 * `DEFAULT_TEXT_SHADOW` in the same history step — so a text element created
 * before shadows existed gets a visible default instead of a shadow with
 * zero blur and zero offset. Off leaves the user's numbers intact for the
 * next ON, matching how the Border toggle keeps its colour.
 */
export function setTextShadowEnabled({
	editor,
	ref,
	enabled,
}: {
	editor: EditorCore;
	ref: ElementRef;
	enabled: boolean;
}): void {
	const element = getElement({ editor, ref });
	if (!element) return;
	const params: ParamValues = { ...element.params, shadowEnabled: enabled };
	if (enabled) {
		params.shadowColor =
			typeof element.params.shadowColor === "string"
				? element.params.shadowColor
				: DEFAULT_TEXT_SHADOW.color;
		params.shadowBlur =
			typeof element.params.shadowBlur === "number"
				? element.params.shadowBlur
				: DEFAULT_TEXT_SHADOW.blurPercent;
		params.shadowOffsetX =
			typeof element.params.shadowOffsetX === "number"
				? element.params.shadowOffsetX
				: DEFAULT_TEXT_SHADOW.offsetXPercent;
		params.shadowOffsetY =
			typeof element.params.shadowOffsetY === "number"
				? element.params.shadowOffsetY
				: DEFAULT_TEXT_SHADOW.offsetYPercent;
	}
	editor.command.execute({
		command: new UpdateElementsCommand({
			updates: [
				{
					trackId: ref.trackId,
					elementId: ref.elementId,
					patch: { params },
				},
			],
		}),
	});
}

/** Speed panel control: flat multiplier + Maintain Pitch, both real
 *  `RetimeConfig` fields consumed by `@/retime` (soundtouchjs pitch shift
 *  at `retime/audio-stretch.ts`, already implemented per plan M8 item 3). */
/**
 * Set / replace / remove ("none") the main-track transition after a clip —
 * one undoable TransitionsSnapshotCommand per confirm, apply-to-all
 * included. Durations arrive in the sheet's seconds and are stored as ticks
 * (the engine's MediaTime); the placement math clamps at render/export time,
 * so an over-long duration is stored as asked and simply clamps live.
 */
export function setMainTrackTransition({
	editor,
	afterElementId,
	kind,
	direction,
	durationSec,
	applyToAll,
}: {
	editor: EditorCore;
	afterElementId: string;
	kind: string;
	/** Slide/push travel direction; ignored by other kinds. */
	direction?: string;
	durationSec: number;
	applyToAll: boolean;
}): void {
	const before = editor.scenes.getActiveTransitions();
	const mainElements = [...editor.scenes.getActiveScene().tracks.main.elements]
		.filter((element) => !("hidden" in element && element.hidden))
		.sort((a, b) =>
			a.startTime !== b.startTime
				? a.startTime - b.startTime
				: a.id.localeCompare(b.id),
		);
	const targets = applyToAll
		? mainElements.slice(0, -1).map((element) => element.id)
		: [afterElementId];

	const byAfterId = new Map(before.map((t) => [t.afterElementId, t]));
	const durationTicks = mediaTimeFromSeconds({
		seconds: Math.max(1 / TICKS_PER_SECOND, durationSec),
	});
	// Persist the CANONICAL kind + direction from the shared definition layer,
	// so an unknown/renamed kind can never be stored as an enum value no
	// renderer implements ("no dead enum values").
	const normalizedKind = normalizeTransitionKind(kind);
	const normalizedDirection = normalizeTransitionDirection({
		kind: normalizedKind,
		raw: direction,
	});
	for (const id of targets) {
		if (kind === "none") {
			byAfterId.delete(id);
		} else {
			byAfterId.set(id, {
				id: byAfterId.get(id)?.id ?? `transition-${id}`,
				afterElementId: id,
				kind: normalizedKind,
				...(TRANSITION_DEFINITIONS[normalizedKind].supportsDirection
					? { direction: normalizedDirection }
					: {}),
				duration: durationTicks,
			});
		}
	}

	const after = [...byAfterId.values()];
	if (after.length === before.length && after.every((t, i) => t === before[i])) {
		return; // nothing changed — don't pollute the undo stack
	}
	editor.command.execute({
		command: new TransitionsSnapshotCommand({ before, after }),
	});
}

export function setRetime({
	editor,
	ref,
	rate,
	maintainPitch,
}: {
	editor: EditorCore;
	ref: ElementRef;
	rate: number;
	maintainPitch: boolean;
}): void {
	const retime: RetimeConfig = { rate, maintainPitch };
	editor.command.execute({
		command: new UpdateElementsCommand({
			updates: [{ trackId: ref.trackId, elementId: ref.elementId, patch: { retime } }],
		}),
	});
}

/**
 * Applies a complete `RetimeConfig` — flat multiplier or a speed ramp — as a
 * single undoable patch. `normalizeRetimeConfig` in the update pipeline is the
 * last word on bounds and on forcing pitch-changing playback for ramps.
 */
export function setRetimeConfig({
	editor,
	ref,
	retime,
}: {
	editor: EditorCore;
	ref: ElementRef;
	retime: RetimeConfig;
}): void {
	editor.command.execute({
		command: new UpdateElementsCommand({
			updates: [{ trackId: ref.trackId, elementId: ref.elementId, patch: { retime } }],
		}),
	});
}

function readTransformParam({ element, key, fallback }: { element: TimelineElement; key: string; fallback: number }): number {
	const value = element.params[key];
	return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function updateTransformParams({
	editor,
	ref,
	patch,
}: {
	editor: EditorCore;
	ref: ElementRef;
	patch: Record<string, number>;
}): void {
	const element = getElement({ editor, ref });
	if (!element) return;
	editor.command.execute({
		command: new UpdateElementsCommand({
			updates: [{
				trackId: ref.trackId,
				elementId: ref.elementId,
				patch: { params: { ...element.params, ...patch } },
			}],
		}),
	});
}

export function rotateVisualElement({
	editor,
	ref,
	deltaDegrees,
}: {
	editor: EditorCore;
	ref: ElementRef;
	deltaDegrees: number;
}): void {
	const element = getElement({ editor, ref });
	if (!element) return;
	const current = readTransformParam({ element, key: "transform.rotate", fallback: 0 });
	const next = ((current + deltaDegrees) % 360 + 360) % 360;
	const normalized = next > 180 ? next - 360 : next; // keep range intuitive (-180,180]
	if (Object.is(normalized, current)) return;
	updateTransformParams({ editor, ref, patch: { "transform.rotate": normalized } });
}

export function flipVisualElement({
	editor,
	ref,
	axis,
}: {
	editor: EditorCore;
	ref: ElementRef;
	axis: "horizontal" | "vertical";
}): void {
	const element = getElement({ editor, ref });
	if (!element) return;
	const key = axis === "horizontal" ? "transform.scaleX" : "transform.scaleY";
	const current = readTransformParam({ element, key, fallback: 1 });
	const magnitude = Math.abs(current) || 1;
	const sign = current < 0 ? 1 : -1;
	updateTransformParams({ editor, ref, patch: { [key]: sign * magnitude } });
}

export function toggleReversed({ editor, ref }: { editor: EditorCore; ref: ElementRef }): void {
	const element = getElement({ editor, ref });
	if (!element) return;
	const current = Boolean(element.params.reversed);
	setElementParam({ editor, ref, key: "reversed", value: !current });
}

// ------------------------------- Effects/Filters/Adjust ---------------------

/** Ensures exactly one instance of `effectType` exists on the element,
 *  returning its effect id. Filters and Adjust are both modeled as a
 *  single instance per element (matches CapCut: picking a new filter
 *  preset replaces the current one rather than stacking). */
export function ensureSingleEffect({
	editor,
	ref,
	effectType,
}: {
	editor: EditorCore;
	ref: ElementRef;
	effectType: string;
}): string | null {
	const element = getElement({ editor, ref });
	// `element.effects` is an OPTIONAL field on every `VisualElement` variant
	// (video/image/text/sticker/graphic) — an element built via one of the
	// `build*Element` helpers (e.g. `buildStickerElement`) often never sets
	// the key at all rather than setting it to `undefined`, so `"effects"
	// in element` is FALSE for a freshly-inserted element even though its
	// TYPE fully supports effects. Found via real in-browser testing: the
	// Adjust panel got stuck on "Setting up adjustments…" forever for a
	// just-inserted sticker because this used to check key presence
	// instead of element type. `isVisualElement` is the correct check —
	// it tests the element's `type` field, matching how every effects
	// COMMAND (`AddClipEffectCommand` et al.) already gates itself.
	if (!element || !isVisualElement(element)) return null;
	const existing = element.effects?.find((e) => e.type === effectType);
	if (existing) return existing.id;
	const command = new AddClipEffectCommand({ trackId: ref.trackId, elementId: ref.elementId, effectType });
	editor.command.execute({ command });
	return command.getEffectId();
}

export function updateEffectParam({
	editor,
	ref,
	effectId,
	key,
	value,
}: {
	editor: EditorCore;
	ref: ElementRef;
	effectId: string;
	key: string;
	value: ParamValues[string];
}): void {
	editor.command.execute({
		command: new UpdateClipEffectParamsCommand({
			trackId: ref.trackId,
			elementId: ref.elementId,
			effectId,
			params: { [key]: value },
		}),
	});
}

export function removeEffect({
	editor,
	ref,
	effectId,
}: {
	editor: EditorCore;
	ref: ElementRef;
	effectId: string;
}): void {
	editor.command.execute({
		command: new RemoveClipEffectCommand({ trackId: ref.trackId, elementId: ref.elementId, effectId }),
	});
}

export function toggleEffectEnabled({
	editor,
	ref,
	effectId,
}: {
	editor: EditorCore;
	ref: ElementRef;
	effectId: string;
}): void {
	editor.command.execute({
		command: new ToggleClipEffectCommand({ trackId: ref.trackId, elementId: ref.elementId, effectId }),
	});
}

// ---------------------------------- Text ------------------------------------

export function insertTextElement({
	editor,
	content,
}: {
	editor: EditorCore;
	content: string;
}): ElementRef | null {
	const create = buildTextElement({
		raw: { params: { content } },
		startTime: editor.playback.getCurrentTime(),
	});
	const command = new InsertElementCommand({ element: create, placement: { mode: "auto", trackType: "text" } });
	editor.command.execute({ command });
	const trackId = command.getTrackId();
	return trackId ? { trackId, elementId: command.getElementId() } : null;
}

// ----------------------------- Media import ---------------------------------

const IMAGE_DEFAULT_DURATION_SEC = 3;

/**
 * The timeline's "+" add-clip button (capture-verified CapCut chrome,
 * 2026-08-18): native picker -> proxy -> asset registration via the real M4
 * import pipeline, then each imported asset is APPENDED to the magnetic main
 * track through the same InsertElementCommand path every other insert action
 * here uses.
 *
 * Why explicit main-track placement matters (Stage 16 POCO qualification):
 * this button is rendered after the main track's last clip, but the old
 * implementation inserted at the current playhead with placement "auto".
 * When the playhead overlapped the first clip, the generic placement resolver
 * correctly created an overlay track for the second video. That made the
 * public transition square/cross-fade feature unreachable from the release UI
 * because there were never two adjacent main-track clips. Appending here makes
 * the visual semantics match the "+" button's location and keeps Overlay
 * imports exclusive to importAndPlaceOverlay().
 *
 * Multi-select imports append in picker order: the main-track end is recomputed
 * after every insertion, so each successful command advances the next start.
 * Returns how many clips landed.
 */
export async function importAndPlaceMedia({
	editor,
	onProgress,
}: {
	editor: EditorCore;
	onProgress?: NativeImportProgressHandler;
}): Promise<number> {
	const bridge = await getNativeBridge();
	const projectId = editor.project.getActive().metadata.id;
	const { imported } = await importMediaFromNative({
		editor,
		projectId,
		source: bridge,
		kinds: ["video", "image"],
		allowMultiple: true,
		onProgress,
	});
	for (const asset of imported) {
		const mainTrack = editor.scenes.getActiveScene().tracks.main;
		const appendTime = getMainTrackAppendTime({
			elements: mainTrack.elements,
		});
		const create = buildElementFromMedia({
			mediaId: asset.id,
			mediaType: asset.type,
			name: asset.name,
			// `||`, not `??`: a native image import probes durationMicros: 0,
			// and a 0-length clip is invisible/untrimmable (found on device
			// 2026-08-19 alongside the image-proxy fix).
			duration: mediaTimeFromSeconds({ seconds: asset.duration || IMAGE_DEFAULT_DURATION_SEC }),
			startTime: appendTime,
		});
		editor.command.execute({
			command: new InsertElementCommand({
				element: create,
				placement: { mode: "explicit", trackId: mainTrack.id },
			}),
		});
	}
	return imported.length;
}

/**
 * Round 29 (founder: "overlay doesn't mean overlay shape, it means
 * overlay image or video — use the exact same mechanism"): the Overlay
 * panel's add button runs the SAME native import pipeline as the "+"
 * button (picker → custody → proxy → asset), then lands each pick as a
 * picture-in-picture clip: an existing overlay video track with room at
 * the playhead, else a FRESH overlay track (placement mode "newTrack" —
 * plain auto would land on the MAIN track whenever it has space there,
 * which is exactly not what "Overlay" means). Clips start at half scale
 * so they read as PiP over the main video; the preview-gesture/Overlay
 * panel's opacity+blend controls already work on them.
 */
export async function importAndPlaceOverlay({
	editor,
	onProgress,
}: {
	editor: EditorCore;
	onProgress?: NativeImportProgressHandler;
}): Promise<number> {
	const bridge = await getNativeBridge();
	const projectId = editor.project.getActive().metadata.id;
	const { imported } = await importMediaFromNative({
		editor,
		projectId,
		source: bridge,
		kinds: ["video", "image"],
		allowMultiple: true,
		onProgress,
	});
	for (const asset of imported) {
		const startTime = editor.playback.getCurrentTime();
		const duration = mediaTimeFromSeconds({
			seconds: asset.duration || IMAGE_DEFAULT_DURATION_SEC,
		});
		const create = buildElementFromMedia({
			mediaId: asset.id,
			mediaType: asset.type,
			name: asset.name,
			duration,
			startTime,
		});
		create.params = {
			...create.params,
			"transform.scaleX": 0.5,
			"transform.scaleY": 0.5,
		};
		const overlayEnd = addMediaTime({ a: startTime, b: duration });
		const freeOverlayTrack = editor.scenes
			.getActiveScene()
			.tracks.overlay.find(
				(track) =>
					track.type === "video" &&
					!track.elements.some(
						(el) =>
							el.startTime < overlayEnd &&
							addMediaTime({ a: el.startTime, b: el.duration }) > startTime,
					),
			);
		editor.command.execute({
			command: new InsertElementCommand({
				element: create,
				placement: freeOverlayTrack
					? { mode: "explicit", trackId: freeOverlayTrack.id }
					: { mode: "newTrack", trackType: "video" },
			}),
		});
	}
	return imported.length;
}

/**
 * Round 22 (founder: "there needs to be audio import option when u tap
 * audio in menu where it opens up files picker. then puts it in audio
 * track"): Files-picker audio import — native UIDocumentPicker via the
 * same pickMedia bridge (kinds:["audio"]), custody-copied + probed like
 * every other import, then placed on an audio track at the playhead.
 */
export async function importAndPlaceAudio({
	editor,
	onProgress,
}: {
	editor: EditorCore;
	onProgress?: NativeImportProgressHandler;
}): Promise<number> {
	const bridge = await getNativeBridge();
	const projectId = editor.project.getActive().metadata.id;
	const { imported } = await importMediaFromNative({
		editor,
		projectId,
		source: bridge,
		kinds: ["audio"],
		allowMultiple: true,
		onProgress,
	});
	for (const asset of imported) {
		const create = buildElementFromMedia({
			mediaId: asset.id,
			mediaType: "audio",
			name: asset.name,
			duration: mediaTimeFromSeconds({ seconds: asset.duration || 1 }),
			startTime: editor.playback.getCurrentTime(),
		});
		editor.command.execute({
			command: new InsertElementCommand({ element: create, placement: { mode: "auto", trackType: "audio" } }),
		});
	}
	return imported.length;
}

// --------------------------------- Audio ------------------------------------

/** GitHub #63: a bundled sound is inserted as an ordinary file-backed
 *  audio element so the same state backs preview AND export. The WAV is
 *  written into native media custody through the bridge and registered as
 *  a real media asset (deduplicated per sound, so re-inserting the same
 *  sound reuses the one custody file and the one asset row). When the
 *  platform has no editable custody (web), insertion falls back to the
 *  preview-only library element — the pre-#63 behavior, unchanged. */
export async function materializeLibraryAudioSounds({
	editor,
}: {
	editor: EditorCore;
}): Promise<void> {
	const bridge = await getNativeBridge();
	const projectId = editor.project.getActive().metadata.id;
	await materializeLibraryAudio({ editor, projectId, source: bridge });
}

export async function insertLocalSound({
	editor,
	sourceUrl,
	name,
	durationSeconds,
}: {
	editor: EditorCore;
	sourceUrl: string;
	name: string;
	durationSeconds: number;
}): Promise<ElementRef | null> {
	const duration = mediaTimeFromSeconds({ seconds: durationSeconds });
	const startTime = editor.playback.getCurrentTime();

	// Primary path: materialize the bundled sound into native custody and
	// insert a file-backed audio element. Same shape `importAndPlaceAudio`
	// produces, so preview/export/backup all read one asset row.
	const bridge = await getNativeBridge();
	const projectId = editor.project.getActive().metadata.id;
	const saved = await ensureLibraryAudioAsset({
		editor,
		projectId,
		source: bridge,
		name,
		sourceUrl,
		durationSeconds,
	});
	if (saved) {
		const create = buildElementFromMedia({
			mediaId: saved.assetId,
			mediaType: "audio",
			name,
			duration,
			startTime,
		});
		const command = new InsertElementCommand({ element: create, placement: { mode: "auto", trackType: "audio" } });
		editor.command.execute({ command });
		const trackId = command.getTrackId();
		return trackId ? { trackId, elementId: command.getElementId() } : null;
	}

	// No writable custody (web shell / predating shell): keep the
	// preview-only library element — same as before #63.
	const create = buildLibraryAudioElement({
		sourceUrl,
		name,
		duration,
		startTime,
	});
	const command = new InsertElementCommand({ element: create, placement: { mode: "auto", trackType: "audio" } });
	editor.command.execute({ command });
	const trackId = command.getTrackId();
	return trackId ? { trackId, elementId: command.getElementId() } : null;
}

// -------------------------------- Stickers ----------------------------------

export function insertStickerElement({
	editor,
	stickerId,
}: {
	editor: EditorCore;
	stickerId: string;
}): ElementRef | null {
	const create = buildStickerElement({ stickerId, startTime: editor.playback.getCurrentTime() });
	const command = new InsertElementCommand({ element: create, placement: { mode: "auto", trackType: "graphic" } });
	editor.command.execute({ command });
	const trackId = command.getTrackId();
	return trackId ? { trackId, elementId: command.getElementId() } : null;
}

// -------------------------------- Templates ---------------------------------

/** Template media slots that still need a pick, in template order. Pure, so the
 *  "already filled slots are not asked for again" rule is testable without an
 *  editor. */
export function unfilledTemplateSlots({
	template,
	media,
}: {
	template: Template;
	media: TemplateMediaAssignments;
}): Template["mediaSlots"] {
	return template.mediaSlots.filter((slot) => !media[slot.id]);
}

/** The assignment one picked asset becomes for one slot. The SLOT'S kind is
 *  authoritative: the picker is already filtered to that kind, and a template
 *  must never silently retype a video slot because a probe disagreed.
 *
 *  The one mismatch that must NOT be papered over: a STILL asset assigned to
 *  a VIDEO slot. That is the Product Ad custody shape (2026-12-14) — a still
 *  stored as `type:"video"` whose one-frame proxy then truncated the native
 *  export at the fade window. Refusing the assignment here (the slot stays
 *  unfilled and the summary reports it) keeps a still out of a video slot at
 *  the source instead of relying on the exporter's repair pass. A VIDEO
 *  asset in an IMAGE slot is the benign direction — a one-frame-safe video
 *  plays as a still in the preview — and keeps the slot's image type. */
export function templateAssignmentForAsset({
	asset,
	slot,
}: {
	asset: Pick<MediaAsset, "id" | "name" | "type" | "duration">;
	slot: Template["mediaSlots"][number];
}): TemplateMediaAssignments[string] | null {
	if (slot.kind === "video" && asset.type === "image") return null;
	return {
		mediaId: asset.id,
		name: asset.name,
		type: slot.kind,
		sourceDuration: asset.duration || undefined,
	};
}

/**
 * Apply a template: create the project, walk its UNFILLED media slots through
 * the real native import pipeline (picker → custody → proxy → asset), then let
 * editor-core insert the plan.
 *
 * The slot order IS the picker order, one pick per slot: a montage asks for
 * "Opening shot", then "Middle shot", and so on. A cancelled or failed pick
 * leaves that slot empty and is REPORTED in the summary instead of aborting
 * the template or inventing a clip — the text and graphics the user already
 * edited are still inserted, so nothing typed is thrown away.
 *
 * `media` assigns slots that are already filled (a reopened template the user
 * is completing, or one the caller resolved earlier). Those slots are not
 * picked again, so finishing a partly-filled template never duplicates a clip
 * or asks the user for media they already chose.
 */
export async function applyTemplateFromDevice({
	editor,
	template,
	text,
	media,
	source,
	onProgress,
}: {
	editor: EditorCore;
	template: Template;
	text?: TemplateTextOverrides;
	/** Slots already assigned; skipped by the picker loop. */
	media?: TemplateMediaAssignments;
	/** Test seam / alternate shell; defaults to the real native bridge. */
	source?: NativeMediaSource;
	onProgress?: NativeImportProgressHandler;
}): Promise<TemplateApplySummary> {
	const bridge = source ?? (await getNativeBridge());
	const refusedPicks: string[] = [];
	const { summary } = await applyTemplateToNewProject({
		editor,
		template,
		text,
		media,
		prepareMedia: async ({ projectId, slots }) => {
			const assignments: TemplateMediaAssignments = { ...media };
			// `slots` already excludes everything `media` filled; the helper keeps
			// that rule in one place if a caller ever passes a wider list.
			for (const slot of unfilledTemplateSlots({ template, media: assignments })) {
				if (!slots.some((candidate) => candidate.id === slot.id)) continue;
				const { imported } = await importMediaFromNative({
					editor,
					projectId,
					source: bridge,
					kinds: [slot.kind],
					allowMultiple: false,
					onProgress,
				});
				const asset = imported[0];
				if (!asset) continue;
				// A still picked for a video slot is refused (see
				// templateAssignmentForAsset): the slot stays unfilled and
				// the summary reports it, instead of the still being stored
				// as type:"video" and truncating the export. The refusal
				// REASON is collected here and appended to the summary
				// warnings below so the panel notice can say WHY the slot
				// stayed empty (and that a video pick fills it) instead of
				// leaving a bare gap. Previous selections are untouched:
				// re-applying with a video pick fills only the empty slot.
				const assignment = templateAssignmentForAsset({ asset, slot });
				if (assignment) {
					assignments[slot.id] = assignment;
				} else if (slot.kind === "video" && asset.type === "image") {
					refusedPicks.push(
						`"${slot.label}" needs a video clip — the picked photo "${asset.name}" was not used. Pick a video for that slot.`,
					);
				}
			}
			return assignments;
		},
	});
	// Refusal reasons ride the summary's warnings channel — the panel
	// notice renders them next to the unfilled-slot list.
	if (refusedPicks.length > 0) {
		summary.warnings.push(...refusedPicks);
	}
	return summary;
}

// -------------------------------- Overlay -----------------------------------

/** "Add overlay" — real media picture-in-picture import needs a decoded
 *  `MediaAsset` (plan M4, not built this session — see demo-project.ts's
 *  header). This inserts a bundled shape graphic onto a NEW overlay track
 *  instead, through the exact same `InsertElementCommand` +
 *  `buildGraphicElement` path the demo bootstrap uses, so opacity/blend
 *  mode have something real to act on immediately after tapping it. */
/** Opacity + blend mode both write to the SAME `element.params` keys every
 *  `VisualElement` already has (`opacity`, `blendMode` —
 *  `params/registry.ts`'s `visualElementParams`), so this is exactly
 *  `setElementParam` under a name the Overlay panel's own controls read. */
export const setOverlayOpacity = setElementParam;
export const setOverlayBlendMode = setElementParam;

// -------------------------------- Export sheet ------------------------------

/**
 * Structural stand-in for editor-core's internal `MediaAssetData`
 * (`@/services/storage/types` — `buildEdl()`'s real `mediaAssets` param
 * type, field-for-field identical here). Not imported directly: that
 * subpath is reachable only through `@cutlyra/editor-core`'s package.json
 * `"./*"` wildcard fallback (nothing explicitly lists
 * `services/storage/types`), which this package's own standalone `tsc
 * --project tsconfig.json --noEmit` — the exact command
 * scripts/invariants.sh's M8 gate runs — could not resolve (verified
 * directly this session: `Cannot find module
 * '@cutlyra/editor-core/services/storage/types'`). `buildEdl` checks its
 * `mediaAssets` argument structurally, not nominally, so matching the shape
 * here satisfies it with no import of the unreachable type needed.
 */
interface EdlMediaAssetInput {
	id: string;
	name: string;
	type: MediaType;
	size: number;
	lastModified: number;
	width?: number;
	height?: number;
	duration?: number;
	fps?: number;
	hasAudio?: boolean;
	ephemeral?: boolean;
	thumbnailUrl?: string;
	/** Animated-GIF metadata (see editor-core `media/gif-asset.ts`). */
	gif?: {
		width: number;
		height: number;
		loopCount: number;
		frameDelaysMs: number[];
		frames?: { relativePath: string; delayMs: number }[];
	};
}

/**
 * Maps the engine's live `MediaAsset[]` (`editor.media.getAssets()`) into
 * the `EdlMediaAssetInput[]` shape `buildEdl()` expects. Kept here rather
 * than inline in `export-sheet.tsx` for the same reason every other
 * engine-facing function in this file lives here: one place that knows the
 * real engine type shapes.
 *
 * `MediaAsset` is `Omit<MediaAssetData, "size" | "lastModified"> & { file:
 * File; url?: string }` (`@cutlyra/editor-core`'s own `media/types.ts`) — the
 * two fields it drops are read straight off the asset's real `File` object,
 * not invented, since every `MediaAsset` genuinely wraps one.
 */
export function toEdlMediaAssets({ assets }: { assets: MediaAsset[] }): EdlMediaAssetInput[] {
	return assets.map((asset) => ({
		id: asset.id,
		name: asset.name,
		type: asset.type,
		size: asset.file.size,
		lastModified: asset.file.lastModified,
		width: asset.width,
		height: asset.height,
		duration: asset.duration,
		fps: asset.fps,
		hasAudio: asset.hasAudio,
		ephemeral: asset.ephemeral,
		thumbnailUrl: asset.thumbnailUrl,
		gif: asset.gif,
		// Custody identities — the EDL asset resolver
		// (buildNativeEdlAssetResolver) reads these; dropping them here
		// starved the resolver and re-broke export (caught 2026-08-20).
		nativeRelativePath: asset.nativeRelativePath,
		sourceNativeRelativePath: asset.sourceNativeRelativePath,
		sourceRotationDegrees: asset.sourceRotationDegrees,
	}));
}

/** Resolution IS the canvas: there is no separate "export resolution"
 *  knob in this engine — `buildEdl` renders at the project's canvasSize, so
 *  writing a new canvasSize here is what changes the export's output
 *  dimensions. Marked `canvasSizeMode: "preset"` so a later first-import
 *  canvas adoption (adoptCanvasAspectForImportedMedia) treats a user's
 *  explicit pick as intentional and never silently re-shapes it. The export
 *  sheet's Resolution control calls this directly (see export-sheet.tsx's
 *  header note, which points back here). */
export function setProjectResolution({
	editor,
	canvasSize,
}: {
	editor: EditorCore;
	canvasSize: TCanvasSize;
}): void {
	editor.command.execute({
		command: new UpdateProjectSettingsCommand({ canvasSize, canvasSizeMode: "preset" }),
	});
}

export function setProjectFps({ editor, fps }: { editor: EditorCore; fps: FrameRate }): void {
	editor.command.execute({ command: new UpdateProjectSettingsCommand({ fps }) });
}

/** Background panel: one settings command for both backgrounds the engine
 *  renders — a solid canvas colour and real blurred video. `TBackground` is
 *  the single persisted shape, so undo/redo and save/reopen need nothing
 *  extra. */
export function setProjectBackground({
	editor,
	background,
}: {
	editor: EditorCore;
	background:
		| { type: "color"; color: string }
		| { type: "blur"; blurIntensity: number };
}): void {
	editor.command.execute({
		command: new UpdateProjectSettingsCommand({ background }),
	});
}

// -------------------------------- Playback ----------------------------------

export function togglePlayback({ editor }: { editor: EditorCore }): void {
	if (editor.playback.getIsPlaying()) {
		editor.playback.pause();
	} else {
		// SYNCHRONOUS, first thing in the gesture stack — the iOS WebAudio
		// unlock ritual (see AudioManager.unlock). The engine's own resume
		// runs after async hops and can miss gesture affinity on device.
		editor.audio.unlock();
		editor.playback.play();
	}
}

export function seekToStart({ editor }: { editor: EditorCore }): void {
	editor.playback.seek({ time: ZERO_MEDIA_TIME });
}

export function seekToEnd({ editor }: { editor: EditorCore }): void {
	const tracks = editor.scenes.getActiveSceneOrNull()?.tracks;
	if (!tracks) return;
	editor.playback.seek({ time: calculateTotalDuration({ tracks }) });
}

/** Fixer pass (M7 mount): scrub/seek from the timeline's own float-second
 *  UI coordinate space into a real `editor.playback.seek()` call. The
 *  seconds->ticks conversion happens exactly once, here at the boundary,
 *  via the real `mediaTimeFromSeconds` — never by passing a float through
 *  as if it were already a `MediaTime`. */
export function seekToSeconds({ editor, seconds }: { editor: EditorCore; seconds: number }): void {
	editor.playback.seek({ time: mediaTimeFromSeconds({ seconds: Math.max(0, seconds) }) });
}

export { ZERO_MEDIA_TIME };
export { stepFrameForward, stepFrameBackward } from "./frame-step";
export type { MediaTime };

// ------------------------------ cut dead space ------------------------------

export type DeadSpaceCutOutcome =
	| { status: "cut"; pieces: number; removedSec: number }
	| { status: "refused"; reason: DeadSpaceRefusal }
	| { status: "no-source" }
	| { status: "decode-failed" };

/** Resolves the bytes to analyse for a clip, or null when it has no audio. */
function resolveDeadSpaceSource({
	editor,
	element,
}: {
	editor: EditorCore;
	element: TimelineElement;
}): { sourceKey: string; file: File | null; url: string | null; durationSec?: number } | null {
	if (element.type === "audio" && element.sourceType === "library") {
		return { sourceKey: `library:${element.sourceUrl}`, file: null, url: element.sourceUrl };
	}
	if (element.type !== "video" && element.type !== "audio") return null;
	const asset = editor.media.getAssets().find((candidate) => candidate.id === element.mediaId);
	if (!asset) return null;
	// `hasAudio` is only trustworthy when explicitly false — assets imported
	// before the flag existed leave it undefined, and refusing those would
	// disable the button on a user's whole existing library.
	if (asset.hasAudio === false) return null;
	return {
		sourceKey: `media:${asset.id}`,
		file: asset.file ?? null,
		url: asset.url ?? null,
		durationSec: asset.duration,
	};
}

/**
 * "Cut gaps" (founder, 2026-08-25: "add a button so that when i select a
 * clip i can cut all deadspace without speech or any significant audio …
 * the clips that it makes should be concatenated but not connected").
 *
 * Measures the clip's own audio (`media/dead-space.ts`), turns the kept
 * spans into butted-but-separate elements (`timeline/dead-space-cut.ts`),
 * and swaps the whole thing in as ONE `TracksSnapshotCommand` so a single
 * undo puts the clip back however many pieces it became.
 *
 * The main track re-butts end to end afterwards — same magnetic rule as
 * `deleteSelected`, since removing dead space IS a delete and the founder's
 * "the 2 clips don't snap together" complaint applies identically here.
 * Free-position tracks (overlay/audio) keep their own place: the pieces
 * start where the clip started and the rest of that track doesn't move.
 *
 * Every refusal path leaves the timeline untouched and says why — a button
 * that shreds a music bed because it found no speech in it is worse than a
 * button that declines.
 */
export async function cutDeadSpace({
	editor,
	ref,
	onProgress,
	options,
}: {
	editor: EditorCore;
	ref: ElementRef;
	onProgress?: (progress: { fraction: number | null }) => void;
	options?: Partial<DeadSpaceOptions>;
}): Promise<DeadSpaceCutOutcome> {
	const element = getElement({ editor, ref });
	if (!element) return { status: "no-source" };
	const source = resolveDeadSpaceSource({ editor, element });
	if (!source) return { status: "no-source" };

	let features: FrameFeatures;
	try {
		features = await getSourceDeadSpaceFeatures({
			sourceKey: source.sourceKey,
			file: source.file,
			url: source.url,
			durationSecHint: source.durationSec,
			onProgress,
		});
	} catch (error) {
		console.warn("[cutlyra-dead-space] analysis failed:", error);
		return { status: "decode-failed" };
	}

	const retime = "retime" in element ? element.retime : undefined;
	const windowStartSec = mediaTimeToSeconds({ time: element.trimStart });
	const analysis = detectDeadSpace({
		features,
		// Measure the clip's VISIBLE source window only — a floor taken from
		// material this clip doesn't show would set the gate for footage
		// nobody sees.
		window: {
			startSec: windowStartSec,
			endSec:
				windowStartSec +
				getSourceSpanAtClipTime({
					clipTime: mediaTimeToSeconds({ time: element.duration }),
					retime,
					clipDuration: mediaTimeToSeconds({ time: element.duration }),
				}),
		},
		options: { ...DEFAULT_DEAD_SPACE_OPTIONS, ...options },
	});
	if (analysis.refusal) return { status: "refused", reason: analysis.refusal };

	const pieces = planDeadSpaceCut({
		element,
		segments: analysis.segments,
		fps: editor.project.getActive().settings.fps,
	});
	if (pieces.length === 0) {
		return { status: "refused", reason: "would-remove-everything" };
	}

	const before = editor.scenes.getActiveScene().tracks;
	editor.command.execute({
		command: new TracksSnapshotCommand({
			before,
			after: applyDeadSpaceCutToTracks({ tracks: before, ref, pieces }),
		}),
	});
	editor.selection.setSelectedElements({
		elements: [{ trackId: ref.trackId, elementId: pieces[0].id }],
	});

	return {
		status: "cut",
		pieces: pieces.length,
		removedSec: analysis.removedSec,
	};
}

// -------------------------------- keyframes ---------------------------------
// Round 47 (founder: "i want to add keyframes"). The CapCut-mobile diamond
// over the engine's per-property keyframe commands — see editor/keyframes.ts
// for the group model. Every mutation below is one undo step: the engine
// batches a multi-path upsert/removal into a single BatchCommand, and easing
// goes through one UpdateElementsCommand.

/** Half a frame: "the playhead is on this keyframe" tolerance. A scrubbed
 *  playhead lands on arbitrary ticks; the frame is the unit CapCut counts
 *  in, and every keyframe this UI writes sits on the frame grid. */
function keyframeToleranceTicks({ editor }: { editor: EditorCore }): number {
	return frameTicksFor({ fps: editor.project.getActive().settings.fps }) / 2;
}

export interface ClipKeyframeState {
	/** Every keyframe on the clip, clip-local ticks, ascending. */
	times: MediaTime[];
	/** The playhead as a clip-local, frame-snapped time. */
	localTime: MediaTime;
	/** The keyframe the playhead is on (± half a frame), else null. */
	onKeyframeTime: MediaTime | null;
	previousTime: MediaTime | null;
	nextTime: MediaTime | null;
	/** The keyframe whose outgoing segment the playhead is inside of — what
	 *  the Graph sheet edits. Null with fewer than two keyframes. */
	segmentTime: MediaTime | null;
}

/** Everything the diamond control and the Graph sheet render from, computed
 *  off the live playhead. Pure read; safe to call during render. */
export function readClipKeyframeState({
	editor,
	ref,
	element = getElement({ editor, ref }),
}: {
	editor: EditorCore;
	ref: ElementRef;
	element?: TimelineElement | null;
}): ClipKeyframeState | null {
	if (!element) return null;
	const fps = editor.project.getActive().settings.fps;
	const toleranceTicks = frameTicksFor({ fps }) / 2;
	const localTime = snapLocalTimeToFrame({
		localTime: clipLocalTime({ element, timelineTime: editor.playback.getCurrentTime() }),
		fps,
		duration: element.duration,
	});
	const times = getClipKeyframeTimes({ animations: element.animations });
	return {
		times,
		localTime,
		onKeyframeTime: findClipKeyframeAtTime({ times, time: localTime, toleranceTicks }),
		previousTime: adjacentClipKeyframeTime({ times, time: localTime, direction: "previous", toleranceTicks }),
		nextTime: adjacentClipKeyframeTime({ times, time: localTime, direction: "next", toleranceTicks }),
		segmentTime: segmentKeyframeTimeAt({ times, time: localTime, toleranceTicks }),
	};
}

/** The diamond tap: on a keyframe → remove it (every group path keyed at
 *  that time; the engine persists the value-at-playhead to the base params
 *  when a channel empties, so nothing visibly jumps); otherwise → add one
 *  holding the clip's current position/scale/rotation/opacity. */
export function toggleClipKeyframeAtPlayhead({
	editor,
	ref,
}: {
	editor: EditorCore;
	ref: ElementRef;
}): "added" | "removed" | null {
	const element = getElement({ editor, ref });
	if (!element) return null;
	const state = readClipKeyframeState({ editor, ref, element });
	if (!state) return null;
	if (state.onKeyframeTime !== null) {
		const removals = buildClipKeyframeRemovals({ ref, element, time: state.onKeyframeTime });
		if (removals.length === 0) return null;
		editor.timeline.removeKeyframes({ keyframes: removals });
		return "removed";
	}
	editor.timeline.upsertKeyframes({
		keyframes: buildClipKeyframeUpserts({ ref, element, localTime: state.localTime }),
	});
	return "added";
}

/** ‹ › arrows: seek the playhead to the neighbouring keyframe. Returns
 *  false when there is none in that direction. */
export function seekToClipKeyframe({
	editor,
	ref,
	direction,
}: {
	editor: EditorCore;
	ref: ElementRef;
	direction: "previous" | "next";
}): boolean {
	const element = getElement({ editor, ref });
	if (!element) return false;
	const state = readClipKeyframeState({ editor, ref, element });
	const target = direction === "previous" ? state?.previousTime : state?.nextTime;
	if (target === null || target === undefined) return false;
	seekToClipKeyframeTime({ editor, ref, time: target });
	return true;
}

/** Tap on a diamond drawn on the clip: land the playhead exactly on it. */
export function seekToClipKeyframeTime({
	editor,
	ref,
	time,
}: {
	editor: EditorCore;
	ref: ElementRef;
	time: MediaTime;
}): void {
	const element = getElement({ editor, ref });
	if (!element) return;
	editor.playback.seek({ time: mediaTime({ ticks: element.startTime + time }) });
}

/** Graph sheet: set how the value travels from the keyframe at `time` to the
 *  next one, on every keyed group path, as ONE undoable command. Returns
 *  false when nothing changed (no keyframe there, or it is the last one). */
export function setClipKeyframeEasing({
	editor,
	ref,
	time,
	easing,
}: {
	editor: EditorCore;
	ref: ElementRef;
	time: MediaTime;
	easing: ClipKeyframeEasing;
}): boolean {
	const element = getElement({ editor, ref });
	if (!element) return false;
	const animations = applyClipKeyframeEasing({ animations: element.animations, time, easing });
	if (animations === element.animations) return false;
	editor.timeline.updateElements({
		updates: [{ trackId: ref.trackId, elementId: ref.elementId, patch: { animations } }],
	});
	return true;
}

/** Panel sliders for a group property (opacity today): once the clip has
 *  keyframes, a change writes a keyframe at the playhead — CapCut's
 *  auto-add — instead of the base param the animation would override
 *  anyway. Un-keyed clips take the plain param write. Each slider tick is
 *  one command either way, same as `setElementParam` already is. */
export function setVisualParamKeyframeAware({
	editor,
	ref,
	key,
	value,
}: {
	editor: EditorCore;
	ref: ElementRef;
	key: string;
	value: ParamValues[string];
}): void {
	const element = getElement({ editor, ref });
	if (!element) return;
	if (isClipKeyframePath(key) && typeof value === "number" && hasClipKeyframes({ animations: element.animations })) {
		const state = readClipKeyframeState({ editor, ref, element });
		if (!state) return;
		editor.timeline.upsertKeyframes({
			keyframes: buildClipKeyframeUpserts({
				ref,
				element,
				localTime: state.localTime,
				overrides: { [key]: value },
			}),
		});
		return;
	}
	setElementParam({ editor, ref, key, value });
}

export { hasClipKeyframes };

// ---------------------------- volume keyframes -------------------------------
// D1: the mobile volume envelope. Same engine channel the preview and the
// native exporter already read (`volume`, clip-local ticks, dB), authored here
// as points. Every mutation is ONE `UpdateElementsCommand`, so a whole drag is
// a single undo step and the change persists with the project like any other
// `animations` map.

export interface VolumeKeyframeState {
	/** The clip's authored points, clip-local ticks, ascending. */
	points: VolumeKeyframePoint[];
	/** Playhead as a clip-local, frame-snapped time. */
	localTime: MediaTime;
	/** Effective level at the playhead (envelope first, else static volume). */
	dbAtPlayhead: number;
	/** Every segment's preset, `"mixed"`, or `null` below two points. */
	interpolation: VolumeInterpolation | "mixed" | null;
	/** A frame in ticks — the unit the point times and gaps are kept on. */
	frameTicks: number;
	/** The clip's length in ticks. */
	durationTicks: number;
}

/** Everything the volume-keyframe sheet renders from. Pure read. */
export function readVolumeKeyframeState({
	editor,
	ref,
	element = getElement({ editor, ref }),
}: {
	editor: EditorCore;
	ref: ElementRef;
	element?: TimelineElement | null;
}): VolumeKeyframeState | null {
	if (!element) return null;
	const fps = editor.project.getActive().settings.fps;
	const localTime = snapLocalTimeToFrame({
		localTime: clipLocalTime({ element, timelineTime: editor.playback.getCurrentTime() }),
		fps,
		duration: element.duration,
	});
	return {
		points: readVolumeKeyframePoints({ element }),
		localTime,
		dbAtPlayhead: resolveVolumeDbAtTime({ element, localTime }),
		interpolation: readVolumeInterpolation({ element }),
		frameTicks: frameTicksFor({ fps }),
		durationTicks: element.duration,
	};
}

/** Commit a whole point list (add/move/remove/level/interpolation) as one
 *  undoable command. Returns false when nothing changed. */
export function applyVolumeKeyframePoints({
	editor,
	ref,
	points,
	interpolation,
}: {
	editor: EditorCore;
	ref: ElementRef;
	points: readonly VolumeKeyframePoint[];
	interpolation: VolumeInterpolation;
}): boolean {
	const element = getElement({ editor, ref });
	if (!element) return false;
	const animations = buildVolumeAnimations({ element, points, interpolation });
	if (animations === element.animations) return false;
	editor.timeline.updateElements({
		updates: [{ trackId: ref.trackId, elementId: ref.elementId, patch: { animations } }],
	});
	return true;
}

/** Reset: drop every volume key and pin the static volume to the level that
 *  was audible at the playhead, so the clip does not audibly jump and the
 *  slider agrees with what the user just heard. One undoable command. */
export function resetVolumeKeyframes({
	editor,
	ref,
}: {
	editor: EditorCore;
	ref: ElementRef;
}): boolean {
	const element = getElement({ editor, ref });
	if (!element) return false;
	const state = readVolumeKeyframeState({ editor, ref, element });
	if (!state || state.points.length === 0) return false;
	const animations = removeVolumeAnimations({ element });
	editor.timeline.updateElements({
		updates: [
			{
				trackId: ref.trackId,
				elementId: ref.elementId,
				patch: {
					animations,
					params: { ...element.params, volume: state.dbAtPlayhead },
				},
			},
		],
	});
	return true;
}

// --------------------------- Replace clip (#74) ------------------------------

// ----------------------- audio roles and ducking (D2) ------------------------

/** The role the clip explicitly carries, or null when unassigned. */
export function readAudioRole({
	element,
}: {
	element: TimelineElement;
}): AudioRole | null {
	return normalizeAudioRole(element.params.audioRole);
}

/**
 * Designate a clip as dialogue (ducking TRIGGER) or a music bed (DUCKED), or
 * clear the designation. One undoable command, persisted in `params` with the
 * rest of the element — so save/reopen, backup/restore and undo/redo all work
 * exactly like any other param edit.
 */
export function setAudioRole({
	editor,
	ref,
	role,
}: {
	editor: EditorCore;
	ref: ElementRef;
	role: AudioRole | null;
}): boolean {
	const element = getElement({ editor, ref });
	if (!element) return false;
	if (readAudioRole({ element }) === role) return false;
	const params = { ...element.params };
	if (role) params.audioRole = role;
	else delete params.audioRole;
	editor.timeline.updateElements({
		updates: [{ trackId: ref.trackId, elementId: ref.elementId, patch: { params } }],
	});
	return true;
}

/** Project-wide ducking settings (absent = the shared defaults). */
export function readProjectAudioDucking({
	editor,
}: {
	editor: EditorCore;
}): AudioDuckingSettings {
	return clampDuckingSettings(
		{
			settings:
				editor.project.getActive()?.settings.audioDucking ?? DEFAULT_AUDIO_DUCKING,
		},
	);
}

/**
 * Write the ducking settings as ONE undoable project-settings command. The
 * preview and both exporters read the same values, so this is the only way the
 * numbers can change.
 */
export function setProjectAudioDucking({
	editor,
	settings,
}: {
	editor: EditorCore;
	settings: Partial<AudioDuckingSettings>;
}): boolean {
	const next = clampDuckingSettings({
		settings: { ...readProjectAudioDucking({ editor }), ...settings },
	});
	new UpdateProjectSettingsCommand({ audioDucking: next }).execute();
	return true;
}

/** What picking a replacement file produced. Nothing here has mutated the
 *  project yet: a picked-but-unapplied asset is deliberately NOT registered in
 *  the media library, so a cancelled or refused replacement leaves no trace. */
export type ReplaceClipPickOutcome =
	| { status: "cancelled" }
	| {
			status: "refused";
			reason: ReplaceMediaRejectionReason;
			message: string;
			clamp?: ReplaceMediaClampPreview;
			/** The picked-and-refused candidate. Never registered in the library;
			 *  kept only so a clamp confirmation can apply exactly what was picked. */
			asset?: MediaAsset;
	  }
	| { status: "ready"; asset: MediaAsset; plan: ReplaceMediaPlanOk }
	| { status: "error"; message: string };

export type ReplaceClipApplyOutcome =
	| { status: "replaced"; clamped: boolean }
	| { status: "refused"; reason: ReplaceMediaRejectionReason; message: string; clamp?: ReplaceMediaClampPreview }
	| { status: "element-missing" };

/**
 * Open the local media picker and import ONE file as a candidate replacement,
 * without committing it to the project. The caller decides what to do with the
 * candidate based on `plan` (apply, ask about clamping, or drop it).
 */
export async function pickReplacementMedia({
	editor,
	ref,
	onProgress,
}: {
	editor: EditorCore;
	ref: ElementRef;
	onProgress?: (progress: NativeImportProgress) => void;
}): Promise<ReplaceClipPickOutcome> {
	const element = getElement({ editor, ref });
	if (!element) return { status: "error", message: "That clip is no longer on the timeline." };
	if (element.type !== "video" && element.type !== "image") {
		return {
			status: "refused",
			reason: "unsupported-element-type",
			message: "Only video and image clips can be replaced.",
		};
	}

	const bridge = await getNativeBridge();
	const projectId = editor.project.getActive().metadata.id;
	const { imported, failed } = await importMediaFromNative({
		editor,
		projectId,
		source: bridge,
		kinds: [element.type],
		allowMultiple: false,
		onProgress,
		// Deferred commit: the replacement becomes one undo step only when the
		// command registers the asset itself (see ReplaceClipMediaCommand).
		commitAsset: false,
	});

	const asset = imported[0];
	if (!asset) {
		if (failed.length > 0) {
			return { status: "error", message: failed[0]?.error ?? "Couldn't load that file." };
		}
		return { status: "cancelled" };
	}

	const plan = planClipMediaReplacement({ element, asset });
	if (!plan.ok) {
		return {
			status: "refused",
			reason: plan.reason,
			message: plan.message,
			clamp: plan.clamp,
			asset,
		};
	}

	return { status: "ready", asset, plan };
}

/**
 * Commit a picked replacement. One command, one undo step: the asset is
 * registered and the clip repointed together (see ReplaceClipMediaCommand).
 */
export function applyClipReplacement({
	editor,
	ref,
	asset,
	allowClamp = false,
}: {
	editor: EditorCore;
	ref: ElementRef;
	asset: MediaAsset;
	allowClamp?: boolean;
}): ReplaceClipApplyOutcome {
	const element = getElement({ editor, ref });
	if (!element) return { status: "element-missing" };

	const plan = planClipMediaReplacement({ element, asset, allowClamp });
	if (!plan.ok) {
		return { status: "refused", reason: plan.reason, message: plan.message, clamp: plan.clamp };
	}

	const projectId = editor.project.getActive().metadata.id;
	editor.command.execute({
		command: new ReplaceClipMediaCommand({
			projectId,
			ref,
			asset,
			allowClamp,
		}),
	});

	return { status: "replaced", clamped: plan.clamped };
}

/** True when a clip's media is no longer resolvable — the missing-media case
 *  Replace exists to repair. Missing means the asset record is gone from the
 *  project's library OR its custody file was probed and is gone (a lost
 *  backing file keeps its metadata row; without the file probe the Edit panel
 *  kept saying "Replace" and export only failed later in native). */
export function isClipMediaMissing({
	editor,
	ref,
}: {
	editor: EditorCore;
	ref: ElementRef;
}): boolean {
	const element = getElement({ editor, ref });
	if (!element || !("mediaId" in element)) return false;
	const asset = editor.media
		.getAssets()
		.find((candidate) => candidate.id === element.mediaId);
	if (!asset) return true;
	const paths = custodyRelativePaths(asset);
	return paths.length > 0 && paths.every((path) => missingMediaPaths.has(path));
}

// ------------------------------ Freeze Frame -------------------------------
//
// Freeze Frame inserts a REAL captured still, not a duplicated element with a
// still-image flag:
//   1. the playhead is mapped to the clip's SOURCE instant (trim + retime),
//   2. native extracts exactly that source frame and writes a PNG into media
//      custody (never a keyframe, never a fallback frame — a refusal is a
//      refusal),
//   3. the still is registered + persisted as an ordinary image asset with its
//      capture provenance (`freezeFrame`),
//   4. FreezeFrameCommand splits the clip and inserts the hold interval,
//      rippling later main-track clips.
// Audio policy: the hold is silent; the video before keeps its audio to the
// split and the video after keeps its audio from its new trim start.

/** A refusal that must be shown to the user verbatim. */
export type FreezeFrameRefusalReason =
	| "element-missing"
	| "not-video"
	| "outside-clip"
	| "no-media"
	| "no-source-path"
	| "capture-unsupported"
	| "capture-failed"
	| "save-failed"
	| "edit-failed";

export type FreezeFrameOutcome =
	| {
			status: "frozen";
			frozenElementId: string;
			assetId: string;
			sourceTimestampMicros: number;
			holdSeconds: number;
		}
	| { status: "refused"; reason: FreezeFrameRefusalReason; message: string };

function freezeRefused(
	reason: FreezeFrameRefusalReason,
	message: string,
): FreezeFrameOutcome {
	return { status: "refused", reason, message };
}

/** The hold interval of a selected frozen still, or null when the selection is
 *  not a freeze still (the panel uses this to show hold/remove controls). */
export function freezeFrameStateFor({
	editor,
	ref,
}: {
	editor: EditorCore;
	ref: ElementRef;
}): { assetId: string; holdSeconds: number } | null {
	const element = getElement({ editor, ref });
	if (!element || element.type !== "image" || !("mediaId" in element)) return null;
	const asset = editor.media.getAssets().find((candidate) => candidate.id === element.mediaId);
	if (!asset?.freezeFrame) return null;
	return {
		assetId: asset.id,
		holdSeconds: mediaTimeToSeconds({ time: element.duration }),
	};
}

/**
 * Freezes the frame under the playhead.
 *
 * Resolves only after the still is written to media custody, its asset record
 * (with provenance) is persisted, and the timeline command ran — so a
 * `"frozen"` result means the edit really happened, not that it was queued.
 */
export async function freezeFrameAtPlayhead({
	editor,
	ref,
	holdSeconds = FREEZE_HOLD_DEFAULT_SECONDS,
}: {
	editor: EditorCore;
	ref: ElementRef;
	holdSeconds?: number;
}): Promise<FreezeFrameOutcome> {
	const element = getElement({ editor, ref });
	if (!element) return freezeRefused("element-missing", "Select a clip first.");
	if (element.type !== "video") {
		return freezeRefused(
			"not-video",
			"Freeze Frame works on a video clip — images and GIFs are already stills.",
		);
	}

	const timelineTime = editor.playback.getCurrentTime();
	const mapped = freezeSourceTimestampMicros({ element, timelineTime });
	if (!mapped.ok) {
		return freezeRefused(
			mapped.reason === "not-video" ? "not-video" : "outside-clip",
			"Move the playhead inside the clip to pick the frame to freeze.",
		);
	}

	const project = editor.project.getActiveOrNull();
	if (!project) return freezeRefused("edit-failed", "No active project.");
	const projectId = project.metadata.id;

	const assets = editor.media.getAssets();
	const sourceAsset = assets.find((asset) => asset.id === element.mediaId);
	if (!sourceAsset) {
		return freezeRefused("no-media", "This clip's media is missing from the project.");
	}
	// Full-resolution ORIGINAL first: the frozen still is exported at source
	// quality, so it must not come from the 540p preview proxy when the
	// original custody path is known. The persisted identity is custody-
	// RELATIVE; native capture needs the raw absolute path, so anchor it to
	// the registered custody root (same rule as the EDL resolver above).
	const sourcePath = resolveNativeSourceRawPath({ asset: sourceAsset });
	if (!sourcePath) {
		return freezeRefused(
			"no-source-path",
			"This clip has no source file on this device, so its frame cannot be captured.",
		);
	}

	const bridge = await getNativeBridge();
	if (!bridge.captureFreezeFrame) {
		return freezeRefused(
			"capture-unsupported",
			"This build can't capture a frame from the clip's source media.",
		);
	}

	const hold = clampFreezeHoldSeconds(holdSeconds);
	const holdDuration = mediaTimeFromSeconds({ seconds: hold });
	// Stills that are still in the project: native prunes everything else in
	// its generated-freeze directory as part of this capture. That directory is
	// shared by every project, so a partial list must never reach the prune —
	// when the cross-project scan fails we capture without pruning. Stale files
	// cost disk; deleting another project's stills costs the user their edits.
	let referencedFreezePaths: string[] | undefined;
	try {
		referencedFreezePaths = await referencedCustodyPaths({
			editor,
			includeAsset: (asset) => asset.freezeFrame !== undefined,
			strict: true,
		});
	} catch (error) {
		console.warn(
			"freeze-frame prune skipped: could not read every project's stills",
			error,
		);
	}

	let capture: Awaited<ReturnType<NonNullable<typeof bridge.captureFreezeFrame>>>;
	try {
		capture = await bridge.captureFreezeFrame({
			sourceElementId: element.id,
			sourceMediaPath: sourcePath,
			timestampMicros: mapped.sourceMicros,
			referencedFreezePaths,
		});
	} catch (error) {
		return freezeRefused(
			"capture-failed",
			error instanceof Error ? error.message : String(error),
		);
	}
	if (!capture?.captured) {
		return freezeRefused(
			"capture-unsupported",
			"Freeze Frame needs a native build: this platform cannot capture the source frame.",
		);
	}

	const stillId = crypto.randomUUID();
	const name = `freeze-${Math.round(mapped.sourceMicros / 1000)}ms-${stillId.slice(0, 8)}.png`;
	const config = freezeFrameConfigFromCapture({
		element,
		sourceTimestampMicros: mapped.sourceMicros,
		holdDurationMicros: holdDuration,
		width: capture.width,
		height: capture.height,
	});
	const still: MediaAsset = {
		id: stillId,
		name,
		type: "image",
		width: capture.width,
		height: capture.height,
		nativeRelativePath: capture.relativePath,
		url: capture.uri,
		freezeFrame: config,
		// Native-custody asset: zero-byte JS stub, real bytes behind `url`
		// (the same shape native import uses).
		file: new File([], name, { type: "image/png" }),
	};

	let persisted;
	try {
		await storageService.saveMediaAsset({ projectId, mediaAsset: still });
		persisted = await persistFreezeFrame({
			store: storageService,
			projectId,
			assetId: stillId,
			config,
		});
	} catch (error) {
		// Nothing was inserted, so drop the half-written record instead of
		// leaving an asset the timeline never references.
		await storageService
			.deleteMediaAsset({ projectId, id: stillId })
			.catch(() => undefined);
		return freezeRefused(
			"save-failed",
			error instanceof FreezeFrameError
				? error.message
				: `Could not save the frozen frame: ${error instanceof Error ? error.message : String(error)}`,
		);
	}

	editor.media.setAssets({ assets: [...assets, { ...still, freezeFrame: persisted.freezeFrame }] });
	const frozenElementId = editor.timeline.freezeFrame({
		trackId: ref.trackId,
		elementId: ref.elementId,
		splitTime: timelineTime,
		holdDuration,
		frozenMediaId: stillId,
	});
	if (!frozenElementId) {
		editor.media.setAssets({ assets });
		await storageService
			.deleteMediaAsset({ projectId, id: stillId })
			.catch(() => undefined);
		return freezeRefused(
			"edit-failed",
			"The freeze frame could not be inserted at the playhead.",
		);
	}
	return {
		status: "frozen",
		frozenElementId,
		assetId: stillId,
		sourceTimestampMicros: mapped.sourceMicros,
		holdSeconds: hold,
	};
}

/**
 * Changes a frozen still's hold length. One snapshot command, so it is one
 * undo step, and later main-track clips ripple by the delta so the timeline
 * stays butted instead of overlapping or gapping.
 */
export function setFreezeFrameHold({
	editor,
	ref,
	seconds,
}: {
	editor: EditorCore;
	ref: ElementRef;
	seconds: number;
}): void {
	const element = getElement({ editor, ref });
	if (!element || element.type !== "image") return;
	const active = editor.scenes.getActiveSceneOrNull();
	if (!active) return;
	const before = active.tracks;
	const hold = mediaTimeFromSeconds({ seconds: clampFreezeHoldSeconds(seconds) });
	const delta = subMediaTime({ a: hold, b: element.duration });
	if (delta === 0) return;

	const restStart = addMediaTime({ a: element.startTime, b: element.duration });
	const shift = (value: MediaTime): MediaTime =>
		delta > 0
			? addMediaTime({ a: value, b: delta })
			: subMediaTime({ a: value, b: -delta as MediaTime });

	const isMain = before.main.id === ref.trackId;
	const main: typeof before.main = {
		...before.main,
		elements: before.main.elements.map((el) => {
			if (el.id === element.id) return { ...el, duration: hold };
			if (isMain && el.startTime >= restStart) {
				return { ...el, startTime: shift(el.startTime) };
			}
			return el;
		}),
	};
	editor.command.execute({
		command: new TracksSnapshotCommand({
			before,
			after: { ...before, main },
		}),
	});
}

/**
 * Removes a freeze: the hold interval disappears, the two video halves rejoin
 * (later main-track clips ripple back), and the generated still asset is
 * deleted from the project. The SOURCE video is never touched. Two undo steps
 * (the trim merge, then the asset removal) by construction.
 */
export function removeFreezeFrame({
	editor,
	ref,
}: {
	editor: EditorCore;
	ref: ElementRef;
}): { removedAssetId: string | null } | null {
	const element = getElement({ editor, ref });
	if (!element || element.type !== "image" || !("mediaId" in element)) return null;
	const assetId = element.mediaId;
	const asset = editor.media.getAssets().find((candidate) => candidate.id === assetId);
	const projectId = editor.project.getActiveOrNull()?.metadata.id ?? null;

	editor.timeline.unfreezeFrame({ trackId: ref.trackId, frozenElementId: ref.elementId });

	if (!asset?.freezeFrame || !projectId) return { removedAssetId: null };
	editor.command.execute({
		command: new RemoveMediaAssetCommand({ projectId, assetId }),
	});
	return { removedAssetId: assetId };
}

/** Bounds the hold slider in the UI (kept next to the clamp it mirrors). */
export const FREEZE_HOLD_LIMITS = {
	min: FREEZE_HOLD_MIN_SECONDS,
	max: FREEZE_HOLD_MAX_SECONDS,
	default: FREEZE_HOLD_DEFAULT_SECONDS,
} as const;

// -- Reverse Video --------------------------------------------------------

export type ReverseClipRefusalReason =
	| "element-missing"
	| "not-video"
	| "empty-range"
	| "no-media"
	| "no-source-path"
	| "reverse-unsupported"
	| "cancelled"
	| "reverse-failed"
	| "save-failed"
	| "edit-failed";

export type ReverseClipOutcome =
	| {
			status: "reversed";
			assetId: string;
			frameCount: number;
			durationMs: number;
		}
	| { status: "refused"; reason: ReverseClipRefusalReason; message: string };

function reverseRefused(
	reason: ReverseClipRefusalReason,
	message: string,
): ReverseClipOutcome {
	return { status: "refused", reason, message };
}

function bridgeErrorCode(error: unknown): string | null {
	if (typeof error !== "object" || error === null) return null;
	const code = (error as { code?: unknown }).code;
	return typeof code === "string" ? code : null;
}

/**
 * Reverses a video clip for real.
 *
 * The native generator encodes the clip's own source range backwards into an
 * ordinary forward-playing MP4 (video only), and the clip is then retargeted at
 * that file in a single undoable command — so preview and export play real
 * reversed frames with no reverse-aware playback path. The original media is
 * untouched, trim/retime/duration are preserved, and transform/crop/framing/
 * effects keep applying on top.
 *
 * Audio policy: with `includeAudio` (the default, and the project's
 * `settings.reverseAudio`) the source range's audio is decoded to PCM,
 * reversed frame-by-frame and muxed into the generated file; passing false
 * keeps the historical silent reverse. Either way the ORIGINAL media is never
 * modified and the asset row records which one it is.
 *
 * Resolves only after the asset is persisted and the timeline edit ran.
 */
export async function reverseClip({
	editor,
	ref,
	includeAudio,
	onProgress,
}: {
	editor: EditorCore;
	ref: ElementRef;
	includeAudio?: boolean;
	onProgress?: (progress: { done: number; total: number; progress: number }) => void;
}): Promise<ReverseClipOutcome> {
	const element = getElement({ editor, ref });
	if (!element) return reverseRefused("element-missing", "Select a clip first.");
	if (element.type !== "video") {
		return reverseRefused("not-video", "Reverse works on a video clip.");
	}
	const range = reverseSourceRange({ element });
	if (!range.ok) {
		return reverseRefused(
			"empty-range",
			"This clip has no source frames to reverse.",
		);
	}
	const project = editor.project.getActiveOrNull();
	if (!project) return reverseRefused("edit-failed", "No active project.");
	const projectId = project.metadata.id;

	const assets = editor.media.getAssets();
	const sourceAsset = assets.find((asset) => asset.id === element.mediaId);
	if (!sourceAsset) {
		return reverseRefused("no-media", "This clip's media is missing from the project.");
	}
	// Full-resolution ORIGINAL first: the reversed file is what gets exported.
	// Anchor the custody-relative identity to the registered root — native
	// generation needs a raw absolute path (see freezeFrameAtPlayhead).
	const sourcePath = resolveNativeSourceRawPath({ asset: sourceAsset });
	if (!sourcePath) {
		return reverseRefused(
			"no-source-path",
			"This clip has no source file on this device, so it cannot be reversed.",
		);
	}

	const bridge = await getNativeBridge();
	const reverseVideo = bridge.reverseVideo;
	if (!reverseVideo) {
		return reverseRefused(
			"reverse-unsupported",
			"This build can't generate reversed media for the clip's source.",
		);
	}

	const assetId = crypto.randomUUID();
	const startMs = Math.round(range.startMicros / 1000);
	const endMs = Math.round(range.endMicros / 1000);
	// Generated reversed files still in the project: native prunes the rest of
	// its own directory as part of this run. Same rule as freeze frames — the
	// directory is shared across projects, so an incomplete list must never be
	// handed to the prune, or another project's reversed clips disappear.
	let referencedReversePaths: string[] | undefined;
	try {
		referencedReversePaths = await referencedCustodyPaths({
			editor,
			includeAsset: (asset) =>
				asset.nativeRelativePath?.startsWith(`${REVERSE_SUBDIR}/`) ?? false,
			strict: true,
		});
	} catch (error) {
		console.warn(
			"reverse-video prune skipped: could not read every project's clips",
			error,
		);
	}

	let generated: Awaited<ReturnType<typeof reverseVideo>>;
	try {
		generated = await reverseVideo({
			assetId,
			sourceMediaPath: sourcePath,
			startMs,
			endMs,
			fps: REVERSE_DEFAULT_FPS,
			includeAudio:
				includeAudio ?? project.settings.reverseAudio !== false,
			referencedReversePaths,
		}, onProgress);
	} catch (error) {
		const code = bridgeErrorCode(error);
		return reverseRefused(
			code === "CANCELLED" ? "cancelled" : "reverse-failed",
			error instanceof Error ? error.message : String(error),
		);
	}
	if (!generated) {
		return reverseRefused(
			"reverse-unsupported",
			"Reverse Video needs a native build: this platform cannot encode reversed media.",
		);
	}

	const name = reversedAssetName({
		startMicros: range.startMicros,
		endMicros: range.endMicros,
	});
	const asset: MediaAsset = {
		id: assetId,
		name,
		type: "video",
		width: generated.width,
		height: generated.height,
		duration: generated.durationMs / 1000,
		hasAudio: generated.hasAudio,
		nativeRelativePath: generated.relativePath,
		url: generated.uri,
		// Native-custody asset: zero-byte JS stub, real bytes behind `url`.
		file: new File([], name, { type: "video/mp4" }),
	};
	const patch = buildReversedElementPatch({ element, mediaId: assetId });
	if (!patch) {
		return reverseRefused("edit-failed", "The clip could not be retargeted.");
	}

	try {
		await storageService.saveMediaAsset({ projectId, mediaAsset: asset });
	} catch (error) {
		return reverseRefused(
			"save-failed",
			`Could not save the reversed clip: ${error instanceof Error ? error.message : String(error)}`,
		);
	}

	editor.media.setAssets({ assets: [...assets, asset] });
	editor.command.execute({
		command: new UpdateElementsCommand({
			updates: [{ trackId: ref.trackId, elementId: ref.elementId, patch }],
		}),
	});
	return {
		status: "reversed",
		assetId,
		frameCount: generated.frameCount,
		durationMs: generated.durationMs,
	};
}

/** Requests cancellation of the in-flight `reverseClip`. */
export async function cancelReverseClip(): Promise<void> {
	const bridge = await getNativeBridge();
	await bridge.cancelReverseVideo?.();
}

/** Reverse Video's audio policy (absent = reverse the audio too). */
export function readReverseAudioEnabled({
	editor,
}: {
	editor: EditorCore;
}): boolean {
	return editor.project.getActiveOrNull()?.settings.reverseAudio !== false;
}

/** Persisted choice between reversed audio and the silent reverse. */
export function setReverseAudioEnabled({
	editor,
	enabled,
}: {
	editor: EditorCore;
	enabled: boolean;
}): void {
	new UpdateProjectSettingsCommand({ reverseAudio: enabled }).execute();
}
