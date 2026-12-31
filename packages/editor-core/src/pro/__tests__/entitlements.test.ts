import { describe, expect, it } from "bun:test";
import {
	cacheToState,
	canUseProFeature,
	INITIAL_PRO_STATE,
	isStoreUnavailable,
	markFailure,
	markPending,
	markPurchased,
	PRO_PRODUCT_ID,
	reduceStoreOutcome,
	stateToCache,
} from "@/pro/entitlements";

const NOW = 1_800_000_000_000;
const otherProduct = "cutlyra_tips";

function owned(ids: string[] = [PRO_PRODUCT_ID]) {
	return {
		kind: "ok" as const,
		snapshot: { ownedProductIds: ids, pendingProductIds: [], purchaseToken: "tok-1" },
	};
}

describe("Pro entitlement state", () => {
	it("grants Pro on a completed purchase", () => {
		const state = markPurchased({ state: INITIAL_PRO_STATE, now: NOW });
		expect(state.pro).toBe(true);
		expect(state.source).toBe("purchase");
		expect(canUseProFeature(state)).toBe(true);
	});

	it("restores an entitlement the store reports as owned", () => {
		// A reinstall starts with no cache at all.
		const state = reduceStoreOutcome({
			state: cacheToState({ cache: null }),
			outcome: owned(),
			now: NOW,
		});
		expect(state.pro).toBe(true);
		expect(state.source).toBe("restore");
		expect(state.verifiedAt).toBe(NOW);
	});

	it("keeps Pro after a reinstall once the cache is read back", () => {
		const purchased = markPurchased({ state: INITIAL_PRO_STATE, now: NOW });
		const cache = stateToCache({ state: purchased, token: "tok-1" });
		// Same process restart: the cached answer is used before the store answers.
		const restored = cacheToState({ cache });
		expect(restored.pro).toBe(true);
		expect(restored.source).toBe("cache");
	});

	it("does not treat a different product as Pro", () => {
		const state = reduceStoreOutcome({
			state: INITIAL_PRO_STATE,
			outcome: owned([otherProduct]),
			now: NOW,
		});
		expect(state.pro).toBe(false);
		expect(state.source).toBe("none");
	});

	it("survives an offline refresh without losing Pro", () => {
		const purchased = markPurchased({ state: INITIAL_PRO_STATE, now: NOW });
		const offline = reduceStoreOutcome({
			state: purchased,
			outcome: { kind: "offline", message: "no network" },
			now: NOW + 1000,
		});
		expect(offline.pro).toBe(true);
		expect(offline.source).toBe("purchase");
		expect(offline.lastError).toBe("no network");
		expect(offline.verifiedAt).toBe(NOW); // not refreshed: we learned nothing
	});

	it("survives a store error without losing Pro", () => {
		const purchased = markPurchased({ state: INITIAL_PRO_STATE, now: NOW });
		const failed = reduceStoreOutcome({
			state: purchased,
			outcome: { kind: "error", message: "SERVICE_DISCONNECTED" },
			now: NOW + 1,
		});
		expect(failed.pro).toBe(true);
		expect(failed.lastError).toBe("SERVICE_DISCONNECTED");
	});

	it("does not grant Pro while a purchase is pending", () => {
		const pending = markPending({ state: INITIAL_PRO_STATE, now: NOW });
		expect(pending.pro).toBe(false);
		expect(pending.pending).toBe(true);

		const stillPending = reduceStoreOutcome({
			state: INITIAL_PRO_STATE,
			outcome: {
				kind: "ok",
				snapshot: { ownedProductIds: [], pendingProductIds: [PRO_PRODUCT_ID], purchaseToken: null },
			},
			now: NOW + 5,
		});
		expect(stillPending.pro).toBe(false);
		expect(stillPending.pending).toBe(true);
	});

	it("never revokes Pro because of a pending transaction", () => {
		const purchased = markPurchased({ state: INITIAL_PRO_STATE, now: NOW });
		const pending = reduceStoreOutcome({
			state: purchased,
			outcome: {
				kind: "ok",
				snapshot: { ownedProductIds: [], pendingProductIds: [PRO_PRODUCT_ID], purchaseToken: null },
			},
			now: NOW + 10,
		});
		expect(pending.pro).toBe(true);
		expect(pending.pending).toBe(true);
	});

	it("revokes only on a definitive not-owned answer (refund)", () => {
		const purchased = markPurchased({ state: INITIAL_PRO_STATE, now: NOW });
		const refunded = reduceStoreOutcome({
			state: purchased,
			outcome: owned([]),
			now: NOW + 20,
		});
		expect(refunded.pro).toBe(false);
		expect(refunded.lastError).toContain("no longer active");
	});

	it("keeps an interrupted purchase non-fatal", () => {
		// User starts the flow, the sheet dies: pending is cleared, nothing loses Pro.
		const purchased = markPurchased({ state: INITIAL_PRO_STATE, now: NOW });
		const interrupted = markFailure({
			state: markPending({ state: purchased, now: NOW + 1 }),
			message: "Purchase was interrupted",
		});
		expect(interrupted.pro).toBe(true);
		expect(interrupted.pending).toBe(false);
		expect(interrupted.lastError).toBe("Purchase was interrupted");
	});

	it("ignores a cached non-entitlement on read", () => {
		const cached = stateToCache({ state: INITIAL_PRO_STATE, token: null });
		const state = cacheToState({ cache: cached });
		expect(state.pro).toBe(false);
		expect(state.verifiedAt).toBeNull();
	});

	it("rejects a cache whose schema or flag is not exactly right", () => {
		// The shape check lives in cacheToState, so a second caller cannot leak Pro.
		const wrongSchema = cacheToState({
			cache: { schema: 9, pro: true, source: "purchase", verifiedAt: NOW, purchaseToken: "t" },
		});
		expect(wrongSchema.pro).toBe(false);
		const wrongFlag = cacheToState({
			cache: { schema: 1, pro: "yes", source: "purchase", verifiedAt: NOW, purchaseToken: "t" },
		});
		expect(wrongFlag.pro).toBe(false);
		const wrongSource = cacheToState({
			cache: { schema: 1, pro: true, source: "none", verifiedAt: NOW, purchaseToken: "t" },
		});
		expect(wrongSource.pro).toBe(false);
	});

	it("keeps an unknown future cache schema from granting Pro", () => {
		const state = cacheToState({ cache: { schema: 1, pro: false, source: "none", verifiedAt: null, purchaseToken: null } });
		expect(state.pro).toBe(false);
	});
	describe("isStoreUnavailable", () => {
		it("recognises Play's code 3 preamble", () => {
			expect(isStoreUnavailable({ ...INITIAL_PRO_STATE, lastError: "3:Billing service unavailable on device." })).toBe(true);
		});

		it("recognises the message without a code", () => {
			expect(isStoreUnavailable({ ...INITIAL_PRO_STATE, lastError: "BILLING_UNAVAILABLE" })).toBe(true);
		});

		it("leaves ordinary errors alone", () => {
			expect(isStoreUnavailable({ ...INITIAL_PRO_STATE, lastError: "Network error. Please retry." })).toBe(false);
			expect(isStoreUnavailable({ ...INITIAL_PRO_STATE, lastError: "13:Internal" })).toBe(false);
			expect(isStoreUnavailable(INITIAL_PRO_STATE)).toBe(false);
		});

		it("recognises code 3 nested behind purchase prefixes and Billing 9's blocked-store copy", () => {
			expect(isStoreUnavailable({ ...INITIAL_PRO_STATE, lastError: "not_available:3:Billing service unavailable" })).toBe(true);
			expect(isStoreUnavailable({ ...INITIAL_PRO_STATE, lastError: "launch_failed:3:Play Store is blocked on this device." })).toBe(true);
		});

		it("never reports a missing store once Pro is active", () => {
			expect(
				isStoreUnavailable({ pro: true, source: "cache", pending: false, verifiedAt: NOW, lastError: "3:Billing service unavailable on device." }),
			).toBe(false);
		});
	});
});
