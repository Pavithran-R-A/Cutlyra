import { describe, expect, it } from "bun:test";
import { checkProFeatureReadiness } from "@/pro/feature-readiness";

describe("Pro feature readiness", () => {
	it("is ready when the brand-kit projection self-test and storage probe pass", () => {
		let probes = 0;
		const result = checkProFeatureReadiness({
			storageProbe: () => {
				probes += 1;
				return true;
			},
		});
		expect(result).toEqual({ ready: true, reason: null });
		expect(probes).toBe(1);
	});

	it("is not ready when brand-kit storage is unavailable", () => {
		expect(checkProFeatureReadiness({ storageProbe: () => false })).toEqual({
			ready: false,
			reason: "brand_kit_storage_unavailable",
		});
	});

	it("treats a throwing storage probe as unavailable instead of crashing the Pro screen", () => {
		expect(
			checkProFeatureReadiness({
				storageProbe: () => {
					throw new Error("SecurityError");
				},
			}),
		).toEqual({ ready: false, reason: "brand_kit_storage_unavailable" });
	});
});
