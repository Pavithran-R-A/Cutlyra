import { useMemo, useRef, useState } from "react";
import { Trash2 } from "lucide-react";
import {
	DEFAULT_RETIME_RATE,
	MAX_RETIME_RAMP_POINTS,
	MAX_RETIME_RATE,
	MIN_RETIME_RATE,
	RETIME_RAMP_PRESETS,
	buildRampRetime,
	buildRetimeRampPreset,
	getEffectiveRateAt,
	getRetimeRampMeanRate,
	getTimelineDurationForSourceSpan,
	isRampedRetime,
	normalizeRetimeRamp,
} from "@cutlyra/editor-core/retime";
import type { RetimeConfig, RetimeEasing } from "@cutlyra/editor-core/timeline";
import { ParamRow, ToggleRow } from "../editor/param-row";
import { SegmentedControl } from "../segmented-control";
import { CC_ICON_STROKE } from "../../tokens";

/** Vertical axis of the curve graph. Rates outside this band are still
 *  editable through the Normal slider and the point readout, but the graph
 *  clamps the handle so a 0.05x point is not pinned invisibly at the floor. */
const GRAPH_MIN_RATE = 0.1;
const GRAPH_MAX_RATE = 4;
/** Minimum gap between two ramp points, in normalized clip time. The engine
 *  rejects closer points on load, so the editor never creates them. */
const MIN_POINT_GAP = 0.02;
/** Touch target of a draggable point, in CSS pixels. */
const HANDLE_SIZE = 44;
const CURVE_SAMPLES = 48;

const MODE_SEGMENTS = [
	{ id: "normal", label: "Normal" },
	{ id: "curve", label: "Curve" },
] as const;

const EASING_SEGMENTS = [
	{ id: "linear", label: "Linear" },
	{ id: "smooth", label: "Smooth" },
] as const;

function clampRate(rate: number): number {
	if (!Number.isFinite(rate)) return DEFAULT_RETIME_RATE;
	return Math.min(MAX_RETIME_RATE, Math.max(MIN_RETIME_RATE, rate));
}

/** Log-ish mapping between a rate and its normalized graph position. */
function rateToY({ rate }: { rate: number }): number {
	const clamped = Math.min(GRAPH_MAX_RATE, Math.max(GRAPH_MIN_RATE, rate));
	const low = Math.log(GRAPH_MIN_RATE);
	const high = Math.log(GRAPH_MAX_RATE);
	return 1 - (Math.log(clamped) - low) / (high - low);
}

function yToRate({ y }: { y: number }): number {
	const low = Math.log(GRAPH_MIN_RATE);
	const high = Math.log(GRAPH_MAX_RATE);
	const clamped = Math.min(1, Math.max(0, y));
	return Math.exp(low + (1 - clamped) * (high - low));
}

interface SpeedPointDraft {
	at: number;
	rate: number;
}

interface SpeedCurveEditorProps {
	/** The element's current retime — constant or ramped. */
	retime?: RetimeConfig;
	/** Current timeline length of the clip, in seconds. */
	clipDurationSeconds: number;
	/** Applies a complete RetimeConfig as one undoable command. */
	onChange: (retime: RetimeConfig) => void;
	/** Hidden when native ramp export is not verified yet. */
	allowCurve?: boolean;
}

/**
 * Normal / Curve speed editor.
 *
 * Normal mode is the existing flat multiplier. Curve mode edits the ENGINE's
 * `RetimeConfig.ramp` directly: the graph is drawn from
 * `getEffectiveRateAt`, every drag commits real points, and the duration
 * readout comes from `getTimelineDurationForSourceSpan` over the clip's
 * current source span — the same functions preview and native export use, so
 * this is not a cosmetic curve.
 *
 * Drags are kept in local draft state and committed on pointer-up: one
 * completed gesture is one undo step, and the timeline keeps up because the
 * commit goes through the normal command path.
 */
