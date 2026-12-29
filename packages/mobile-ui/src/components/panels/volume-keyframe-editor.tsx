import { useRef, useState } from "react";
import { Plus, Redo2, RotateCcw, Trash2, Undo2 } from "lucide-react";
import type { EditorCore } from "@cutlyra/editor-core";
import type { ElementRef, TimelineElement } from "@cutlyra/editor-core/timeline";
import { VOLUME_DB_MAX, VOLUME_DB_MIN } from "@cutlyra/editor-core/timeline/audio-constants";
import { mediaTime, mediaTimeToSeconds, type MediaTime } from "@cutlyra/editor-core/wasm";
import { PanelSheet } from "../panel-sheet";
import { SheetHeader } from "../sheet-header";
import { SegmentedControl } from "../segmented-control";
import { ParamRow } from "../editor/param-row";
import { CC_ICON_STROKE } from "../../tokens";
import { cn } from "../../lib/cn";
import {
	applyVolumeKeyframePoints,
	readVolumeKeyframeState,
	resetVolumeKeyframes,
	seekToClipKeyframeTime,
} from "../../editor/actions";
import {
	buildVolumeAnimations,
	clampVolumeDb,
	resolveVolumeDbAtTime,
	type VolumeInterpolation,
} from "../../editor/volume-keyframes";

/** Touch target of a draggable point, in CSS pixels (matches the speed curve). */
const HANDLE_SIZE = 44;
/** Minimum gap between two points: one frame's worth of ticks at the very
 *  least, so two points can never share a tick and a drag past a neighbour
 *  stops at it instead of swapping order. */
const MIN_GAP_TICKS_FALLBACK = 1;
const GRAPH_SAMPLES = 48;

const INTERPOLATION_SEGMENTS: readonly { id: VolumeInterpolation; label: string }[] = [
	{ id: "linear", label: "Linear" },
	{ id: "smooth", label: "Smooth" },
	{ id: "hold", label: "Hold" },
];

interface VolumeKeyframeEditorProps {
	editor: EditorCore;
	elementRef: ElementRef;
	/** The selected clip, for sampling the drawn curve off the engine itself. */
	element: TimelineElement;
	onClose: () => void;
}

function dbToY({ db }: { db: number }): number {
	const clamped = clampVolumeDb({ db });
	return (VOLUME_DB_MAX - clamped) / (VOLUME_DB_MAX - VOLUME_DB_MIN);
}

function yToDb({ y }: { y: number }): number {
	const clamped = Math.min(1, Math.max(0, y));
	return clampVolumeDb({ db: VOLUME_DB_MAX - clamped * (VOLUME_DB_MAX - VOLUME_DB_MIN) });
}

function formatDb({ db }: { db: number }): string {
	return `${db > 0 ? "+" : ""}${db.toFixed(1)} dB`;
}

function timeSeconds({ time }: { time: MediaTime }): number {
	return mediaTimeToSeconds({ time });
}

/**
 * Mobile volume-keyframe editor (mission D1).
 *
 * A dB-over-the-clip graph: tap empty space to add a point, drag a point to
 * move it in time and level, select it for ±1 dB nudges and a level slider.
 * Every edit commits the whole point list through
 * `applyVolumeKeyframePoints`, which writes the engine's `volume` channel in
 * ONE undoable command — the same channel the preview's
 * `resolveEffectiveAudioGain` and the Android exporter's `VolumeAutomation`
 * read, so what is authored here is what plays and what exports.
 *
 * Undo/Redo are the editor's own command history, so a drag can be undone
 * like any other edit.
 */
