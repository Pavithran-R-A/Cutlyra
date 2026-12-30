/**
 * Brand kits: the first Pro feature. A kit is a named set of text styling
 * defaults that can be applied to any text element, so a creator can keep a
 * consistent look across projects without re-picking colours and fonts.
 *
 * The kit only ever writes keys that already exist on a text element's params,
 * so applying one is a normal edit: it goes through the timeline update path,
 * is undoable, and cannot corrupt an element it does not understand.
 */

import { getLocallyAvailableFonts } from "@/fonts/local-fonts";
import type { ParamValues } from "@/params";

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

/** The editable fields of a kit, shared by the create and edit forms. */
export type BrandKitDraft = {
	name: string;
	fontFamily: string;
	color: string;
	backgroundColor: string | null;
};

/** The param keys a kit is allowed to write. Anything else is ignored. */
export const BRAND_KIT_PARAM_KEYS = [
	"fontFamily",
	"color",
	"background.enabled",
	"background.color",
] as const;

export type BrandKitParams = Record<string, unknown>;

export const MAX_BRAND_KIT_NAME_LENGTH = 40;

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

export function isHexColor(value: string): boolean {
	return HEX_COLOR.test(value);
}

/**
 * User-facing validation for a kit draft. Returns `null` when the draft can be
 * saved. Kept in one place so the form and the store cannot disagree about what
 * a valid kit is.
 */
export function brandKitValidationError(draft: BrandKitDraft): string | null {
	const name = draft.name.trim();
	if (name.length === 0 || name.length > MAX_BRAND_KIT_NAME_LENGTH) {
		return `Enter a kit name (1-${MAX_BRAND_KIT_NAME_LENGTH} characters).`;
	}
	// Only fonts bundled with the app can be applied offline; anything else
	// silently falls back to the system face and would make a kit misleading.
	if (!getLocallyAvailableFonts().includes(draft.fontFamily)) {
		return "Choose a font bundled with Cutlyra.";
	}
	if (!isHexColor(draft.color)) {
		return "Use a 6-digit hex colour for the text, like #F2C14E.";
	}
	if (draft.backgroundColor !== null && !isHexColor(draft.backgroundColor)) {
		return "Use a 6-digit hex colour for the background, like #1B1B1B.";
	}
	return null;
}

/** Accept only what we can render: hex colours and a locally available font. */
export function isValidBrandKit(
	kit: Pick<BrandKit, "name" | "fontFamily" | "color"> & {
		backgroundColor?: string | null;
	},
): boolean {
	return (
		brandKitValidationError({
			name: kit.name,
			fontFamily: kit.fontFamily,
			color: kit.color,
			backgroundColor: kit.backgroundColor ?? null,
		}) === null
	);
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
	const cleanId = id.trim();
	if (cleanId.length === 0) {
		throw new Error("Invalid brand kit: an id is required");
	}
	if (!Number.isFinite(now)) {
		throw new Error("Invalid brand kit: a timestamp is required");
	}
	const draft: BrandKitDraft = {
		name: name.trim(),
		fontFamily,
		color,
		backgroundColor,
	};
	const error = brandKitValidationError(draft);
	if (error) {
		throw new Error(`Invalid brand kit: ${error}`);
	}
	return {
		id: cleanId,
		...draft,
		createdAt: now,
		updatedAt: now,
	};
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
