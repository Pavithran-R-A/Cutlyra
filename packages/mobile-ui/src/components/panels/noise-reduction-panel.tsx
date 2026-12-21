import { useCallback, useMemo, useState, useSyncExternalStore } from "react";
import { RotateCcw, Undo2, Redo2, X, RefreshCw } from "lucide-react";
import type { EditorCore } from "@cutlyra/editor-core";
import type { ElementRef, TimelineElement } from "@cutlyra/editor-core/timeline";
import {
	DEFAULT_NOISE_REDUCTION,
	NOISE_REDUCTION_STRENGTH_MAX_DB,
	NOISE_REDUCTION_STRENGTH_MIN_DB,
	normalizeNoiseReductionParams,
	type NoiseReductionParams,
} from "@cutlyra/editor-core/audio/noise-reduction";
import type { NoiseReductionProcessingState } from "@cutlyra/editor-core/audio/noise-reduction-status";
import { PanelSheet } from "../panel-sheet";
import { SheetHeader } from "../sheet-header";
import { ParamRow } from "../editor/param-row";
import { ToggleRow } from "../editor/param-row";
import { CC_ICON_STROKE } from "../../tokens";
import { commitNoiseReduction } from "./noise-reduction-commit";

interface NoiseReductionPanelProps {
	editor: EditorCore;
	elementRef: ElementRef;
	element: TimelineElement;
	onClose: () => void;
}

function readNoiseReduction(element: TimelineElement): NoiseReductionParams {
	const raw = (element.params as { noiseReduction?: unknown }).noiseReduction;
	return normalizeNoiseReductionParams(
		typeof raw === "object" && raw !== null
			? (raw as Partial<NoiseReductionParams>)
			: undefined,
	);
}

const IDLE: NoiseReductionProcessingState = {
	status: "idle",
	progress: 0,
	pass: null,
	error: null,
	generation: 0,
};

const STATUS_LABEL: Record<NoiseReductionProcessingState["status"], string> = {
	idle: "Not processed",
	queued: "Waiting to process…",
	processing: "Processing…",
	ready: "Processed",
	cancelled: "Cancelled",
	failed: "Failed",
};

/**
 * Noise reduction panel for the Android app.
 *
 * Same real engine as the web editor: enabling writes `params.noiseReduction`,
 * which AudioManager honours in preview and both exporters honour on export.
 * The panel is a thin view over that state plus the engine's per-clip
 * processing status, so progress, Cancel and Retry reflect what the denoiser
 * is actually doing — never an optimistic local guess.
 *
 * "Hold for original" previews the clip with the feature bypassed through
 * `timeline.previewElements` and discards the preview on release, so the A/B
 * comparison can never leak into the persisted project or the export.
 */
