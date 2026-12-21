import { AudioWaveform, Copy, FlipHorizontal2, FlipVertical2, RefreshCw, RotateCcw, RotateCw, Scissors, ScissorsLineDashed, SlidersHorizontal, Spline, Trash2 } from "lucide-react";
import { setElementParam } from "../../editor/actions";
import { CC_ICON_STROKE } from "../../tokens";
import { FreezeFrameIcon } from "../../icons";
import { FREEZE_HOLD_LIMITS } from "../../editor/actions";
import { PanelSheet } from "../panel-sheet";
import { ToggleRow } from "../editor/param-row";
import { SheetHeader } from "../sheet-header";
import { SegmentedControl } from "../segmented-control";
import { ParamRow } from "../editor/param-row";
import { SpeedCurveEditor } from "./speed-curve-editor";
import type { ElementRef, TimelineElement } from "@cutlyra/editor-core/timeline";
import { VOLUME_DB_MAX, VOLUME_DB_MIN } from "@cutlyra/editor-core/timeline/audio-constants";
import { mediaTimeToSeconds } from "@cutlyra/editor-core/wasm";

const RETIMABLE_TYPES = new Set(["video", "audio"]);
const FRAMING_TYPES = new Set(["video", "image"]);
const FRAMING_SEGMENTS = [
	{ id: "fit", label: "Fit" },
	{ id: "fill", label: "Fill" },
] as const;

const AUDIO_ROLE_SEGMENTS = [
	{ id: "none", label: "None" },
	{ id: "dialogue", label: "Dialogue" },
	{ id: "music", label: "Music bed" },
] as const;

interface EditPanelProps {
	editor: import("@cutlyra/editor-core").EditorCore;
	elementRef: ElementRef;
	element: TimelineElement;
	onClose: () => void;
	onSplit: () => void;
	onDelete: () => void;
	onDuplicate: () => void;
	/** Absent for element types that can't carry audio — the row is then
	 *  hidden rather than shown-and-disabled, matching how this panel already
	 *  treats speed/volume/reverse on a text or sticker selection. */
	onCutDeadSpace?: () => void;
	onSetSpeed: (args: { rate: number; maintainPitch: boolean }) => void;
	/** Whole RetimeConfig (flat or ramped) from the speed editor. */
	onSetRetime?: (retime: import("@cutlyra/editor-core/timeline").RetimeConfig) => void;
	/** Native ramp export verified? Gates the Curve mode. */
	speedCurveEnabled?: boolean;
	onSetVolume: (db: number) => void;
	/** Explicit audio role: `dialogue` triggers ducking, `music` is ducked. */
	audioRole?: import("@cutlyra/editor-core/timeline").AudioRole | null;
	onSetAudioRole?: (role: import("@cutlyra/editor-core/timeline").AudioRole | null) => void;
	/** Project-wide ducking settings, shared by preview and both exporters. */
	ducking?: import("@cutlyra/editor-core/timeline").AudioDuckingSettings;
	onChangeDucking?: (
		settings: Partial<import("@cutlyra/editor-core/timeline").AudioDuckingSettings>,
	) => void;

