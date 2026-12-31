/**
 * Brand-kit storage on device.
 *
 * localStorage because kits are tiny and must work offline; the parsing rules
 * live in packages/editor-core/src/pro/brand-kits-store.ts so they are tested
 * without a browser.
 */
import { createBrandKitStore, type BrandKitStore } from "@/pro/brand-kits-store";

const KITS_KEY = "cutlyra.pro.brandkits.v1";
const PROBE_KEY = "cutlyra.pro.brandkits.probe";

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

/**
 * Readiness probe for the Pro feature gate: can this device actually persist a
 * brand kit? Writes a temporary value, reads it back and removes it. Any throw
 * (private mode, disabled storage, quota) means "not ready". Never touches the
 * kits key.
 */
export function probeKitStorage(): boolean {
	try {
		const value = `probe-${Date.now()}`;
		window.localStorage.setItem(PROBE_KEY, value);
		const readBack = window.localStorage.getItem(PROBE_KEY);
		window.localStorage.removeItem(PROBE_KEY);
		return readBack === value;
	} catch {
		return false;
	}
}
