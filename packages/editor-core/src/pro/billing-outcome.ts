/**
 * Pure translation from the native Play Billing payloads to the Pro store's
 * vocabulary. Kept out of the Capacitor shell so every branch of the purchase
 * lifecycle - completed, pending, cancelled, already owned, declined and store
 * unavailable - is unit-testable without Android.
 *
 * Copy rule: Play's `debugMessage` strings are for developers, not for the Pro
 * screen. The only raw text allowed through is the recognisable "missing store"
 * marker (code 3 / BILLING_UNAVAILABLE), which the panel swaps for friendly
 * copy and never displays.
 */
import { PRO_PRODUCT_ID, type StoreOutcome } from "@/pro/entitlements";
import type { PurchaseStart } from "@/pro/pro-store";

export type NativePurchaseOutcome =
	| "purchased"
	| "pending"
	| "cancelled"
	| "already_owned"
	| "failed";

/** Shape returned by CutlyraBillingPlugin.getEntitlement / restore / purchase. */
export type NativeBillingResult = {
	available?: boolean | null;
	ownedProductIds?: string[] | null;
	pendingProductIds?: string[] | null;
	purchaseToken?: string | null;
	message?: string | null;
	/** Present on purchase results and purchaseUpdated events. */
	outcome?: NativePurchaseOutcome | null;
	responseCode?: number | null;
	subResponseCode?: number | null;
};

export const BILLING_MESSAGES = {
	insufficientFunds:
		"Google Play declined the payment method for insufficient funds. Try another payment method.",
	notEligible: "This Google account isn’t eligible for Cutlyra Pro.",
	purchaseFailed:
		"Google Play couldn’t complete the purchase. If you were charged, tap Restore purchase — otherwise try again.",
	productUnavailable: "Cutlyra Pro isn’t available in Google Play right now. Try again later.",
	network: "Couldn’t reach Google Play. Check your connection and try again.",
	storeTemporarilyUnavailable: "Google Play is temporarily unavailable. Try again in a moment.",
	storeQueryFailed: "Couldn’t check your Google Play purchase right now. Try again later.",
} as const;

function asStrings(value: unknown): string[] {
	if (!Array.isArray(value)) return [];
	return value.filter((item): item is string => typeof item === "string");
}

function messageOf(result: Pick<NativeBillingResult, "message">): string {
	return typeof result.message === "string" ? result.message : "";
}

function codeOf(result: Pick<NativeBillingResult, "responseCode">): number | null {
	return typeof result.responseCode === "number" ? result.responseCode : null;
}

function rawErrorMessage(error: unknown): string {
	if (typeof error === "string") return error;
	if (error instanceof Error && error.message) return error.message;
	if (typeof error === "object" && error !== null && "message" in error) {
		const message: unknown = error.message;
		if (typeof message === "string") return message;
	}
	return "";
}

/** True for Play code 3 / BILLING_UNAVAILABLE wherever it sits in a message chain. */
export function isStoreUnavailableMessage(message: string): boolean {
	const reason = message.trim().toLowerCase();
	if (/(^|:)(3|billing_unavailable)(?=:|$)/i.test(reason)) return true;
	return (
		reason.includes("billing service unavailable") ||
		reason.includes("billing_unavailable") ||
		reason.includes("play store is blocked")
	);
}

/**
 * Keep a missing / blocked Play Store recognisable to `isStoreUnavailable`
 * (and to `startsWith("3:")`) even when the debug text alone would not match.
 */
function storeUnavailableMarker({
	result,
	raw,
}: {
	result: Pick<NativeBillingResult, "responseCode">;
	raw: string;
}): string {
	if (codeOf(result) === 3 && !/(^|:)3(?=:|$)/.test(raw)) {
		return `3:${raw || "Billing service unavailable"}`;
	}
	return raw || "billing_unavailable";
}

/**
 * Friendly text for a store query that did not produce a snapshot. Code 3 is
 * kept as a marker; every other Play debug string becomes ordinary copy.
 */
export function describeStoreFailure(result: NativeBillingResult | null | undefined): string {
	if (!result) return "billing_unavailable";
	const raw = messageOf(result);
	const code = codeOf(result);
	if (code === 3 || isStoreUnavailableMessage(raw)) {
		return storeUnavailableMarker({ result, raw });
	}
	if (code === 12) return BILLING_MESSAGES.network;
	if (code === 4) return BILLING_MESSAGES.productUnavailable;
	if (code === 2 || code === -1 || code === -3) {
		return BILLING_MESSAGES.storeTemporarilyUnavailable;
	}
	// No BillingResult (e.g. the plugin never loaded) or an unknown failure:
	// never show raw Play debug copy on the Pro screen.
	return raw ? BILLING_MESSAGES.storeQueryFailed : "billing_unavailable";
}

