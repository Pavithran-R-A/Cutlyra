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
 * Thin Play Billing client for Cutlyra's one-time Pro unlock.
 *
 * Deliberately dumb: it reports what the store says (owned / pending / token)
 * and never decides what "Pro" means. The state machine lives in TypeScript
 * (packages/editor-core/src/pro/entitlements.ts) so it can be tested without a
 * device, and so the same rules apply on every platform.
 *
 * No server is involved. A one-time non-consumable cannot be verified
 * out-of-band without a backend, so entitlement is Play's own answer
 * (`queryPurchasesAsync`) plus a local cache that is allowed to grant while
 * offline. Nothing here reads user data, and the plugin makes no network calls
 * of its own - BillingClient talks to Play.
 */
@CapacitorPlugin(name = "CutlyraBilling")
class CutlyraBillingPlugin : Plugin(), PurchasesUpdatedListener {
    private var client: BillingClient? = null
    private var connected = false

    /**
     * The purchase flow's call, held open until Play answers. Resolving at
     * `launchBillingFlow` time was a real defect: the sheet returns
     * immediately, the JS then queried Play before the purchase existed and
     * cached "not owned", so a payer stayed non-Pro until they hit Restore.
     */
    private var pendingPurchaseCall: PluginCall? = null

    override fun load() {
        client = BillingClient.newBuilder(context)
            .setListener(this)
            .enablePendingPurchases(
                PendingPurchasesParams.newBuilder().enableOneTimeProducts().build(),
            )
            // 8.x: let Play reconnect itself instead of failing the next call.
            .enableAutoServiceReconnection()
            .build()
    }

    /**
     * Connect once per process. Play can drop the connection at any time, so a
     * failed call reconnects before reporting failure to the caller.
     */
    private fun withClient(onReady: (BillingClient) -> Unit, onFail: (String) -> Unit) {
        val billing = client ?: run {
            onFail("billing_unavailable")
            return
        }
        if (connected && billing.isReady) {
            onReady(billing)
            return
        }
        billing.startConnection(object : BillingClientStateListener {
            override fun onBillingSetupFinished(result: BillingResult) {
                if (result.responseCode == BillingClient.BillingResponseCode.OK) {
                    connected = true
                    onReady(billing)
                } else {
                    connected = false
                    onFail(responseName(result))
                }
            }

            override fun onBillingServiceDisconnected() {
                connected = false
            }
        })
    }

    private fun responseName(result: BillingResult): String =
        "${result.responseCode}:${result.debugMessage ?: ""}"

    private fun report(
        call: PluginCall,
        available: Boolean,
        owned: List<String>,
        pending: List<String>,
        token: String?,
        message: String?,
    ) {
        val ret = JSObject()
        ret.put("available", available)
        ret.put("ownedProductIds", owned.toTypedArray())
        ret.put("pendingProductIds", pending.toTypedArray())
        ret.put("purchaseToken", token)
        ret.put("message", message)
        call.resolve(ret)
    }

    /** A definitive answer, or a reason we could not get one. */
    @PluginMethod
    fun getEntitlement(call: PluginCall) {
        withClient(
            onReady = { billing ->
                val params = QueryPurchasesParams.newBuilder()
                    .setProductType(BillingClient.ProductType.INAPP)
                    .build()
                billing.queryPurchasesAsync(params) { result, purchases ->
                    if (result.responseCode != BillingClient.BillingResponseCode.OK) {
                        // Not an answer: the caller keeps whatever it had.
                        report(call, false, emptyList(), emptyList(), null, responseName(result))
                        return@queryPurchasesAsync
                    }
                    val owned = mutableListOf<String>()
                    val pending = mutableListOf<String>()
                    var token: String? = null
                    for (purchase in purchases) {
                        val products = purchase.products
                        when (purchase.purchaseState) {
                            Purchase.PurchaseState.PURCHASED -> {
                                owned.addAll(products)
                                token = purchase.purchaseToken
                                acknowledgeIfNeeded(billing, purchase)
                            }
                            Purchase.PurchaseState.PENDING -> pending.addAll(products)
                            else -> Unit
                        }
                    }
                    report(call, true, owned, pending, token, null)
                }
            },
            onFail = { message -> report(call, false, emptyList(), emptyList(), null, message) },
        )
    }

