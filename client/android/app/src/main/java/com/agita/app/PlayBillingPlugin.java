package com.agita.app;

import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;

import com.android.billingclient.api.AcknowledgePurchaseParams;
import com.android.billingclient.api.BillingClient;
import com.android.billingclient.api.BillingClientStateListener;
import com.android.billingclient.api.BillingFlowParams;
import com.android.billingclient.api.BillingResult;
import com.android.billingclient.api.ProductDetails;
import com.android.billingclient.api.Purchase;
import com.android.billingclient.api.PurchasesUpdatedListener;
import com.android.billingclient.api.QueryProductDetailsParams;
import com.android.billingclient.api.QueryPurchasesParams;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.Arrays;
import java.util.List;

// Play Billing: assinatura Premium comprada dentro do app instalado pela
// Play Store. O APK sideload continua usando Stripe (web checkout) — a
// conta premium no servidor é a mesma (is_premium), canal não importa.
// Produto no Play Console: assinatura "premium_mensal" (BRL 9,90/mês).
@CapacitorPlugin(name = "PlayBilling")
public class PlayBillingPlugin extends Plugin implements PurchasesUpdatedListener {

    static final String PREMIUM_PRODUCT = "premium_mensal";
    private static final String PLAY_STORE = "com.android.vending";

    private BillingClient billingClient;
    private PluginCall pendingCall;

    @PluginMethod
    public void isPlayDistribution(PluginCall call) {
        JSObject out = new JSObject();
        out.put("play", isInstalledFromPlay());
        call.resolve(out);
    }

    private boolean isInstalledFromPlay() {
        try {
            String installer = getContext().getPackageManager()
                    .getInstallSourceInfo(getContext().getPackageName()).getInstallingPackageName();
            return PLAY_STORE.equals(installer);
        } catch (PackageManager.NameNotFoundException e) {
            return false;
        }
    }

    private BillingClient ensureClient() {
        if (billingClient != null && billingClient.isReady()) return billingClient;
        billingClient = BillingClient.newBuilder(getContext())
                .setListener(this)
                .enablePendingPurchases(
                        com.android.billingclient.api.PendingPurchasesParams.newBuilder().enableOneTimeProducts().build())
                .build();
        return billingClient;
    }

    private void connect(final PluginCall call, final Runnable onReady) {
        final BillingClient client = ensureClient();
        if (client.isReady()) { onReady.run(); return; }
        client.startConnection(new BillingClientStateListener() {
            @Override public void onBillingSetupFinished(BillingResult result) {
                getActivity().runOnUiThread(() -> {
                    if (result.getResponseCode() == BillingClient.BillingResponseCode.OK) onReady.run();
                    else call.reject("billing_setup_" + result.getResponseCode());
                });
            }
            @Override public void onBillingServiceDisconnected() {
                billingClient = null;
            }
        });
    }

    @PluginMethod
    public void purchase(PluginCall call) {
        if (!isInstalledFromPlay()) {
            call.reject("not_play_distribution");
            return;
        }
        connect(call, () -> launchPurchase(call));
    }