/** Store query answer: available with a snapshot, or offline/unanswered. */
export function toStoreOutcome(result: NativeBillingResult | null | undefined): StoreOutcome {
	if (!result || result.available !== true) {
		return {
			kind: "offline",
			message: describeStoreFailure(result),
		};
	}
	const owned = asStrings(result.ownedProductIds);
	return {
		kind: "ok",
		snapshot: {
			ownedProductIds: owned,
			// Pending ids are only meaningful from a real snapshot; never invent one.
			pendingProductIds: asStrings(result.pendingProductIds),
			purchaseToken: typeof result.purchaseToken === "string" ? result.purchaseToken : null,
		},
	};
}

/** A query that threw before the plugin produced a BillingResult. */
export function queryErrorToStoreOutcome(error: unknown): StoreOutcome {
	const raw = rawErrorMessage(error);
	if (isStoreUnavailableMessage(raw)) return { kind: "offline", message: raw };
	return {
		kind: "offline",
		message: raw ? BILLING_MESSAGES.storeQueryFailed : "billing_unavailable",
	};
}

function deriveOutcome(result: NativeBillingResult): NativePurchaseOutcome {
	const owned = asStrings(result.ownedProductIds);
	const pending = asStrings(result.pendingProductIds);
	const code = codeOf(result);
	if (code === 1) return "cancelled";
	if (code === 7) return "already_owned";
	if (code === 0 || code === null) {
		if (owned.includes(PRO_PRODUCT_ID)) return "purchased";
		if (pending.includes(PRO_PRODUCT_ID)) return "pending";
	}
	return "failed";
}

function describeFailure(result: NativeBillingResult): string {
	const raw = messageOf(result);
	const upper = raw.toUpperCase();
	const code = codeOf(result);
	if (
		result.subResponseCode === 1 ||
		upper.includes("PAYMENT_DECLINED_DUE_TO_INSUFFICIENT_FUNDS")
	) {
		return BILLING_MESSAGES.insufficientFunds;
	}
	if (result.subResponseCode === 2 || upper.includes("USER_INELIGIBLE")) {
		return BILLING_MESSAGES.notEligible;
	}
	if (
		code === 4 ||
		upper.includes("PRODUCT_UNAVAILABLE") ||
		upper.includes("ITEM_UNAVAILABLE")
	) {
		return BILLING_MESSAGES.productUnavailable;
	}
	// Missing or system-blocked Play Store (code 3, Billing 9's reclassification):
	// keep it recognisable so the panel shows friendly copy and stops offering a
	// purchase that can only fail.
	if (code === 3 || isStoreUnavailableMessage(raw)) {
		return storeUnavailableMarker({ result, raw });
	}
	if (code === 12) return BILLING_MESSAGES.network;
	if (code === 2 || code === -1 || code === -3 || raw === "billing_unavailable") {
		return BILLING_MESSAGES.storeTemporarilyUnavailable;
	}
	// Play debug messages are not user copy. Never leak them for ordinary failures.
	return BILLING_MESSAGES.purchaseFailed;
}

/**
 * Native purchase answer -> what the store should do next.
 *
 * A completed purchase maps to `started`, which makes the Pro store refresh
 * against Play and cache the definitive answer. `pending` never grants Pro.
 */
export function toPurchaseStart(
	result: NativeBillingResult | null | undefined,
): PurchaseStart {
	if (!result) return { kind: "failed", message: BILLING_MESSAGES.purchaseFailed };
	const outcome = result.outcome ?? deriveOutcome(result);
	if (outcome === "purchased" || outcome === "already_owned") return { kind: "started" };
	if (outcome === "pending") return { kind: "pending" };
	if (outcome === "cancelled") return { kind: "cancelled" };
	// Defensive: a failed outcome that still carries Play's code 7 / code 1 or
	// its debug token is an ownership / cancellation answer, not an error.
	const raw = messageOf(result).toUpperCase();
	if (result.responseCode === 7 || raw.includes("ITEM_ALREADY_OWNED")) return { kind: "started" };
	if (result.responseCode === 1 || raw.includes("USER_CANCELED")) return { kind: "cancelled" };
	return { kind: "failed", message: describeFailure(result) };
}

/**
 * Fallback for Capacitor rejections (bad args, activity missing, or a plugin
 * error that could not be resolved). Maps the stable codes we control and
 * treats a legacy code-7 / code-1 string as success / cancellation.
 */
export function purchaseErrorToStart(error: unknown): PurchaseStart {
	const raw = rawErrorMessage(error) || "purchase_failed";
	const upper = raw.toUpperCase();
	if (upper.includes("ITEM_ALREADY_OWNED") || /(^|:)7(?=:|$)/.test(raw)) {
		return { kind: "started" };
	}
	if (
		upper.includes("USER_CANCELED") ||
		upper.includes("PURCHASE_IN_PROGRESS") ||
		/(^|:)1(?=:|$)/.test(raw)
	) {
		return { kind: "cancelled" };
	}
	return toPurchaseStart({ outcome: "failed", available: true, message: raw });
}
