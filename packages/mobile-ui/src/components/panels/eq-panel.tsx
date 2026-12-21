import { useState } from "react";
import { RotateCcw, Undo2, Redo2 } from "lucide-react";
import type { EditorCore } from "@cutlyra/editor-core";
import type { ElementRef, TimelineElement } from "@cutlyra/editor-core/timeline";
import { PanelSheet } from "../panel-sheet";
import { SheetHeader } from "../sheet-header";
import { ParamRow } from "../editor/param-row";
import { ToggleRow } from "../editor/param-row";
import { SegmentedControl } from "../segmented-control";
import { CC_ICON_STROKE } from "../../tokens";
import { setElementEq } from "../../editor/actions";
import {
	EQ_GAIN_MAX_DB,
	EQ_GAIN_MIN_DB,
	EQ_PRESETS,
	type EqParams,
	eqMagnitudeDbAt,
	eqPresetId,
	normalizeEqParams,
} from "@cutlyra/editor-core/audio/eq";

interface EqPanelProps {
	editor: EditorCore;
	elementRef: ElementRef;
	element: TimelineElement;
	onClose: () => void;
}

const PRESET_SEGMENTS = [
	{ id: "flat", label: "Flat" },
	{ id: "warm", label: "Warm" },
	{ id: "bright", label: "Bright" },
	{ id: "vocal", label: "Vocal" },
	{ id: "custom", label: "Custom" },
];

function readEq(element: TimelineElement): EqParams {
	const raw = (element.params as { eq?: unknown }).eq;
	return normalizeEqParams(
		typeof raw === "object" && raw !== null
			? (raw as Partial<EqParams>)
			: undefined,
	);
}

const GRAPH_SAMPLES = 64;
const SAMPLE_RATE = 44100;

export function EqPanel({ editor, elementRef, element, onClose }: EqPanelProps) {
	// Local draft tracks in-flight slider gestures for live UI/graph updates.
	// It is tagged with the element it was authored against, so an element
	// change (undo/redo or another clip) immediately falls back to project
	// state without a reset effect that would cascade renders.
	const [draft, setDraft] = useState<{ element: TimelineElement; value: EqParams } | null>(null);
	const current = draft?.element === element ? draft.value : readEq(element);
	const setDraftForElement = (value: EqParams) => setDraft({ element, value });
	const canUndo = editor.command.canUndo();
	const canRedo = editor.command.canRedo();

	const commit = (next: EqParams) => {
		const normalized = normalizeEqParams(next);
		setElementEq({ editor, ref: elementRef, value: normalized });
		setDraftForElement(normalized);
	};

	const updateLive = (patch: Partial<EqParams>) => {
		setDraftForElement(normalizeEqParams({ ...current, ...patch }));
	};

	const preset = (id: string) => {
		const p = EQ_PRESETS[id];
		if (!p) return;
		commit(p);
	};

	const reset = () => {
		commit(EQ_PRESETS.flat);
	};

	const bypass = current.bypass;

	// Frequency-response path.
	const path = (() => {
		const points: string[] = [];
		const minFreq = 20;
		const maxFreq = SAMPLE_RATE / 2;
		for (let i = 0; i <= GRAPH_SAMPLES; i++) {
			const t = i / GRAPH_SAMPLES;
			const freq = minFreq * Math.pow(maxFreq / minFreq, t);
			const db = bypass ? 0 : eqMagnitudeDbAt({ frequency: freq, sampleRate: SAMPLE_RATE, params: current });
			// Map db [-12..12] to y [0..100] (inverted); 0dB at middle.
			const y = 50 - (db / EQ_GAIN_MAX_DB) * 50;
			const x = t * 100;
			points.push(`${x.toFixed(2)},${Math.max(0, Math.min(100, y)).toFixed(2)}`);
		}
		return `M ${points.join(" L ")}`;
	})();

	const activePresetId = eqPresetId(current);

	return (
		<PanelSheet label="Equalizer" onScrimClick={onClose} header={<SheetHeader onClose={onClose} />}>
			<p className="cc-sheet-title">Equalizer</p>
			<p className="cc-panel-note">
				Three-band EQ applied in preview and export.
			</p>

			{/* Presets */}
			<div className="cc-param-row">
				<div className="cc-param-row__head">
					<span className="cc-param-row__label">Preset</span>
				</div>
				<SegmentedControl
					segments={PRESET_SEGMENTS}
					activeId={activePresetId}
					onSelect={(id) => preset(id)}
					aria-label="EQ preset"
				/>
			</div>

			{/* Frequency response graph */}
			<div className="cc-volume__plot" style={{ height: 120 }}>
				<svg className="cc-volume__grid" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
					<line x1="0" y1="50" x2="100" y2="50" />
				</svg>
				<svg className="cc-volume__curve" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
					<path d={path} vectorEffect="non-scaling-stroke" />
				</svg>
			</div>

			<ParamRow
				label="Bass"
				value={current.bass}
				min={EQ_GAIN_MIN_DB}
				max={EQ_GAIN_MAX_DB}
				step={0.5}
				formatValue={(v) => `${v > 0 ? "+" : ""}${v.toFixed(1)} dB`}
				onChange={(v) => updateLive({ bass: v })}
				onValueCommit={(v) => commit(normalizeEqParams({ ...current, bass: v }))}
			/>
			<ParamRow
				label="Mid"
				value={current.mid}
				min={EQ_GAIN_MIN_DB}
				max={EQ_GAIN_MAX_DB}
				step={0.5}
				formatValue={(v) => `${v > 0 ? "+" : ""}${v.toFixed(1)} dB`}
				onChange={(v) => updateLive({ mid: v })}
				onValueCommit={(v) => commit(normalizeEqParams({ ...current, mid: v }))}
			/>
			<ParamRow
				label="Treble"
				value={current.treble}
				min={EQ_GAIN_MIN_DB}
				max={EQ_GAIN_MAX_DB}
				step={0.5}
				formatValue={(v) => `${v > 0 ? "+" : ""}${v.toFixed(1)} dB`}
				onChange={(v) => updateLive({ treble: v })}
				onValueCommit={(v) => commit(normalizeEqParams({ ...current, treble: v }))}
			/>

			<ToggleRow
				label="Bypass"
				active={bypass}
				onToggle={() => commit(normalizeEqParams({ ...current, bypass: !bypass }))}
			/>

			<div className="cc-panel-actions">
				<button type="button" className="cc-panel-actions__btn" onClick={reset}>
					<RotateCcw size={20} strokeWidth={CC_ICON_STROKE} />
					<span>Reset</span>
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
