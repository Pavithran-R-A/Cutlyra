import { describe, expect, it } from "bun:test";
import { PRO_PRODUCT_ID, type EntitlementCache, type StoreOutcome } from "@/pro/entitlements";
import { createProStore, type ProStorePort, type PurchaseStart } from "@/pro/pro-store";

const NOW = 1_800_000_000_000;

/** In-memory cache + scriptable store, so each test states its own store mood. */
function harness({
	initialCache = null,
	outcome = { kind: "ok", snapshot: { ownedProductIds: [], pendingProductIds: [], purchaseToken: null } } as StoreOutcome,
	outcomeAfterPurchase,
	purchaseResult = { kind: "started" } as PurchaseStart,
}: {
	initialCache?: EntitlementCache | null;
	outcome?: StoreOutcome;
	outcomeAfterPurchase?: StoreOutcome;
	purchaseResult?: PurchaseStart;
}) {
	let cache = initialCache;
	let purchasesStarted = 0;
	let queries = 0;
	const port: ProStorePort = {
		query: async () => {
			queries += 1;
			return purchasesStarted > 0 && outcomeAfterPurchase ? outcomeAfterPurchase : outcome;
		},
		purchase: async () => {
			purchasesStarted += 1;
			return purchaseResult;
		},
	};
	const store = createProStore({
		readCache: () => cache,
		writeCache: (next) => {
			cache = next;
		},
		port,
		now: () => NOW,
	});
	return {
		store,
		getCache: () => cache,
		getQueries: () => queries,
		getPurchases: () => purchasesStarted,
	};
}

const ownedOutcome: StoreOutcome = {
	kind: "ok",
	snapshot: { ownedProductIds: [PRO_PRODUCT_ID], pendingProductIds: [], purchaseToken: "tok-9" },
};

