import { useEffect, useMemo, useState } from "react";
import { TICKS_PER_SECOND, type EditorCore, type NativeImportProgress } from "@cutlyra/editor-core";
import { ReplaceClipMediaCommand } from "@cutlyra/editor-core/commands";
import { cn } from "../../lib/cn";
import { isVisualElement, type ElementRef, type TimelineElement, type VisualElement } from "@cutlyra/editor-core/timeline";
import { mediaTime, mediaTimeToSeconds, type MediaTime } from "@cutlyra/editor-core/wasm";
import { TopBar } from "./top-bar";
import { PlaybackBar } from "./playback-bar";
import { PreviewStage } from "./preview-stage";
import { PreviewRenderer } from "./preview-renderer";
import { BottomToolbar } from "../bottom-toolbar";
import { SubToolbar, type ToolbarItemDef } from "../sub-toolbar";
import { PRIMARY_TOOLBAR_ITEMS, type PrimaryToolId } from "./toolbar-defs";
import { TimelineView } from "../timeline/timeline-view";
import { EditPanel } from "../panels/edit-panel";
import { ParamRow, ToggleRow } from "../editor/param-row";
import {
	BACKGROUND_BLUR_INTENSITY_MAX,
	BACKGROUND_BLUR_INTENSITY_MIN,
} from "@cutlyra/editor-core/background/blur";
import { AudioPanel } from "../panels/audio-panel";
import { TextPanel } from "../panels/text-panel";
import { StickersPanel } from "../panels/stickers-panel";
import { TemplatesPanel } from "../panels/templates-panel";
import { OverlayPanel } from "../panels/overlay-panel";
import { CaptionsPanel } from "../panels/captions-panel";
import { FiltersPanel } from "../panels/filters-panel";
import { AdjustPanel } from "../panels/adjust-panel";
import { ChromaKeyPanel } from "../panels/chroma-key-panel";
import { CHROMA_KEY_EFFECT_TYPE } from "@cutlyra/editor-core/effects/chroma-key";
import { ExportSheet } from "../panels/export-sheet";
import { KeyframeGraphSheet } from "../panels/keyframe-graph-sheet";
import { VolumeKeyframeEditor } from "../panels/volume-keyframe-editor";
import { EqPanel } from "../panels/eq-panel";
import { NoiseReductionPanel } from "../panels/noise-reduction-panel";
import { KeyframeControl } from "../timeline/keyframe-control";
import { getClipKeyframeEasing } from "../../editor/keyframes";
import {
	useLiveEditor,
	useSelectedElement,
	useSelectedElementRefs,
	useCurrentTimeSeconds,
	useIsPlaying,
	useProjectDurationSeconds,
	useSceneTransitions,
} from "../../editor/use-live-editor";
import { bootstrapDemoProject } from "../../editor/demo-project";
import { useTimelineProjectVM } from "../../editor/use-timeline-project-vm";
import {
	splitAtPlayhead,
	deleteSelected,
	duplicateSelected,
	toggleElementSelection,
	setRetime,
	setRetimeConfig,
	rotateVisualElement,
	flipVisualElement,
	setElementParam,
	selectElement,
	insertTextElement,
	importAndPlaceOverlay,
	setMainTrackTransition,
	togglePlayback,
	stepFrameForward,
	stepFrameBackward,
	seekToSeconds,
	importAndPlaceMedia,
	applyTemplateFromDevice,
	seekToStart,
	pickReplacementMedia,
	applyClipReplacement,
	isClipMediaMissing,
	probeMissingMediaFiles,
	setProjectResolution,
	setProjectBackground,
	commitElementTrim,
	scrubElementTrim,
	commitElementMove,
	commitMainTrackReorder,
	cutDeadSpace,
	readClipKeyframeState,
	toggleClipKeyframeAtPlayhead,
	seekToClipKeyframe,
	seekToClipKeyframeTime,
	setClipKeyframeEasing,
	setAudioFades,
	setAudioRole,
	readAudioRole,
	readProjectAudioDucking,
	setProjectAudioDucking,
	readReverseAudioEnabled,
	setReverseAudioEnabled,
	freezeFrameAtPlayhead,
	reverseClip,
	cancelReverseClip,
	setFreezeFrameHold,
	removeFreezeFrame,
	freezeFrameStateFor,
	ensureSingleEffect,
	updateEffectParam,
	type DeadSpaceCutOutcome,
} from "../../editor/actions";
import { SPEED_RAMP_UI_ENABLED } from "../../editor/feature-flags";
import {
	Scissors,
	ScissorsLineDashed,
	Trash2,
	CopyPlus,
	SlidersHorizontal,
	Spline,
	Type,
	ListChecks,
	Check,
} from "lucide-react";
import { PanelSheet } from "../panel-sheet";
import { SheetHeader } from "../sheet-header";
import { ProgressOverlay } from "../progress-overlay";

type SheetId = PrimaryToolId | "export" | "graph" | "volume" | "eq" | "noise";

interface EditorShellProps {
	className?: string;
	/** Back (top-left arrow) tap handler — `TopBar` has always rendered that
	 *  arrow, but nothing here ever wired it to anything (dead button; the
	 *  M8 dev harness page never needed a "back" destination). Optional and
	 *  undefined by default so the dev harness's existing bare `<EditorShell
	 *  />` keeps behaving exactly as before. The real app (apps/mobile)
	 *  passes its own "back to project list" callback. */
	onBack?: () => void;
	/** Runs once on mount, before the shell renders live editor chrome —
	 *  defaults to the M8 dev-harness demo project (`bootstrapDemoProject`,
	 *  text/sticker/graphic/library-audio elements pre-inserted) so every
	 *  existing caller of bare `<EditorShell />` (the `/dev/mobile-editor`
	 *  page) keeps working unchanged. The real app already creates or loads
	 *  a REAL project via `ProjectManager` (`editor.project.createNewProject`
	 *  / `.loadProject`) before ever mounting this component, so it passes a
	 *  no-op here instead — bootstrapping the demo project on top of an
	 *  already-active real one would be wrong, not just redundant. */
	bootstrap?: () => Promise<unknown>;
}

/** Selected-clip actions, CapCut-style: the frequent verbs live DIRECTLY
 *  on the contextual row — Delete especially must never be two taps deep
 *  behind a sheet (founder feedback 2026-08-19: "delete not popping up is
 *  the most critical thing"). "Edit" still opens the full sheet for the
 *  rest (trim readouts, per-clip params). */
const CONTEXTUAL_ITEMS: ToolbarItemDef[] = [
	{ id: "split", label: "Split", icon: Scissors },
	{ id: "delete", label: "Delete", icon: Trash2 },
	{ id: "duplicate", label: "Duplicate", icon: CopyPlus },
	{ id: "edit", label: "Edit", icon: SlidersHorizontal },
];

/** Round 42 (founder: "add a button so that when i select a clip i can cut
 *  all deadspace without speech or any significant audio"): only clips that
 *  CAN carry audio get it — offering "Cut gaps" on a sticker would be a
 *  button that can only ever decline. */
