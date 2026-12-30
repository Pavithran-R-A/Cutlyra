/**
 * Runtime readiness check for the features Pro sells.
 *
 * Pro must never be purchasable when the thing it unlocks cannot work on this
 * device. The only premium feature today is brand kits, so this runs a tiny
 * domain self-test of the kit projection AND a storage round-trip probe. If
 * either fails, `ProPanel` disables "Unlock Pro" and explains why; Restore
 * stays available so an existing owner is never locked out.
 */
import {
	applyBrandKit,
	brandKitDiffKeys,
	brandKitPatch,
	createBrandKit,
} from "@/pro/brand-kit";

export type ProFeatureReadiness = {
	ready: boolean;
	reason: "brand_kit_self_test_failed" | "brand_kit_storage_unavailable" | null;
};

export function checkProFeatureReadiness({
	storageProbe,
}: {
	/** Must write, read back and remove a temporary value; return true only on success. */
	storageProbe: () => boolean;
}): ProFeatureReadiness {
	try {
		const kit = createBrandKit({
			id: "readiness-check",
			name: "Readiness",
			fontFamily: "Inter",
			color: "#f2c14e",
			backgroundColor: "#1b1b1b",
			now: 1,
		});
		const before = {
			content: "Sample",
			fontFamily: "Inter",
			color: "#111111",
			"background.enabled": false,
			"background.color": "#000000",
		};
		const after = applyBrandKit({ params: before, kit });
		const patch = brandKitPatch({ kit });
		if (brandKitDiffKeys({ before, after }).length > 0) {
			return { ready: false, reason: "brand_kit_self_test_failed" };
		}
		if (
			after.fontFamily !== kit.fontFamily ||
			after.color !== kit.color ||
			after["background.enabled"] !== true ||
			after["background.color"] !== "#1b1b1b" ||
			patch.fontFamily !== kit.fontFamily ||
			patch.color !== kit.color
		) {
			return { ready: false, reason: "brand_kit_self_test_failed" };
		}
	} catch {
		return { ready: false, reason: "brand_kit_self_test_failed" };
	}

	let storageReady = false;
	try {
		storageReady = storageProbe() === true;
	} catch {
		storageReady = false;
	}
	if (!storageReady) {
		return { ready: false, reason: "brand_kit_storage_unavailable" };
	}
	return { ready: true, reason: null };
}