	/** Opens the volume-envelope editor. Present only for audio-capable clips —
	 *  the row is hidden rather than shown-and-disabled otherwise. */
	onOpenVolumeKeys?: () => void;
	/** Opens the EQ panel. Present only for audio-capable clips. */
	onOpenEq?: () => void;
	/** Opens the noise-reduction panel. Present only for audio-capable clips. */
	onOpenNoiseReduction?: () => void;
	/** Fade lengths in SECONDS; the engine clamps in + out to the clip. */
	onSetAudioFade?: (args: { fadeIn: number; fadeOut: number }) => void;
	onSetFraming?: (mode: "fit" | "fill") => void;
	/** Video/image transform edits. Preview and native export must honor these
	 *  operations before exposing them in release UI. */
	onRotate?: (deltaDegrees: number) => void;
	onFlipHorizontal?: () => void;
	onFlipVertical?: () => void;
	/** Nondestructive Replace Clip (#74). Absent for element types whose media
	 *  cannot be swapped (text, captions, graphics, library audio). */
	onReplace?: () => void;
	/** Reverse the whole clip into real reversed media (video clips only). */
	onReverse?: () => void;
	/** True while the native generator is encoding reversed frames. */
	reverseBusy?: boolean;
	/** 0..1 progress of the current reverse run, or null before the first frame. */
	reverseProgress?: number | null;
	/** Reverse failure, shown verbatim. */
	reverseError?: string | null;
	onCancelReverse?: () => void;
	/** Reverse audio policy: true reverses the source audio too. */
	reverseIncludesAudio?: boolean;
	onSetReverseIncludesAudio?: (enabled: boolean) => void;
	/** Freeze Frame at the playhead (video clips only). */
	onFreeze?: () => void;
	/** Non-null while a frame is being captured and the edit is committed. */
	freezeBusy?: boolean;
	/** Capture/edit failure, shown verbatim. */
	freezeError?: string | null;
	/** Non-null when the selected element IS a frozen still: its hold length. */
	freezeHoldSeconds?: number;
	onSetFreezeHold?: (seconds: number) => void;
	onRemoveFreeze?: () => void;
	/** "Relink media" when the clip's media reference is already missing. */
	replaceLabel?: string;
	/** Non-null when the picked replacement is shorter than the clip's edited
	 *  range: the user must choose to shorten the clip or keep it unchanged. */
	replacePrompt?: { message: string; confirmLabel: string } | null;
	onConfirmReplace?: () => void;
	onDismissReplace?: () => void;
}

/**
 * Release edit panel: split/speed/volume/delete/duplicate, Freeze Frame and
 * Reverse. Reverse generates real reversed media natively and retargets the
 * clip at it, so the control is shown only where that bridge exists. Speed/volume
 * only apply to retimable
 * elements (video/audio, per `RETIMABLE_ELEMENT_TYPES` in the engine) —
 * for a text/sticker/graphic selection those controls are hidden
 * rather than shown-and-disabled, since there is no engine-side field for
 * them to write to on those types.
 */
