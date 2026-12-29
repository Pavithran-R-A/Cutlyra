/**
 * Brand-kit storage on device.
 *
 * localStorage because kits are tiny and must work offline; the parsing rules
 * live in packages/editor-core/src/pro/brand-kits-store.ts so they are tested
 * without a browser.
 */
import { createBrandKitStore, type BrandKitStore } from "@/pro/brand-kits-store";

const KITS_KEY = "cutlyra.pro.brandkits.v1";

let store: BrandKitStore | null = null;

export function getKitStore(): BrandKitStore {
	if (!store) {
		store = createBrandKitStore({
			read: () => window.localStorage.getItem(KITS_KEY),
			write: (value) => window.localStorage.setItem(KITS_KEY, value),
		});
	}
	return store;
}
