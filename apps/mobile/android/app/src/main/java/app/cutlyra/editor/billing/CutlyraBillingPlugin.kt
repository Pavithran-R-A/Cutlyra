package app.cutlyra.editor.billing

import android.app.Activity
import com.android.billingclient.api.AcknowledgePurchaseParams
import com.android.billingclient.api.BillingClient
import com.android.billingclient.api.BillingClientStateListener
import com.android.billingclient.api.BillingFlowParams
import com.android.billingclient.api.BillingResult
import com.android.billingclient.api.PendingPurchasesParams
import com.android.billingclient.api.ProductDetails
import com.android.billingclient.api.Purchase
import com.android.billingclient.api.PurchasesUpdatedListener
import com.android.billingclient.api.QueryProductDetailsParams
import com.android.billingclient.api.QueryPurchasesParams
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin

/**
 * Thin Play Billing client for Cutlyra's one-time Pro unlock (Billing Library 9).
 *
 * Deliberately dumb: it reports what the store says (owned / pending / token /
 * typed purchase outcome) and never decides what "Pro" means. The state machine
 * lives in TypeScript (packages/editor-core/src/pro) so it can be tested
 * without a device, and so the same rules apply on every platform.
 *
 * No server is involved. A one-time non-consumable cannot be verified
 * out-of-band without a backend, so entitlement is Play's own answer
 * (`queryPurchasesAsync`) plus a local cache that is allowed to grant while
 * offline. Nothing here reads user data, and the plugin makes no network calls
 * of its own - BillingClient talks to Play.
 *
 * Lifecycle notes (all from the current Play Billing docs, Billing 9.2.1):
 *  - `purchase()` resolves with a structured `outcome` (`purchased`, `pending`,
 *    `cancelled`, `already_owned`, `failed`) instead of rejecting for ordinary
 *    answers, so JS never has to parse Play debug strings to tell them apart.
 *  - `pending` is never reported as owned; only a PURCHASED purchase is
 *    acknowledged, and acknowledgement is retried on every query.
 *  - the purchase call stays open until Play answers through
 *    `onPurchasesUpdated`. If that callback is lost, the next `handleOnResume`
 *    settles the call from an authoritative `queryPurchasesAsync`.
 *  - `handleOnResume` always re-queries and pushes a `purchaseUpdated` event so
 *    JS can pick up completed pending purchases, out-of-app purchases and
 *    refunds/revocations. A cached local entitlement is never revoked by a
 *    failed query.
 *  - `handleOnDestroy` ends the BillingClient connection.
 */
@CapacitorPlugin(name = "CutlyraBilling")
class CutlyraBillingPlugin : Plugin(), PurchasesUpdatedListener {
    private companion object {
        const val PRO_PRODUCT_ID = "cutlyra_pro"
    }

    /** What the store currently says, in the shape JS already understands. */
    private data class Snapshot(
        val owned: List<String>,
        val pending: List<String>,
        /** Token of the owned Pro purchase only; null when Pro is not owned. */
        val token: String?,
    )

    private var client: BillingClient? = null
    private var connected = false
    private var connecting = false

    /**
     * The purchase flow's call, held open until Play answers. Resolving at
     * `launchBillingFlow` time was a real defect: the sheet returns immediately,
     * the JS then queried Play before the purchase existed and cached "not
     * owned", so a payer stayed non-Pro until they hit Restore.
     */
    private var pendingPurchaseCall: PluginCall? = null

    /** Callers waiting for the one in-flight connection attempt. */
    private val readyWaiters = mutableListOf<Pair<(BillingClient) -> Unit, (BillingResult) -> Unit>>()

    override fun load() {
        client = BillingClient.newBuilder(context)
            .setListener(this)
            .enablePendingPurchases(
                PendingPurchasesParams.newBuilder().enableOneTimeProducts().build(),
            )
            // Let Play reconnect itself instead of failing the next call.
            .enableAutoServiceReconnection()
            .build()
    }

    override fun handleOnDestroy() {
        val call = pendingPurchaseCall
        pendingPurchaseCall = null
        if (call != null) {
            call.reject("activity_destroyed")
        }
        // Nobody will ever answer a connection attempt started before destroy:
        // settle every waiter so no PluginCall is left hanging.
        val waiters = readyWaiters.toList()
        readyWaiters.clear()
        connecting = false
        connected = false
        val disconnected = failureResult(
            BillingClient.BillingResponseCode.SERVICE_DISCONNECTED,
            "billing_unavailable",
        )
        for ((_, fail) in waiters) fail(disconnected)
        client?.endConnection()
        client = null
        super.handleOnDestroy()
    }