export function EditPanel({
	editor,
	elementRef,
	element,
	onClose,
	onSplit,
	onDelete,
	onDuplicate,
	onCutDeadSpace,
	onSetSpeed,
	onSetRetime,
	speedCurveEnabled = false,
	onSetVolume,
	onOpenVolumeKeys,
	onOpenEq,
	onOpenNoiseReduction,
	audioRole = null,
	onSetAudioRole,
	ducking,
	onChangeDucking,
	onSetAudioFade,
	onSetFraming,
	onRotate,
	onFlipHorizontal,
	onFlipVertical,
	onReplace,
	onReverse,
	reverseBusy = false,
	reverseProgress = null,
	reverseError = null,
	onCancelReverse,
	reverseIncludesAudio = true,
	onSetReverseIncludesAudio,
	onFreeze,
	freezeBusy = false,
	freezeError = null,
	freezeHoldSeconds,
	onSetFreezeHold,
	onRemoveFreeze,
	replaceLabel = "Replace",
	replacePrompt,
	onConfirmReplace,
	onDismissReplace,
}: EditPanelProps) {
	const isRetimable = RETIMABLE_TYPES.has(element.type);
	const isFramable = FRAMING_TYPES.has(element.type);
	const canTransform = isFramable && !!(onRotate && onFlipHorizontal && onFlipVertical);
	const retime = "retime" in element ? element.retime : undefined;
	const volumeDb = typeof element.params.volume === "number" ? element.params.volume : 0;
	const fadeIn = typeof element.params.fadeIn === "number" ? element.params.fadeIn : 0;
	const fadeOut = typeof element.params.fadeOut === "number" ? element.params.fadeOut : 0;
	// Slider ceilings leave room for the other side; the engine clamps again
	// (and proportionally scales) when the two are edited past the clip.
	const clipSeconds = mediaTimeToSeconds({ time: element.duration });
	const framing = element.params.framing === "fill" ? "fill" : "fit";
	const rotateDeg = typeof element.params["transform.rotate"] === "number" ? element.params["transform.rotate"] : 0;
	const cropX = typeof element.params["crop.x"] === "number" ? element.params["crop.x"] : 0;
	const cropY = typeof element.params["crop.y"] === "number" ? element.params["crop.y"] : 0;
	const cropW = typeof element.params["crop.width"] === "number" ? element.params["crop.width"] : 1;
	const cropH = typeof element.params["crop.height"] === "number" ? element.params["crop.height"] : 1;

	return (
		<PanelSheet label="Edit" onScrimClick={onClose} header={<SheetHeader onClose={onClose} />}>
			{replacePrompt && (
				<div className="cc-replace-prompt" role="alert">
					<p className="cc-replace-prompt__text">{replacePrompt.message}</p>
					<div className="cc-panel-actions">
						<button
							type="button"
							className="cc-panel-actions__btn"
							onClick={onConfirmReplace}
						>
							<Scissors size={20} strokeWidth={CC_ICON_STROKE} />
							<span>{replacePrompt.confirmLabel}</span>
						</button>
						<button
							type="button"
							className="cc-panel-actions__btn"
							onClick={onDismissReplace}
						>
							<span>Keep clip unchanged</span>
						</button>
					</div>
				</div>
			)}
			<div className="cc-panel-actions">
				<button type="button" className="cc-panel-actions__btn" onClick={onSplit}>
					<Scissors size={20} strokeWidth={CC_ICON_STROKE} />
					<span>Split</span>
				</button>
				<button type="button" className="cc-panel-actions__btn" onClick={onDuplicate}>
					<Copy size={20} strokeWidth={CC_ICON_STROKE} />
					<span>Duplicate</span>
				</button>
				{onFreeze && (
					<button
						type="button"
						className="cc-panel-actions__btn"
						onClick={onFreeze}
						disabled={freezeBusy}
						aria-busy={freezeBusy}
					>
						<FreezeFrameIcon size={20} strokeWidth={CC_ICON_STROKE} />
						<span>{freezeBusy ? "Freezing…" : "Freeze"}</span>
					</button>
				)}
				{onReverse && (
					<button
						type="button"
						className="cc-panel-actions__btn"
						onClick={onReverse}
						disabled={reverseBusy}
						aria-busy={reverseBusy}
					>
						<RefreshCw size={20} strokeWidth={CC_ICON_STROKE} />
						<span>
							{reverseBusy
								? `Reversing… ${Math.round((reverseProgress ?? 0) * 100)}%`
								: "Reverse"}
						</span>
					</button>
				)}
				{reverseBusy && onCancelReverse && (
					<button
						type="button"
						className="cc-panel-actions__btn"
						onClick={onCancelReverse}
					>
						<span>Cancel reverse</span>
					</button>
				)}
				<button type="button" className="cc-panel-actions__btn" onClick={onDelete}>
					<Trash2 size={20} strokeWidth={CC_ICON_STROKE} />
					<span>Delete</span>
				</button>
				{onCutDeadSpace && (
					<button type="button" className="cc-panel-actions__btn" onClick={onCutDeadSpace}>
						<ScissorsLineDashed size={20} strokeWidth={CC_ICON_STROKE} />
						<span>Cut gaps</span>
					</button>
				)}
				{onReplace && (
					<button
						type="button"
						className="cc-panel-actions__btn"
						onClick={onReplace}
						aria-label={replaceLabel}
					>
						<RefreshCw size={20} strokeWidth={CC_ICON_STROKE} />
						<span>{replaceLabel}</span>
					</button>
				)}
			</div>

			{freezeError && (
				<p className="cc-replace-prompt__text" role="alert">
					{freezeError}
				</p>
			)}

			{reverseError && (
				<p className="cc-replace-prompt__text" role="alert">
					{reverseError}
				</p>
			)}

			{onReverse && (
				<>
					<p className="cc-replace-prompt__text">
						Reversing rewrites this clip's frames into a new file; the original
						stays in the project.
					</p>
					{onSetReverseIncludesAudio && (
						<ToggleRow
							label="Reverse audio too"
							active={reverseIncludesAudio}
							onToggle={() =>
								onSetReverseIncludesAudio(!reverseIncludesAudio)
							}
						/>
					)}
					<p className="cc-hint" style={{ marginTop: 6, fontSize: 12, opacity: 0.72 }}>
						{reverseIncludesAudio
							? "Audio in the reversed range is reversed sample-for-sample and muxed into the new file."
							: "Silent reverse: the new file carries video only."}
					</p>
				</>
			)}

			{freezeHoldSeconds !== undefined && (
				<>
					{/* The hold is a still image, so it is silent by construction.
					    Stated here because "why did the audio stop?" is the exact
					    question a freeze raises. */}
					<ParamRow
						label="Hold"
						value={freezeHoldSeconds}
						min={FREEZE_HOLD_LIMITS.min}
						max={FREEZE_HOLD_LIMITS.max}
						step={0.1}
						formatValue={(v) => `${v.toFixed(1)}s`}
						onChange={(seconds) => onSetFreezeHold?.(seconds)}
					/>
					<p className="cc-replace-prompt__text">
						Silent hold — the video before and after keeps its own audio.
					</p>
					{onRemoveFreeze && (
						<button
							type="button"
							className="cc-panel-actions__btn"
							onClick={onRemoveFreeze}
						>
							<Trash2 size={20} strokeWidth={CC_ICON_STROKE} />
							<span>Remove freeze</span>
						</button>
					)}
				</>
			)}

			{isRetimable && (
				<>
					<SpeedCurveEditor
						retime={retime}
						clipDurationSeconds={clipSeconds}
						allowCurve={speedCurveEnabled === true && onSetRetime !== undefined}
						onChange={(next) => {
							if (onSetRetime) onSetRetime(next);
							else onSetSpeed({ rate: next.rate, maintainPitch: next.maintainPitch ?? false });
						}}
					/>
					{/* CapCut-parity volume: a LINEAR percent slider 0–1000
					    (100 = original, 1000 = 10×) — the raw dB slider
					    crammed the whole audible boost into its top edge and
					    read as "won't go loud enough" (founder, 2026-08-22).
					    Storage stays dB engine-wide: pct↔dB converts at this
					    UI boundary only. 0% pins to VOLUME_DB_MIN (silence);
					    1000% is exactly VOLUME_DB_MAX (+20 dB = 10×). */}
					<ParamRow
						label="Volume"
						value={Math.round(10 ** (volumeDb / 20) * 100)}
						min={0}
						max={1000}
						step={1}
						formatValue={(v) => `${Math.round(v)}`}
						onChange={(pct) =>
							onSetVolume(
								pct <= 0
									? VOLUME_DB_MIN
									: Math.min(
											VOLUME_DB_MAX,
											Math.max(VOLUME_DB_MIN, 20 * Math.log10(pct / 100)),
										),
							)
						}
					/>
					{onOpenVolumeKeys && (
						<button
							type="button"
							className="cc-panel-actions__btn"
							onClick={onOpenVolumeKeys}
						>
							<Spline size={20} strokeWidth={CC_ICON_STROKE} />
							<span>Volume keys</span>
						</button>
					)}
					{onOpenEq && (
						<button
							type="button"
							className="cc-panel-actions__btn"
							onClick={onOpenEq}
						>
							<SlidersHorizontal size={20} strokeWidth={CC_ICON_STROKE} />
							<span>Equalizer</span>
						</button>
					)}
					{onOpenNoiseReduction && (
						<button
							type="button"
							className="cc-panel-actions__btn"
							onClick={onOpenNoiseReduction}
						>
							<AudioWaveform size={20} strokeWidth={CC_ICON_STROKE} />
							<span>Noise reduction</span>
						</button>
					)}
					{onSetAudioRole && (
						<div className="cc-param-row">
							<div className="cc-param-row__head">
								<span className="cc-param-row__label">Audio role</span>
								<span className="cc-param-row__value">
									{audioRole === "dialogue"
										? "Dialogue"
										: audioRole === "music"
											? "Music bed"
											: "Unassigned"}
								</span>
							</div>
							<SegmentedControl
								aria-label="Audio role"
								segments={AUDIO_ROLE_SEGMENTS}
								activeId={audioRole ?? "none"}
								onSelect={(id) =>
									onSetAudioRole(
										id === "dialogue" ? "dialogue" : id === "music" ? "music" : null,
									)
								}
							/>
							<p className="cc-hint" style={{ marginTop: 6, fontSize: 12, opacity: 0.72 }}>
								Dialogue triggers automatic ducking and keeps its own level. Music
								beds drop while dialogue plays; unassigned clips are never
								attenuated.
							</p>
							{ducking && onChangeDucking && (
								<>
									<ToggleRow
										label="Auto-duck music beds"
										active={ducking.enabled}
										onToggle={() => onChangeDucking({ enabled: !ducking.enabled })}
									/>
									<ParamRow
										label="Duck amount"
										value={ducking.reductionDb}
										min={0}
										max={40}
										step={1}
										formatValue={(v) => `-${Math.round(v)} dB`}
										onChange={(v) => onChangeDucking({ reductionDb: v })}
									/>
									<ParamRow
										label="Attack"
										value={ducking.attackMs}
										min={0}
										max={1000}
										step={10}
										formatValue={(v) => `${Math.round(v)} ms`}
										onChange={(v) => onChangeDucking({ attackMs: v })}
									/>
									<ParamRow
										label="Release"
										value={ducking.releaseMs}
										min={0}
										max={2000}
										step={10}
										formatValue={(v) => `${Math.round(v)} ms`}
										onChange={(v) => onChangeDucking({ releaseMs: v })}
									/>
									<p
										className="cc-hint"
										style={{ marginTop: 6, fontSize: 12, opacity: 0.72 }}
									>
										Applies to the whole project in preview and export. Attack
										ramps in before the first word; release starts when the
										dialogue ends.
									</p>
								</>
							)}
						</div>
					)}
					{onSetAudioFade && (
						<>
							<ParamRow
								label="Fade in"
								value={fadeIn}
								min={0}
								max={Math.max(0, clipSeconds - fadeOut)}
								step={0.05}
								formatValue={(v) => `${v.toFixed(2)}s`}
								onChange={(v) => onSetAudioFade({ fadeIn: v, fadeOut })}
							/>
							<ParamRow
								label="Fade out"
								value={fadeOut}
								min={0}
								max={Math.max(0, clipSeconds - fadeIn)}
								step={0.05}
								formatValue={(v) => `${v.toFixed(2)}s`}
								onChange={(v) => onSetAudioFade({ fadeIn, fadeOut: v })}
							/>
						</>
					)}
				</>
			)}

			{isFramable && onSetFraming && (
				<div className="cc-param-row">
					<div className="cc-param-row__head">
						<span className="cc-param-row__label">Framing</span>
						<span className="cc-param-row__value">
							{framing === "fill" ? "Crops to fill" : "Fits whole frame"}
						</span>
					</div>
					<SegmentedControl
						aria-label="Framing"
						segments={FRAMING_SEGMENTS}
						activeId={framing}
						onSelect={(id) => onSetFraming(id === "fill" ? "fill" : "fit")}
					/>
					<p className="cc-hint" style={{ marginTop: 6, fontSize: 12, opacity: 0.72 }}>
						{framing === "fill"
							? "Fill crops the media to cover the canvas. Use Transform to reposition."
							: "Fit keeps the whole frame visible; the canvas background shows around it."}
					</p>
				</div>
			)}

			{isFramable && (
				<div className="cc-param-row">
					<div className="cc-param-row__head">
						<span className="cc-param-row__label">Crop</span>
						<span className="cc-param-row__value">
							{`${Math.round(cropW * 100)}% x ${Math.round(cropH * 100)}%`}
						</span>
					</div>
					<ParamRow
						label="Crop X"
						value={cropX}
						min={0}
						max={1}
						step={0.01}
						formatValue={(v) => `${Math.round(v * 100)}%`}
						onChange={(v) => setElementParam({ editor, ref: elementRef, key: "crop.x", value: v })}
					/>
					<ParamRow
						label="Crop Y"
						value={cropY}
						min={0}
						max={1}
						step={0.01}
						formatValue={(v) => `${Math.round(v * 100)}%`}
						onChange={(v) => setElementParam({ editor, ref: elementRef, key: "crop.y", value: v })}
					/>
					<ParamRow
						label="Crop Width"
						value={cropW}
						min={0.01}
						max={1}
						step={0.01}
						formatValue={(v) => `${Math.round(v * 100)}%`}
						onChange={(v) => setElementParam({ editor, ref: elementRef, key: "crop.width", value: v })}
					/>
					<ParamRow
						label="Crop Height"
						value={cropH}
						min={0.01}
						max={1}
						step={0.01}
						formatValue={(v) => `${Math.round(v * 100)}%`}
						onChange={(v) => setElementParam({ editor, ref: elementRef, key: "crop.height", value: v })}
					/>
					<button
						type="button"
						className="cc-panel-actions__btn"
						onClick={() => {
							setElementParam({ editor, ref: elementRef, key: "crop.x", value: 0 });
							setElementParam({ editor, ref: elementRef, key: "crop.y", value: 0 });
							setElementParam({ editor, ref: elementRef, key: "crop.width", value: 1 });
							setElementParam({ editor, ref: elementRef, key: "crop.height", value: 1 });
						}}
					>
						<span>Reset crop</span>
					</button>
					<p className="cc-hint" style={{ marginTop: 6, fontSize: 12, opacity: 0.72 }}>
						Crop applies to the preview and to exports. The kept region is then fitted or filled like any other source frame.
					</p>
				</div>
			)}

			{canTransform && onRotate && onFlipHorizontal && onFlipVertical && (
				<div className="cc-param-row">
					<div className="cc-param-row__head">
						<span className="cc-param-row__label">Transform</span>
						<span className="cc-param-row__value">{Math.round(rotateDeg)}°</span>
					</div>
					<div className="cc-panel-actions" style={{ marginTop: 8 }}>
						<button type="button" className="cc-panel-actions__btn" onClick={() => onRotate(-90)} aria-label="Rotate left 90 degrees">
							<RotateCcw size={20} strokeWidth={CC_ICON_STROKE} />
							<span>Rotate L</span>
						</button>
						<button type="button" className="cc-panel-actions__btn" onClick={() => onRotate(90)} aria-label="Rotate right 90 degrees">
							<RotateCw size={20} strokeWidth={CC_ICON_STROKE} />
							<span>Rotate R</span>
						</button>
						<button type="button" className="cc-panel-actions__btn" onClick={onFlipHorizontal} aria-label="Flip horizontal">
							<FlipHorizontal2 size={20} strokeWidth={CC_ICON_STROKE} />
							<span>Flip H</span>
						</button>
						<button type="button" className="cc-panel-actions__btn" onClick={onFlipVertical} aria-label="Flip vertical">
							<FlipVertical2 size={20} strokeWidth={CC_ICON_STROKE} />
							<span>Flip V</span>
						</button>
					</div>
					<p className="cc-hint" style={{ marginTop: 6, fontSize: 12, opacity: 0.72 }}>
						Rotates and mirrors the selected media. Existing position, scale, and keyframes are preserved.
					</p>
				</div>
			)}
		</PanelSheet>
	);
}
