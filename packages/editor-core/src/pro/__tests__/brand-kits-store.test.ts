import { describe, expect, it } from "bun:test";
import { createBrandKit } from "@/pro/brand-kit";
import {
	createBrandKitStore,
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
});
