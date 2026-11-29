/**
 * Pure helper: compute the target time (in seconds) after stepping the
 * playhead one frame in the given direction. Clamps to [0, totalSec].
 *
 * Deliberately dependency-free so it can be unit-tested without an
 * EditorCore or a WASM time helper.
 */
export function stepFrameSeconds({
	currentSec,
	totalSec,
	fps,
	direction,
}: {
	currentSec: number;
	totalSec: number;
	fps: number;
	direction: "forward" | "backward";
}): number {
	const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 30;
	const frameSec = 1 / safeFps;
	const delta = direction === "forward" ? frameSec : -frameSec;
	const next = currentSec + delta;
	if (!Number.isFinite(totalSec) || totalSec < 0) {
		return next < 0 ? 0 : next;
	}
	if (next < 0) return 0;
	if (next > totalSec) return totalSec;
	return next;
}
