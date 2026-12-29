import { useCallback, useEffect, useRef, useState } from "react";
import type { TimelineClipVM } from "../../timeline/types";
import { pixelsToTime, timeToPixels } from "../../timeline/time-scale";
import {
	thumbnailSlotIntervalSec,
	visibleThumbnailSlots,
} from "../../timeline/virtualization";
import { nearestThumbnailUri } from "../../timeline/thumbnails";
import { resolveSnap, type SnapTarget } from "../../timeline/snapping";
import { hapticTick } from "../../timeline/haptics";
import { FilmstripThumbnail } from "./filmstrip-thumbnail";
import { AudioWaveformMini } from "./audio-waveform-mini";

export const MIN_CLIP_DURATION_SEC = 0.2;

/** Arrow-key trim step, in seconds (D-047). Shift uses the coarse step. */
export const KEYBOARD_TRIM_STEP_FINE_SEC = 0.1;
export const KEYBOARD_TRIM_STEP_COARSE_SEC = 1;
const TARGET_THUMB_WIDTH_PX = 44;
const TRACK_HEIGHT_PX = 48; // matches --cc-track-height; kept in sync by src/__tests__ (visual, not enforced by types)
/** Horizontal px a pointer must travel on a SELECTED clip's body before the
 *  gesture becomes a move-drag (below it, it's a tap → selection only). Keeps
 *  taps and the strip's native horizontal scroll working on unselected clips —
 *  the same selection-gating rule the preview gestures adopted (round 23). */
const MOVE_THRESHOLD_PX = 6;
/** Hold duration before a clip LIFTS into reorder mode (CapCut long-press).
 *  Movement past MOVE_THRESHOLD_PX before this fires cancels the hold. */
const LONG_PRESS_MS = 450;

export type TrimEdge = "start" | "end";

interface TimelineClipProps {
	clip: TimelineClipVM;
	effectiveStartSec: number;
	effectiveDurationSec: number;
	pixelsPerSecond: number;
	viewStartSec: number;
	viewEndSec: number;
	isSelected: boolean;
	/** Part of a multi-clip selection but NOT the primary clip: still draws the
	 *  selection border (the user must see every clip they are about to act
	 *  on) while the primary-only affordances — trim handles, move-drag — stay
	 *  on `isSelected`. */
	isInSelection?: boolean;
	onSelect: (params: { clipId: string }) => void;
	onTrimPreview: (params: {
		clipId: string;
		trackId: string;
		edge: TrimEdge;
		boundarySec: number;
	}) => void;
	onTrimCommit: (params: {
		clipId: string;
		trackId: string;
		edge: TrimEdge;
		boundarySec: number;
	}) => void;
	minStartBoundSec: number;
	maxEndBoundSec: number;
	snapTargets: readonly SnapTarget[];
	snapThresholdSec: number;
	onKeyframeTap?: (params: { clipId: string; keyframeId: string }) => void;
	/** Move-drag callbacks (selection-gated horizontal slide of the clip
	 *  body). The clip reports RAW candidate start times; the view owns
	 *  snapping/clamping and echoes the resolved position back through the
	 *  `effectiveStartSec` prop, then commits on `onMoveEnd`. */
	onMovePreview?: (params: { clipId: string; trackId: string; candidateStartSec: number }) => void;
	onMoveEnd?: (params: { clipId: string; trackId: string }) => void;
	/** CapCut hold-to-reorder: fires once when the pointer has stayed put on
	 *  the clip body for LONG_PRESS_MS. The VIEW then owns the pointer via
	 *  window listeners (this element may unmount when the row switches to
	 *  reorder tiles), so no further events are reported here. */
	onLongPress?: (params: {
		clipId: string;
		trackId: string;
		pointerId: number;
		clientX: number;
	}) => void;
	/** Manual strip pan: clips carry touch-action:none (our handlers own
	 *  every touch), so a horizontal drag on an UNSELECTED clip pans the
	 *  scroll strip through this callback instead of native scrolling
	 *  (deltaPx = finger movement; the view applies it to scrollLeft). */
	onPanBy?: (params: { deltaPx: number }) => void;
}

