/**
 * Mobile shell wiring for Cutlyra Pro.
 *
 * The rules live in packages/editor-core/src/pro (pure and tested); this file is
 * the only place that knows about Capacitor, localStorage and Play. It is
 * deliberately small: read the cache, ask the plugin, map the answer.
 */
import { billingBridge } from "@cutlyra/native-bridge";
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

type BillingPluginResult = Awaited<ReturnType<typeof billingBridge.getEntitlement>>;

/** A purchase sheet that is still open when the app dies must not hang the UI. */
const PURCHASE_START_TIMEOUT_MS = 15_000;

function toOutcome(result: BillingPluginResult): StoreOutcome {
	if (!result.available) {
		// No Play (web build, sideload without Play, service down): not an answer.
		return { kind: "offline", message: result.message ?? "billing_unavailable" };
	}
	return {
		kind: "ok",
		snapshot: {
			ownedProductIds: result.ownedProductIds ?? [],
			pendingProductIds: result.pendingProductIds ?? [],
			purchaseToken: result.purchaseToken ?? null,
		},
	};
}

export function createCapacitorBillingPort(): ProStorePort {
	return {
		async query(): Promise<StoreOutcome> {
			try {
				return toOutcome(await billingBridge.getEntitlement());
			} catch (error) {
				return {
					kind: "offline",
					message: error instanceof Error ? error.message : "billing_unavailable",
				};
			}
		},
		async purchase(productId: string): Promise<PurchaseStart> {
			try {
				const started = await Promise.race([
					billingBridge.purchase(productId),
					new Promise<never>((_, reject) =>
						setTimeout(
							() => reject(new Error("purchase_timeout")),
							PURCHASE_START_TIMEOUT_MS,
						),
					),
				]);
				return started?.started ? { kind: "started" } : { kind: "pending" };
			} catch (error) {
				const message = error instanceof Error ? error.message : "purchase_failed";
				// Owning the product already is success, not failure: Play refuses a
				// second purchase of a non-consumable with ITEM_ALREADY_OWNED, and the
				// user should simply end up Pro after the refresh that follows.
				if (message.includes("ITEM_ALREADY_OWNED")) return { kind: "started" };
				// A cancelled sheet is the most common path and is not an error the
				// user needs shouted at them.
				return { kind: "failed", message };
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

export function isProEnabled(state: ProState): boolean {
	return state.pro;
}

export { PRO_PRODUCT_ID };