    /** Same query, but the UI treats it as "restore my purchase". */
    @PluginMethod
    fun restore(call: PluginCall) {
        getEntitlement(call)
    }

    /**
     * Start the purchase flow for the single Pro product. The result arrives
     * through onPurchasesUpdated; JS also calls getEntitlement afterwards, so an
     * interrupted sheet is harmless.
     */
    @PluginMethod
    fun purchase(call: PluginCall) {
        val productId = call.getString("productId")
        if (productId.isNullOrBlank()) {
            call.reject("product_id_required")
            return
        }
        val activity: Activity? = bridge.activity
        if (activity == null) {
            call.reject("no_activity")
            return
        }
        withClient(
            onReady = { billing ->
                val product = QueryProductDetailsParams.Product.newBuilder()
                    .setProductId(productId)
                    .setProductType(BillingClient.ProductType.INAPP)
                    .build()
                val params = QueryProductDetailsParams.newBuilder()
                    .setProductList(listOf(product))
                    .build()
                billing.queryProductDetailsAsync(params) { result, productDetailsResult ->
                    // Billing 8 returns ProductDetailsResult, whose list is nullable.
                    val detailsList = productDetailsResult.productDetailsList
                    if (
                        result.responseCode != BillingClient.BillingResponseCode.OK ||
                        detailsList.isNullOrEmpty()
                    ) {
                        call.reject("product_unavailable:" + responseName(result))
                        return@queryProductDetailsAsync
                    }
                    val details: ProductDetails = detailsList.first()
                    val flowParams = BillingFlowParams.newBuilder()
                        .setProductDetailsParamsList(
                            listOf(
                                BillingFlowParams.ProductDetailsParams.newBuilder()
                                    .setProductDetails(details)
                                    .build(),
                            ),
                        )
                        .build()
                    if (pendingPurchaseCall != null) {
                        call.reject("purchase_in_progress")
                        return@queryProductDetailsAsync
                    }
                    val launch = billing.launchBillingFlow(activity, flowParams)
                    if (launch.responseCode != BillingClient.BillingResponseCode.OK) {
                        // ITEM_ALREADY_OWNED is not a failure: the account owns it
                        // already, so the caller should refresh instead of showing
                        // an error to someone who has paid.
                        call.reject("launch_failed:" + responseName(launch))
                    } else {
                        // Settled in onPurchasesUpdated, when Play actually knows.
                        pendingPurchaseCall = call
                    }
                }
            },
            onFail = { message -> call.reject("not_available:" + message) },
        )
    }

    override fun onPurchasesUpdated(result: BillingResult, purchases: MutableList<Purchase>?) {
        val billing = client ?: return
        val owned = mutableListOf<String>()
        val pending = mutableListOf<String>()
        var token: String? = null
        for (purchase in purchases ?: emptyList()) {
            when (purchase.purchaseState) {
                Purchase.PurchaseState.PURCHASED -> {
                    owned.addAll(purchase.products)
                    token = purchase.purchaseToken
                    acknowledgeIfNeeded(billing, purchase)
                }
                Purchase.PurchaseState.PENDING -> pending.addAll(purchase.products)
                else -> Unit
            }
        }
        val payload = JSObject()
        payload.put("responseCode", result.responseCode)
        payload.put("ownedProductIds", owned.toTypedArray())
        payload.put("pendingProductIds", pending.toTypedArray())
        payload.put("purchaseToken", token)
        payload.put("message", result.debugMessage)
        val call = pendingPurchaseCall
        pendingPurchaseCall = null
        if (call != null) {
            if (result.responseCode == BillingClient.BillingResponseCode.OK) {
                // Report the snapshot so JS does not need a second round trip.
                report(call, true, owned, pending, token, null)
            } else {
                call.reject("purchase_failed:" + responseName(result))
            }
        }
        notifyListeners("purchaseUpdated", payload)
    }

    /**
     * A non-consumable must be acknowledged or Play refunds it after three
     * days. Doing it here means an interrupted UI cannot cost the purchase.
     */
    private fun acknowledgeIfNeeded(billing: BillingClient, purchase: Purchase) {
        if (purchase.isAcknowledged) return
        val params = AcknowledgePurchaseParams.newBuilder()
            .setPurchaseToken(purchase.purchaseToken)
            .build()
        billing.acknowledgePurchase(params) { /* best effort; retried on next query */ }
    }
}
