/**
 * Play Billing seam.
 *
 * `@capacitor/*` may only be imported from packages/native-bridge (plan §2.4),
 * so the Android plugin lives here and the app talks to this object instead of
 * the Capacitor runtime. The plugin only reports facts from the store; the
 * entitlement rules live in packages/editor-core/src/pro.
 */
import { registerPlugin } from "@capacitor/core";

export type BillingSnapshot = {
	available: boolean;
	ownedProductIds: string[];
	pendingProductIds: string[];
	purchaseToken: string | null;
	message: string | null;
};

type CutlyraBillingPlugin = {
	getEntitlement: () => Promise<BillingSnapshot>;
	restore: () => Promise<BillingSnapshot>;
	purchase: (options: { productId: string }) => Promise<{ started?: boolean }>;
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
	/** Open the purchase sheet; the answer arrives through the same query. */
	purchase: (productId: string) => Promise<{ started?: boolean }>;
};

export const billingBridge: BillingBridge = {
	getEntitlement: () => getPlugin().getEntitlement(),
	restore: () => getPlugin().restore(),
	purchase: (productId) => getPlugin().purchase({ productId }),
};
