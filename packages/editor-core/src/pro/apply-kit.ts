/**
 * Applying a brand kit to the current selection.
 *
 * This is the seam between the Pro surface and the editor: it reads the real
 * selection, keeps only text elements, and dispatches ONE
 * `UpdateElementsCommand`. One command means one undo entry, so "apply kit"
 * behaves like any other edit (undo puts every selected clip back at once)
 * rather than like a special Pro-only mutation.
 *
 * Nothing here is gated on entitlement: the caller (the Pro panel) is what
 * decides whether the user may apply. Keeping the write ungated means the
 * editor can never end up in a Pro-only state that a lapsed entitlement would
 * strand the user in.
 */

import { UpdateElementsCommand } from "@/commands/timeline/element/update-elements";
import { EditorCore } from "@/core";
import { findTrackInSceneTracks, type ElementRef, type SceneTracks } from "@/timeline";

import { applyBrandKit, brandKitDiffKeys, brandKitPatch, type BrandKit } from "./brand-kit";

export type ApplyKitResult =
	| { status: "applied"; applied: number }
	| { status: "no-selection"; applied: 0 }
	| { status: "no-text-selection"; applied: 0 };

function resolveElement({ tracks, ref }: { tracks: SceneTracks; ref: ElementRef }) {
	const track = findTrackInSceneTracks({ tracks, trackId: ref.trackId });
	return track?.elements.find((element) => element.id === ref.elementId) ?? null;
}

/**
 * The selected clips that a kit can style. Used by the panel to decide whether
 * "Apply" is usable, so it must agree with `applyKitToSelection` exactly.
 */
export function selectedTextElementRefs({
	editor = EditorCore.getInstance(),
}: { editor?: EditorCore } = {}): ElementRef[] {
	const selected = editor.selection.getSelectedElements();
	if (selected.length === 0) return [];
	const tracks = editor.scenes.getActiveScene().tracks;
	return selected.filter((ref) => resolveElement({ tracks, ref })?.type === "text");
}

export function applyKitToSelection({
	kit,
	editor = EditorCore.getInstance(),
}: {
	kit: BrandKit;
	editor?: EditorCore;
}): ApplyKitResult {
	if (editor.selection.getSelectedElements().length === 0) {
		return { status: "no-selection", applied: 0 };
	}

	const tracks = editor.scenes.getActiveScene().tracks;
	const updates: Array<{
		trackId: string;
		elementId: string;
		patch: { params: Record<string, number | string | boolean> };
	}> = [];

	for (const ref of editor.selection.getSelectedElements()) {
		const element = resolveElement({ tracks, ref });
		if (!element || element.type !== "text") continue;

		const before = element.params;
		const after = applyBrandKit({ params: before, kit });
		// Defensive: if a projection ever touched a key the kit does not own,
		// skip that clip rather than write a surprise edit.
		if (brandKitDiffKeys({ before, after }).length > 0) continue;

		updates.push({
			trackId: ref.trackId,
			elementId: ref.elementId,
			patch: { params: { ...before, ...brandKitPatch({ kit }) } },
		});
	}

	if (updates.length === 0) return { status: "no-text-selection", applied: 0 };

	editor.command.execute({ command: new UpdateElementsCommand({ updates }) });
	return { status: "applied", applied: updates.length };
}
