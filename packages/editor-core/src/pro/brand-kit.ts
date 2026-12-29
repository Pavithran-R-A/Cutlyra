/**
 * Brand kits: the first Pro feature. A kit is a named set of text styling
 * defaults that can be applied to any text element, so a creator can keep a
 * consistent look across projects without re-picking colours and fonts.
 *
 * The kit only ever writes keys that already exist on a text element's params,
 * so applying one is a normal edit: it goes through the timeline update path,
 * is undoable, and cannot corrupt an element it does not understand.
 */

export type BrandKit = {
	id: string;
	name: string;
	fontFamily: string;
	color: string;
	/** Optional background plate behind the text. */
	backgroundColor: string | null;
	createdAt: number;
	updatedAt: number;
};

/** The param keys a kit is allowed to write. Anything else is ignored. */
export const BRAND_KIT_PARAM_KEYS = [
	"fontFamily",
	"color",
	"background.enabled",
	"background.color",
] as const;

import type { ParamValues } from "@/params";

export type BrandKitParams = Record<string, unknown>;

const MAX_NAME_LENGTH = 40;

/** Accept only what we can render: hex colours and a sane font name. */
export function isValidBrandKit( kit: Pick<BrandKit, "name" | "fontFamily" | "color"> ): boolean {
	const name = kit.name.trim();
	if (name.length === 0 || name.length > MAX_NAME_LENGTH) return false;
	if (kit.fontFamily.trim().length === 0) return false;
	return /^#[0-9a-fA-F]{6}$/.test(kit.color);
}

export function createBrandKit({
	id,
	name,
	fontFamily,
	color,
	backgroundColor = null,
	now,
}: {
	id: string;
	name: string;
	fontFamily: string;
	color: string;
	backgroundColor?: string | null;
	now: number;
}): BrandKit {
	const kit: BrandKit = {
		id,
		name: name.trim(),
		fontFamily,
		color,
		backgroundColor,
		createdAt: now,
		updatedAt: now,
	};
	if (!isValidBrandKit(kit)) {
		throw new Error("Invalid brand kit: name, font and #rrggbb colour are required");
	}
	return kit;
}

/**
 * Pure projection: the params a text element must end up with for this kit.
 * Unknown params are preserved untouched, so applying a kit never drops
 * content, sizing or transforms.
 */
export function applyBrandKit({
	params,
	kit,
}: {
	params: BrandKitParams;
	kit: BrandKit;
}): BrandKitParams {
	const next: BrandKitParams = { ...params };
	next.fontFamily = kit.fontFamily;
	next.color = kit.color;
	if (kit.backgroundColor) {
		next["background.enabled"] = true;
		next["background.color"] = kit.backgroundColor;
	}
	return next;
}

/**
 * The patch form of a kit: exactly the param keys it owns, and nothing else.
 * Kept separate from `applyBrandKit` because the command layer needs a
 * `ParamValues` patch it can merge, not a projection it must re-narrow.
 */
export function brandKitPatch({ kit }: { kit: BrandKit }): ParamValues {
	const patch: ParamValues = { fontFamily: kit.fontFamily, color: kit.color };
	if (kit.backgroundColor) {
		patch["background.enabled"] = true;
		patch["background.color"] = kit.backgroundColor;
	}
	return patch;
}

/**
 * Only keys the kit owns may be written by a kit edit. Exposed so the command
 * layer can reject a diff that would touch anything else (a defensive check,
 * not a trust boundary: the editor is local).
 */
export function brandKitDiffKeys({
	before,
	after,
}: {
	before: BrandKitParams;
	after: BrandKitParams;
}): string[] {
	const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
	const changed: string[] = [];
	for (const key of keys) {
		if (before[key] !== after[key]) changed.push(key);
	}
	const allowed = new Set<string>(BRAND_KIT_PARAM_KEYS);
	return changed.filter((key) => !allowed.has(key));
}
