package com.agita.app;

import android.content.Intent;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.webkit.WebView;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    private static final String TAG = "AgitaDeepLink";
    private final Handler handler = new Handler(Looper.getMainLooper());

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(MicPermissionPlugin.class);
        registerPlugin(CameraPermissionPlugin.class);
        super.onCreate(savedInstanceState);
        handleIntent(getIntent());
        // ponte pro JS abrir a tela "Abrir links compatíveis" do Android
        WebView wv = (getBridge() != null) ? getBridge().getWebView() : null;
        if (wv != null) {
            // WebView servia index.html/JS velhos do cache mesmo após deploy novo
            // (update-install mantém os dados do app) → abria versão antiga.
            // Limpa o cache na abertura fria: assets têm hash imutável, então
            // só o HTML/revalida — custo quase zero.
            wv.clearCache(true);
            // NO_CACHE: reload disparado pelo check de versão não pode cair
            // no cache de novo — toda carga busca a versão atual do servidor
            wv.getSettings().setCacheMode(android.webkit.WebSettings.LOAD_NO_CACHE);
            wv.addJavascriptInterface(new Object() {
                @android.webkit.JavascriptInterface
                public void openAppLinkSettings() {
                    try {
                        // "android.settings.APP_OPEN_BY_DEFAULT" como string — a constante
                        // não existe em compileSdks antigos
                        startActivity(new Intent("android.settings.APP_OPEN_BY_DEFAULT",
                                android.net.Uri.parse("package:" + getPackageName())));
                    } catch (Exception e) {
                        startActivity(new Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                                android.net.Uri.parse("package:" + getPackageName())));
                    }
                }
            }, "AgitaNative");
        }
        // DIAGNÓSTICO: mostra num toast a URL real que o WebView carregou —
        // descobre se o app bate no servidor ou cai em bundle local/cache
        handler.postDelayed(() -> {
            WebView wv3 = (getBridge() != null) ? getBridge().getWebView() : null;
            String url = (wv3 != null) ? wv3.getUrl() : "webview null";
            android.widget.Toast.makeText(this, "Agita → " + url, android.widget.Toast.LENGTH_LONG).show();
            Log.i(TAG, "webview url: " + url);
        }, 4000);
        // Mata o service worker VELHO via JS injetado — ele intercepta TODA
        // request (mesmo URL com ?_fresh) e serve o precache antigo. O bundle
        // velho não tem código pra se desregistrar → se auto-perpetua.
        // evaluateJavascript roda no contexto da página, não depende do app.
        handler.postDelayed(() -> {
            WebView wv2 = (getBridge() != null) ? getBridge().getWebView() : null;
            if (wv2 != null) {
                wv2.evaluateJavascript(
                    "if(navigator.serviceWorker){navigator.serviceWorker.getRegistrations().then(function(r){r.forEach(function(x){x.unregister()})})};" +
                    "if(window.caches){caches.keys().then(function(k){k.forEach(function(c){caches.delete(c)})})};", null);
            }
        }, 800);
        // FORÇA carga fresca na abertura fria: URL única com timestamp —
        // impossível cair no cache HTTP (resolve "1ª abertura = versão velha";
        // no resume o WebView já revalidava e vinha a versão nova)
        handler.postDelayed(() -> {
            WebView wv2 = (getBridge() != null) ? getBridge().getWebView() : null;
            if (wv2 != null) {
                wv2.getSettings().setCacheMode(android.webkit.WebSettings.LOAD_NO_CACHE);
                wv2.loadUrl("https://slicer-rebel-catering.ngrok-free.dev/?_fresh=" + System.currentTimeMillis());
            }
        }, 2500);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleIntent(intent);
    }

    // notificação tocada → abre o app já na tela do rolê.
    // O React pode ainda não ter montado: injeta __agitaDeepLink quando
    // window.__agitaReady ficar true (polling de ~30s no máximo)
    private void handleIntent(Intent intent) {
        String url = intent != null ? intent.getStringExtra("agita_url") : null;
        if (url == null || url.isEmpty() || !url.startsWith("/")) return;
        deliverDeepLink(url, 0);
    }

    private void deliverDeepLink(final String url, final int attempt) {
        if (attempt > 75) { Log.w(TAG, "React não ficou pronto — deep link descartado"); return; }
        WebView wv = (getBridge() != null) ? getBridge().getWebView() : null;
        if (wv == null) { handler.postDelayed(() -> deliverDeepLink(url, attempt + 1), 400); return; }
        wv.evaluateJavascript("window.__agitaReady===true", res -> {
            if (!"true".equals(res)) {
                handler.postDelayed(() -> deliverDeepLink(url, attempt + 1), 400);
                return;
            }
            String jsUrl = url.replace("\\", "\\\\").replace("'", "\\'");
            wv.evaluateJavascript(
                    "window.__agitaDeepLink='" + jsUrl + "';window.dispatchEvent(new Event('agita-deeplink'))",
                    null);
            Log.i(TAG, "deep link entregue: " + url);
        });
    }
}
