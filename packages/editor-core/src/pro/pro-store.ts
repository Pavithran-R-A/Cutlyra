/**
 * The glue between the Play Billing answer and the app's Pro state.
 *
 * Everything here is injected (clock, cache, store port) so the whole purchase
 * lifecycle can be tested without Android, and so the mobile shell only wires
 * real implementations in.
 */
import {
	cacheToState,
	type EntitlementCache,
	type ProState,
	PRO_PRODUCT_ID,
	reduceStoreOutcome,
	stateToCache,
	type StoreOutcome,
} from "@/pro/entitlements";

export type PurchaseStart =
	/** The sheet completed, or the account already owns the item; refresh to confirm. */
	| { kind: "started" }
	/** The store says the transaction is pending (slow card, approval). */
	| { kind: "pending" }
	/** The user closed the Play sheet. Neutral: not an error and never downgrades. */
	| { kind: "cancelled" }
	| { kind: "failed"; message: string };

export type ProStorePort = {
	/** Ask the store what this account owns right now. */
	query: () => Promise<StoreOutcome>;
	/** Open the purchase sheet for the Pro product. */
	purchase: (productId: string) => Promise<PurchaseStart>;
};

export type ProStoreDeps = {
	readCache: () => EntitlementCache | null;
	writeCache: (cache: EntitlementCache) => void;
	port: ProStorePort;
	now?: () => number;
};

export type ProStore = ReturnType<typeof createProStore>;

/**
 * Create the Pro store.
 *
 * Ordering matters at start-up: the cached answer is applied synchronously so a
 * cold start never flashes a "buy Pro" prompt at someone who already owns it,
 * then the store is asked in the background. An offline start leaves the cached
 * answer exactly as it is.
 */
export function createProStore({ readCache, writeCache, port, now = Date.now }: ProStoreDeps) {
	let state: ProState = cacheToState({ cache: safeRead(readCache) });
	let token: string | null = safeRead(readCache)?.purchaseToken ?? null;
	const listeners = new Set<(state: ProState) => void>();
	let lastPurchaseStartedAt: number | null = null;
	// Monotonic request id: an older store answer must never overwrite a newer
	// one (two refreshes can be in flight after a purchase plus a Restore tap).
	let refreshGeneration = 0;

	function safeRead(read: () => EntitlementCache | null): EntitlementCache | null {
		try {
			return read();
		} catch {
			// A corrupt or unavailable cache must never crash the app, and must
			// never be read as ownership.
			return null;
		}
	}

	function commit({
		next,
		nextToken = token,
	}: {
		next: ProState;
		nextToken?: string | null;
	}) {
		const changed =
			next.pro !== state.pro ||
			next.pending !== state.pending ||
			next.source !== state.source ||
			next.verifiedAt !== state.verifiedAt ||
			next.lastError !== state.lastError;
		state = next;
		token = nextToken;
		try {
			writeCache(stateToCache({ state, token }));
		} catch {
			// Storage full or unavailable: entitlement still works this session.
		}
		if (changed) {
			for (const listener of listeners) listener(state);
		}
	}

	async function refresh(): Promise<ProState> {
		const generation = ++refreshGeneration;
		let outcome: StoreOutcome;
		try {
			outcome = await port.query();
		} catch (error) {
			outcome = {
				kind: "error",
				message: error instanceof Error ? error.message : "store_unavailable",
			};
		}
		if (generation !== refreshGeneration) {
			// A newer refresh already answered; this snapshot is history.
			return state;
		}
		// A definitive answer replaces the cached token: a refund/revocation must
		// clear it, while an offline/error answer keeps whatever we had. A token
		// for some other product is never stored as the Pro token.
		const nextToken =
			outcome.kind === "ok"
				? outcome.snapshot.ownedProductIds.includes(PRO_PRODUCT_ID)
					? outcome.snapshot.purchaseToken
					: null
				: token;
		commit({
			next: reduceStoreOutcome({ state, outcome, now: now() }),
			nextToken,
		});
		return state;
	}

	async function buy(): Promise<ProState> {
		const started = now();
		lastPurchaseStartedAt = started;
		let result: PurchaseStart;
		try {
			result = await port.purchase(PRO_PRODUCT_ID);
		} catch (error) {
			result = {
				kind: "failed",
				message: error instanceof Error ? error.message : "purchase_failed",
			};
		}
		if (result.kind === "cancelled") {
			// Closing the Play sheet is not a failure. Leave entitlement and any
			// real pending transaction alone, and clear a stale error from an
			// earlier attempt.
			commit({ next: { ...state, lastError: null } });
			return state;
		}
		if (result.kind === "failed") {
			commit({ next: { ...state, pending: false, lastError: result.message } });
			return state;
		}
		if (result.kind === "pending") {
			commit({ next: { ...state, pending: true, verifiedAt: started, lastError: null } });
			return state;
		}
		// The sheet opened: whatever the user does next, the truth comes from a
		// store query. Ask immediately - on many devices the purchase already
		// completed by the time the sheet dismisses.
		return refresh();
	}

	/** Explicit user action: same as refresh, but errors are surfaced. */
	async function restore(): Promise<ProState> {
		return refresh();
	}

	return {
		getState: () => state,
		getToken: () => token,
		getLastPurchaseStartedAt: () => lastPurchaseStartedAt,
		/**
		 * Re-apply the persisted answer, typically on a component re-mount.
		 *
		 * This must never cost a payer their Pro, so it is deliberately
		 * asymmetric: a cache that does not grant is not a revocation (only an
		 * authoritative store answer can revoke), and an unreadable cache means
		 * "no information", not "not owned". Both cases previously wrote
		 * `pro: false` back over a real purchase.
		 */
		hydrate: () => {
			let raw: EntitlementCache | null;
			try {
				raw = readCache();
			} catch {
				// Unreadable, not absent: keep the live state and write nothing.
				return state;
			}
			const cached = cacheToState({ cache: raw });
			if (!cached.pro) return state;
			commit({ next: cached, nextToken: raw?.purchaseToken ?? token });
			return state;
		},
		refresh,
		buy,
		restore,
		subscribe(listener: (next: ProState) => void) {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
	};
}
