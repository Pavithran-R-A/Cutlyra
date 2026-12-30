/**
 * Pro entitlement state for Cutlyra's one-time (non-consumable) purchase.
 *
 * Design rules, in priority order:
 *   1. Never lock a user out of their projects. Editing, import, export and
 *      recovery are NOT gated by anything in this file - only the Pro features
 *      (brand kits, templates, batch export) consult it.
 *   2. Offline is a first-class state. A cached entitlement stays valid while
 *      the device is offline; we never revoke because we could not ask.
 *   3. Only an explicit, successful store answer changes the answer. A failed
 *      or interrupted refresh leaves the previous state untouched.
 *   4. Nothing here knows about Play. The store is injected as a port so the
 *      state machine is testable without Android.
 */

/** Product id of the one-time Pro unlock. Must match the Play Console item. */
export const PRO_PRODUCT_ID = "cutlyra_pro";

export type EntitlementSource = "purchase" | "restore" | "cache" | "none";

export type ProState = {
	pro: boolean;
	source: EntitlementSource;
	/** Set while a purchase is pending (e.g. slow card, family approval). */
	pending: boolean;
	/** Last time the store gave a definitive answer, ms since epoch. */
	verifiedAt: number | null;
	/** Reason the last refresh could not run, for the UI only. */
	lastError: string | null;
};

/** Play's `BILLING_UNAVAILABLE` (code 3) surfaces as "3:<message>". */
const STORE_UNAVAILABLE_HINTS = [
	"billing service unavailable",
	"billing_unavailable",
	"play store is blocked",
];
/** Matches `3:...`, `not_available:3:...`, `launch_failed:3:...` and the bare name. */
const STORE_UNAVAILABLE_CODE = /(^|:)(3|billing_unavailable)(?=:|$)/i;

/**
 * True when the store itself is missing rather than the purchase being wrong.
 * Observed on a device with no Play Store: Play returns code 3 and the raw
 * string reached the UI, leaving a buy button that could only fail. Billing 9
 * also reports a system-blocked Play Store as code 3 instead of ERROR.
 */
export function isStoreUnavailable(state: ProState): boolean {
	if (state.pro) return false;
	if (state.lastError === null) return false;
	const reason = state.lastError.trimStart().toLowerCase();
	if (reason.startsWith("3:")) return true;
	if (STORE_UNAVAILABLE_CODE.test(reason)) return true;
	return STORE_UNAVAILABLE_HINTS.some((hint) => reason.includes(hint));
}

export const INITIAL_PRO_STATE: ProState = {
	pro: false,
	source: "none",
	pending: false,
	verifiedAt: null,
	lastError: null,
};

/** What the persisted cache looks like. Versioned so a future change is safe. */
export type EntitlementCache = {
	schema: 1;
	pro: boolean;
	source: EntitlementSource;
	verifiedAt: number | null;
	/** Play purchase token, kept so `restore` can be explicit about identity. */
	purchaseToken: string | null;
};

/**
 * A cache is only trusted while it says `pro: true`. A cached `pro: false` is
 * not a revocation - the user may have bought on another device, so the app
 * asks the store again on the next launch.
 */
function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

export function cacheToState({ cache }: { cache: unknown }): ProState {
	// The argument is `unknown` on purpose: this is the one place that decides
	// whether a persisted blob is an entitlement, so it must narrow the value
	// itself rather than trust a caller's type. A wrong schema, a truthy
	// non-boolean or an unknown source all mean "no entitlement".
	if (!isRecord(cache)) return INITIAL_PRO_STATE;
	const value = cache;
	const knownSource =
		value.source === "purchase" || value.source === "restore" || value.source === "cache";
	if (value.schema !== 1 || value.pro !== true || !knownSource) {
		return INITIAL_PRO_STATE;
	}
	return {
		pro: true,
		// Knowledge provenance, not history: a cached read is a cache read, and the
		// store gets the chance to upgrade it on the next refresh.
		source: "cache",
		pending: false,
		verifiedAt: typeof value.verifiedAt === "number" ? value.verifiedAt : null,
		lastError: null,
	};
}

export function stateToCache({
	state,
	token,
}: {
	state: ProState;
	token: string | null;
}): EntitlementCache {
	return {
		schema: 1,
		pro: state.pro,
		source: state.source,
		verifiedAt: state.verifiedAt,
		purchaseToken: token,
	};
}

/** Result of a store query, normalised away from the Play Billing shapes. */
export type StoreSnapshot = {
	/** Product ids the store says this account owns, right now. */
	ownedProductIds: string[];
	/** Product ids with a pending transaction. */
	pendingProductIds: string[];
	/** Token for the owned Pro product, when reported. */
	purchaseToken: string | null;
};

export type StoreOutcome =
	| { kind: "ok"; snapshot: StoreSnapshot }
	/** No Play/network: keep whatever we had. */
	| { kind: "offline"; message: string }
	/** Store answered with an error: keep whatever we had. */
	| { kind: "error"; message: string };

/**
 * Fold a store answer into the current state.
 *
 * `now` is injected so tests can pin timestamps.
 */
export function reduceStoreOutcome({
	state,
	outcome,
	now,
}: {
	state: ProState;
	outcome: StoreOutcome;
	now: number;
}): ProState {
	if (outcome.kind !== "ok") {
		// Offline or a store error: the honest answer is "we do not know", which
		// must not cost the user anything. Keep `pro` exactly as it was.
		return {
			...state,
			source: state.pro ? state.source : "none",
			pending: state.pending,
			lastError: outcome.message,
		};
	}

	const { ownedProductIds, pendingProductIds } = outcome.snapshot;
	const pending = pendingProductIds.includes(PRO_PRODUCT_ID);

	if (ownedProductIds.includes(PRO_PRODUCT_ID)) {
		return {
			pro: true,
			source: state.source === "purchase" ? "purchase" : "restore",
			pending: false,
			verifiedAt: now,
			lastError: null,
		};
	}

	// A pending transaction is not ownership yet, and must not revoke an
	// entitlement the user already has on this device.
	if (pending) {
		return { ...state, pending: true, verifiedAt: now, lastError: null };
	}

	// The store answered "not owned". This is the only path that revokes, and it
	// only applies to a real answer - never to a failure. One-time purchases can
	// be refunded, which is exactly this case.
	return {
		pro: false,
		source: "none",
		pending: false,
		verifiedAt: now,
		lastError: state.pro ? "Purchase is no longer active on this account" : null,
	};
}

/** Mark that a purchase flow started and the store reports it as pending. */
export function markPending({ state, now }: { state: ProState; now: number }): ProState {
	return { ...state, pending: true, verifiedAt: now, lastError: null };
}

/** A purchase the user completed and we acknowledged. */
export function markPurchased({ now }: { state: ProState; now: number }): ProState {
	return {
		pro: true,
		source: "purchase",
		pending: false,
		verifiedAt: now,
		lastError: null,
	};
}

/** A user-visible failure (declined card, store error). */
export function markFailure({
	state,
	message,
}: {
	state: ProState;
	message: string;
}): ProState {
	// Cancelling the sheet is handled as a neutral no-op before this point; a
	// failure must clear the pending lock but can never downgrade an entitlement.
	return { ...state, pending: false, lastError: message };
}

/**
 * Whether a Pro surface may be used. Kept as a function (not a boolean read) so
 * call sites stay explicit and greppable, and so `pending` can be surfaced as
 * "waiting" rather than "denied".
 */
export function canUseProFeature(state: ProState): boolean {
	return state.pro;
}
