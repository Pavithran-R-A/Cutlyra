/**
 * Play Billing seam.
 *
 * `@capacitor/*` may only be imported from packages/native-bridge (plan §2.4),
 * so the Android plugin lives here and the app talks to this object instead of
 * the Capacitor runtime. The plugin only reports facts from the store; the
 * entitlement rules live in packages/editor-core/src/pro.
 */
import { type PluginListenerHandle, registerPlugin } from "@capacitor/core";

/** What the store said about this account, straight from Play. */
export type BillingSnapshot = {
	available: boolean;
	ownedProductIds: string[];
	pendingProductIds: string[];
	purchaseToken: string | null;
	message: string | null;
	/** Play BillingResponseCode when Play produced one; absent on legacy payloads. */
	responseCode?: number | null;
	/** Billing 9 OnPurchasesUpdatedSubResponseCode when present. */
	subResponseCode?: number | null;
};

/**
 * Typed answer for a purchase attempt. `purchased`/`pending`/`cancelled`/
 * `already_owned`/`failed` come from CutlyraBillingPlugin.purchase (and from
 * `purchaseUpdated` events); `outcome` is optional so payloads from an older
 * native shell still parse defensively in the mapping layer.
 */
export type BillingPurchaseOutcome =
	| "purchased"
	| "pending"
	| "cancelled"
	| "already_owned"
	| "failed";

export type BillingPurchaseResult = BillingSnapshot & {
	outcome?: BillingPurchaseOutcome | null;
};

type CutlyraBillingPlugin = {
	getEntitlement: () => Promise<BillingSnapshot>;
	restore: () => Promise<BillingSnapshot>;
	purchase: (options: { productId: string }) => Promise<BillingPurchaseResult>;
	addListener: (
		eventName: "purchaseUpdated",
		listener: (event: BillingPurchaseResult) => void,
	) => Promise<PluginListenerHandle>;
};

let plugin: CutlyraBillingPlugin | null = null;

function getPlugin(): CutlyraBillingPlugin {
	if (!plugin) {
		plugin = registerPlugin<CutlyraBillingPlugin>("CutlyraBilling");
	}
	return plugin;
}

export type BillingBridge = {
	/** What this account owns right now, straight from Play. */
	getEntitlement: () => Promise<BillingSnapshot>;
	/** Same query, from an explicit "restore" tap. */
	restore: () => Promise<BillingSnapshot>;
	/**
	 * Open the purchase sheet. Resolves with a typed outcome once Play answers
	 * (purchased, pending, cancelled, already owned or failed); rejects only
	 * when the flow could not start at all (bad args, no activity, no store).
	 */
	purchase: (productId: string) => Promise<BillingPurchaseResult>;
	/**
	 * Out-of-band purchase updates: the native plugin queries on every resume
	 * and Play pushes completed pending purchases and out-of-app purchases
	 * through `onPurchasesUpdated`. Returns a handle whose `remove()` detaches
	 * the listener. Rejects on platforms without the native plugin.
	 */
	addPurchaseUpdatedListener: (
		listener: (event: BillingPurchaseResult) => void,
	) => Promise<PluginListenerHandle>;
};

export const billingBridge: BillingBridge = {
	getEntitlement: () => getPlugin().getEntitlement(),
	restore: () => getPlugin().restore(),
	purchase: (productId) => getPlugin().purchase({ productId }),
	addPurchaseUpdatedListener: (listener) =>
		getPlugin().addListener("purchaseUpdated", listener),
};
