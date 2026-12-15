package com.agita.app;

import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;

import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;

public class MainActivity extends BridgeActivity {
    private static final String TAG = "AgitaDeepLink";
    private static final String PROD_BASE = "https://agitaweb.tech";
    private final Handler handler = new Handler(Looper.getMainLooper());

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(MicPermissionPlugin.class);
        registerPlugin(CameraPermissionPlugin.class);
        registerPlugin(LiveServicePlugin.class);
        registerPlugin(GeofencePlugin.class);
        registerPlugin(PlayBillingPlugin.class);
        registerPlugin(PipPlugin.class);
        registerPlugin(SystemUiPlugin.class);
        super.onCreate(savedInstanceState);
        handleIntent(getIntent());
        // ponte pro JS abrir a tela "Abrir links compatíveis" do Android
        WebView wv = (getBridge() != null) ? getBridge().getWebView() : null;
        if (wv != null) {
            installDeadHostGuard(wv);
            // WebView servia index.html/JS velhos do cache mesmo após deploy novo
            // (update-install mantém os dados do app) → abria versão antiga.
            // Limpa o cache na abertura fria: assets têm hash imutável, então
            // só o HTML/revalida — custo quase zero.
            wv.clearCache(true);
            wv.addJavascriptInterface(new Object() {
                @android.webkit.JavascriptInterface
                public void openNotificationSettings() {
                    try {
                        Intent i = new Intent("android.settings.APP_NOTIFICATION_SETTINGS");
                        i.putExtra("android.provider.extra.APP_PACKAGE", getPackageName());
                        startActivity(i);
                    } catch (Exception e) {
                        startActivity(new Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                                android.net.Uri.parse("package:" + getPackageName())));
                    }
                }
                @android.webkit.JavascriptInterface
                public void openAppLinkSettings() {
                    // JavascriptInterface roda em thread de fundo — startActivity
                    // precisa da UI thread + FLAG_ACTIVITY_NEW_TASK
                    runOnUiThread(() -> {
                        try {
                            // "android.settings.APP_OPEN_BY_DEFAULT" como string — a constante
                            // não existe em compileSdks antigos. Cai direto em "Abrir links
                            // compatíveis" (onde fica "Endereços web suportados")
                            Intent i = new Intent("android.settings.APP_OPEN_BY_DEFAULT",
                                    android.net.Uri.parse("package:" + getPackageName()));
                            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                            startActivity(i);
                        } catch (Exception e) {
                            try {
                                Intent i = new Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                                        android.net.Uri.parse("package:" + getPackageName()));
                                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                                startActivity(i);
                            } catch (Exception ignored) {}
                        }
                    });
                }
            }, "AgitaNative");
        }
    }

    // Guarda contra config/URL morta: APKs antigos apontavam pra hosts que
    // não existem mais (ngrok de dev, onrender, localhost). Se o server.url
    // ou uma navegação tocar num host morto, redireciona pra produção —
    // o app nunca mais mostra tela de erro feia de domínio extinto.
    // Subclass do BridgeWebViewClient preserva TODO o comportamento do
    // Capacitor (bridge JS, local server, intents) — só intercepta host morto.
    private void installDeadHostGuard(WebView wv) {
        try {
            wv.setWebViewClient(new BridgeWebViewClient(getBridge()) {
                private boolean deadHost(String url) {
                    if (url == null) return false;
                    String h = Uri.parse(url).getHost();
                    if (h == null) return false;
                    h = h.toLowerCase();
                    return h.endsWith("ngrok-free.dev") || h.endsWith("ngrok.app")
                            || h.endsWith("ngrok.io") || h.endsWith("onrender.com")
                            || h.equals("localhost") || h.equals("127.0.0.1")
                            || h.equals("10.0.2.2");
                }
                private String prodUrl(String url) {
                    try {
                        Uri u = Uri.parse(url);
                        String path = u.getPath() != null ? u.getPath() : "/app";
                        String q = u.getQuery() != null ? "?" + u.getQuery() : "";
                        return PROD_BASE + (path.startsWith("/app") ? path : "/app" + path) + q;
                    } catch (Exception e) { return PROD_BASE + "/app"; }
                }
                @Override
                public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                    if (request != null && request.isForMainFrame() && deadHost(request.getUrl().toString())) {
                        view.loadUrl(prodUrl(request.getUrl().toString()));
                        return true;
                    }
                    return super.shouldOverrideUrlLoading(view, request);
                }
                @Override
                public boolean shouldOverrideUrlLoading(WebView view, String url) {
                    if (deadHost(url)) {
                        view.loadUrl(prodUrl(url));
                        return true;
                    }
                    return super.shouldOverrideUrlLoading(view, url);
                }
                @Override
                public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                    // cobre o load INICIAL do server.url (não passa por
                    // shouldOverrideUrlLoading): host morto → vai pra prod
                    if (request != null && request.isForMainFrame() && deadHost(request.getUrl().toString())) {
                        view.loadUrl(prodUrl(request.getUrl().toString()));
                        return;
                    }
                    super.onReceivedError(view, request, error);
                }
            });
        } catch (Exception e) {
            Log.w(TAG, "dead-host guard falhou (seguindo sem ele): " + e.getMessage());
        }
    }

    @Override
    public void onUserLeaveHint() {
        // assistindo live de outra pessoa → picture-in-picture: o vídeo
        // continua na telinha flutuante em vez de congelar em background
        if (PipPlugin.enabled && android.os.Build.VERSION.SDK_INT >= 26
                && !isInPictureInPictureMode()) {
            try {
                enterPictureInPictureMode(new android.app.PictureInPictureParams.Builder()
                        .setAspectRatio(new android.util.Rational(16, 9))
                        .build());
                return;
            } catch (Exception ignored) {}
        }
        super.onUserLeaveHint();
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
        // "agita_url" = notificação montada pelo nosso serviço;
        // "url" = data do FCM quando o sistema exibe a notif (app morto) e o
        // clique reabre o app — as data keys chegam como extras do intent
        String url = intent != null ? intent.getStringExtra("agita_url") : null;
        if (url == null || url.isEmpty()) url = intent != null ? intent.getStringExtra("url") : null;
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