export function TimelineClip({
	clip,
	effectiveStartSec,
	effectiveDurationSec,
	pixelsPerSecond,
	viewStartSec,
	viewEndSec,
	isSelected,
	isInSelection,
	onSelect,
	onTrimPreview,
	onTrimCommit,
	minStartBoundSec,
	maxEndBoundSec,
	snapTargets,
	snapThresholdSec,
	onKeyframeTap,
	onMovePreview,
	onMoveEnd,
	onLongPress,
	onPanBy,
}: TimelineClipProps) {
	const [trimEdge, setTrimEdge] = useState<TrimEdge | null>(null);
	const dragRef = useRef<{
		edge: TrimEdge;
		pointerId: number;
		startClientX: number;
		originalBoundarySec: number;
		wasSnapped: boolean;
	} | null>(null);
	/** Move-drag session on the clip BODY. Armed on pointerdown of an
	 *  already-selected clip, promoted to a real drag only past
	 *  MOVE_THRESHOLD_PX so plain taps keep behaving as selection. */
	const moveRef = useRef<{
		pointerId: number;
		startClientX: number;
		originalStartSec: number;
		moving: boolean;
	} | null>(null);
	/** Long-press hold session (any clip body). Cancelled by movement past
	 *  MOVE_THRESHOLD_PX or by pointer end before LONG_PRESS_MS. */
	const pressRef = useRef<{
		pointerId: number;
		startClientX: number;
		timer: ReturnType<typeof setTimeout>;
	} | null>(null);
	/** Manual strip-pan session (UNSELECTED clip body drags). */
	const panRef = useRef<{
		pointerId: number;
		startClientX: number;
		lastClientX: number;
		panning: boolean;
	} | null>(null);
	useEffect(() => {
		return () => {
			if (pressRef.current) clearTimeout(pressRef.current.timer);
		};
	}, []);

	const leftPx = timeToPixels({ timeSec: effectiveStartSec, pixelsPerSecond });
	const widthPx = Math.max(
		1,
		timeToPixels({ timeSec: effectiveDurationSec, pixelsPerSecond }),
	);

	const cancelLongPress = useCallback(() => {
		if (pressRef.current) {
			clearTimeout(pressRef.current.timer);
			pressRef.current = null;
		}
	}, []);

	const handleClipPointerDown = useCallback(
		(event: React.PointerEvent) => {
			event.stopPropagation();
			if (onLongPress) {
				cancelLongPress();
				const pointerId = event.pointerId;
				const clientX = event.clientX;
				pressRef.current = {
					pointerId,
					startClientX: clientX,
					timer: setTimeout(() => {
						pressRef.current = null;
						// The hold wins over whatever else this touch armed —
						// the view owns the pointer from here (see onLongPress).
						moveRef.current = null;
						panRef.current = null;
						onLongPress({ clipId: clip.id, trackId: clip.trackId, pointerId, clientX });
					}, LONG_PRESS_MS),
				};
			}
			if (isSelected && onMovePreview) {
				// Second touch on a selected clip arms a move-drag; it only
				// becomes one after the movement threshold (see pointermove).
				moveRef.current = {
					pointerId: event.pointerId,
					startClientX: event.clientX,
					originalStartSec: effectiveStartSec,
					moving: false,
				};
			} else if (onPanBy) {
				// Unselected clip: a horizontal drag pans the strip manually
				// (clips have touch-action:none, so there's no native scroll
				// to fall back on — see onPanBy's doc comment).
				panRef.current = {
					pointerId: event.pointerId,
					startClientX: event.clientX,
					lastClientX: event.clientX,
					panning: false,
				};
			}
			onSelect({ clipId: clip.id });
		},
		[
			clip.id,
			clip.trackId,
			onSelect,
			isSelected,
			onMovePreview,
			onPanBy,
			onLongPress,
			cancelLongPress,
			effectiveStartSec,
		],
	);

	const handleClipPointerMove = useCallback(
		(event: React.PointerEvent) => {
			const press = pressRef.current;
			if (
				press &&
				press.pointerId === event.pointerId &&
				Math.abs(event.clientX - press.startClientX) >= MOVE_THRESHOLD_PX
			) {
				cancelLongPress();
			}

			const move = moveRef.current;
			if (move && move.pointerId === event.pointerId) {
				const deltaPx = event.clientX - move.startClientX;
				if (!move.moving) {
					if (Math.abs(deltaPx) < MOVE_THRESHOLD_PX) return;
					move.moving = true;
					// Same best-effort capture rule as beginTrim below: capture
					// keeps the drag alive outside the clip's bounds but must
					// never abort the gesture when the browser rejects the
					// pointerId.
					try {
						event.currentTarget.setPointerCapture(event.pointerId);
					} catch {
						// Handlers stay bound to this element; the drag still
						// works while the pointer remains over it.
					}
				}
				const candidateStartSec =
					move.originalStartSec + pixelsToTime({ px: deltaPx, pixelsPerSecond });
				onMovePreview?.({
					clipId: clip.id,
					trackId: clip.trackId,
					candidateStartSec,
				});
				return;
			}

			const pan = panRef.current;
			if (pan && pan.pointerId === event.pointerId) {
				if (!pan.panning) {
					if (Math.abs(event.clientX - pan.startClientX) < MOVE_THRESHOLD_PX) return;
					pan.panning = true;
					pan.lastClientX = event.clientX;
					try {
						event.currentTarget.setPointerCapture(event.pointerId);
					} catch {
						// Best-effort, same as above.
					}
					return;
				}
				onPanBy?.({ deltaPx: event.clientX - pan.lastClientX });
				pan.lastClientX = event.clientX;
			}
		},
		[clip.id, clip.trackId, pixelsPerSecond, onMovePreview, onPanBy, cancelLongPress],
	);

	const handleClipPointerEnd = useCallback(
		(event: React.PointerEvent) => {
			cancelLongPress();
			const pan = panRef.current;
			if (pan && pan.pointerId === event.pointerId) {
				panRef.current = null;
			}
			const move = moveRef.current;
			if (!move || move.pointerId !== event.pointerId) return;
			moveRef.current = null;
			if (move.moving) {
				onMoveEnd?.({ clipId: clip.id, trackId: clip.trackId });
			}
		},
		[clip.id, clip.trackId, onMoveEnd, cancelLongPress],
	);

	const beginTrim = useCallback(
		(edge: TrimEdge) => (event: React.PointerEvent) => {
			event.stopPropagation();
			// Capture is best-effort: it keeps pointermove events routed to this
			// handle even once the finger/cursor drags outside its (deliberately
			// small) hit area. It must NOT gate the rest of this handler —
			// `setPointerCapture` throws `NotFoundError` for a pointerId the
			// browser doesn't consider "active" (observed directly this session
			// testing via both a real Chrome mouse drag and a dispatched
			// PointerEvent — either can hit this depending on how the input was
			// produced); an uncaught throw here used to abort every line below
			// it, silently disabling trim entirely. Confirmed fixed: re-tested
			// the same drag afterward and the clip's start/width updated live.
			try {
				event.currentTarget.setPointerCapture(event.pointerId);
			} catch {
				// Fall through — onPointerMove is still bound to this element and
				// will keep working as long as the pointer stays over it.
			}
			onSelect({ clipId: clip.id });
			setTrimEdge(edge);
			dragRef.current = {
				edge,
				pointerId: event.pointerId,
				startClientX: event.clientX,
				originalBoundarySec:
					edge === "start" ? effectiveStartSec : effectiveStartSec + effectiveDurationSec,
				wasSnapped: false,
			};
		},
		[clip.id, effectiveStartSec, effectiveDurationSec, onSelect],
	);

	const onTrimPointerMove = useCallback(
		(event: React.PointerEvent) => {
			const drag = dragRef.current;
			if (!drag || drag.pointerId !== event.pointerId) return;

			const deltaPx = event.clientX - drag.startClientX;
			const deltaSec = pixelsToTime({ px: deltaPx, pixelsPerSecond });
			const rawCandidate = drag.originalBoundarySec + deltaSec;

			const lowerBound =
				drag.edge === "start" ? minStartBoundSec : effectiveStartSec + MIN_CLIP_DURATION_SEC;
			const upperBound =
				drag.edge === "start"
					? effectiveStartSec + effectiveDurationSec - MIN_CLIP_DURATION_SEC
					: maxEndBoundSec;
			const clamped = Math.min(upperBound, Math.max(lowerBound, rawCandidate));

			const { snappedSec, target } = resolveSnap({
				candidateSec: clamped,
				targets: snapTargets,
				thresholdSec: snapThresholdSec,
			});

			if (target && !drag.wasSnapped) hapticTick();
			drag.wasSnapped = target !== null;

			onTrimPreview({
				clipId: clip.id,
				trackId: clip.trackId,
				edge: drag.edge,
				boundarySec: snappedSec,
			});
		},
		[
			clip.id,
			pixelsPerSecond,
			minStartBoundSec,
			maxEndBoundSec,
			effectiveStartSec,
			effectiveDurationSec,
			snapTargets,
			snapThresholdSec,
			onTrimPreview,
		],
	);

	const onTrimPointerEnd = useCallback(
		(event: React.PointerEvent) => {
			const drag = dragRef.current;
			if (!drag || drag.pointerId !== event.pointerId) return;
			// Re-derive the final boundary from the same math as the last move
			// (the caller already applied the live preview; commit re-fires
			// with the same value it last previewed via onTrimPreview, so we
			// just signal "done" here by echoing effective* which the parent
			// has already updated to the previewed value).
			const boundarySec =
				drag.edge === "start" ? effectiveStartSec : effectiveStartSec + effectiveDurationSec;
			onTrimCommit({
				clipId: clip.id,
				trackId: clip.trackId,
				edge: drag.edge,
				boundarySec,
			});
			dragRef.current = null;
			setTrimEdge(null);
		},
		[clip.id, clip.trackId, effectiveStartSec, effectiveDurationSec, onTrimCommit],
	);

	/**
	 * Move a trim boundary by an absolute target, clamped to the same limits the
	 * pointer drag uses (D-047). Commits exactly one undoable step per call, so
	 * every Arrow press is one undo away - same as a drag gesture being one step.
	 */
	const setTrimBoundary = useCallback(
		(edge: TrimEdge, targetSec: number) => {
			const lowerBound =
				edge === "start"
					? minStartBoundSec
					: effectiveStartSec + MIN_CLIP_DURATION_SEC;
			const upperBound =
				edge === "start"
					? effectiveStartSec + effectiveDurationSec - MIN_CLIP_DURATION_SEC
					: maxEndBoundSec;
			const current =
				edge === "start"
					? effectiveStartSec
					: effectiveStartSec + effectiveDurationSec;
			// A clip already shorter than MIN_CLIP_DURATION_SEC has lower > upper;
			// clamping would then return upper and move the boundary BACKWARDS past
			// the source in-point. Refuse instead of clamping (D-056).
			if (lowerBound > upperBound) return;
			const next = Math.min(upperBound, Math.max(lowerBound, targetSec));
			if (Math.abs(next - current) < 1e-6) return;

			onTrimPreview({
				clipId: clip.id,
				trackId: clip.trackId,
				edge,
				boundarySec: next,
			});
			onTrimCommit({
				clipId: clip.id,
				trackId: clip.trackId,
				edge,
				boundarySec: next,
			});
		},
		[
			clip.id,
			clip.trackId,
			minStartBoundSec,
			maxEndBoundSec,
			effectiveStartSec,
			effectiveDurationSec,
			onTrimPreview,
			onTrimCommit,
		],
	);

	/**
	 * Keyboard operation for the trim handles (D-047, WCAG 2.1.1).
	 *
	 * These are focusable `role="slider"` handles, so they have to answer the
	 * arrow keys, Home and End. Before this the handles took focus and ignored
	 * every key, and TalkBack's adjust gesture had no handler behind it either.
	 */
	const onTrimKeyDown = useCallback(
		(edge: TrimEdge) => (event: React.KeyboardEvent<HTMLDivElement>) => {
			const current =
				edge === "start"
					? effectiveStartSec
					: effectiveStartSec + effectiveDurationSec;
			const step = event.shiftKey
				? KEYBOARD_TRIM_STEP_COARSE_SEC
				: KEYBOARD_TRIM_STEP_FINE_SEC;
			const lowerBound =
				edge === "start"
					? minStartBoundSec
					: effectiveStartSec + MIN_CLIP_DURATION_SEC;
			const upperBound =
				edge === "start"
					? effectiveStartSec + effectiveDurationSec - MIN_CLIP_DURATION_SEC
					: maxEndBoundSec;

			let target: number;
			switch (event.key) {
				case "ArrowLeft":
				case "ArrowDown":
					target = current - step;
					break;
				case "ArrowRight":
				case "ArrowUp":
					target = current + step;
					break;
				case "Home":
					target = lowerBound;
					break;
				case "End":
					target = upperBound;
					break;
				default:
					return;
			}

			// The timeline also listens for keys (nudge/seek); a trim handle owns them.
			event.preventDefault();
			event.stopPropagation();
			setTrimBoundary(edge, target);
		},
		[
			effectiveStartSec,
			effectiveDurationSec,
			minStartBoundSec,
			maxEndBoundSec,
			setTrimBoundary,
		],
	);

	const durationLabel = formatClipDuration({ durationSec: effectiveDurationSec });
	const highlighted = isSelected || Boolean(isInSelection);

	return (
		<div
			className={`cc-timeline__clip cc-timeline__clip--${clip.kind}${highlighted ? " cc-timeline__clip--selected" : ""}`}
			style={{ left: leftPx, width: widthPx }}
			onPointerDown={handleClipPointerDown}
			onPointerMove={handleClipPointerMove}
			onPointerUp={handleClipPointerEnd}
			onPointerCancel={handleClipPointerEnd}
		>
			{/* D-033 (WebView 159): the clip is an aria-pressed toggle (Android
			    ToggleButton) whose node text is the concatenated text of its
			    descendants. It carries NO aria-label and NO aria-labelledby —
			    both leave the node unnamed on Chromium 159 — and the trim
			    handles, keyframe buttons and trim readout are SIBLINGS of the
			    toggle, never descendants: a nested role=slider leaks its value
			    text ("0.00 seconds") into the toggle's accessible name. */}
			<div
				className="cc-timeline__clip-toggle"
				role="button"
				tabIndex={0}
				aria-pressed={highlighted}
			>
				{(clip.kind === "video" || clip.kind === "image") && (
					<ClipFilmstrip
						clip={clip}
						widthPx={widthPx}
						pixelsPerSecond={pixelsPerSecond}
						viewStartSec={viewStartSec}
						viewEndSec={viewEndSec}
						effectiveStartSec={effectiveStartSec}
						effectiveDurationSec={effectiveDurationSec}
					/>
				)}
				{clip.kind === "audio" && clip.waveformPeaks && (
					<AudioWaveformMini
						peaks={clip.waveformPeaks}
						widthPx={widthPx}
						heightPx={TRACK_HEIGHT_PX - 4}
					/>
				)}
				<span className="cc-timeline__clip-label">{clip.name}</span>
				<span className="cc-sr-only">
					{durationLabel}
					{highlighted ? ", selected" : ""}
				</span>
			</div>
			{isSelected && trimEdge && (
				<span
					className="cc-timeline__trim-readout"
					style={{ left: trimEdge === "start" ? 0 : widthPx }}
				>
					{durationLabel}
				</span>
			)}
			{clip.keyframes?.map((kf) => {
				const kfLeftPx = timeToPixels({ timeSec: kf.timeSec, pixelsPerSecond });
				if (kfLeftPx < 0 || kfLeftPx > widthPx) return null;
				return (
					<button
						type="button"
						key={kf.id}
						className="cc-timeline__keyframe-diamond"
						style={{ left: kfLeftPx }}
						onPointerDown={(event) => {
							event.stopPropagation();
							onKeyframeTap?.({ clipId: clip.id, keyframeId: kf.id });
						}}
					>
						<span className="cc-sr-only">{`Keyframe at ${kf.timeSec.toFixed(2)}s`}</span>
					</button>
				);
			})}
			{isSelected && (
				<>
					<div
						className="cc-timeline__clip-handle cc-timeline__clip-handle--start"
						onPointerDown={beginTrim("start")}
						onPointerMove={onTrimPointerMove}
						onPointerUp={onTrimPointerEnd}
						onPointerCancel={onTrimPointerEnd}
						onKeyDown={onTrimKeyDown("start")}
						role="slider"
						aria-label="Trim clip start"
						aria-orientation="horizontal"
						aria-valuemin={minStartBoundSec}
						aria-valuemax={
							effectiveStartSec + effectiveDurationSec - MIN_CLIP_DURATION_SEC
						}
						aria-valuenow={effectiveStartSec}
						aria-valuetext={`Start ${effectiveStartSec.toFixed(2)} seconds`}
						tabIndex={0}
					>
						<div className="cc-timeline__clip-handle-grip" />
						{/* D-033: a role=slider needs BOTH aria-label and a real
						    text child on WebView 159; aria-labelledby leaves the
						    SeekBar unnamed there. The value text names the edge so
						    the two handles never sound identical (D-047). */}
						<span className="cc-sr-only">Trim clip start</span>
					</div>
					<div
						className="cc-timeline__clip-handle cc-timeline__clip-handle--end"
						onPointerDown={beginTrim("end")}
						onPointerMove={onTrimPointerMove}
						onPointerUp={onTrimPointerEnd}
						onPointerCancel={onTrimPointerEnd}
						onKeyDown={onTrimKeyDown("end")}
						role="slider"
						aria-label="Trim clip end"
						aria-orientation="horizontal"
						aria-valuemin={effectiveStartSec + MIN_CLIP_DURATION_SEC}
						aria-valuemax={maxEndBoundSec}
						aria-valuenow={effectiveStartSec + effectiveDurationSec}
						aria-valuetext={`End ${(effectiveStartSec + effectiveDurationSec).toFixed(2)} seconds`}
						tabIndex={0}
					>
						<div className="cc-timeline__clip-handle-grip" />
						<span className="cc-sr-only">Trim clip end</span>
					</div>
				</>
			)}
		</div>
	);
}