    private void launchPurchase(PluginCall call) {
        QueryProductDetailsParams.Product product = QueryProductDetailsParams.Product.newBuilder()
                .setProductId(PREMIUM_PRODUCT)
                .setProductType(BillingClient.ProductType.SUBS)
                .build();
        QueryProductDetailsParams params = QueryProductDetailsParams.newBuilder()
                .setProductList(Arrays.asList(product))
                .build();
        billingClient.queryProductDetailsAsync(params, (result, queryResult) -> {
            getActivity().runOnUiThread(() -> {
                List<ProductDetails> detailsList = queryResult != null
                        ? queryResult.getProductDetailsList() : null;
                if (result.getResponseCode() != BillingClient.BillingResponseCode.OK
                        || detailsList == null || detailsList.isEmpty()) {
                    call.reject("product_not_found_" + result.getResponseCode());
                    return;
                }
                ProductDetails pd = detailsList.get(0);
                List<ProductDetails.SubscriptionOfferDetails> offers = pd.getSubscriptionOfferDetails();
                if (offers == null || offers.isEmpty()) {
                    call.reject("no_offers");
                    return;
                }
                // oferta base (sem trial) — a primeira da lista é a padrão da loja
                ProductDetails.SubscriptionOfferDetails offer = offers.get(0);
                BillingFlowParams.ProductDetailsParams pdp =
                        BillingFlowParams.ProductDetailsParams.newBuilder()
                                .setProductDetails(pd)
                                .setOfferToken(offer.getOfferToken())
                                .build();
                BillingFlowParams flowParams = BillingFlowParams.newBuilder()
                        .setProductDetailsParamsList(Arrays.asList(pdp))
                        .build();
                pendingCall = call;
                Activity activity = getActivity();
                if (activity == null) { call.reject("no_activity"); return; }
                BillingResult br = billingClient.launchBillingFlow(activity, flowParams);
                if (br.getResponseCode() != BillingClient.BillingResponseCode.OK) {
                    pendingCall = null;
                    call.reject("launch_" + br.getResponseCode());
                }
            });
        });
    }

    @Override
    public void onPurchasesUpdated(BillingResult result, List<Purchase> purchases) {
        PluginCall call = pendingCall;
        pendingCall = null;
        if (call == null) return;
        getActivity().runOnUiThread(() -> {
            int code = result.getResponseCode();
            if (code == BillingClient.BillingResponseCode.OK && purchases != null) {
                for (Purchase p : purchases) {
                    if (p.getPurchaseState() == Purchase.PurchaseState.PURCHASED
                            && p.getProducts().contains(PREMIUM_PRODUCT)) {
                        acknowledge(p);
                        JSObject out = new JSObject();
                        out.put("purchaseToken", p.getPurchaseToken());
                        out.put("productId", PREMIUM_PRODUCT);
                        out.put("orderId", p.getOrderId());
                        call.resolve(out);
                        return;
                    }
                }
                call.reject("no_purchase");
            } else if (code == BillingClient.BillingResponseCode.USER_CANCELED) {
                call.reject("user_canceled");
            } else if (code == BillingClient.BillingResponseCode.ITEM_ALREADY_OWNED) {
                // já assinante — devolve o token da compra ativa pra restaurar
                restore(call);
            } else {
                call.reject("purchase_" + code);
            }
        });
    }

    private void acknowledge(Purchase p) {
        if (p.isAcknowledged()) return;
        billingClient.acknowledgePurchase(AcknowledgePurchaseParams.newBuilder()
                .setPurchaseToken(p.getPurchaseToken()).build(), r -> {});
    }

    // restaura compras ativas (reinstalação, troca de aparelho)
    @PluginMethod
    public void restore(PluginCall call) {
        connect(call, () -> {
            billingClient.queryPurchasesAsync(
                    QueryPurchasesParams.newBuilder()
                            .setProductType(BillingClient.ProductType.SUBS).build(),
                    (result, purchases) -> getActivity().runOnUiThread(() -> {
                        if (result.getResponseCode() != BillingClient.BillingResponseCode.OK) {
                            call.reject("query_" + result.getResponseCode());
                            return;
                        }
                        for (Purchase p : purchases) {
                            if (p.getPurchaseState() == Purchase.PurchaseState.PURCHASED
                                    && p.getProducts().contains(PREMIUM_PRODUCT)) {
                                acknowledge(p);
                                JSObject out = new JSObject();
                                out.put("purchaseToken", p.getPurchaseToken());
                                out.put("productId", PREMIUM_PRODUCT);
                                call.resolve(out);
                                return;
                            }
                        }
                        call.reject("no_purchase");
                    }));
        });
    }

    // cancela/troca de pagamento só existe no Google Play — abre a tela oficial
    @PluginMethod
    public void manage(PluginCall call) {
        try {
            Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse(
                    "https://play.google.com/store/account/subscriptions?sku="
                            + PREMIUM_PRODUCT + "&package=" + getContext().getPackageName()));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(i);
            call.resolve();
        } catch (Exception e) {
            call.reject(e.getMessage());
        }
    }
}