describe("Pro store", () => {
	it("starts from the cache without asking the store", () => {
		const { store } = harness({
			initialCache: { schema: 1, pro: true, source: "purchase", verifiedAt: NOW - 10, purchaseToken: "tok-1" },
		});
		expect(store.getState().pro).toBe(true);
		expect(store.getState().source).toBe("cache");
	});

	it("purchases, then confirms with the store and caches the answer", async () => {
		const h = harness({ outcomeAfterPurchase: ownedOutcome });
		expect(h.store.getState().pro).toBe(false);

		const afterBuy = await h.store.buy();
		expect(h.getPurchases()).toBe(1);
		expect(afterBuy.pro).toBe(true);
		expect(afterBuy.source).toBe("restore"); // truth comes from the store query
		expect(h.getCache()?.pro).toBe(true);
		expect(h.getCache()?.purchaseToken).toBe("tok-9");
	});

	it("restores after a reinstall from an empty cache", async () => {
		const h = harness({ initialCache: null, outcome: ownedOutcome });
		expect(h.store.getState().pro).toBe(false);
		const restored = await h.store.restore();
		expect(restored.pro).toBe(true);
		expect(h.getCache()?.pro).toBe(true);
	});

	it("keeps Pro when the store cannot be reached (offline)", async () => {
		const purchased = harness({ outcomeAfterPurchase: ownedOutcome });
		await purchased.store.buy();

		const offline = harness({
			initialCache: { schema: 1, pro: true, source: "purchase", verifiedAt: NOW, purchaseToken: "tok-9" },
			outcome: { kind: "offline", message: "no network" },
		});
		const state = await offline.store.refresh();
		expect(state.pro).toBe(true);
		expect(state.lastError).toBe("no network");
		expect(offline.getCache()?.pro).toBe(true);
	});

	it("keeps Pro when the store throws instead of answering", async () => {
		const store = createProStore({
			readCache: () => ({ schema: 1, pro: true, source: "purchase", verifiedAt: NOW, purchaseToken: "t" }),
			writeCache: () => undefined,
			port: {
				query: async () => {
					throw new Error("SERVICE_DISCONNECTED");
				},
				purchase: async () => ({ kind: "failed", message: "unused" }),
			},
			now: () => NOW,
		});
		const state = await store.refresh();
		expect(state.pro).toBe(true);
		expect(state.lastError).toBe("SERVICE_DISCONNECTED");
	});

	it("treats a pending purchase as neither owned nor a failure", async () => {
		const h = harness({
			purchaseResult: { kind: "pending" },
			outcomeAfterPurchase: {
				kind: "ok",
				snapshot: { ownedProductIds: [], pendingProductIds: [PRO_PRODUCT_ID], purchaseToken: null },
			},
		});
		const state = await h.store.buy();
		expect(state.pro).toBe(false);
		expect(state.pending).toBe(true);
	});

	it("survives a failed purchase without changing entitlement", async () => {
		const h = harness({ purchaseResult: { kind: "failed", message: "card declined" } });
		const state = await h.store.buy();
		expect(state.pro).toBe(false);
		expect(state.pending).toBe(false);
		expect(state.lastError).toBe("card declined");
	});

	it("survives an interrupted purchase (port throws mid-sheet)", async () => {
		const store = createProStore({
			readCache: () => null,
			writeCache: () => undefined,
			port: {
				query: async () => ({ kind: "error", message: "no answer" }),
				purchase: async () => {
					throw new Error("activity destroyed");
				},
			},
			now: () => NOW,
		});
		const state = await store.buy();
		expect(state.pro).toBe(false);
		expect(state.lastError).toBe("activity destroyed");
	});

	it("does not let a corrupt cache grant Pro", () => {
		const store = createProStore({
			readCache: () => {
				throw new Error("corrupt");
			},
			writeCache: () => undefined,
			port: { query: async () => ({ kind: "error", message: "x" }), purchase: async () => ({ kind: "started" }) },
			now: () => NOW,
		});
		expect(store.getState().pro).toBe(false);
	});

	it("revokes on a definitive not-owned answer and tells the user once", async () => {
		const h = harness({
			initialCache: { schema: 1, pro: true, source: "purchase", verifiedAt: NOW - 5, purchaseToken: "tok-9" },
			outcome: { kind: "ok", snapshot: { ownedProductIds: [], pendingProductIds: [], purchaseToken: null } },
		});
		const state = await h.store.refresh();
		expect(state.pro).toBe(false);
		expect(state.lastError).toContain("no longer active");
	});

	it("notifies subscribers only when something actually changed", async () => {
		const h = harness({ outcome: ownedOutcome });
		let calls = 0;
		const off = h.store.subscribe(() => {
			calls += 1;
		});
		await h.store.refresh();
		const afterFirst = calls;
		await h.store.refresh();
		expect(afterFirst).toBeGreaterThan(0);
		expect(calls).toBe(afterFirst);
		off();
	});

	it("treats a cancelled sheet as neutral: no error, no pending lock, no downgrade", async () => {
		const h = harness({ purchaseResult: { kind: "cancelled" } });
		const state = await h.store.buy();
		expect(state.pro).toBe(false);
		expect(state.pending).toBe(false);
		expect(state.lastError).toBeNull();
		expect(h.getQueries()).toBe(0);
	});

	it("clears a stale error when the user cancels a retry", async () => {
		const h = harness({ purchaseResult: { kind: "cancelled" } });
		await h.store.buy();
		const failed = harness({ purchaseResult: { kind: "failed", message: "declined" } });
		await failed.store.buy();
		// A fresh harness cannot cancel after failing with a fixed port result, so
		// drive the store directly with a scripted port.
		let call = 0;
		const store = createProStore({
			readCache: () => null,
			writeCache: () => undefined,
			port: {
				query: async () => ({ kind: "ok", snapshot: { ownedProductIds: [], pendingProductIds: [], purchaseToken: null } }),
				purchase: async () => {
					call += 1;
					return call === 1 ? { kind: "failed", message: "declined" } : { kind: "cancelled" };
				},
			},
			now: () => NOW,
		});
		expect((await store.buy()).lastError).toBe("declined");
		const afterCancel = await store.buy();
		expect(afterCancel.lastError).toBeNull();
		expect(afterCancel.pending).toBe(false);
	});

	it("clears the cached purchase token on a definitive not-owned answer", async () => {
		const h = harness({
			initialCache: { schema: 1, pro: true, source: "purchase", verifiedAt: NOW - 5, purchaseToken: "tok-9" },
			outcome: { kind: "ok", snapshot: { ownedProductIds: [], pendingProductIds: [], purchaseToken: null } },
		});
		expect(h.store.getToken()).toBe("tok-9");
		await h.store.refresh();
		expect(h.store.getState().pro).toBe(false);
		expect(h.store.getToken()).toBeNull();
		expect(h.getCache()?.purchaseToken).toBeNull();
	});

	it("never caches a token for a different product as the Pro token", async () => {
		const h = harness({
			outcome: { kind: "ok", snapshot: { ownedProductIds: ["cutlyra_tips"], pendingProductIds: [], purchaseToken: "other-token" } },
		});
		await h.store.refresh();
		expect(h.store.getState().pro).toBe(false);
		expect(h.store.getToken()).toBeNull();
		expect(h.getCache()?.purchaseToken).toBeNull();
	});

	it("does not let an older refresh answer revoke a newer owned answer", async () => {
		// Two refreshes in flight (startup + restore tap) may resolve out of
		// order; the stale one must not win.
		const deferred: { resolve?: (outcome: StoreOutcome) => void } = {};
		let calls = 0;
		const store = createProStore({
			readCache: () => null,
			writeCache: () => undefined,
			port: {
				query: () => {
					calls += 1;
					if (calls === 1) {
						return new Promise<StoreOutcome>((resolve) => {
							deferred.resolve = resolve;
						});
					}
					return Promise.resolve(ownedOutcome);
				},
				purchase: async () => ({ kind: "started" }),
			},
			now: () => NOW,
		});

		const slow = store.refresh(); // will answer "not owned" later
		const fast = store.refresh(); // answers "owned" now
		await fast;
		expect(store.getState().pro).toBe(true);

		deferred.resolve?.({
			kind: "ok",
			snapshot: { ownedProductIds: [], pendingProductIds: [], purchaseToken: null },
		});
		await slow;
		expect(store.getState().pro).toBe(true);
	});
});

