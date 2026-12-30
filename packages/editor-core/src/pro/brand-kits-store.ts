/**
 * Brand-kit persistence.
 *
 * Storage is injected, so the same code runs against localStorage on device and
 * an in-memory fake in tests. Parsing is defensive on purpose: kits are the one
 * thing a Pro user creates, and a corrupt or older blob must degrade to "no
 * kits" rather than taking the Pro screen (or the app) down with it.
 */
import {
	type BrandKit,
	type BrandKitDraft,
	brandKitValidationError,
	isValidBrandKit,
} from "@/pro/brand-kit";

export const BRAND_KITS_SCHEMA = 1;

/** Upper bound on saved kits. Reaching it refuses new kits; it never drops old ones. */
export const MAX_BRAND_KITS = 50;

export type BrandKitsBlob = {
	schema: number;
	kits: BrandKit[];
};

export type BrandKitsStorage = {
	read: () => string | null;
	write: (value: string) => void;
};

function isKit(value: unknown): value is BrandKit {
	if (typeof value !== "object" || value === null) return false;
	const kit = value as Partial<BrandKit>;
	return (
		typeof kit.id === "string" &&
		kit.id.trim().length > 0 &&
		typeof kit.name === "string" &&
		typeof kit.fontFamily === "string" &&
		typeof kit.color === "string" &&
		(kit.backgroundColor === null || typeof kit.backgroundColor === "string") &&
		isValidBrandKit({
			name: kit.name,
			fontFamily: kit.fontFamily,
			color: kit.color,
			backgroundColor: kit.backgroundColor,
		}) &&
		typeof kit.createdAt === "number" &&
		Number.isFinite(kit.createdAt) &&
		typeof kit.updatedAt === "number" &&
		Number.isFinite(kit.updatedAt)
	);
}

/**
 * Parse whatever is on disk.
 *
 * Accepts the current envelope and a bare array (the first shape written by an
 * early build), and never throws.
 */
export function parseBrandKits(raw: string | null): BrandKit[] {
	if (!raw) return [];
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return [];
	}
	let list: unknown = [];
	if (Array.isArray(parsed)) {
		// First released shape: a bare array.
		list = parsed;
	} else if (typeof parsed === "object" && parsed !== null) {
		const blob = parsed as Partial<BrandKitsBlob>;
		// A newer schema may mean something else entirely: refuse rather than guess.
		if (blob.schema === BRAND_KITS_SCHEMA && Array.isArray(blob.kits)) {
			list = blob.kits;
		}
	}
	if (!Array.isArray(list)) return [];
	const seen = new Set<string>();
	const kits: BrandKit[] = [];
	for (const item of list) {
		if (!isKit(item)) continue;
		if (seen.has(item.id)) continue;
		seen.add(item.id);
		kits.push(item);
		if (kits.length >= MAX_BRAND_KITS) break;
	}
	return kits;
}

export function serializeBrandKits(kits: BrandKit[]): string {
	const blob: BrandKitsBlob = { schema: BRAND_KITS_SCHEMA, kits };
	return JSON.stringify(blob);
}

export function createBrandKitStore(storage: BrandKitsStorage) {
	let kits = parseBrandKits(safeRead(storage));
	let lastWriteFailed = false;

	function safeRead(target: BrandKitsStorage): string | null {
		try {
			return target.read();
		} catch {
			return null;
		}
	}

	function commit(next: BrandKit[]): BrandKit[] {
		kits = next;
		try {
			storage.write(serializeBrandKits(kits));
			lastWriteFailed = false;
		} catch {
			// Full or unavailable storage: keep the in-memory list for this session
			// and let the caller tell the user it did not persist.
			lastWriteFailed = true;
		}
		return kits;
	}

	return {
		list: (): BrandKit[] => kits,
		reload(): BrandKit[] {
			kits = parseBrandKits(safeRead(storage));
			lastWriteFailed = false;
			return kits;
		},
		/** True when the last mutation could not be written to storage. */
		lastWriteFailed: (): boolean => lastWriteFailed,
		/** Create or replace by id, most recent first. Invalid kits and a new kit past the cap are refused. */
		save(kit: BrandKit): BrandKit[] {
			if (!isKit(kit)) return kits;
			const existing = kits.some((candidate) => candidate.id === kit.id);
			if (!existing && kits.length >= MAX_BRAND_KITS) return kits;
			const others = kits.filter((candidate) => candidate.id !== kit.id);
			return commit([kit, ...others].slice(0, MAX_BRAND_KITS));
		},
		/** Edit an existing kit in place, preserving its id, createdAt and list position. */
		update({
			id,
			name,
			fontFamily,
			color,
			backgroundColor,
			now,
		}: BrandKitDraft & { id: string; now: number }): BrandKit[] {
			const target = kits.find((kit) => kit.id === id);
			if (!target) return kits;
			const draft: BrandKitDraft = {
				name: name.trim(),
				fontFamily,
				color,
				backgroundColor,
			};
			if (brandKitValidationError(draft) !== null) return kits;
			if (!Number.isFinite(now)) return kits;
			const updated: BrandKit = { ...target, ...draft, updatedAt: now };
			return commit(kits.map((kit) => (kit.id === id ? updated : kit)));
		},
		rename({ id, name, now }: { id: string; name: string; now: number }): BrandKit[] {
			const target = kits.find((kit) => kit.id === id);
			if (!target) return kits;
			const updated: BrandKit = { ...target, name: name.trim(), updatedAt: now };
			if (!isKit(updated)) return kits;
			return commit(kits.map((kit) => (kit.id === id ? updated : kit)));
		},
		remove(id: string): BrandKit[] {
			if (!kits.some((kit) => kit.id === id)) return kits;
			return commit(kits.filter((kit) => kit.id !== id));
		},
	};
}

export type BrandKitStore = ReturnType<typeof createBrandKitStore>;
