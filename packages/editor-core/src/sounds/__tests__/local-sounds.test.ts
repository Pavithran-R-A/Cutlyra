/**
 * The bundled offline sound set: catalogue integrity plus the category
 * grouping and search the Audio panel runs over it.
 *
 * The panel is a thin view over these helpers, so the behaviour asserted here
 * is the behaviour the sheet shows: an empty query lists everything, a query
 * narrows across name/category/id without case mattering, and a category
 * filter composes with the query instead of replacing it.
 */

import { describe, expect, test } from "bun:test";
import {
	getLocalSounds,
	groupLocalSounds,
	localSoundCategories,
	searchLocalSounds,
	type LocalSound,
} from "@/sounds/local-sounds";

const sounds = getLocalSounds();

function sound(overrides: Partial<LocalSound> & { name: string }): LocalSound {
	return {
		id: overrides.name.toLowerCase().replace(/\s+/g, "-"),
		category: "Ambient",
		durationSeconds: 1,
		sourceUrl: "data:audio/wav;base64,AAAA",
		...overrides,
	};
}

describe("bundled local sound catalogue", () => {
	test("every entry has a unique id and real, playable content", () => {
		const ids = new Set(sounds.map((entry) => entry.id));
		expect(ids.size).toBe(sounds.length);
		expect(sounds.length).toBeGreaterThanOrEqual(8);
		for (const entry of sounds) {
			expect(entry.name.length).toBeGreaterThan(0);
			expect(entry.category.length).toBeGreaterThan(0);
			expect(entry.durationSeconds).toBeGreaterThan(0);
			// Zero-network: a self-contained WAV, never a URL that needs a host.
			expect(entry.sourceUrl.startsWith("data:audio/wav;base64,")).toBe(true);
		}
	});

	test("the catalogue spreads across the documented categories", () => {
		const categories = localSoundCategories({ sounds });
		expect(categories).toContain("Notification");
		expect(categories).toContain("Beat");
		expect(categories).toContain("Ambient");
		// First-appearance order, no duplicates.
		expect(new Set(categories).size).toBe(categories.length);
		expect(categories).toEqual([...new Set(sounds.map((entry) => entry.category))]);
	});

	test("the synthesized bytes are deterministic, so asset keys stay stable", () => {
		expect(getLocalSounds()[0]?.sourceUrl).toBe(sounds[0]?.sourceUrl);
	});
});

describe("localSoundCategories / groupLocalSounds", () => {
	test("grouping loses nothing and keeps the set's order inside a category", () => {
		const groups = groupLocalSounds({ sounds });
		const flattened = groups.flatMap((group) => group.sounds);
		expect(flattened).toHaveLength(sounds.length);
		// Grouping clusters by category, so the flattened order is not the
		// catalogue's — the same entries must still be there, exactly once.
		expect(new Set(flattened.map((entry) => entry.id))).toEqual(
			new Set(sounds.map((entry) => entry.id)),
		);
		for (const group of groups) {
			for (const entry of group.sounds) expect(entry.category).toBe(group.category);
			// Within a category the catalogue's own order survives.
			expect(group.sounds.map((entry) => entry.id)).toEqual(
				sounds
					.filter((entry) => entry.category === group.category)
					.map((entry) => entry.id),
			);
		}
	});

	test("an empty set groups to nothing", () => {
		expect(groupLocalSounds({ sounds: [] })).toEqual([]);
		expect(localSoundCategories({ sounds: [] })).toEqual([]);
	});
});

describe("searchLocalSounds", () => {
	test("an empty or whitespace query matches everything", () => {
		expect(searchLocalSounds({ sounds, query: "" })).toHaveLength(sounds.length);
		expect(searchLocalSounds({ sounds, query: "   " })).toHaveLength(sounds.length);
	});

	test("matches a name case-insensitively, on a substring", () => {
		const found = searchLocalSounds({ sounds: [sound({ name: "Soft Chime" })], query: "chime" });
		expect(found.map((entry) => entry.name)).toEqual(["Soft Chime"]);
	});

	test("matches a category and an id, not just a name", () => {
		const set = [
			sound({ id: "local-tick", name: "Tick Pop", category: "Interface" }),
			sound({ id: "local-hum", name: "Warm Hum", category: "Ambient" }),
		];
		expect(searchLocalSounds({ sounds: set, query: "interface" })).toHaveLength(1);
		expect(searchLocalSounds({ sounds: set, query: "local-tick" })).toHaveLength(1);
	});

	test("the category filter composes with the query instead of replacing it", () => {
		const set = [
			sound({ name: "Bell One", category: "Notification" }),
			sound({ name: "Bell Two", category: "Ambient" }),
			sound({ name: "Ping", category: "Notification" }),
		];
		expect(
			searchLocalSounds({ sounds: set, query: "bell", category: "Ambient" }).map(
				(entry) => entry.name,
			),
		).toEqual(["Bell Two"]);
		expect(
			searchLocalSounds({ sounds: set, query: "", category: "Notification" }).map(
				(entry) => entry.name,
			),
		).toEqual(["Bell One", "Ping"]);
		// `null` means every category.
		expect(searchLocalSounds({ sounds: set, query: "bell", category: null })).toHaveLength(2);
	});

	test("no match is an empty list, not the whole catalogue", () => {
		expect(searchLocalSounds({ sounds, query: "definitely-not-a-sound" })).toEqual([]);
	});
});