const CUT_GAPS_ITEM: ToolbarItemDef = { id: "cut-gaps", label: "Cut gaps", icon: ScissorsLineDashed };

const AUDIBLE_ELEMENT_TYPES = new Set(["video", "audio"]);

/** Human-readable outcome for the chrome strip. Every refusal names the
 *  reason: a button that silently does nothing reads as broken. */
function describeDeadSpaceCut({ outcome }: { outcome: DeadSpaceCutOutcome }): string {
	switch (outcome.status) {
		case "cut":
			return `Cut ${outcome.pieces} clip${outcome.pieces === 1 ? "" : "s"} — ${outcome.removedSec.toFixed(1)}s of dead space removed`;
		case "no-source":
			return "This clip has no audio to measure.";
		case "decode-failed":
			return "Couldn't read this clip's audio.";
		case "refused":
			switch (outcome.reason) {
				case "no-audio":
					return "This clip's audio is silent all the way through.";
				case "no-dynamic-range":
					return "No clear quiet parts here — the audio never drops far enough below the rest to call it dead space.";
				case "nothing-to-cut":
					return "Nothing to cut — every gap here is shorter than a pause worth removing.";
				case "too-fragmented":
					return "That would make hundreds of tiny clips. Nothing changed.";
				case "would-remove-everything":
					return "That would remove almost the whole clip. Nothing changed.";
			}
	}
}

/** Round 22 (founder: "there should be an edit text button in the menu
 *  when i select it"): text and caption clips get a direct Edit-text verb
 *  that opens the panel with their content field. */
const EDIT_TEXT_ITEM: ToolbarItemDef = { id: "edit-text", label: "Edit text", icon: Type };

/** Round 47: CapCut's "Graph" verb — keyframe easing presets — appears on
 *  the contextual row once the selected clip has a keyframe. */
const GRAPH_ITEM: ToolbarItemDef = { id: "graph", label: "Graph", icon: Spline };

/** Phase C: batch editing. Arms multi-select — subsequent timeline taps add to
 *  or subtract from the selection instead of replacing it, and the contextual
 *  row becomes the batch bar (Duplicate / Delete / Done). */
const MULTI_SELECT_ITEM: ToolbarItemDef = {
	id: "multi-select",
	label: "Select",
	icon: ListChecks,
};

/** The contextual row for a selection: type-specific lead verb, the direct
 *  verbs, then situational extras, with the sheet-opening "Edit" last. */
function buildContextualItems({
	element,
	hasKeyframes,
}: {
	element: TimelineElement;
	hasKeyframes: boolean;
}): ToolbarItemDef[] {
	const lead = element.type === "text" || element.type === "caption" ? [EDIT_TEXT_ITEM] : [];
	const extras: ToolbarItemDef[] = [MULTI_SELECT_ITEM];
	if (AUDIBLE_ELEMENT_TYPES.has(element.type)) extras.push(CUT_GAPS_ITEM);
	if (hasKeyframes) extras.push(GRAPH_ITEM);
	// Before "Edit": the direct verbs stay together and the sheet-opener
	// stays last.
	return [...lead, ...CONTEXTUAL_ITEMS.slice(0, -1), ...extras, ...CONTEXTUAL_ITEMS.slice(-1)];
}

/** The batch bar: what a multi-clip selection can do in one undoable step.
 *  Labels carry the count so the blast radius is never ambiguous, Delete is
 *  disabled at zero (the selection can be toggled empty), and Done exits the
 *  mode while keeping the selection. */
function buildBatchItems({ count }: { count: number }): ToolbarItemDef[] {
	const suffix = count === 1 ? "1 clip" : `${count} clips`;
	return [
		{ id: "duplicate", label: `Duplicate ${suffix}`, icon: CopyPlus, disabled: count === 0 },
		{ id: "delete", label: `Delete ${suffix}`, icon: Trash2, disabled: count === 0 },
		{ id: "done", label: "Done", icon: Check },
	];
}

function formatKeyframeTime(time: MediaTime): string {
	return `${mediaTimeToSeconds({ time }).toFixed(2)}s`;
}

function formatTimecode(seconds: number): string {
	const clamped = Math.max(0, seconds);
	const mm = Math.floor(clamped / 60);
	const ss = Math.floor(clamped % 60);
	return `${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}`;
}

/** CapCut's top-bar pill reads "AI UHD" when AI-upscaled export is armed;
 *  Cutlyra has no upscaler, so the pill honestly shows the project's real
 *  export resolution class and opens the export sheet where it's changed. */
function resolutionLabelFor({ width, height }: { width: number; height: number }): string {
	const shortEdge = Math.min(width, height);
	if (shortEdge >= 2160) return "4K";
	if (shortEdge >= 1440) return "2K";
	if (shortEdge >= 1080) return "1080p";
	if (shortEdge >= 720) return "720p";
	return `${shortEdge}p`;
}

const RATIO_PRESETS: { label: string; width: number; height: number }[] = [
	{ label: "9:16", width: 1080, height: 1920 },
	{ label: "16:9", width: 1920, height: 1080 },
	{ label: "1:1", width: 1080, height: 1080 },
	{ label: "4:5", width: 1080, height: 1350 },
	{ label: "3:4", width: 1080, height: 1440 },
];

const BACKGROUND_PRESETS = ["#000000", "#FFFFFF", "#101010", "#1E3A5F", "#4A1942", "#0F3D2E", "#5C1A1A"];

/**
 * M8 editor chrome — composes the top bar, preview placeholder, playback
 * controls, M7's timeline surface, primary + contextual toolbars, and every
 * v1 panel/export sheet into one mountable component. This is what the M8
 * dev harness page renders; it is also the shape a real mobile screen route
 * would compose (same components, same wiring), not harness-only
 * scaffolding.
 *
 * Fixer pass: `TimelineView` (M7) is now mounted here, fed by
 * `useTimelineProjectVM()` — a live mapping of the real `EditorCore` scene
 * graph, not `mock-data.ts`'s synthetic stress project. This is the first
 * place in the repo where a real project's timeline, panels/export chrome,
 * and preview all compose together. Scrubbing the real timeline calls
 * `editor.playback.seek()` through `seekToSeconds`. Trim/reorder gestures
 * inside `TimelineView` still do not write back to editor-core commands —
 * that gap was already disclosed in timeline-view.tsx's own
 * `handleTrimCommit` comment and is unrelated to the mounting gap this pass
 * closes; it needs its own follow-up wiring pass.
 *
 * Structural-gap fixer pass (Cutlyra "close the mobile shipping gap"): this
 * is now ALSO what `apps/mobile` mounts as the real app's editor screen, not
 * only the dev harness — see `bootstrap`/`onBack` above for the two knobs
 * that made that possible without forking the component.
 */
