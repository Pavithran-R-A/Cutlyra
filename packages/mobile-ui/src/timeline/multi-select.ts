/**
 * Multi-selection bookkeeping for the mobile timeline.
 *
 * The engine already models a selection as an ordered `ElementRef[]`
 * (`SelectionManager.getSelectedElements`), and every batch verb
 * (`deleteSelected`, `duplicateSelected`) takes that array. What was missing
 * was an answer to "does this tap add to the selection or replace it?" — these
 * two pure helpers keep that rule in one place so the shell and the strip
 * cannot disagree about which clips are highlighted.
 */
import type { ElementRef } from "@cutlyra/editor-core/timeline";

export function isSameElementRef({
	ref,
	other,
}: {
	ref: ElementRef;
	other: ElementRef;
}): boolean {
	return ref.trackId === other.trackId && ref.elementId === other.elementId;
}

/**
 * Add the ref when absent, remove it when present.
 *
 * Order is preserved (authored order stays readable in the batch bar) and a
 * repeat tap can empty the selection — that is the caller's cue to leave
 * multi-select mode, not something to paper over by refusing to deselect.
 */
export function toggleRefInSelection({
	refs,
	ref,
}: {
	refs: readonly ElementRef[];
	ref: ElementRef;
}): ElementRef[] {
	const index = refs.findIndex((candidate) => isSameElementRef({ ref: candidate, other: ref }));
	if (index === -1) return [...refs, ref];
	return refs.filter((_, i) => i !== index);
}

/** Membership test the strip uses for its highlight. */
export function isRefSelected({
	refs,
	ref,
}: {
	refs: readonly ElementRef[];
	ref: ElementRef;
}): boolean {
	return refs.some((candidate) => isSameElementRef({ ref: candidate, other: ref }));
}
