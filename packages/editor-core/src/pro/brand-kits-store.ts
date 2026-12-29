/**
 * Brand-kit persistence.
 *
 * Storage is injected, so the same code runs against localStorage on device and
 * an in-memory fake in tests. Parsing is defensive on purpose: kits are the one
 * thing a Pro user creates, and a corrupt or older blob must degrade to "no
 * kits" rather than taking the Pro screen (or the app) down with it.
 */
import { type BrandKit, isValidBrandKit } from "@/pro/brand-kit";

export const BRAND_KITS_SCHEMA = 1;

export type BrandKitsBlob = {
	schema: number;
	kits: BrandKit[];
};

export type BrandKitsStorage = {
	read: () => string | null;
	write: (value: string) => void;
};

const MAX_KITS = 50;

function isKit(value: unknown): value is BrandKit {
	if (typeof value !== "object" || value === null) return false;
	const kit = value as Partial<BrandKit>;
	return (
		typeof kit.id === "string" &&
		kit.id.length > 0 &&
		typeof kit.name === "string" &&
		typeof kit.fontFamily === "string" &&
		typeof kit.color === "string" &&
		isValidBrandKit({
			name: kit.name,
			fontFamily: kit.fontFamily,
			color: kit.color,
		}) &&
		(kit.backgroundColor === null || typeof kit.backgroundColor === "string") &&
		typeof kit.createdAt === "number" &&
		typeof kit.updatedAt === "number"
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
		if (kits.length >= MAX_KITS) break;
	}
	return kits;
}

export function serializeBrandKits(kits: BrandKit[]): string {
	const blob: BrandKitsBlob = { schema: BRAND_KITS_SCHEMA, kits };
	return JSON.stringify(blob);
}

export function createBrandKitStore(storage: BrandKitsStorage) {
	let kits = parseBrandKits(safeRead(storage));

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
		} catch {
			// Full or unavailable storage: keep the in-memory list for this session.
		}
		return kits;
	}

	return {
		list: (): BrandKit[] => kits,
		reload(): BrandKit[] {
			kits = parseBrandKits(safeRead(storage));
			return kits;
		},
		/** Create or replace by id, most recent first. */
		save(kit: BrandKit): BrandKit[] {
			const others = kits.filter((existing) => existing.id !== kit.id);
			return commit([kit, ...others].slice(0, MAX_KITS));
		},
		rename({ id, name, now }: { id: string; name: string; now: number }): BrandKit[] {
			const target = kits.find((kit) => kit.id === id);
			if (!target) return kits;
			const updated: BrandKit = { ...target, name: name.trim(), updatedAt: now };
			if (!isValidBrandKit(updated)) return kits;
			return commit(kits.map((kit) => (kit.id === id ? updated : kit)));
		},
		remove(id: string): BrandKit[] {
			return commit(kits.filter((kit) => kit.id !== id));
		},
	};
}

export type BrandKitStore = ReturnType<typeof createBrandKitStore>;