export function EditorShell({ className, onBack, bootstrap }: EditorShellProps) {
	const editor = useLiveEditor();
	const [ready, setReady] = useState(false);
	const [activeSheet, setActiveSheet] = useState<SheetId | null>(null);
	/**
	 * Fullscreen preview is an IN-APP expansion, not the Fullscreen API.
	 * `Element.requestFullscreen` is unimplemented in WKWebView for anything
	 * but a <video>, so on iOS — half this app's target — the real API
	 * cannot expand a composited canvas at all. A layout state works
	 * identically on both platforms, keeps the playback bar reachable so
	 * there is always a way back out, and is what CapCut itself does.
	 */
	const [isPreviewFullscreen, setIsPreviewFullscreen] = useState(false);
	/** Transient error strip for chrome-level actions that have no panel of
	 *  their own to show failure in (the timeline's "+" import button —
	 *  panels like Export/Captions render their own error states). A failed
	 *  bridge call must degrade to a message, never an unhandled rejection:
	 *  on the founder's iPhone a dead pickMedia call surfaced as a
	 *  whole-app death screen (2026-08-18). */
	const [chromeError, setChromeError] = useState<string | null>(null);
	/** Non-null while the "+" import flow is in flight — from the tap that
	 *  opens the picker until every picked asset's native proxy transcode
	 *  lands (or the picker is cancelled). Drives the same ProgressOverlay
	 *  the export sheet uses; without it the seconds of native transcode
	 *  after picking looked like a dead button (founder's device,
	 *  2026-08-19). */
	const [importProgress, setImportProgress] = useState<{
		percent: number;
		label: string;
	} | null>(null);
	const timelineProject = useTimelineProjectVM();

	// Engine-backed transitions -> the TimelineView's Record<afterClipId, vm>
	// shape (ticks -> seconds). Memoized on the stable engine array.
	const sceneTransitions = useSceneTransitions();
	const transitionsVM = useMemo(() => {
		const vm: Record<string, { kind: string; direction?: string; durationSec: number }> = {};
		for (const transition of sceneTransitions) {
			vm[transition.afterElementId] = {
				kind: transition.kind,
				...(transition.direction ? { direction: transition.direction } : {}),
				durationSec: transition.duration / TICKS_PER_SECOND,
			};
		}
		return vm;
	}, [sceneTransitions]);

	const reportChromeError = (error: unknown) => {
		setChromeError(error instanceof Error ? error.message : String(error));
	};

	/** Neutral (non-error) chrome strip — "nothing to cut" is a RESULT, not a
	 *  failure, and the red error treatment reads as a crash. */
	const [chromeNotice, setChromeNotice] = useState<string | null>(null);
	/** Non-null while a clip's audio is being decoded and measured. The first
	 *  analysis of a long clip is seconds of silent work; without this the
	 *  verb looks dead, exactly like the import flow did before its overlay. */
	const [deadSpaceProgress, setDeadSpaceProgress] = useState<{
		percent: number;
	} | null>(null);
	/** Pending "replacement is shorter" decision (#74). Holds the picked asset,
	 *  which is deliberately NOT registered in the media library until the
	 *  replacement is applied — dismissing this prompt leaves the project
	 *  byte-for-byte unchanged. */
	const [replacePrompt, setReplacePrompt] = useState<{
		ref: ElementRef;
		asset: Parameters<typeof applyClipReplacement>[0]["asset"];
		message: string;
	} | null>(null);
	/** Freeze Frame capture feedback. The verb lives in the Edit sheet, so a
	 *  capture refusal is shown THERE (next to the button that failed); a
	 *  successful freeze reports through the chrome strip. */
	const [freezeBusy, setFreezeBusy] = useState(false);
	const [freezeError, setFreezeError] = useState<string | null>(null);
	/** Result of the selected clip's custody-file probe, keyed by media id.
	 *  A lost backing file keeps its asset metadata row, so `isClipMediaMissing`
	 *  alone cannot see it; together they drive the "Relink media" label. */
	const [missingMediaProbe, setMissingMediaProbe] = useState<{
		mediaId: string;
		missing: boolean;
	} | null>(null);
	/** Reverse Video feedback. Progress is the generator's own frame count, so
	 *  the label reports real work rather than an indeterminate spinner. */
	const [reverseBusy, setReverseBusy] = useState(false);
	const [reverseError, setReverseError] = useState<string | null>(null);
	const [reverseProgress, setReverseProgress] = useState<number | null>(null);
	/** Eyedropper arming for the chroma panel. Declared with the other state —
	 *  ABOVE the `if (!ready)` early return below, because a hook after that
	 *  return would only run on the post-bootstrap render and React would throw
	 *  "rendered more hooks than during the previous render" (error #310) the
	 *  moment the editor finishes loading. */
	const [chromaPickArmed, setChromaPickArmed] = useState(false);
	/** Multi-select mode (Phase C: batch delete/duplicate). While armed, a
	 *  timeline tap ADDS/REMOVES the clip instead of replacing the selection;
	 *  the batch bar takes over the contextual row. */
	const [multiSelectMode, setMultiSelectMode] = useState(false);

	const runCutDeadSpace = ({ ref }: { ref: ElementRef }) => {
		if (deadSpaceProgress) return; // one analysis at a time
		setChromeError(null);
		setChromeNotice(null);
		setDeadSpaceProgress({ percent: 0 });
		cutDeadSpace({
			editor,
			ref,
			onProgress: ({ fraction }) =>
				setDeadSpaceProgress({
					percent: fraction === null ? 0 : Math.round(fraction * 100),
				}),
		})
			.then((outcome) => setChromeNotice(describeDeadSpaceCut({ outcome })))
			.catch(reportChromeError)
			.finally(() => setDeadSpaceProgress(null));
	};

	/** Freeze Frame: capture the SOURCE frame under the playhead, persist it as
	 *  a real still, and insert the hold interval (see actions.ts). The whole
	 *  operation is awaited — a success notice only appears once the asset and
	 *  the timeline edit were actually written. */
	const runFreezeFrame = ({ ref }: { ref: ElementRef }) => {
		if (freezeBusy) return;
		setFreezeError(null);
		setChromeError(null);
		setChromeNotice("Capturing the frame under the playhead…");
		setFreezeBusy(true);
		freezeFrameAtPlayhead({ editor, ref })
			.then((outcome) => {
				if (outcome.status === "refused") {
					setChromeNotice(null);
					setFreezeError(outcome.message);
					return;
				}
				setChromeNotice(
					`Frozen at ${(outcome.sourceTimestampMicros / 1_000_000).toFixed(2)}s — ${outcome.holdSeconds.toFixed(1)}s silent hold. The video before and after keeps its audio.`,
				);
			})
			.catch(reportChromeError)
			.finally(() => setFreezeBusy(false));
	};

	/** Reverse Video: generate the reversed file natively, then retarget the
	 *  clip in one undoable command (see actions.ts). A success notice appears
	 *  only after the asset and the timeline edit were written. */
	const runReverseClip = ({ ref }: { ref: ElementRef }) => {
		if (reverseBusy) return;
		setReverseError(null);
		setChromeError(null);
		setChromeNotice("Generating reversed frames…");
		setReverseProgress(null);
		setReverseBusy(true);
		reverseClip({
			editor,
			ref,
			onProgress: ({ progress }) => setReverseProgress(progress),
		})
			.then((outcome) => {
				if (outcome.status === "refused") {
					setChromeNotice(null);
					setReverseError(outcome.message);
					return;
				}
				setChromeNotice(
					`Reversed ${outcome.frameCount} frames (${(outcome.durationMs / 1000).toFixed(2)}s). Reversed clips are silent; the original media was kept.`,
				);
			})
			.catch(reportChromeError)
			.finally(() => {
				setReverseBusy(false);
				setReverseProgress(null);
			});
	};

	/** Replace Clip (#74): pick a local file, import it WITHOUT registering it,
	 *  then either apply it (one undo step) or ask before shortening the clip.
	 *  A cancelled picker, a refused file or a dismissed prompt all leave the
	 *  timeline untouched. */
	const runReplaceClip = ({ ref }: { ref: ElementRef }) => {
		if (importProgress) return; // one import at a time
		setChromeError(null);
		setChromeNotice(null);
		setReplacePrompt(null);
		setImportProgress({ percent: 0, label: "Choosing a replacement…" });
		pickReplacementMedia({
			editor,
			ref,
			onProgress: (p) => {
				const overall =
					((p.index + Math.min(1, Math.max(0, p.fraction))) /
						Math.max(1, p.total)) *
					100;
				setImportProgress({
					percent: Math.round(overall),
					label:
						p.stage === "picking"
							? "Preparing the replacement…"
							: `Importing ${p.fileName}…`,
				});
			},
		})
			.then((outcome) => {
				if (outcome.status === "cancelled") return;
				if (outcome.status === "error") {
					setChromeError(outcome.message);
					return;
				}
				if (outcome.status === "refused") {
					const clamp = outcome.clamp;
					if (outcome.reason === "source-too-short" && clamp && clamp.durationTicks > 0 && outcome.asset) {
						const seconds = mediaTimeToSeconds({ time: clamp.durationTicks }).toFixed(1);
						setReplacePrompt({
							ref,
							asset: outcome.asset,
							message: `The new file is shorter than this clip's edited range. Shorten the clip to ${seconds}s and keep your other edits?`,
						});
						return;
					}
					setChromeError(outcome.message);
					return;
				}

				const applied = applyClipReplacement({ editor, ref, asset: outcome.asset });
				if (applied.status === "replaced") {
					const clamped = applied.clamped;
					const provisional = clamped
						? "Clip media replaced (shortened to fit the new file). Saving media…"
						: "Clip media replaced — saving media…";
					setChromeNotice(provisional);
					const projectId = editor.project.getActive().metadata.id;
					const assetId = outcome.asset.id;
					void (async () => {
						try {
							await ReplaceClipMediaCommand.waitForPendingMediaTransactions({
								projectId,
							});
							const failures =
								ReplaceClipMediaCommand.getFailedMediaTransactions({
									projectId,
								});
							if (failures.some((failure) => failure.assetId === assetId)) {
								setChromeNotice(
									"Couldn't save the replacement — the clip was left unchanged",
								);
								return;
							}
							setChromeNotice(
								clamped
									? "Clip media replaced, shortened, and saved."
									: "Clip media replaced and saved.",
							);
						} catch {
							setChromeNotice("Couldn't verify replacement save");
						}
					})();
					return;
				}
				if (applied.status === "refused") setChromeError(applied.message);
			})
			.catch(reportChromeError)
			.finally(() => setImportProgress(null));
	};

	/** Shared picker→custody→proxy import flow with the ProgressOverlay —
	 *  the "+" button (main track) and the Overlay panel (PiP tracks) run
	 *  the EXACT same mechanism, differing only in where clips land. */
	const runMediaImport = (
		importer: (args: {
			editor: EditorCore;
			onProgress: (p: NativeImportProgress) => void;
		}) => Promise<number>,
	) => {
		if (importProgress) return; // one import at a time
		setChromeError(null);
		// Indeterminate 0% while the OS picker is up; the picker sheet
		// covers it, and a cancelled pick clears it in `finally`.
		setImportProgress({ percent: 0, label: "Choosing media…" });
		importer({
			editor,
			onProgress: (p) => {
				const overall =
					((p.index + Math.min(1, Math.max(0, p.fraction))) /
						Math.max(1, p.total)) *
					100;
				// "picking" = post-pick load/copy, which for iCloud-stored
				// originals is a real download — name it, or minutes of it
				// read as a hang.
				const label =
					p.stage === "picking"
						? `Preparing media ${p.index + 1} of ${p.total}…`
						: p.total > 1
							? `Importing ${p.index + 1} of ${p.total}…`
							: `Importing ${p.fileName}…`;
				setImportProgress({ percent: Math.round(overall), label });
			},
		})
			.catch(reportChromeError)
			.finally(() => setImportProgress(null));
	};

	useEffect(() => {
		(bootstrap ?? bootstrapDemoProject)().then(() => setReady(true));
		// eslint-disable-next-line react-hooks/exhaustive-deps -- `bootstrap`/`bootstrapDemoProject` are meant to run exactly once per mount (the demo bootstrap is itself idempotent via its own module-level cache — see demo-project.ts — and re-running a real caller's bootstrap on every render would be wrong, not just wasteful); depending on `bootstrap` would re-run this whenever a caller passes a fresh closure identity, which apps/mobile's own memoized `NOOP_BOOTSTRAP` avoids but nothing enforces.
	}, []);

	const [selectedRef, selectedElement] = useSelectedElement();
	/** Every selected clip, in authored order — what the batch bar acts on. */
	const selectedRefs = useSelectedElementRefs();
	/** The selected clip's freeze hold, when it IS a frozen still. */
	const selectedFreeze = selectedRef
		? freezeFrameStateFor({ editor, ref: selectedRef })
		: null;
	const selectedMediaId =
		selectedElement && "mediaId" in selectedElement
			? selectedElement.mediaId
			: null;
	useEffect(() => {
		let cancelled = false;
		if (!selectedMediaId) return;
		const asset = editor.media
			.getAssets()
			.find((candidate) => candidate.id === selectedMediaId);
		// A missing asset ROW is already reported by isClipMediaMissing.
		if (!asset) return;
		void probeMissingMediaFiles({ assets: [asset] })
			.then((missing) => {
				if (!cancelled) {
					setMissingMediaProbe({
						mediaId: selectedMediaId,
						missing: missing.includes(selectedMediaId),
					});
				}
			})
			.catch(() => {
				if (!cancelled) {
					setMissingMediaProbe({ mediaId: selectedMediaId, missing: false });
				}
			});
		return () => {
			cancelled = true;
		};
	}, [editor, selectedMediaId]);
	const selectedMediaFileMissing =
		selectedMediaId !== null &&
		missingMediaProbe?.mediaId === selectedMediaId &&
		missingMediaProbe.missing;
	const currentTimeSeconds = useCurrentTimeSeconds();
	const durationSeconds = useProjectDurationSeconds();
	const isPlaying = useIsPlaying();

	if (!ready) {
		return (
			<div className={cn("cc-editor-shell", className)} data-cutlyra-theme="cutlyra-dark">
				<p className="cc-panel-note">Loading demo project…</p>
			</div>
		);
	}

	const project = editor.project.getActive();
	const background = project.settings.background;
	const backgroundColor = background.type === "color" ? background.color : "#000000";
	const visualElement: VisualElement | null =
		selectedElement && isVisualElement(selectedElement) ? selectedElement : null;

	// Round 47: keyframe chrome reads the live playhead — the shell already
	// re-renders per playback tick/seek via useCurrentTimeSeconds above.
	const keyframeState =
		selectedRef && visualElement
			? readClipKeyframeState({ editor, ref: selectedRef, element: visualElement })
			: null;
	const keyframeSegmentEasing =
		visualElement && keyframeState && keyframeState.segmentTime !== null
			? getClipKeyframeEasing({ animations: visualElement.animations, time: keyframeState.segmentTime })
			: null;
	const keyframeSegmentLabel = (() => {
		if (!keyframeState || keyframeState.segmentTime === null) return null;
		const index = keyframeState.times.indexOf(keyframeState.segmentTime);
		const next = keyframeState.times[index + 1];
		if (next === undefined) return null;
		return `${formatKeyframeTime(keyframeState.segmentTime)} → ${formatKeyframeTime(next)}`;
	})();

	const closeSheet = () => {
		setChromaPickArmed(false);
		setActiveSheet(null);
	};

	/** Eyedropper result: write the sampled colour onto the selected clip's
	 *  chroma key and bring its panel back. The colour came from the
	 *  compositor's own presented frame, so it is exactly what the user saw. */
	const handleKeyColorSampled = (color: string) => {
		setChromaPickArmed(false);
		if (!selectedRef || !visualElement) return;
		const effectId = ensureSingleEffect({
			editor,
			ref: selectedRef,
			effectType: CHROMA_KEY_EFFECT_TYPE,
		});
		if (!effectId) return;
		updateEffectParam({
			editor,
			ref: selectedRef,
			effectId,
			key: "keyColor",
			value: color,
		});
		setActiveSheet("chroma");
	};

	/** The clamp decision only belongs to the clip that raised it: switching
	 *  selection hides the prompt instead of applying it to another clip. */
	const replacePromptForPanel =
		replacePrompt && replacePrompt.ref.elementId === selectedRef?.elementId
			? { message: replacePrompt.message, confirmLabel: "Shorten clip" }
			: null;

	return (
		<div
			className={cn(
				"cc-editor-shell",
				isPreviewFullscreen && "cc-editor-shell--preview-fullscreen",
				className,
			)}
			data-cutlyra-theme="cutlyra-dark"
		>
			<TopBar
				onClose={onBack}
				resolutionLabel={resolutionLabelFor(project.settings.canvasSize)}
				onOpenExportSettings={() => setActiveSheet("export")}
				onExport={() => setActiveSheet("export")}
			/>
			{/* NO tap-to-play on the stage (founder, 2026-08-22): the tap fired
			    on the pointer-up that ENDED a preview gesture too — releasing
			    a caption resize/text edit started playback. Play/pause lives
			    on the PlaybackBar button ONLY (supersedes the 2026-08-20
			    tap-to-toggle round). */}
			<PreviewStage
				canvasWidth={project.settings.canvasSize.width}
				canvasHeight={project.settings.canvasSize.height}
				backgroundColor={backgroundColor}
			>
				{/* Real frame rendering (CanvasRenderer -> wgpu compositor) —
				    replaces the chrome-only text-span placeholder; the renderer
				    draws text/sticker/overlay/video elements with their actual
				    params (opacity/blendMode included), so the span's partial
				    re-implementation of that is gone with it. */}
				<PreviewRenderer
					onSampleColor={chromaPickArmed ? handleKeyColorSampled : undefined}
				/>
			</PreviewStage>
			<PlaybackBar
				isPlaying={isPlaying}
				onPlayPause={() => togglePlayback({ editor })}
				onStepBackward={() => stepFrameBackward({ editor })}
				onStepForward={() => stepFrameForward({ editor })}
				onUndo={() => editor.command.undo()}
				onRedo={() => editor.command.redo()}
				canUndo={editor.command.canUndo()}
				canRedo={editor.command.canRedo()}
				isPreviewFullscreen={isPreviewFullscreen}
				onToggleFullscreen={() => setIsPreviewFullscreen((on) => !on)}
			/>

			{timelineProject && (
				<div className="cc-editor-shell__timeline">
					<TimelineView
						project={timelineProject}
						onTimeChange={({ timeSec }) => seekToSeconds({ editor, seconds: timeSec })}
						onSelectClip={({ clipId, trackId }) => {
							const ref = { trackId, elementId: clipId };
							if (multiSelectMode) {
								toggleElementSelection({ editor, ref });
								return;
							}
							selectElement({ editor, ref });
						}}
						selectedClipId={multiSelectMode ? null : (selectedRef?.elementId ?? null)}
						selectedClipIds={
							multiSelectMode ? selectedRefs.map((ref) => ref.elementId) : undefined
						}
						onClearSelection={() => {
							setMultiSelectMode(false);
							selectElement({ editor, ref: null });
						}}
						onTrimClip={({ clipId, trackId, edge, boundarySec }) =>
							commitElementTrim({ editor, trackId, elementId: clipId, edge, boundarySec })
						}
						onTrimScrub={({ clipId, trackId, edge, boundarySec }) =>
							scrubElementTrim({ editor, trackId, elementId: clipId, edge, boundarySec })
						}
						onMoveClip={({ clipId, trackId, startSec }) =>
							commitElementMove({ editor, trackId, elementId: clipId, startSec })
						}
						onReorderMainTrack={({ trackId, orderedClipIds }) =>
							commitMainTrackReorder({ editor, trackId, orderedElementIds: orderedClipIds })
						}
						onKeyframeTap={({ clipId, trackId, keyframeId }) => {
							const keyframe = timelineProject.tracks
								.find((t) => t.id === trackId)
								?.clips.find((c) => c.id === clipId)
								?.keyframes?.find((k) => k.id === keyframeId);
							const ref = { trackId, elementId: clipId };
							selectElement({ editor, ref });
							if (keyframe?.timeTicks !== undefined) {
								seekToClipKeyframeTime({ editor, ref, time: mediaTime({ ticks: keyframe.timeTicks }) });
							}
						}}
						keyframeControl={
							selectedRef && visualElement && keyframeState ? (
								<KeyframeControl
									isOnKeyframe={keyframeState.onKeyframeTime !== null}
									canPrevious={keyframeState.previousTime !== null}
									canNext={keyframeState.nextTime !== null}
									onToggle={() => toggleClipKeyframeAtPlayhead({ editor, ref: selectedRef })}
									onPrevious={() => seekToClipKeyframe({ editor, ref: selectedRef, direction: "previous" })}
									onNext={() => seekToClipKeyframe({ editor, ref: selectedRef, direction: "next" })}
								/>
							) : null
						}
						transitions={transitionsVM}
						onTransitionCommit={({ afterClipId, kind, direction, durationSec, applyToAll }) =>
							setMainTrackTransition({
								editor,
								afterElementId: afterClipId,
								kind,
								direction,
								durationSec,
								applyToAll,
							})
						}
						currentTimeLabel={`${formatTimecode(currentTimeSeconds)} / ${formatTimecode(durationSeconds)}`}
						playbackTimeSec={currentTimeSeconds}
						isPlaying={isPlaying}
						onAddClip={() => runMediaImport(importAndPlaceMedia)}
						showAddAudio={!timelineProject.tracks.some((t) => t.kind === "audio")}
						onAddAudio={() => setActiveSheet("audio")}
						onQuickAddAudio={() => setActiveSheet("audio")}
						onQuickAddText={() => setActiveSheet("text")}

					/>
				</div>
			)}

			{chromeError && (
				<button type="button" className="cc-chrome-error" onClick={() => setChromeError(null)}>
					{chromeError}
				</button>
			)}

			{chromeNotice && (
				<button
					type="button"
					className="cc-chrome-error cc-chrome-error--notice"
					onClick={() => setChromeNotice(null)}
				>
					{chromeNotice}
				</button>
			)}

			{importProgress && (
				<ProgressOverlay percent={importProgress.percent} label={importProgress.label} />
			)}

			{deadSpaceProgress && (
				<ProgressOverlay percent={deadSpaceProgress.percent} label="Listening for dead space…" />
			)}

			{multiSelectMode ? (
				<SubToolbar
					items={buildBatchItems({ count: selectedRefs.length })}
					activeId={null}
					onSelect={(id) => {
						if (id === "duplicate") {
							duplicateSelected({ editor, refs: selectedRefs });
							return;
						}
						if (id === "delete") {
							deleteSelected({ editor, refs: selectedRefs });
							setMultiSelectMode(false);
							return;
						}
						setMultiSelectMode(false);
					}}
				/>
			) : (
				selectedRef &&
				selectedElement && (
				<SubToolbar
					items={buildContextualItems({
						element: selectedElement,
						hasKeyframes: (keyframeState?.times.length ?? 0) > 0,
					})}
					activeId={activeSheet}
					onSelect={(id) => {
						if (id === "multi-select") {
							setActiveSheet(null);
							setMultiSelectMode(true);
							return;
						}
						if (id === "edit-text") {
							setActiveSheet(selectedElement.type === "caption" ? "captions" : "text");
							return;
						}
						if (id === "graph") {
							setActiveSheet("graph");
							return;
						}
						// Direct verbs act immediately; only "edit" opens a sheet.
						if (id === "split") {
							splitAtPlayhead({ editor, ref: selectedRef });
							return;
						}
						if (id === "delete") {
							deleteSelected({ editor, refs: [selectedRef] });
							return;
						}
						if (id === "duplicate") {
							duplicateSelected({ editor, refs: [selectedRef] });
							return;
						}
						if (id === "cut-gaps") {
							runCutDeadSpace({ ref: selectedRef });
							return;
						}
													setActiveSheet(id as SheetId);
						}}
					/>
				)
			)}

			<BottomToolbar
				items={PRIMARY_TOOLBAR_ITEMS}
				activeId={activeSheet}
				onSelect={(id) => {
					setChromaPickArmed(false);
					// Leaving multi-select makes the clip a sheet acts on explicit:
					// the strip falls back to the primary clip's lone highlight.
					setMultiSelectMode(false);
					setActiveSheet(id as SheetId);
				}}
			/>

			{activeSheet === "edit" && selectedRef && selectedElement && (
				<EditPanel
					editor={editor}
					elementRef={selectedRef}
					element={selectedElement}
					onClose={closeSheet}
					onSplit={() => splitAtPlayhead({ editor, ref: selectedRef })}
					onDelete={() => {
						deleteSelected({ editor, refs: [selectedRef] });
						closeSheet();
					}}
					onDuplicate={() => duplicateSelected({ editor, refs: [selectedRef] })}
					onFreeze={
						selectedElement.type === "video"
							? () => runFreezeFrame({ ref: selectedRef })
							: undefined
					}
					onReverse={
						selectedElement.type === "video"
							? () => runReverseClip({ ref: selectedRef })
							: undefined
					}
					reverseBusy={reverseBusy}
					reverseIncludesAudio={readReverseAudioEnabled({ editor })}
					onSetReverseIncludesAudio={(enabled) =>
						setReverseAudioEnabled({ editor, enabled })
					}
					reverseProgress={reverseProgress}
					reverseError={reverseError}
					onCancelReverse={() => {
						setChromeNotice("Cancelling the reverse…");
						void cancelReverseClip();
					}}
					freezeBusy={freezeBusy}
					freezeError={freezeError}
					freezeHoldSeconds={selectedFreeze?.holdSeconds}
					onSetFreezeHold={
						selectedFreeze
							? (seconds) =>
									setFreezeFrameHold({ editor, ref: selectedRef, seconds })
							: undefined
					}
					onRemoveFreeze={
						selectedFreeze
							? () => {
									removeFreezeFrame({ editor, ref: selectedRef });
									setChromeNotice("Freeze removed — the clip's halves were rejoined.");
									setFreezeError(null);
									closeSheet();
								}
							: undefined
					}
					onCutDeadSpace={
						AUDIBLE_ELEMENT_TYPES.has(selectedElement.type)
							? () => {
									closeSheet();
									runCutDeadSpace({ ref: selectedRef });
								}
							: undefined
					}
					onSetSpeed={({ rate, maintainPitch }) => setRetime({ editor, ref: selectedRef, rate, maintainPitch })}
					onSetRetime={(retime) => setRetimeConfig({ editor, ref: selectedRef, retime })}
					speedCurveEnabled={SPEED_RAMP_UI_ENABLED}
					onSetVolume={(db) => setElementParam({ editor, ref: selectedRef, key: "volume", value: db })}
					audioRole={
						AUDIBLE_ELEMENT_TYPES.has(selectedElement.type)
							? readAudioRole({ element: selectedElement })
							: null
					}
					onSetAudioRole={
						AUDIBLE_ELEMENT_TYPES.has(selectedElement.type)
							? (role) => setAudioRole({ editor, ref: selectedRef, role })
							: undefined
					}
					ducking={readProjectAudioDucking({ editor })}
					onChangeDucking={(settings) =>
						setProjectAudioDucking({ editor, settings })
					}
					onOpenVolumeKeys={
						AUDIBLE_ELEMENT_TYPES.has(selectedElement.type)
							? () => setActiveSheet("volume")
							: undefined
					}
					onOpenEq={
						AUDIBLE_ELEMENT_TYPES.has(selectedElement.type)
							? () => setActiveSheet("eq")
							: undefined
					}
					onOpenNoiseReduction={
						AUDIBLE_ELEMENT_TYPES.has(selectedElement.type)
							? () => setActiveSheet("noise")
							: undefined
					}
					onSetAudioFade={({ fadeIn, fadeOut }) =>
						setAudioFades({ editor, ref: selectedRef, fadeIn, fadeOut })
					}
					onSetFraming={
						(selectedElement.type === "video" || selectedElement.type === "image") &&
						selectedRef.trackId === editor.scenes.getActiveScene()?.tracks.main.id
							? (mode) =>
									setElementParam({
										editor,
										ref: selectedRef,
										key: "framing",
										value: mode,
									})
							: undefined
					}
					onRotate={
						selectedElement.type === "video" || selectedElement.type === "image"
							? (deltaDegrees) => rotateVisualElement({ editor, ref: selectedRef, deltaDegrees })
							: undefined
					}
					onFlipHorizontal={
						selectedElement.type === "video" || selectedElement.type === "image"
							? () => flipVisualElement({ editor, ref: selectedRef, axis: "horizontal" })
							: undefined
					}
					onFlipVertical={
						selectedElement.type === "video" || selectedElement.type === "image"
							? () => flipVisualElement({ editor, ref: selectedRef, axis: "vertical" })
							: undefined
					}
					onReplace={
						selectedElement.type === "video" || selectedElement.type === "image"
							? () => runReplaceClip({ ref: selectedRef })
							: undefined
					}
					replaceLabel={
						isClipMediaMissing({ editor, ref: selectedRef }) || selectedMediaFileMissing
							? "Relink media"
							: "Replace"
					}
					replacePrompt={replacePromptForPanel}
					onConfirmReplace={() => {
						const pending = replacePrompt;
						setReplacePrompt(null);
						if (!pending) return;
						const applied = applyClipReplacement({
							editor,
							ref: pending.ref,
							asset: pending.asset,
							allowClamp: true,
						});
						if (applied.status === "replaced") {
							const provisional =
								"Clip media replaced (shortened to fit the new file). Saving media…";
							setChromeNotice(provisional);
							const projectId = editor.project.getActive().metadata.id;
							const assetId = pending.asset.id;
							void (async () => {
								try {
									await ReplaceClipMediaCommand.waitForPendingMediaTransactions(
										{ projectId },
									);
									const failures =
										ReplaceClipMediaCommand.getFailedMediaTransactions({
											projectId,
										});
									if (
										failures.some(
											(failure) => failure.assetId === assetId,
										)
									) {
										setChromeNotice(
											"Couldn't save the replacement — the clip was left unchanged",
										);
										return;
									}
									setChromeNotice(
										"Clip media replaced, shortened, and saved.",
									);
								} catch {
									setChromeNotice("Couldn't verify replacement save");
								}
							})();
							return;
						}
						if (applied.status === "refused") setChromeError(applied.message);
					}}
					onDismissReplace={() => setReplacePrompt(null)}
				/>
			)}

			{activeSheet === "audio" && (
				<AudioPanel editor={editor} onClose={closeSheet} onInserted={(ref) => selectElement({ editor, ref })} />
			)}

			{activeSheet === "text" && (
				<TextPanel
					editor={editor}
					elementRef={selectedElement?.type === "text" ? selectedRef : null}
					element={selectedElement?.type === "text" ? selectedElement : null}
					onClose={closeSheet}
					onAddText={() => {
						const ref = insertTextElement({ editor, content: "New text" });
						if (ref) selectElement({ editor, ref });
					}}
				/>
			)}

			{activeSheet === "stickers" && (
				<StickersPanel editor={editor} onClose={closeSheet} onInserted={(ref) => selectElement({ editor, ref })} />
			)}

			{activeSheet === "overlay" && (
				<OverlayPanel
					editor={editor}
					elementRef={selectedRef}
					element={visualElement}
					onClose={closeSheet}
					onAddOverlay={() => {
						// Overlay = picture-in-picture MEDIA (founder, 2026-08-23:
						// "overlay doesn't mean overlay shape") — the same
						// import mechanism as the "+" button, landing on an
						// overlay track. Close the sheet so the OS picker and
						// the ProgressOverlay aren't buried under it.
						closeSheet();
						runMediaImport(importAndPlaceOverlay);
					}}
				/>
			)}


			{/* Fixer pass: the Edit sheet had no fallback when opened with
			    nothing selected — unlike VISUAL_ONLY_SHEETS above, it rendered
			    a totally empty sheet body (reproduced live: opening Edit with
			    no selection showed no content and no prompt). The bottom
			    toolbar's Edit item is reachable at any time regardless of
			    selection (it isn't gated the way the contextual SubToolbar's
			    own "Edit" chip is, which only renders when something is
			    selected), so this state IS reachable in the real UI, not just
			    hypothetically. */}
			{activeSheet === "edit" && !(selectedRef && selectedElement) && (
				<PanelSelectPrompt onClose={closeSheet} message="Select an element on the timeline first." />
			)}

			{/* GitHub #48 — Filters/Adjust are now export-safe (native export
			    applies the same grade the preview does), so they live on the
			    shipping toolbar like every other panel. They edit the SELECTED
			    clip's effects, so with nothing selected they fall back to the
			    same selection prompt Edit uses instead of an empty sheet. */}
			{activeSheet === "filters" && selectedRef && visualElement && (
				<FiltersPanel
					editor={editor}
					elementRef={selectedRef}
					element={visualElement}
					onClose={closeSheet}
				/>
			)}

			{activeSheet === "adjust" && selectedRef && visualElement && (
				<AdjustPanel
					editor={editor}
					elementRef={selectedRef}
					element={visualElement}
					onClose={closeSheet}
				/>
			)}

			{activeSheet === "chroma" && selectedRef && visualElement && (
				<ChromaKeyPanel
					editor={editor}
					elementRef={selectedRef}
					element={visualElement}
					onClose={closeSheet}
					pickArmed={chromaPickArmed}
					onPickFromPreview={() => {
						// The sheet's scrim covers the preview, so arming the eyedropper
						// closes it; the next tap on the frame samples and reopens it.
						setChromaPickArmed(true);
						setActiveSheet(null);
						setChromeNotice("Tap the preview to pick the key colour");
					}}
				/>
			)}

			{(activeSheet === "filters" || activeSheet === "adjust" || activeSheet === "chroma") &&
				!(selectedRef && visualElement) && (
					<PanelSelectPrompt onClose={closeSheet} message="Select a clip on the timeline first." />
				)}

			{activeSheet === "captions" && (
				<CaptionsPanel
					editor={editor}
					onClose={closeSheet}
					onInserted={(ref) => selectElement({ editor, ref })}
					selectedCaption={
						selectedRef && selectedElement?.type === "caption"
							? { ref: selectedRef, element: selectedElement }
							: null
					}
				/>
			)}

			{activeSheet === "ratio" && (
				<PanelSheet label="Aspect ratio" onScrimClick={closeSheet} header={<SheetHeader onClose={closeSheet} />}>
					<p className="cc-sheet-title">Aspect ratio</p>
					<p className="cc-hint" style={{ marginBottom: 10, fontSize: 12, opacity: 0.72 }}>
						Changes the canvas frame. For a selected video or image, use Edit → Framing to choose Fit
						(whole frame visible) or Fill (crops to cover).
					</p>
					<div className="cc-ratio-grid">
						{RATIO_PRESETS.map((preset) => {
							const active =
								project.settings.canvasSize.width === preset.width &&
								project.settings.canvasSize.height === preset.height;
							return (
								<button
									key={preset.label}
									type="button"
									className={cn("cc-ratio-grid__item", active && "cc-ratio-grid__item--active")}
									onClick={() => setProjectResolution({ editor, canvasSize: { width: preset.width, height: preset.height } })}
								>
									<span
										className="cc-ratio-grid__shape"
										style={{ aspectRatio: `${preset.width} / ${preset.height}` }}
									/>
									{preset.label}
								</button>
							);
						})}
					</div>
				</PanelSheet>
			)}

			{activeSheet === "background" && (
				<PanelSheet label="Background" onScrimClick={closeSheet} header={<SheetHeader onClose={closeSheet} />}>
					<p className="cc-sheet-title">Background</p>
					{/* Real blurred video behind the clip, rendered by the same engine
					    path in preview and native export. Intensity is the engine's
					    unitless 0–500, shown with its exact range. */}
					<div className="cc-background-blur">
						<ToggleRow
							label="Blur video background"
							active={background.type === "blur"}
							onToggle={() =>
								setProjectBackground({
									editor,
									background:
										background.type === "blur"
											? { type: "color", color: "#000000" }
											: { type: "blur", blurIntensity: 200 },
								})
							}
						/>
						{background.type === "blur" && (
							<ParamRow
								label="Blur intensity"
								value={background.blurIntensity}
								min={BACKGROUND_BLUR_INTENSITY_MIN}
								max={BACKGROUND_BLUR_INTENSITY_MAX}
								step={5}
								formatValue={(value) =>
									`${value} (${BACKGROUND_BLUR_INTENSITY_MIN}–${BACKGROUND_BLUR_INTENSITY_MAX})`
								}
								onChange={(value) =>
									setProjectBackground({
										editor,
										background: { type: "blur", blurIntensity: value },
									})
								}
							/>
						)}
					</div>
					<div className="cc-ratio-grid">
						{BACKGROUND_PRESETS.map((color) => (
							<button
								key={color}
								type="button"
								className={cn(
									"cc-swatch",
									background.type === "color" &&
										background.color.toLowerCase() === color.toLowerCase() &&
										"cc-swatch--active",
								)}
								style={{ background: color }}
								onClick={() =>
									setProjectBackground({ editor, background: { type: "color", color } })
								}
								aria-label={`Background ${color}`}
							/>
						))}
					</div>
				</PanelSheet>
			)}

			{activeSheet === "transcript" && (
				<PanelSheet label="Transcript" onScrimClick={closeSheet} header={<SheetHeader onClose={closeSheet} />}>
					<p className="cc-sheet-title">Transcript</p>
					<p className="cc-panel-note">
						Transcript editing is not in Cutlyra yet — use Captions for on-device
						auto-captions.
					</p>
				</PanelSheet>
			)}

			{activeSheet === "template" && (
				<TemplatesPanel
					onClose={closeSheet}
					onApply={async ({ template, text }) => {
						if (importProgress) return; // one import at a time
						setChromeError(null);
						setChromeNotice(null);
						setImportProgress({ percent: 0, label: "Choosing media…" });
						try {
							const summary = await applyTemplateFromDevice({
								editor,
								template,
								text,
								onProgress: (p) => {
									const overall =
										((p.index + Math.min(1, Math.max(0, p.fraction))) /
											Math.max(1, p.total)) *
										100;
									setImportProgress({
										percent: Math.round(overall),
										label:
											p.stage === "picking"
												? `Preparing media ${p.index + 1} of ${p.total}…`
												: `Importing ${p.fileName}…`,
									});
								},
							});
							const empty = summary.unfilledSlots.length;
							const reasons = summary.warnings.length > 0 ? ` ${summary.warnings.join(" ")}` : "";
							setChromeNotice(
								empty === 0
									? `${template.name}: ${summary.insertedElements} clips added.${reasons}`
									: `${template.name}: ${summary.insertedElements} clips added, ${empty} media slot${empty === 1 ? "" : "s"} left empty (${summary.unfilledSlots.map((slot) => slot.label).join(", ")}).${reasons}`,
							);
							closeSheet();
							seekToStart({ editor });
						} catch (cause) {
							reportChromeError(cause);
							throw cause;
						} finally {
							setImportProgress(null);
						}
					}}
				/>
			)}

			{activeSheet === "graph" && selectedRef && visualElement && (
				<KeyframeGraphSheet
					current={keyframeSegmentEasing}
					segmentLabel={keyframeSegmentLabel}
					onSelect={(easing) => {
						if (keyframeState && keyframeState.segmentTime !== null) {
							setClipKeyframeEasing({ editor, ref: selectedRef, time: keyframeState.segmentTime, easing });
						}
					}}
					onClose={closeSheet}
				/>
			)}

			{activeSheet === "volume" && selectedRef && selectedElement && AUDIBLE_ELEMENT_TYPES.has(selectedElement.type) && (
				<VolumeKeyframeEditor
					editor={editor}
					elementRef={selectedRef}
					element={selectedElement}
					onClose={() => setActiveSheet("edit")}
				/>
			)}

			{activeSheet === "eq" && selectedRef && selectedElement && AUDIBLE_ELEMENT_TYPES.has(selectedElement.type) && (
				<EqPanel
					editor={editor}
					elementRef={selectedRef}
					element={selectedElement}
					onClose={() => setActiveSheet("edit")}
				/>
			)}

			{activeSheet === "noise" && selectedRef && selectedElement && AUDIBLE_ELEMENT_TYPES.has(selectedElement.type) && (
				<NoiseReductionPanel
					editor={editor}
					elementRef={selectedRef}
					element={selectedElement}
					onClose={() => setActiveSheet("edit")}
				/>
			)}

			{activeSheet === "export" && <ExportSheet editor={editor} onClose={closeSheet} />}
		</div>
	);
}

function PanelSelectPrompt({ onClose, message }: { onClose: () => void; message?: string }) {
	return (
		<PanelSheet label="Selection required" onScrimClick={onClose}>
			<p className="cc-panel-note">{message ?? "Select a text, sticker, or overlay element first."}</p>
		</PanelSheet>
	);
}