    /**
     * Run [onReady] once the single BillingClient is connected. Connection
     * attempts are serialized: several callers (boot query, a purchase, a
     * resume) can arrive while the service is still connecting.
     */
    private fun withClient(onReady: (BillingClient) -> Unit, onFail: (BillingResult) -> Unit) {
        val billing = client
        if (billing == null) {
            onFail(failureResult(BillingClient.BillingResponseCode.SERVICE_DISCONNECTED, "billing_unavailable"))
            return
        }
        if (connected && billing.isReady) {
            onReady(billing)
            return
        }
        readyWaiters.add(onReady to onFail)
        if (connecting) return
        connecting = true
        billing.startConnection(object : BillingClientStateListener {
            override fun onBillingSetupFinished(result: BillingResult) {
                // A late callback from a client that was destroyed (or replaced)
                // must not touch the new plugin state.
                if (client !== billing) return
                connecting = false
                val waiters = readyWaiters.toList()
                readyWaiters.clear()
                if (result.responseCode == BillingClient.BillingResponseCode.OK) {
                    connected = true
                    for ((ready, _) in waiters) ready(billing)
                } else {
                    connected = false
                    for ((_, fail) in waiters) fail(result)
                }
            }

            override fun onBillingServiceDisconnected() {
                if (client !== billing) return
                // With automatic reconnection enabled the library retries on
                // the next API call; just remember that we are not connected.
                connected = false
            }
        })
    }

    private fun failureResult(code: Int, message: String): BillingResult =
        BillingResult.newBuilder()
            .setResponseCode(code)
            .setDebugMessage(message)
            .build()

    private fun responseName(result: BillingResult): String =
        "${result.responseCode}:${result.debugMessage ?: ""}"

    /**
     * Snapshot payload. `available` is false only when the store did not give
     * us a definitive answer. `responseCode` / `subResponseCode` are present
     * whenever Play produced a BillingResult so JS can recognise a missing
     * store (code 3) without pattern-matching debug prose.
     */
    private fun basePayload(
        result: BillingResult?,
        available: Boolean,
        snapshot: Snapshot?,
    ): JSObject {
        val ret = JSObject()
        ret.put("available", available)
        ret.put("ownedProductIds", (snapshot?.owned ?: emptyList()).toTypedArray())
        ret.put("pendingProductIds", (snapshot?.pending ?: emptyList()).toTypedArray())
        ret.put("purchaseToken", snapshot?.token)
        ret.put("message", result?.debugMessage ?: "")
        if (result != null) {
            ret.put("responseCode", result.responseCode)
            ret.put("subResponseCode", result.onPurchasesUpdatedSubResponseCode)
        }
        return ret
    }

    /** Purchase answer: the snapshot plus a typed outcome JS maps to store actions. */
    private fun purchasePayload(
        result: BillingResult,
        outcome: String,
        snapshot: Snapshot?,
    ): JSObject {
        val ret = basePayload(result, true, snapshot)
        ret.put("outcome", outcome)
        return ret
    }

    /**
     * Fold Play's purchase list into owned/pending product ids and the Pro
     * token. Only PURCHASED purchases count as owned and only those are
     * acknowledged; a PENDING purchase is never reported as owned.
     */
    private fun snapshotFrom(billing: BillingClient, purchases: List<Purchase>): Snapshot {
        val owned = mutableListOf<String>()
        val pending = mutableListOf<String>()
        var token: String? = null
        for (purchase in purchases) {
            // Billing 9: `productsList` replaces the deprecated `skus` list.
            val products = purchase.productsList.map { it.productId }
            when (purchase.purchaseState) {
                Purchase.PurchaseState.PURCHASED -> {
                    owned.addAll(products)
                    if (products.contains(PRO_PRODUCT_ID)) {
                        if (token == null) token = purchase.purchaseToken
                        acknowledgeIfNeeded(billing, purchase)
                    }
                }
                Purchase.PurchaseState.PENDING -> pending.addAll(products)
                else -> Unit
            }
        }
        return Snapshot(owned.distinct(), pending.distinct(), token)
    }

    private fun queryPurchases(
        billing: BillingClient,
        onAnswer: (BillingResult, Snapshot?) -> Unit,
    ) {
        val params = QueryPurchasesParams.newBuilder()
            .setProductType(BillingClient.ProductType.INAPP)
            .build()
        billing.queryPurchasesAsync(params) { result, purchases ->
            if (result.responseCode != BillingClient.BillingResponseCode.OK) {
                // Not an answer: the caller keeps whatever it had.
                onAnswer(result, null)
                return@queryPurchasesAsync
            }
            onAnswer(result, snapshotFrom(billing, purchases ?: emptyList()))
        }
    }

