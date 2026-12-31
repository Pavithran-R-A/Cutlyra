import { describe, expect, it } from "bun:test";
import {
	BILLING_MESSAGES,
	describeStoreFailure,
	isStoreUnavailableMessage,
	purchaseErrorToStart,
	queryErrorToStoreOutcome,
	toPurchaseStart,
	toStoreOutcome,
} from "@/pro/billing-outcome";
import { PRO_PRODUCT_ID } from "@/pro/entitlements";

describe("native billing result translation", () => {
	it("maps a completed native purchase to 'started' so the store refreshes and grants Pro", () => {
		// Regression: the previous port only looked for `result.started`, a field
		// the Kotlin plugin never sent, so a completed PURCHASED purchase was
		// classified as pending and Pro was not granted until a later refresh.
		const start = toPurchaseStart({
			available: true,
			outcome: "purchased",
			ownedProductIds: [PRO_PRODUCT_ID],
			pendingProductIds: [],
			purchaseToken: "tok-1",
			message: null,
			responseCode: 0,
		});
		expect(start).toEqual({ kind: "started" });
	});

	it("maps a pending purchase to 'pending' and never to purchased", () => {
		expect(
			toPurchaseStart({
				available: true,
				outcome: "pending",
				ownedProductIds: [],
				pendingProductIds: [PRO_PRODUCT_ID],
				purchaseToken: null,
				message: null,
				responseCode: 0,
			}),
		).toEqual({ kind: "pending" });
	});

	it("treats closing the Play sheet as neutral cancellation, not an error", () => {
		expect(
			toPurchaseStart({ available: true, outcome: "cancelled", responseCode: 1, message: "User canceled." }),
		).toEqual({ kind: "cancelled" });
		expect(purchaseErrorToStart(new Error("purchase_failed:1:User canceled."))).toEqual({
			kind: "cancelled",
		});
	});

	it("maps already-owned to 'started' from both structured and legacy error shapes", () => {
		expect(
			toPurchaseStart({
				available: true,
				outcome: "already_owned",
				responseCode: 7,
				message: "Item already owned.",
			}),
		).toEqual({ kind: "started" });
		// Regression: the old check searched for the literal ITEM_ALREADY_OWNED
		// while Kotlin emitted "7:<debugMessage>", so the match never fired.
		expect(purchaseErrorToStart(new Error("launch_failed:7:Item already owned."))).toEqual({
			kind: "started",
		});
		expect(purchaseErrorToStart(new Error("7:Item already owned."))).toEqual({ kind: "started" });
		expect(
			toPurchaseStart({
				available: true,
				outcome: "failed",
				responseCode: 7,
				message: "ITEM_ALREADY_OWNED",
			}),
		).toEqual({ kind: "started" });
	});

	it("maps Billing 9 sub-response codes to specific, friendly messages", () => {
		expect(
			toPurchaseStart({
				available: true,
				outcome: "failed",
				responseCode: 6,
				subResponseCode: 1,
				message: "PAYMENT_DECLINED_DUE_TO_INSUFFICIENT_FUNDS",
			}),
		).toEqual({ kind: "failed", message: BILLING_MESSAGES.insufficientFunds });
		expect(
			toPurchaseStart({
				available: true,
				outcome: "failed",
				responseCode: 6,
				subResponseCode: 2,
				message: "USER_INELIGIBLE",
			}),
		).toEqual({ kind: "failed", message: BILLING_MESSAGES.notEligible });
	});

	it("does not leak raw Play debug messages for generic failures or unavailable products", () => {
		const generic = toPurchaseStart({
			available: true,
			outcome: "failed",
			responseCode: 5,
			subResponseCode: 0,
			message: "5:Developer error: internal Play details",
		});
		expect(generic).toEqual({ kind: "failed", message: BILLING_MESSAGES.purchaseFailed });
		expect(JSON.stringify(generic)).not.toContain("Developer error");

		const product = purchaseErrorToStart(new Error("product_unavailable:4:Item unavailable"));
		expect(product).toEqual({ kind: "failed", message: BILLING_MESSAGES.productUnavailable });
	});

	it("keeps code 3 recognisable as store-unavailable when a purchase cannot start", () => {
		const unavailable = toPurchaseStart({
			available: false,
			outcome: "failed",
			message: "not_available:3:Billing service unavailable on device.",
		});
		expect(unavailable.kind).toBe("failed");
		if (unavailable.kind === "failed") {
			expect(unavailable.message).toContain(":3:");
		}
	});

	it("derives the outcome defensively when an older payload has no `outcome` field", () => {
		expect(
			toPurchaseStart({
				available: true,
				ownedProductIds: [PRO_PRODUCT_ID],
				pendingProductIds: [],
				purchaseToken: "tok-1",
			}),
		).toEqual({ kind: "started" });
		expect(
			toPurchaseStart({
				available: true,
				ownedProductIds: [],
				pendingProductIds: [PRO_PRODUCT_ID],
			}),
		).toEqual({ kind: "pending" });
	});

	it("turns an available query answer into a snapshot and anything else into offline", () => {
		expect(
			toStoreOutcome({
				available: true,
				ownedProductIds: [PRO_PRODUCT_ID],
				pendingProductIds: [],
				purchaseToken: "tok-9",
			}),
		).toEqual({
			kind: "ok",
			snapshot: {
				ownedProductIds: [PRO_PRODUCT_ID],
				pendingProductIds: [],
				purchaseToken: "tok-9",
			},
		});
		expect(toStoreOutcome({ available: false, message: "3:Billing service unavailable" })).toEqual({
			kind: "offline",
			message: "3:Billing service unavailable",
		});
		expect(toStoreOutcome(null)).toEqual({ kind: "offline", message: "billing_unavailable" });
	});

	it("turns a failed store query into friendly copy while keeping code 3 recognisable", () => {
		expect(describeStoreFailure({ responseCode: 12, message: "NETWORK_ERROR" })).toBe(
			BILLING_MESSAGES.network,
		);
		expect(describeStoreFailure({ responseCode: 4, message: "ITEM_UNAVAILABLE" })).toBe(
			BILLING_MESSAGES.productUnavailable,
		);
		expect(describeStoreFailure({ responseCode: 2, message: "SERVICE_UNAVAILABLE" })).toBe(
			BILLING_MESSAGES.storeTemporarilyUnavailable,
		);
		expect(describeStoreFailure({ responseCode: -3, message: "SERVICE_TIMEOUT" })).toBe(
			BILLING_MESSAGES.storeTemporarilyUnavailable,
		);
		// A Play debug message with no recognised code is never shown verbatim.
		const generic = describeStoreFailure({ responseCode: 6, message: "6:Developer error: raw Play text" });
		expect(generic).toBe(BILLING_MESSAGES.storeQueryFailed);
		expect(generic).not.toContain("Developer error");

		// Billing 9 reports a missing or system-blocked Play Store as code 3. Even
		// when debugMessage is empty or unrecognisable, the marker must survive so
		// the panel stops offering a purchase.
		const marker = describeStoreFailure({ responseCode: 3, message: "Store blocked by policy" });
		expect(marker.startsWith("3:")).toBe(true);
		expect(isStoreUnavailableMessage(marker)).toBe(true);
		expect(describeStoreFailure({ responseCode: 3, message: "" })).toBe(
			"3:Billing service unavailable",
		);
		expect(describeStoreFailure({ responseCode: 3, message: "3:already marked" })).toBe(
			"3:already marked",
		);
	});

	it("maps a thrown query to offline without leaking an ordinary error message", () => {
		const missing = queryErrorToStoreOutcome(
			new Error("not_available:3:Billing service unavailable on device."),
		);
		expect(missing).toEqual({
			kind: "offline",
			message: "not_available:3:Billing service unavailable on device.",
		});
		expect(isStoreUnavailableMessage(missing.kind === "offline" ? missing.message : "")).toBe(true);

		const blocked = queryErrorToStoreOutcome(new Error("Play Store is blocked on this device"));
		expect(blocked.kind).toBe("offline");

		const ordinary = queryErrorToStoreOutcome(new Error("bridge exploded: raw internals"));
		expect(ordinary).toEqual({ kind: "offline", message: BILLING_MESSAGES.storeQueryFailed });
		expect(JSON.stringify(ordinary)).not.toContain("bridge exploded");

		expect(queryErrorToStoreOutcome("")).toEqual({
			kind: "offline",
			message: "billing_unavailable",
		});
	});
});
