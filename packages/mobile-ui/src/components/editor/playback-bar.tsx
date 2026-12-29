import { Copy, Maximize2, Minimize2, Pause, Play, Redo2, StepBack, StepForward, Undo2 } from "lucide-react";
import { CC_ICON_STROKE } from "../../tokens";
import { cn } from "../../lib/cn";

/** Label for the fullscreen toggle. D-033: it is rendered as a real
 *  screen-reader-only text node and the button deliberately carries NO
 *  aria-label, because Chromium maps an attribute-derived name of an
 *  aria-pressed toggle (AccessibilityNodeInfo role ToggleButton) to the
 *  supplemental description instead of the node name. */
const FULLSCREEN_LABEL = (isFullscreen: boolean) =>
	isFullscreen ? "Exit fullscreen preview" : "Fullscreen preview";

interface PlaybackBarProps {
	isPlaying: boolean;
	onPlayPause: () => void;
	/** Step the playhead one project frame in either direction. Optional so
	 *  neutral gallery/dev usages can omit it. */
	onStepBackward?: () => void;
	onStepForward?: () => void;
	onUndo?: () => void;
	onRedo?: () => void;
	canUndo?: boolean;
	canRedo?: boolean;
	/** True while the preview is expanded to fill the editor. */
	isPreviewFullscreen?: boolean;
	onToggleFullscreen?: () => void;
	className?: string;
}

/**
 * CapCut-parity playback row, MEASURED from the founder capture
 * (docs/capcut-reference/capture-editor-toolbar-start.png): fullscreen
 * expand on the left, the play/pause triangle centered, and on the right
 * the compare-with-original toggle (icon + tiny "OFF" tag) then undo/redo.
 * The timecode readout ("00:00 / 00:34") is NOT here — CapCut renders it
 * pinned top-left of the timeline area (see TimelineView's timecode
 * overlay), which is where this kit moved it in the same pass.
 *
 * Fullscreen is REAL as of 2026-08-27 (founder: "fullscreen button doesnt
 * actually fullscreen the preview lol"). It was `<span aria-hidden>` parity
 * chrome — deliberately inert rather than fake-wired, which is the right
 * call for an unimplemented control but reads as a broken button once
 * someone taps it.
 *
 * Compare/view-original is still inert chrome, and still a span rather than
 * a dead button for that reason.
 */
export function PlaybackBar({
	isPlaying,
	onPlayPause,
	onStepBackward,
	onStepForward,
	onUndo,
	onRedo,
	canUndo,
	canRedo,
	isPreviewFullscreen = false,
	onToggleFullscreen,
	className,
}: PlaybackBarProps) {
	return (
		<div className={cn("cc-playbackbar", className)}>
			<button
				type="button"
				className="cc-topbar__icon-btn"
				onClick={onToggleFullscreen}
				aria-pressed={isPreviewFullscreen}
			>
				{isPreviewFullscreen ? (
					<Minimize2 size={19} strokeWidth={CC_ICON_STROKE} aria-hidden="true" />
				) : (
					<Maximize2 size={19} strokeWidth={CC_ICON_STROKE} aria-hidden="true" />
				)}
				{/* D-033: the text node is the only source of this toggle's
				    accessible name — do not add aria-label back (it would win the
				    name computation and be pushed out of the node name). */}
				<span className="cc-sr-only">{FULLSCREEN_LABEL(isPreviewFullscreen)}</span>
			</button>
			<button
				type="button"
				className="cc-topbar__icon-btn"
				onClick={onStepBackward}
				disabled={!onStepBackward}
				aria-label="Previous frame"
			>
				<StepBack size={19} strokeWidth={CC_ICON_STROKE} />
			</button>
			<button
				type="button"
				className="cc-playbackbar__play"
				onClick={onPlayPause}
				aria-label={isPlaying ? "Pause" : "Play"}
			>
				{isPlaying ? (
					<Pause size={26} strokeWidth={CC_ICON_STROKE} />
				) : (
					<Play size={26} strokeWidth={CC_ICON_STROKE} />
				)}
			</button>
			<button
				type="button"
				className="cc-topbar__icon-btn"
				onClick={onStepForward}
				disabled={!onStepForward}
				aria-label="Next frame"
			>
				<StepForward size={19} strokeWidth={CC_ICON_STROKE} />
			</button>
			<div className="cc-playbackbar__right">
				<span className="cc-topbar__icon-btn cc-topbar__icon-btn--chrome cc-playbackbar__compare" aria-hidden="true">
					<Copy size={18} strokeWidth={CC_ICON_STROKE} />
					<span className="cc-playbackbar__compare-tag">OFF</span>
				</span>
				<button
					type="button"
					className="cc-topbar__icon-btn"
					onClick={onUndo}
					disabled={!canUndo}
					aria-label="Undo"
				>
					<Undo2 size={20} strokeWidth={CC_ICON_STROKE} />
				</button>
				<button
					type="button"
					className="cc-topbar__icon-btn"
					onClick={onRedo}
					disabled={!canRedo}
					aria-label="Redo"
				>
					<Redo2 size={20} strokeWidth={CC_ICON_STROKE} />
				</button>
			</div>
		</div>
	);
}