    /** A definitive answer, or a reason we could not get one. */
    @PluginMethod
    fun getEntitlement(call: PluginCall) {
        withClient(
            onReady = { billing ->
                queryPurchases(billing) { result, snapshot ->
                    if (snapshot == null) {
                        call.resolve(basePayload(result, false, null))
                    } else {
                        call.resolve(basePayload(result, true, snapshot))
                    }
                }
            },
            onFail = { result -> call.resolve(basePayload(result, false, null)) },
        )
    }

    /** Same query, but the UI treats it as "restore my purchase". */
    @PluginMethod
    fun restore(call: PluginCall) {
        getEntitlement(call)
    }

    /**
     * Start the purchase flow for the single Pro product.
     *
     * `launchBillingFlow` only opens the sheet; the real answer arrives through
     * `onPurchasesUpdated`, which resolves the held call with a typed outcome.
     * `ITEM_ALREADY_OWNED` and `USER_CANCELED` are ordinary answers, not errors.
     */
    @PluginMethod
    fun purchase(call: PluginCall) {
        val productId = call.getString("productId")
        if (productId.isNullOrBlank()) {
            call.reject("product_id_required")
            return
        }
        if (productId != PRO_PRODUCT_ID) {
            // This plugin sells exactly one product; never open a sheet for
            // anything else, even if a caller sends a different id.
            call.reject("product_unavailable:unknown_product")
            return
        }
        if (pendingPurchaseCall != null) {
            call.reject("purchase_in_progress")
            return
        }
        val activity: Activity? = bridge.activity
        if (activity == null) {
            call.reject("no_activity")
            return
        }
        withClient(
            onReady = { billing ->
                if (pendingPurchaseCall != null) {
                    call.reject("purchase_in_progress")
                    return@withClient
                }
                val product = QueryProductDetailsParams.Product.newBuilder()
                    .setProductId(productId)
                    .setProductType(BillingClient.ProductType.INAPP)
                    .build()
                val params = QueryProductDetailsParams.newBuilder()
                    .setProductList(listOf(product))
                    .build()
                billing.queryProductDetailsAsync(params) { result, productDetailsResult ->
                    val detailsList = productDetailsResult.productDetailsList
                    if (
                        result.responseCode != BillingClient.BillingResponseCode.OK ||
                        detailsList.isNullOrEmpty()
                    ) {
                        call.reject("product_unavailable:" + responseName(result))
                        return@queryProductDetailsAsync
                    }
                    if (pendingPurchaseCall != null) {
                        call.reject("purchase_in_progress")
                        return@queryProductDetailsAsync
                    }
                    val details: ProductDetails = detailsList.first()
                    val productDetailsParams =
                        BillingFlowParams.ProductDetailsParams.newBuilder()
                            .setProductDetails(details)
                    // Billing 9: one-time products can expose several purchase
                    // options; each carries its own offer token. The plain
                    // single-option product also has one. Omit only when empty.
                    val offerToken =
                        details.oneTimePurchaseOfferDetailsList?.firstOrNull()?.offerToken
                    if (!offerToken.isNullOrBlank()) {
                        productDetailsParams.setOfferToken(offerToken)
                    }
                    val flowParams = BillingFlowParams.newBuilder()
                        .setProductDetailsParamsList(listOf(productDetailsParams.build()))
                        .build()
                    // Hold the call before launching: if Play delivers
                    // onPurchasesUpdated synchronously the callback settles it.
                    pendingPurchaseCall = call
                    // launchBillingFlow can throw (wrong thread, bad params).
                    // Without this guard the held call stayed set forever and
                    // every later purchase() rejected `purchase_in_progress`,
                    // which JS maps to a silent "cancelled" - a permanent dead
                    // buy button until the next resume.
                    val launch = try {
                        billing.launchBillingFlow(activity, flowParams)
                    } catch (error: Exception) {
                        pendingPurchaseCall = null
                        call.resolve(
                            purchasePayload(
                                failureResult(
                                    BillingClient.BillingResponseCode.ERROR,
                                    error.message ?: "launch_failed",
                                ),
                                "failed",
                                null,
                            ),
                        )
                        return@queryProductDetailsAsync
                    }
                    if (pendingPurchaseCall !== call) return@queryProductDetailsAsync
                    when (launch.responseCode) {
                        BillingClient.BillingResponseCode.OK -> {
                            // Settled in onPurchasesUpdated, or by the resume query
                            // if the callback is lost.
                        }
                        BillingClient.BillingResponseCode.ITEM_ALREADY_OWNED -> {
                            // Not a failure: the account owns it already, so the
                            // caller refreshes to confirm instead of seeing an error.
                            pendingPurchaseCall = null
                            call.resolve(purchasePayload(launch, "already_owned", null))
                        }
                        BillingClient.BillingResponseCode.USER_CANCELED -> {
                            pendingPurchaseCall = null
                            call.resolve(purchasePayload(launch, "cancelled", null))
                        }
                        else -> {
                            // Sub-response codes (declined funds / ineligible) ride
                            // along in the payload for JS to turn into friendly copy.
                            pendingPurchaseCall = null
                            call.resolve(purchasePayload(launch, "failed", null))
                        }
                    }
                }
            },
            onFail = { result -> call.reject("not_available:" + responseName(result)) },
        )
    }

