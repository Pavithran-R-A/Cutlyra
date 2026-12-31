/**
 * Mobile shell wiring for Cutlyra Pro.
 *
 * The rules live in packages/editor-core/src/pro (pure and tested); this file is
 * the only place that knows about Capacitor, localStorage and Play. It is
 * deliberately small: read the cache, ask the plugin, map the answer.
 */
import { billingBridge } from "@cutlyra/native-bridge";
import {
	purchaseErrorToStart,
	queryErrorToStoreOutcome,
	toPurchaseStart,
	toStoreOutcome,
} from "@/pro/billing-outcome";
import {
	type EntitlementCache,
	type ProState,
	PRO_PRODUCT_ID,
	type StoreOutcome,
} from "@/pro/entitlements";
import {
	createProStore,
	type ProStore,
	type ProStorePort,
	type PurchaseStart,
} from "@/pro/pro-store";

const CACHE_KEY = "cutlyra.pro.entitlement.v1";

export function createCapacitorBillingPort(): ProStorePort {
	return {
		async query(): Promise<StoreOutcome> {
			try {
				return toStoreOutcome(await billingBridge.getEntitlement());
			} catch (error) {
				// No bridge (web / iOS) or the plugin could not be reached: not an
				// answer, so a cached entitlement stays intact.
				return queryErrorToStoreOutcome(error);
			}
		},
		async purchase(productId: string): Promise<PurchaseStart> {
			try {
				// The plugin settles this promise only when Play has an answer:
				// PURCHASED, PENDING, cancelled, already owned or a declined/error
				// outcome. There is deliberately no client-side timeout - a slow card,
				// a bank challenge or a parental approval can legitimately take
				// minutes, and timing it out showed a paying user a failure. Process
				// death is handled at boot instead: the store is asked again and
				// anything unacknowledged is acknowledged then.
				return toPurchaseStart(await billingBridge.purchase(productId));
			} catch (error) {
				// Only a flow that could not start at all lands here (bad args, no
				// activity, missing store, plugin unavailable).
				return purchaseErrorToStart(error);
			}
		},
	};
}

export function readEntitlementCache(): EntitlementCache | null {
	try {
		const raw = window.localStorage.getItem(CACHE_KEY);
		if (!raw) return null;
		const parsed: unknown = JSON.parse(raw);
		if (typeof parsed !== "object" || parsed === null) return null;
		const cache = parsed as Partial<EntitlementCache>;
		if (cache.schema !== 1) return null;
		return {
			schema: 1,
			pro: cache.pro === true,
			source:
				cache.source === "purchase" || cache.source === "restore" || cache.source === "cache"
					? cache.source
					: "none",
			verifiedAt: typeof cache.verifiedAt === "number" ? cache.verifiedAt : null,
			purchaseToken: typeof cache.purchaseToken === "string" ? cache.purchaseToken : null,
		};
	} catch {
		return null;
	}
}

export function writeEntitlementCache(cache: EntitlementCache): void {
	try {
		window.localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
	} catch {
		// Private mode or full storage: the in-memory store still works this run.
	}
}

let store: ProStore | null = null;

/** One store per app process, so every surface agrees on the same answer. */
export function getProStore(): ProStore {
	if (!store) {
		store = createProStore({
			readCache: readEntitlementCache,
			writeCache: writeEntitlementCache,
			port: createCapacitorBillingPort(),
		});
	}
	return store;
}

/**
 * Keep the Pro store in step with Play while the app is alive.
 *
 * The native plugin pushes `purchaseUpdated` for out-of-band changes (a pending
 * purchase approved while backgrounded, a purchase made on another device, a
 * refund or revocation picked up by its resume query). The visibility listener
 * is the backup path: it also covers the moment the WebView returns from the
 * Play sheet and platforms where no native event can arrive. Both only ask the
 * store to refresh - a failed or offline query never revokes a cached answer.
 *
 * Returns a cleanup that removes the listener and the DOM handler; safe under
 * React StrictMode's mount/unmount/mount cycle.
 */
export function listenForProBillingUpdates(): () => void {
	const proStore = getProStore();
	let cancelled = false;
	let handle: { remove: () => Promise<void> } | null = null;
	const refresh = () => {
		void proStore.refresh().catch(() => undefined);
	};
	try {
		void billingBridge
			.addPurchaseUpdatedListener(() => {
				refresh();
			})
			.then((registered) => {
				if (cancelled) void registered.remove();
				else handle = registered;
			})
			.catch(() => {
				// No native plugin on this platform (web / iOS): nothing to listen to.
			});
	} catch {
		// registerPlugin itself threw: no native billing here.
	}
	const onVisibilityChange = () => {
		if (document.visibilityState === "visible") refresh();
	};
	document.addEventListener("visibilitychange", onVisibilityChange);
	return () => {
		cancelled = true;
		document.removeEventListener("visibilitychange", onVisibilityChange);
		if (handle) {
			void handle.remove();
			handle = null;
		}
	};
}

/** Test-only: drop the memoized store so a fresh cache can be read. */
export function _resetProStoreForTests(): void {
	store = null;
}

export function isProEnabled(state: ProState): boolean {
	return state.pro;
}

export { PRO_PRODUCT_ID };
