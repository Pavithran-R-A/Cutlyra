import { describe, expect, it } from "bun:test";
import { createBrandKit } from "@/pro/brand-kit";
import {
	createBrandKitStore,
	MAX_BRAND_KITS,
	parseBrandKits,
	serializeBrandKits,
} from "@/pro/brand-kits-store";

const NOW = 1_800_000_000_000;

const kit = createBrandKit({
	id: "k1",
	name: "Aria",
	fontFamily: "Inter",
	color: "#f2c14e",
	now: NOW,
});

function fakeStorage(initial: string | null = null) {
	let raw = initial;
	return {
		read: () => raw,
		write: (value: string) => {
			raw = value;
		},
		get: () => raw,
	};
}

describe("brand kit persistence", () => {
	it("round-trips kits", () => {
		const storage = fakeStorage();
		const store = createBrandKitStore(storage);
		expect(store.list()).toEqual([]);
		store.save(kit);
		expect(store.list()).toHaveLength(1);
		// A fresh store over the same storage sees them: that is the reinstall case.
		const reopened = createBrandKitStore(storage);
		expect(reopened.list().map((k) => k.id)).toEqual(["k1"]);
	});

	it("migrates the first bare-array shape", () => {
		const legacy = JSON.stringify([kit]);
		expect(parseBrandKits(legacy).map((k) => k.id)).toEqual(["k1"]);
	});

	it("survives corrupt JSON and unknown schemas without throwing", () => {
		expect(parseBrandKits("{not json")).toEqual([]);
		expect(parseBrandKits(null)).toEqual([]);
		// A future schema is not interpreted: better no kits than wrong ones.
		expect(parseBrandKits(JSON.stringify({ schema: 99, kits: [kit] }))).toEqual([]);
	});

	it("drops entries that are not valid kits, and duplicate ids", () => {
		const raw = serializeBrandKits([
			kit,
			{ ...kit, id: "k1" },
			{ ...kit, id: "bad", color: "red" },
			{ ...kit, id: "nope", name: "" },
			// @ts-expect-error deliberately malformed for the parser
			{ id: "x" },
		]);
		const kits = parseBrandKits(raw);
		expect(kits.map((k) => k.id)).toEqual(["k1"]);
	});

	it("replaces by id rather than duplicating", () => {
		const store = createBrandKitStore(fakeStorage());
		store.save(kit);
		store.save({ ...kit, name: "Aria 2", updatedAt: NOW + 1 });
		expect(store.list()).toHaveLength(1);
		expect(store.list()[0].name).toBe("Aria 2");
	});

	it("renames, refuses an invalid rename, and removes", () => {
		const store = createBrandKitStore(fakeStorage());
		store.save(kit);
		expect(store.rename({ id: "k1", name: "Studio", now: NOW + 2 })[0].name).toBe("Studio");
		expect(store.rename({ id: "k1", name: "   ", now: NOW + 3 })[0].name).toBe("Studio");
		expect(store.remove("k1")).toEqual([]);
		expect(store.list()).toEqual([]);
	});

	it("keeps working when the storage write throws", () => {
		const store = createBrandKitStore({
			read: () => null,
			write: () => {
				throw new Error("quota");
			},
		});
		expect(() => store.save(kit)).not.toThrow();
		expect(store.list()).toHaveLength(1);
	});

	it("keeps working when the storage read throws", () => {
		const store = createBrandKitStore({
			read: () => {
				throw new Error("private mode");
			},
			write: () => undefined,
		});
		expect(store.list()).toEqual([]);
	});

	it("refuses to save an invalid kit instead of persisting corrupt data", () => {
		const storage = fakeStorage();
		const store = createBrandKitStore(storage);
		expect(store.save({ ...kit, color: "red" })).toEqual([]);
		expect(store.save({ ...kit, backgroundColor: "black" })).toEqual([]);
		expect(store.save({ ...kit, name: "   " })).toEqual([]);
		expect(store.save({ ...kit, fontFamily: "Georgia" })).toEqual([]);
		expect(store.save({ ...kit, id: "  " })).toEqual([]);
		store.save({ ...kit, createdAt: Number.NaN });
		expect(store.list()).toEqual([]);
		expect(storage.get()).toBeNull();
	});

	it("parses only kits with a valid background colour and drops bad entries", () => {
		const raw = serializeBrandKits([
			kit,
			{ ...kit, id: "bad-bg", backgroundColor: "transparent" },
			{ ...kit, id: "bad-font", fontFamily: "Comic Sans MS" },
		]);
		expect(parseBrandKits(raw).map((k) => k.id)).toEqual(["k1"]);
	});

	it("updates an existing kit in place and refuses invalid edits", () => {
		const store = createBrandKitStore(fakeStorage());
		store.save(kit);
		store.save({ ...kit, id: "k2", name: "Second" });
		const updated = store.update({
			id: "k1",
			name: "Renamed Studio",
			fontFamily: "Albert Sans",
			color: "#112233",
			backgroundColor: "#000000",
			now: NOW + 5,
		});
		expect(updated.map((k) => k.id)).toEqual(["k2", "k1"]);
		expect(updated[1]).toMatchObject({
			name: "Renamed Studio",
			fontFamily: "Albert Sans",
			color: "#112233",
			backgroundColor: "#000000",
			createdAt: NOW,
			updatedAt: NOW + 5,
		});
		// Invalid colour / background / name / font must leave the stored kit untouched.
		expect(store.update({ id: "k1", name: "X", fontFamily: "Inter", color: "nope", backgroundColor: null, now: NOW + 6 })[1].name).toBe("Renamed Studio");
		expect(store.update({ id: "k1", name: "X", fontFamily: "Inter", color: "#ffffff", backgroundColor: "#fff", now: NOW + 7 })[1].name).toBe("Renamed Studio");
		expect(store.update({ id: "k1", name: "  ", fontFamily: "Inter", color: "#ffffff", backgroundColor: null, now: NOW + 8 })[1].name).toBe("Renamed Studio");
		expect(store.update({ id: "k1", name: "X", fontFamily: "Georgia", color: "#ffffff", backgroundColor: null, now: NOW + 9 })[1].name).toBe("Renamed Studio");
		expect(store.update({ id: "missing", name: "X", fontFamily: "Inter", color: "#ffffff", backgroundColor: null, now: NOW + 9 })).toHaveLength(2);
	});

	it("caps at 50 kits by refusing new ones, never by deleting an existing kit", () => {
		const store = createBrandKitStore(fakeStorage());
		for (let i = 0; i < MAX_BRAND_KITS; i += 1) {
			store.save({ ...kit, id: `k-${i}`, name: `Kit ${i}` });
		}
		expect(store.list()).toHaveLength(MAX_BRAND_KITS);
		const before = store.list().map((k) => k.id);
		store.save({ ...kit, id: "overflow", name: "Overflow" });
		expect(store.list().map((k) => k.id)).toEqual(before);
		expect(store.list().some((k) => k.id === "k-49")).toBe(true);
		// Replacing an existing kit still works at the cap.
		store.save({ ...kit, id: "k-0", name: "Replaced" });
		expect(store.list()).toHaveLength(MAX_BRAND_KITS);
		expect(store.list().find((k) => k.id === "k-0")?.name).toBe("Replaced");
	});

	it("reports a failed write so the UI can tell the user the kit did not persist", () => {
		let fail = false;
		const store = createBrandKitStore({
			read: () => null,
			write: () => {
				if (fail) throw new Error("quota");
			},
		});
		store.save(kit);
		expect(store.lastWriteFailed()).toBe(false);
		fail = true;
		store.save({ ...kit, id: "k2", name: "Second" });
		expect(store.lastWriteFailed()).toBe(true);
		// In-memory list still has it for this session.
		expect(store.list()).toHaveLength(2);
		fail = false;
		store.remove("k2");
		expect(store.lastWriteFailed()).toBe(false);
	});
});