    override fun onPurchasesUpdated(result: BillingResult, purchases: List<Purchase>?) {
        val billing = client
        val snapshot =
            if (result.responseCode == BillingClient.BillingResponseCode.OK && billing != null) {
                snapshotFrom(billing, purchases ?: emptyList())
            } else {
                null
            }
        val outcome = when (result.responseCode) {
            BillingClient.BillingResponseCode.OK -> when {
                snapshot == null -> "failed"
                snapshot.owned.contains(PRO_PRODUCT_ID) -> "purchased"
                snapshot.pending.contains(PRO_PRODUCT_ID) -> "pending"
                // An OK answer that does not include the Pro product tells us
                // nothing to grant; treat it as a failed attempt rather than inventing Pro.
                else -> "failed"
            }
            BillingClient.BillingResponseCode.USER_CANCELED -> "cancelled"
            BillingClient.BillingResponseCode.ITEM_ALREADY_OWNED -> "already_owned"
            else -> "failed"
        }
        val payload = purchasePayload(
            result,
            outcome,
            snapshot ?: Snapshot(emptyList(), emptyList(), null),
        )
        val call = pendingPurchaseCall
        pendingPurchaseCall = null
        if (call != null) {
            // Report the snapshot so JS does not need a second round trip.
            call.resolve(payload)
        } else {
            // Out-of-band update while connected: a pending purchase completed
            // or a purchase was made outside the app. Let JS refresh.
            notifyListeners("purchaseUpdated", payload)
        }
    }

    /**
     * On every resume: make sure the BillingClient is connected (Google
     * recommends keeping an active connection while foregrounded so
     * `onPurchasesUpdated` can deliver completed pending purchases), ask Play
     * what is owned, and tell JS. If a purchase call is still open because the
     * sheet callback never arrived, settle it from this authoritative answer.
     */
    override fun handleOnResume() {
        super.handleOnResume()
        if (client == null) return
        withClient(
            onReady = { billing ->
                queryPurchases(billing) { result, snapshot ->
                    if (snapshot == null) {
                        // Not an authoritative answer. If the sheet callback was
                        // lost, still settle the held call so the buy button
                        // unlocks; the next query picks up any real purchase.
                        val stuck = pendingPurchaseCall
                        if (stuck != null) {
                            pendingPurchaseCall = null
                            stuck.resolve(purchasePayload(result, "failed", null))
                        }
                        return@queryPurchases
                    }
                    val call = pendingPurchaseCall
                    if (call != null) {
                        pendingPurchaseCall = null
                        val outcome = when {
                            snapshot.owned.contains(PRO_PRODUCT_ID) -> "purchased"
                            snapshot.pending.contains(PRO_PRODUCT_ID) -> "pending"
                            // Neither owned nor pending yet. This is NOT proof the
                            // user cancelled: Play can take a moment to index a
                            // purchase that just completed, and the JS side treats
                            // "cancelled" as a neutral no-op (no refresh), which
                            // would leave a payer non-Pro until they tapped Buy
                            // again. Report "started" so the caller re-queries.
                            else -> "started"
                        }
                        call.resolve(purchasePayload(result, outcome, snapshot))
                    } else {
                        // Out-of-band change: pending approved while backgrounded,
                        // purchase made on another device, refund or revocation.
                        notifyListeners("purchaseUpdated", basePayload(result, true, snapshot))
                    }
                }
            },
            onFail = { result ->
                // The store is unreachable while a sheet call was open. Settle
                // the call so the buy button cannot stay locked forever; the
                // next resume or query still picks up a completed purchase.
                val call = pendingPurchaseCall
                if (call != null) {
                    pendingPurchaseCall = null
                    call.resolve(purchasePayload(result, "failed", null))
                }
            },
        )
    }

    /**
     * A non-consumable must be acknowledged or Play refunds it after three
     * days. Doing it here means an interrupted UI cannot cost the purchase:
     * every query and purchase update retries it until Play confirms.
     */
    private fun acknowledgeIfNeeded(billing: BillingClient, purchase: Purchase) {
        if (purchase.isAcknowledged) return
        val params = AcknowledgePurchaseParams.newBuilder()
            .setPurchaseToken(purchase.purchaseToken)
            .build()
        billing.acknowledgePurchase(params) { /* best effort; retried on next query */ }
    }
}
