import type { TCanvasSize } from "@cutlyra/editor-core";

/**
 * Export resolution contract.
 *
 * A preset name, such as 720p, means the SHORT side of the output.
 * 720p on a wide canvas is 1600x720. 720p on a tall canvas is 720x1600.
 * 1080p on a 20:9 canvas is 2400x1080. The long side follows from the
 * project canvas aspect ratio. Aspect ratio is preserved.
 *
 * The preset is a sheet-local export choice. It must NOT rewrite the
 * project canvas. The canvas stays the preview size. The chosen size
 * goes to the EDL as `output.resolution`, and the native exporter
 * renders at that size (EdlToComposition Presentation pass). If the
 * sheet only showed the nearest preset and exported at the canvas size,
 * a 1920x864 canvas showed "720p" but produced 1920x864. That is the
 * defect this module prevents.
 */

export interface ResolutionOption {
	id: string;
	label: string;
	/** Short-side size in pixels. */
	shortSide: number;
}

export const RESOLUTION_OPTIONS: readonly ResolutionOption[] = [
	{ id: "480p", label: "480p", shortSide: 480 },
	{ id: "720p", label: "720p", shortSide: 720 },
	{ id: "1080p", label: "1080p", shortSide: 1080 },
	{ id: "4k", label: "4K", shortSide: 2160 },
];

function evenPositive(value: number): number {
	return Math.max(2, Math.round(value / 2) * 2);
}

/** The nearest preset to a canvas short side. Ties go to the lower preset. */
export function nearestResolutionOptionId({
	canvasSize,
	options = RESOLUTION_OPTIONS,
}: {
	canvasSize: TCanvasSize;
	options?: readonly ResolutionOption[];
}): string {
	const shortSide = Math.min(canvasSize.width, canvasSize.height);
	let bestId = options[0]?.id ?? "1080p";
	let bestDelta = Number.POSITIVE_INFINITY;
	for (const option of options) {
		const delta = Math.abs(option.shortSide - shortSide);
		if (delta < bestDelta) {
			bestId = option.id;
			bestDelta = delta;
		}
	}
	return bestId;
}

/**
 * The exact output size for a preset on a canvas. Short side equals the
 * preset size. The other side follows the canvas aspect ratio and is
 * rounded to an even number. Invalid canvas sizes fall back to the
 * canvas itself, so export never invents a size from broken data.
 */
export function resolutionForPreset({
	canvasSize,
	shortSide,
}: {
	canvasSize: TCanvasSize;
	shortSide: number;
}): TCanvasSize {
	const { width, height } = canvasSize;
	if (!(width > 0) || !(height > 0) || !(shortSide > 0)) {
		return { width, height };
	}
	const aspect = width / height;
	if (aspect >= 1) {
		return { width: evenPositive(shortSide * aspect), height: shortSide };
	}
	return { width: shortSide, height: evenPositive(shortSide / aspect) };
}

/** The exact output size for a preset id. Unknown ids fall back to the canvas. */
export function outputSizeForResolutionId({
	canvasSize,
	resolutionId,
	options = RESOLUTION_OPTIONS,
}: {
	canvasSize: TCanvasSize;
	resolutionId: string;
	options?: readonly ResolutionOption[];
}): TCanvasSize {
	const option = options.find((item) => item.id === resolutionId);
	if (!option) return { width: canvasSize.width, height: canvasSize.height };
	return resolutionForPreset({ canvasSize, shortSide: option.shortSide });
}