export function SpeedCurveEditor({
	retime,
	clipDurationSeconds,
	onChange,
	allowCurve = false,
}: SpeedCurveEditorProps) {
	const ramped = isRampedRetime({ retime });
	const [mode, setMode] = useState<"normal" | "curve">(ramped ? "curve" : "normal");
	const activeMode: "normal" | "curve" = allowCurve ? mode : "normal";

	const profile = normalizeRetimeRamp({ ramp: retime?.ramp });
	const easing: RetimeEasing = profile?.easing ?? "linear";
	const points: SpeedPointDraft[] = useMemo(
		() => (profile ? profile.points.map((point) => ({ at: point.at, rate: point.rate })) : []),
		[profile],
	);

	const [draft, setDraft] = useState<SpeedPointDraft[] | null>(null);
	const [selected, setSelected] = useState<number | null>(null);
	const [dragIndex, setDragIndex] = useState<number | null>(null);
	const plotRef = useRef<HTMLDivElement | null>(null);

	const shownPoints = draft ?? points;
	const shownRetime: RetimeConfig = useMemo(() => {
		if (activeMode === "normal" || shownPoints.length === 0) {
			return retime ?? { rate: DEFAULT_RETIME_RATE, maintainPitch: false };
		}
		return buildRampRetime({ points: shownPoints, easing });
	}, [activeMode, easing, retime, shownPoints]);

	const meanRate = getRetimeRampMeanRate({ retime: shownRetime });
	const sourceSpanSeconds = clipDurationSeconds * getRetimeRampMeanRate({ retime });
	const projectedSeconds = getTimelineDurationForSourceSpan({
		sourceSpan: sourceSpanSeconds,
		retime: shownRetime,
	});

	/** Pointer position in normalized clip time / rate, from the plot rect. */
	function readPlotPoint({
		clientX,
		clientY,
	}: {
		clientX: number;
		clientY: number;
	}): SpeedPointDraft {
		const rect = plotRef.current?.getBoundingClientRect();
		const x = rect && rect.width > 0 ? (clientX - rect.left) / rect.width : 0;
		const y = rect && rect.height > 0 ? (clientY - rect.top) / rect.height : 0.5;
		return {
			at: Math.min(1, Math.max(0, x)),
			rate: clampRate(yToRate({ y })),
		};
	}

	function beginDrag({
		index,
		event,
	}: {
		index: number;
		event: React.PointerEvent<HTMLButtonElement>;
	}) {
		event.stopPropagation();
		event.currentTarget.setPointerCapture(event.pointerId);
		setSelected(index);
		setDragIndex(index);
		setDraft(points.map((point) => ({ ...point })));
	}

	function moveDrag({
		index,
		event,
	}: {
		index: number;
		event: React.PointerEvent<HTMLButtonElement>;
	}) {
		if (dragIndex !== index) return;
		const next = readPlotPoint({ clientX: event.clientX, clientY: event.clientY });
		setDraft((current) => {
			if (!current) return current;
			const low = index === 0 ? 0 : current[index - 1].at + MIN_POINT_GAP;
			const high =
				index === current.length - 1 ? 1 : current[index + 1].at - MIN_POINT_GAP;
			const at = index === 0 ? 0 : index === current.length - 1 ? 1 : Math.min(high, Math.max(low, next.at));
			return current.map((point, position) =>
				position === index ? { at, rate: next.rate } : point,
			);
		});
	}

	function endDrag() {
		if (dragIndex === null) return;
		const committed = draft;
		setDragIndex(null);
		setDraft(null);
		if (!committed) return;
		onChange(buildRampRetime({ points: committed, easing }));
	}

	function addPoint(event: React.PointerEvent<HTMLDivElement>) {
		if (!allowCurve || dragIndex !== null) return;
		if (shownPoints.length >= MAX_RETIME_RAMP_POINTS) return;
		const tap = readPlotPoint({ clientX: event.clientX, clientY: event.clientY });
		if (shownPoints.some((point) => Math.abs(point.at - tap.at) < MIN_POINT_GAP)) return;
		const next = [...shownPoints, { at: tap.at, rate: tap.rate }].sort((a, b) => a.at - b.at);
		setSelected(next.findIndex((point) => point.at === tap.at));
		onChange(buildRampRetime({ points: next, easing }));
	}

	function removeSelected() {
		if (selected === null || selected === 0 || selected === shownPoints.length - 1) return;
		const next = shownPoints.filter((_, index) => index !== selected);
		setSelected(null);
		onChange(buildRampRetime({ points: next, easing }));
	}

	function setEasing(nextEasing: RetimeEasing) {
		if (activeMode !== "curve" || points.length === 0) return;
		onChange(buildRampRetime({ points, easing: nextEasing }));
	}

	function applyPreset(id: string) {
		setSelected(null);
		onChange(buildRetimeRampPreset({ id, easing }));
	}

	function resetToNormal() {
		setSelected(null);
		setDraft(null);
		setMode("normal");
		onChange({ rate: DEFAULT_RETIME_RATE, maintainPitch: false });
	}

	const flatRate = clampRate(retime?.rate ?? DEFAULT_RETIME_RATE);
	const pitchNote = isRampedRetime({ retime: shownRetime });

	const path = useMemo(() => {
		if (activeMode !== "curve" || shownPoints.length === 0) return "";
		const steps = Math.max(CURVE_SAMPLES, shownPoints.length * 8);
		const coords: string[] = [];
		for (let index = 0; index <= steps; index++) {
			const at = index / steps;
			const rate = getEffectiveRateAt({ retime: shownRetime, clipTime: at, clipDuration: 1 });
							coords.push(`${(at * 100).toFixed(3)},${(rateToY({ rate }) * 100).toFixed(3)}`);
		}
		return `M ${coords.join(" L ")}`;
	}, [activeMode, shownPoints.length, shownRetime]);

	return (
		<div className="cc-speed">
			<SegmentedControl
				segments={allowCurve ? MODE_SEGMENTS : [MODE_SEGMENTS[0]]}
				activeId={activeMode}
				onSelect={(id) => setMode(id === "curve" ? "curve" : "normal")}
				aria-label="Speed mode"
			/>

			{activeMode === "normal" ? (
				<>
					<ParamRow
						label="Speed"
						value={flatRate}
						min={MIN_RETIME_RATE}
						max={MAX_RETIME_RATE}
						step={0.05}
						formatValue={(value) => `${value.toFixed(2)}x`}
						onChange={(value) =>
							onChange({ rate: value, maintainPitch: retime?.maintainPitch ?? false })
						}
					/>
					<ToggleRow
						label="Maintain pitch"
						active={retime?.maintainPitch ?? false}
						onToggle={() =>
							onChange({ rate: flatRate, maintainPitch: !(retime?.maintainPitch ?? false) })
						}
					/>
				</>
			) : (
				<>
					<SegmentedControl
						segments={EASING_SEGMENTS}
						activeId={easing}
						onSelect={(id) => setEasing(id === "smooth" ? "smooth" : "linear")}
						aria-label="Ramp easing"
					/>

					<div
						ref={plotRef}
						className="cc-speed__plot"
						role="group"
						aria-label="Speed curve. Drag a point to change speed over time."
						onPointerDown={addPoint}
					>
						<svg className="cc-speed__grid" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
							<line x1="0" y1={rateToY({ rate: 1 }) * 100} x2="100" y2={rateToY({ rate: 1 }) * 100} />
						</svg>
						<svg className="cc-speed__curve" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
							<path d={path} vectorEffect="non-scaling-stroke" />
						</svg>
						{shownPoints.map((point, index) => (
							<button
								key={`${index}-${point.at.toFixed(4)}`}
								type="button"
								className="cc-speed__handle"
								style={{
									left: `${point.at * 100}%`,
									top: `${rateToY({ rate: point.rate }) * 100}%`,
									width: HANDLE_SIZE,
									height: HANDLE_SIZE,
								}}
								aria-pressed={selected === index}
								onPointerDown={(event) => beginDrag({ index, event })}
								onPointerMove={(event) => moveDrag({ index, event })}
								onPointerUp={endDrag}
								onPointerCancel={endDrag}
							>
								<span className="cc-speed__dot" aria-hidden="true" />
								{/* D-033: name comes from this text node, never aria-label. */}
								<span className="cc-sr-only">
									{`Speed point ${index + 1}: ${point.rate.toFixed(2)}x at ${(point.at * clipDurationSeconds).toFixed(1)} seconds`}
								</span>
							</button>
						))}
					</div>

					<div className="cc-speed__readout" role="status" aria-live="polite">
						<span>{meanRate.toFixed(2)}x average</span>
						<span>
							{projectedSeconds.toFixed(1)}s
							{Math.abs(projectedSeconds - clipDurationSeconds) > 0.05
								? ` (was ${clipDurationSeconds.toFixed(1)}s)`
								: ""}
						</span>
					</div>

					{selected !== null && shownPoints[selected] && (
						<p className="cc-speed__readout">
							Point {selected + 1}: {shownPoints[selected].rate.toFixed(2)}x at{" "}
							{(shownPoints[selected].at * clipDurationSeconds).toFixed(1)}s
						</p>
					)}

					<div className="cc-panel-actions cc-panel-actions--compact">
						<button
							type="button"
							className="cc-panel-actions__btn"
							onClick={removeSelected}
							disabled={selected === null || selected === 0 || selected === shownPoints.length - 1}
						>
							<Trash2 size={18} strokeWidth={CC_ICON_STROKE} />
							<span>Remove point</span>
						</button>
						<button type="button" className="cc-panel-actions__btn" onClick={resetToNormal}>
							<span>Reset to normal</span>
						</button>
					</div>

					<div className="cc-speed__presets" role="group" aria-label="Ramp presets">
						{RETIME_RAMP_PRESETS.map((preset) => (
							<button
								key={preset.id}
								type="button"
								className="cc-speed__preset"
								onClick={() => applyPreset(preset.id)}
							>
								{preset.label}
							</button>
						))}
					</div>

					<p className="cc-replace-prompt__text">
						{pitchNote
							? "Ramped clips play audio at the ramped speed, so pitch follows the curve."
							: "Drag a point, or tap the graph to add one."}
					</p>
				</>
			)}
		</div>
	);
}