function ClipFilmstrip({
	clip,
	widthPx,
	pixelsPerSecond,
	viewStartSec,
	viewEndSec,
	effectiveStartSec,
	effectiveDurationSec,
}: {
	clip: TimelineClipVM;
	widthPx: number;
	pixelsPerSecond: number;
	viewStartSec: number;
	viewEndSec: number;
	effectiveStartSec: number;
	effectiveDurationSec: number;
}) {
	const slotIntervalSec = thumbnailSlotIntervalSec({
		pixelsPerSecond,
		targetThumbWidthPx: TARGET_THUMB_WIDTH_PX,
	});
	// Clip-relative visible window — only generate/render slots actually
	// on-screen (plan M7 item 8: virtualize thumbnail rendering).
	const clipVisibleStartSec = Math.max(0, viewStartSec - effectiveStartSec);
	const clipVisibleEndSec = Math.min(
		effectiveDurationSec,
		viewEndSec - effectiveStartSec,
	);
	const slots = visibleThumbnailSlots({
		clipDurationSec: effectiveDurationSec,
		slotIntervalSec,
		clipVisibleStartSec,
		clipVisibleEndSec,
	});
	const slotWidthPx = Math.max(
		1,
		timeToPixels({ timeSec: slotIntervalSec, pixelsPerSecond }),
	);

	return (
		<div className="cc-timeline__clip-thumbnails" style={{ width: widthPx }}>
			{slots.map((slotSec) => (
				<div
					key={slotSec}
					style={{
						position: "absolute",
						left: timeToPixels({ timeSec: slotSec, pixelsPerSecond }),
					}}
				>
					<FilmstripThumbnail
						widthPx={slotWidthPx}
						realUri={nearestThumbnailUri({ frames: clip.thumbnails, slotSec })}
						colorHue={clip.colorHue}
						slotSec={slotSec}
					/>
				</div>
			))}
		</div>
	);
}

export function formatClipDuration({ durationSec }: { durationSec: number }): string {
	const clamped = Math.max(0, durationSec);
	const minutes = Math.floor(clamped / 60);
	const seconds = clamped % 60;
	if (minutes > 0) {
		return `${minutes}:${seconds.toFixed(1).padStart(4, "0")}`;
	}
	return `${seconds.toFixed(1)}s`;
}