export function VolumeKeyframeEditor({ editor, elementRef, element, onClose }: VolumeKeyframeEditorProps) {
	const state = readVolumeKeyframeState({ editor, ref: elementRef });
	const points = state?.points ?? [];
	const interpolation: VolumeInterpolation =
		state?.interpolation === "mixed" || state?.interpolation === null || state?.interpolation === undefined
			? "linear"
			: state.interpolation;
	const frameTicks = Math.max(MIN_GAP_TICKS_FALLBACK, state?.frameTicks ?? MIN_GAP_TICKS_FALLBACK);
	const durationTicks = Math.max(1, state?.durationTicks ?? 1);

	const [draft, setDraft] = useState<typeof points | null>(null);
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const [dragId, setDragId] = useState<string | null>(null);
	const plotRef = useRef<HTMLDivElement | null>(null);

	const shown = draft ?? points;
	const selected = shown.find((point) => point.id === selectedId) ?? null;

	const commit = ({
		next,
		easing = interpolation,
	}: {
		next: typeof points;
		easing?: VolumeInterpolation;
	}) => {
		applyVolumeKeyframePoints({
			editor,
			ref: elementRef,
			points: next,
			interpolation: easing,
		});
	};

	/** Plot coordinates -> clip ticks and dB. */
	function readPlotPoint({
		clientX,
		clientY,
	}: {
		clientX: number;
		clientY: number;
	}): { time: MediaTime; db: number } {
		const rect = plotRef.current?.getBoundingClientRect();
		const x = rect && rect.width > 0 ? (clientX - rect.left) / rect.width : 0;
		const y = rect && rect.height > 0 ? (clientY - rect.top) / rect.height : dbToY({ db: 0 });
		const ticks = Math.min(durationTicks, Math.max(0, Math.round((x * durationTicks) / frameTicks) * frameTicks));
		return { time: mediaTime({ ticks }), db: yToDb({ y }) };
	}

	function addPoint(event: React.PointerEvent<HTMLDivElement>) {
		if (dragId !== null) return;
		const tap = readPlotPoint({ clientX: event.clientX, clientY: event.clientY });
		if (shown.some((point) => Math.abs(point.time - tap.time) < frameTicks)) return;
		const point = {
			// Deterministic id: points can never share a tick (see the frame-gap
			// guard above), so the tick identifies the new key uniquely.
			id: `volume-${tap.time}`,

			time: tap.time,
			db: tap.db,
		};
		const next = [...shown, point].sort((left, right) => left.time - right.time);
		setSelectedId(point.id);
		commit({ next });
	}

	function addAtPlayhead() {
		const targetTime = mediaTime({
			ticks: Math.min(
				durationTicks,
				Math.max(0, Math.round((state?.localTime ?? 0) / frameTicks) * frameTicks),
			),
		});
		const existing = shown.find((point) => Math.abs(point.time - targetTime) < frameTicks);
		if (existing) {
			setSelectedId(existing.id);
			return;
		}
		const point = {
			id: `volume-${targetTime}`,
			time: targetTime,
			db: state?.dbAtPlayhead ?? 0,
		};
		const next = [...shown, point].sort((left, right) => left.time - right.time);
		setSelectedId(point.id);
		commit({ next });
	}

	function beginDrag({ id, event }: { id: string; event: React.PointerEvent<HTMLButtonElement> }) {
		event.stopPropagation();
		event.currentTarget.setPointerCapture(event.pointerId);
		setSelectedId(id);
		setDragId(id);
		setDraft(points.map((point) => ({ ...point })));
	}

	function moveDrag({ id, event }: { id: string; event: React.PointerEvent<HTMLButtonElement> }) {
		if (dragId !== id) return;
		const next = readPlotPoint({ clientX: event.clientX, clientY: event.clientY });
		setDraft((current) => {
			if (!current) return current;
			const index = current.findIndex((point) => point.id === id);
			if (index < 0) return current;
			const low = index === 0 ? 0 : current[index - 1].time + frameTicks;
			const high = index === current.length - 1 ? durationTicks : current[index + 1].time - frameTicks;
			const time = Math.min(Math.max(low, next.time), Math.max(low, high));
			return current.map((point) => (point.id === id ? { ...point, time: mediaTime({ ticks: time }), db: next.db } : point));
		});
	}

	function endDrag() {
		if (dragId === null) return;
		const committed = draft;
		setDragId(null);
		setDraft(null);
		if (committed) commit({ next: committed });
	}

	function removeSelected() {
		if (!selected) return;
		setSelectedId(null);
		commit({ next: points.filter((point) => point.id !== selected.id) });
	}

	function setSelectedDb({ db }: { db: number }) {
		if (!selected) return;
		commit({
			next: points.map((point) => (point.id === selected.id ? { ...point, db: clampVolumeDb({ db }) } : point)),
		});
	}

	function setInterpolation(next: VolumeInterpolation) {
		commit({ next: points, easing: next });
	}

	function reset() {
		setSelectedId(null);
		setDraft(null);
		resetVolumeKeyframes({ editor, ref: elementRef });
	}

		// Draw the curve the ENGINE will resolve, not an approximation: build the
	// channel for the points on screen and sample it with the same resolver the
	// preview and the exporter use. Smooth/hold segments therefore match exactly.
	const path = (() => {
		if (shown.length === 0) return "";
		const previewAnimations = buildVolumeAnimations({ element, points: shown, interpolation });
		const previewElement: TimelineElement = { ...element, animations: previewAnimations };
		const coords: string[] = [];
		const steps = Math.max(GRAPH_SAMPLES, shown.length * 8);
		for (let index = 0; index <= steps; index++) {
			const at = index / steps;
			const ticks = Math.round(at * durationTicks);
			const db = resolveVolumeDbAtTime({
				element: previewElement,
				localTime: mediaTime({ ticks }),
			});
			coords.push(`${(at * 100).toFixed(3)},${(dbToY({ db }) * 100).toFixed(3)}`);
		}
		return `M ${coords.join(" L ")}`;
	})();

	const playheadPercent = ((state?.localTime ?? 0) / durationTicks) * 100;
	const canUndo = editor.command.canUndo();
	const canRedo = editor.command.canRedo();

	return (
		<PanelSheet label="Volume" onScrimClick={onClose} header={<SheetHeader onClose={onClose} />}>
			<p className="cc-sheet-title">Volume</p>
			<p className="cc-panel-note">
				Tap the graph to add a keyframe, drag one to move it, or add one at the playhead.
				This envelope is what the preview plays and the export writes.
			</p>

			<SegmentedControl
				segments={INTERPOLATION_SEGMENTS}
				activeId={interpolation}
				onSelect={(id) => setInterpolation(id === "smooth" ? "smooth" : id === "hold" ? "hold" : "linear")}
				aria-label="Volume interpolation"
			/>

			<div
				ref={plotRef}
				className="cc-volume__plot"
				role="group"
				aria-label="Volume envelope. Drag a point to change its time and level."
				onPointerDown={addPoint}
			>
				<svg className="cc-volume__grid" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
					<line x1="0" y1={dbToY({ db: 0 }) * 100} x2="100" y2={dbToY({ db: 0 }) * 100} />
					<line x1={0} y1="0" x2="0" y2="100" />
				</svg>
				<svg className="cc-volume__curve" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
					<path d={path} vectorEffect="non-scaling-stroke" />
				</svg>
				<div className="cc-volume__playhead" style={{ left: `${Math.min(100, Math.max(0, playheadPercent))}%` }} aria-hidden />
				{shown.map((point, index) => (
					<button
						key={point.id}
						type="button"
						className={cn("cc-volume__handle", selected?.id === point.id && "cc-volume__handle--selected")}
						style={{
							left: `${(point.time / durationTicks) * 100}%`,
							top: `${dbToY({ db: point.db }) * 100}%`,
							width: HANDLE_SIZE,
							height: HANDLE_SIZE,
						}}
						aria-pressed={selected?.id === point.id}
						onPointerDown={(event) => beginDrag({ id: point.id, event })}
						onPointerMove={(event) => moveDrag({ id: point.id, event })}
						onPointerUp={endDrag}
						onPointerCancel={endDrag}
					>
						<span className="cc-volume__dot" aria-hidden="true" />
						{/* D-033: name comes from this text node, never aria-label. */}
						<span className="cc-sr-only">
							{`Volume point ${index + 1}: ${formatDb({ db: point.db })} at ${timeSeconds({ time: point.time }).toFixed(2)} seconds`}
						</span>
					</button>
				))}
			</div>

			<div className="cc-volume__readout" role="status" aria-live="polite">
				<span>
					{points.length} keyframe{points.length === 1 ? "" : "s"}
				</span>
				<span>{formatDb({ db: state?.dbAtPlayhead ?? 0 })} at playhead</span>
			</div>

			{selected && (
				<>
					<p className="cc-panel-note">
						Point {(shown.findIndex((point) => point.id === selected.id) + 1)}:{" "}
						{formatDb({ db: selected.db })} at {timeSeconds({ time: selected.time }).toFixed(2)}s
					</p>
					<ParamRow
						label="Level"
						value={selected.db}
						min={VOLUME_DB_MIN}
						max={VOLUME_DB_MAX}
						step={0.5}
						formatValue={(value) => formatDb({ db: value })}
						onChange={(db) => setSelectedDb({ db })}
					/>
					<div className="cc-panel-actions cc-panel-actions--compact">
						<button
							type="button"
							className="cc-panel-actions__btn"
							onClick={() => setSelectedDb({ db: selected.db - 1 })}
							aria-label="Lower this point by 1 decibel"
						>
							<span>−1 dB</span>
						</button>
						<button
							type="button"
							className="cc-panel-actions__btn"
							onClick={() => setSelectedDb({ db: selected.db + 1 })}
							aria-label="Raise this point by 1 decibel"
						>
							<span>+1 dB</span>
						</button>
						<button
							type="button"
							className="cc-panel-actions__btn"
							onClick={() => seekToClipKeyframeTime({ editor, ref: elementRef, time: selected.time })}
						>
							<span>Jump to point</span>
						</button>
					</div>
				</>
			)}

			<div className="cc-panel-actions">
				<button type="button" className="cc-panel-actions__btn" onClick={addAtPlayhead}>
					<Plus size={20} strokeWidth={CC_ICON_STROKE} />
					<span>Add at playhead</span>
				</button>
				<button
					type="button"
					className="cc-panel-actions__btn"
					onClick={removeSelected}
					disabled={!selected}
				>
					<Trash2 size={20} strokeWidth={CC_ICON_STROKE} />
					<span>Remove point</span>
				</button>
				<button type="button" className="cc-panel-actions__btn" onClick={reset} disabled={points.length === 0}>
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

			{points.length === 0 && (
				<p className="cc-panel-note">
					No volume keyframes. The clip plays at its static volume
					{typeof state?.dbAtPlayhead === "number" ? ` (${formatDb({ db: state.dbAtPlayhead })})` : ""}.
				</p>
			)}
		</PanelSheet>
	);
}