export function NoiseReductionPanel({
	editor,
	elementRef,
	element,
	onClose,
}: NoiseReductionPanelProps) {
	// Local draft tracks the in-flight slider gesture for the live readout.
	// Tagged with the element it was authored against, so undo/redo or another
	// clip immediately falls back to project state without a reset effect.
	const [draft, setDraft] = useState<{
		element: TimelineElement;
		value: NoiseReductionParams;
	} | null>(null);
	const current =
		draft?.element === element ? draft.value : readNoiseReduction(element);

	const [comparing, setComparing] = useState(false);

	const elementId = element.id;
	const audio = editor.audio;

	// The engine is the only source of truth for processing: the snapshot is
	// keyed by THIS clip, so a state that arrives for another clip can never
	// render here, and unmounting drops the subscription.
	const subscribe = useCallback(
		(onChange: () => void) => audio.subscribeNoiseReduction(onChange),
		[audio],
	);
	const getSnapshot = useCallback(
		() => audio.getNoiseReductionStatus({ elementId }),
		[audio, elementId],
	);
	const processing = useSyncExternalStore(subscribe, getSnapshot, () => IDLE);

	const canUndo = editor.command.canUndo();
	const canRedo = editor.command.canRedo();

	const commit = (next: NoiseReductionParams) => {
		const normalized = normalizeNoiseReductionParams(next);
		commitNoiseReduction({ editor, ref: elementRef, value: normalized });
		setDraft({ element, value: normalized });
		if (normalized.enabled) {
			void audio.prepareNoiseReduction({ elementId });
		} else {
			audio.cancelNoiseReduction({ elementId });
			audio.resetNoiseReduction({ elementId });
		}
	};

	const updateLive = (strengthDb: number) => {
		setDraft({
			element,
			value: normalizeNoiseReductionParams({ ...current, strengthDb }),
		});
	};

	const bypassForComparison = () => {
		setComparing(true);
		editor.timeline.previewElements({
			updates: [
				{
					trackId: elementRef.trackId,
					elementId: elementRef.elementId,
					updates: {
						// `ParamValue` is number|string|boolean; the engine stores the
						// noise-reduction settings as an object under its own key. The
						// cast is confined to this one write, matching the web panel and
						// EDL builder rather than widening the shared param type.
						// eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
						params: {
							...element.params,
							noiseReduction: { ...current, enabled: false },
						} as unknown as typeof element.params,
					},
				},
			],
		});
	};

	const restoreAfterComparison = () => {
		if (!comparing) return;
		setComparing(false);
		editor.timeline.discardPreview();
	};

	const busy =
		processing.status === "queued" || processing.status === "processing";
	const percent = Math.round(Math.max(0, Math.min(1, processing.progress)) * 100);
	const path = useMemo(
		() =>
			processing.status === "failed" || processing.status === "cancelled"
				? processing.error
				: null,
		[processing],
	);

	return (
		<PanelSheet label="Noise reduction" onScrimClick={onClose} header={<SheetHeader onClose={onClose} />}>
			<p className="cc-sheet-title">Noise reduction</p>
			<p className="cc-panel-note">
				Cuts steady background noise (hiss, fans, hum) from this clip. Applied
				in preview and export, and saved with the project.
			</p>

			<ToggleRow
				label="Noise reduction"
				active={current.enabled}
				onToggle={() => commit({ ...current, enabled: !current.enabled })}
			/>

			<ParamRow
				label="Strength"
				value={current.strengthDb}
				min={NOISE_REDUCTION_STRENGTH_MIN_DB}
				max={NOISE_REDUCTION_STRENGTH_MAX_DB}
				step={1}
				formatValue={(v) => `${Math.round(v)} dB`}
				onChange={updateLive}
				onValueCommit={(v) => commit({ ...current, strengthDb: v })}
				className={current.enabled ? undefined : "cc-param-row--disabled"}
			/>

			{current.enabled && (
				<div className="cc-param-row">
					<div className="cc-param-row__head">
						<span className="cc-param-row__label">
							{STATUS_LABEL[processing.status]}
						</span>
						<span className="cc-param-row__value">{percent}%</span>
					</div>
					<div
						role="progressbar"
						aria-label="Noise reduction progress"
						aria-valuemin={0}
						aria-valuemax={100}
						aria-valuenow={percent}
						style={{
							height: 6,
							borderRadius: 3,
							background: "rgba(255,255,255,0.16)",
							overflow: "hidden",
						}}
					>
						<div
							style={{
								width: `${percent}%`,
								height: "100%",
								background: processing.status === "failed" ? "#e5484d" : "#ffffff",
								transition: "width 120ms linear",
							}}
						/>
					</div>
					<p className="cc-hint" style={{ marginTop: 6, fontSize: 12, opacity: 0.72 }}>
						{processing.status === "processing"
							? processing.pass === 1
								? "Analysing the noise profile…"
								: "Removing the noise…"
							: processing.status === "ready"
								? "The cleaned audio is ready and is what you hear and export."
								: processing.status === "failed"
									? (path ?? "Processing failed.")
									: processing.status === "cancelled"
										? "Processing was cancelled. Retry to clean this clip."
										: "Processing starts when you play the clip or tap Process now."}
					</p>
				</div>
			)}

			{current.enabled && (
				<div
					className="cc-panel-actions"
					style={{ marginTop: 8 }}
					onPointerUp={restoreAfterComparison}
					onPointerLeave={restoreAfterComparison}
					onPointerCancel={restoreAfterComparison}
				>
					<button
						type="button"
						className="cc-panel-actions__btn"
						aria-pressed={comparing}
						onPointerDown={(event) => {
							event.preventDefault();
							bypassForComparison();
						}}
					>
						<span>{comparing ? "Original" : "Hold for original"}</span>
					</button>
					{busy && (
						<button
							type="button"
							className="cc-panel-actions__btn"
							onClick={() => audio.cancelNoiseReduction({ elementId })}
						>
							<X size={20} strokeWidth={CC_ICON_STROKE} />
							<span>Cancel</span>
						</button>
					)}
					{(processing.status === "failed" ||
						processing.status === "cancelled") && (
						<button
							type="button"
							className="cc-panel-actions__btn"
							onClick={() => void audio.retryNoiseReduction({ elementId })}
						>
							<RefreshCw size={20} strokeWidth={CC_ICON_STROKE} />
							<span>Retry</span>
						</button>
					)}
					{!busy &&
						processing.status !== "ready" &&
						processing.status !== "failed" &&
						processing.status !== "cancelled" && (
							<button
								type="button"
								className="cc-panel-actions__btn"
								onClick={() => void audio.prepareNoiseReduction({ elementId })}
							>
								<span>Process now</span>
							</button>
						)}
				</div>
			)}

			<div className="cc-panel-actions">
				<button
					type="button"
					className="cc-panel-actions__btn"
					onClick={() => commit({ ...current, strengthDb: DEFAULT_NOISE_REDUCTION.strengthDb })}
				>
					<RotateCcw size={20} strokeWidth={CC_ICON_STROKE} />
					<span>Reset strength</span>
				</button>
				<button
					type="button"
					className="cc-panel-actions__btn"
					onClick={() => editor.command.undo()}
					disabled={!canUndo}
				>
					<Undo2 size={20} strokeWidth={CC_ICON_STROKE} />
					<span>Undo</span>
				</button>
				<button
					type="button"
					className="cc-panel-actions__btn"
					onClick={() => editor.command.redo()}
					disabled={!canRedo}
				>
					<Redo2 size={20} strokeWidth={CC_ICON_STROKE} />
					<span>Redo</span>
				</button>
			</div>
		</PanelSheet>
	);
}
