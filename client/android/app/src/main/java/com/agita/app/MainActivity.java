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
        // Carga fresca UMA vez por instalação: mata SW zumbi + CacheStorage e
        // recarrega com URL única (?_fresh). O WebView fica INVISÍVEL até a
        // versão fresca commitar — nunca pinta o cache velho, nem por 1 frame.
        // Depois disso o check de versão do main.jsx cobre deploys futuros.
        android.content.SharedPreferences prefs = getSharedPreferences("agita", MODE_PRIVATE);
        if (!prefs.getBoolean("fresh_load_done", false) && wv != null) {
            prefs.edit().putBoolean("fresh_load_done", true).apply();
            wv.setAlpha(0f);
            handler.postDelayed(() -> {
                wv.evaluateJavascript(
                    "if(navigator.serviceWorker){navigator.serviceWorker.getRegistrations().then(function(r){r.forEach(function(x){x.unregister()})})};" +
                    "if(window.caches){caches.keys().then(function(k){k.forEach(function(c){caches.delete(c)})})};", null);
            }, 600);
            handler.postDelayed(() -> {
                wv.getSettings().setCacheMode(android.webkit.WebSettings.LOAD_NO_CACHE);
                wv.loadUrl("https://slicer-rebel-catering.ngrok-free.dev/?_fresh=" + System.currentTimeMillis());
            }, 1800);
            // Revela só quando a URL fresca commitar de verdade (polling),
            // com fallback de 12s pra não deixar tela preta se falhar
            final long deadline = System.currentTimeMillis() + 12000;
            Runnable reveal = new Runnable() {
                @Override public void run() {
                    String u = wv.getUrl();
                    if (u != null && u.contains("_fresh")) {
                        handler.postDelayed(() -> {
                            wv.setAlpha(1f);
                            wv.getSettings().setCacheMode(android.webkit.WebSettings.LOAD_DEFAULT);
                        }, 800);
                    } else if (System.currentTimeMillis() < deadline) {
                        handler.postDelayed(this, 400);
                    } else {
                        wv.setAlpha(1f);
                    }
                }
            };
            handler.postDelayed(reveal, 2500);
        }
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