describe("hydrate never costs a payer their Pro", () => {
	// Found by adversarial review of the brand-kit/Pro branch: hydrate() wrote
	// the cache back unconditionally, so a single failed read (storage busy,
	// quota, Safari private mode) persisted `pro:false` over a real purchase.
	it("keeps a stored entitlement when the cache read throws", () => {
		const stored: EntitlementCache = {
			schema: 1,
			pro: true,
			source: "purchase",
			verifiedAt: NOW - 1000,
			purchaseToken: "tok-1",
		};
		let cache: EntitlementCache | null = stored;
		let reads = 0;
		const store = createProStore({
			readCache: () => {
				reads += 1;
				// createProStore reads once at construction; hydrate is the second read.
				if (reads > 1) throw new Error("transient storage failure");
				return cache;
			},
			writeCache: (next) => {
				cache = next;
			},
			port: {
				query: async () => ({ kind: "offline", message: "no network" }),
				purchase: async () => ({ kind: "cancelled" }),
			},
		});

		const after = store.hydrate();

		expect(after.pro).toBe(true);
		expect(cache?.pro).toBe(true);
	});

	it("does not downgrade a live entitlement when the persisted cache is missing", () => {
		// The cache write after a verified purchase can fail (full storage). A
		// later re-mount must not treat "nothing written" as "not owned": the
		// store answered, and only a new authoritative answer may revoke.
		const store = createProStore({
			readCache: () => null,
			writeCache: () => {
				throw new Error("storage full");
			},
			port: {
				query: async () => ({
					kind: "ok",
					snapshot: {
						ownedProductIds: [PRO_PRODUCT_ID],
						pendingProductIds: [],
						purchaseToken: "tok-2",
					},
				}),
				purchase: async () => ({ kind: "started" }),
			},
		});

		return store.refresh().then(() => {
			expect(store.getState().pro).toBe(true);
			store.hydrate();
			expect(store.getState().pro).toBe(true);
		});
	});
});
