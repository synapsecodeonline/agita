package com.agita.app;

import android.app.Application;
import android.content.SharedPreferences;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.webkit.WebView;

import java.io.File;

// zera o cache HTTP do WebView a cada abertura do app — sem isso o
// Android pode servir a UI velha do cache mesmo com APK novo
public class AgitaApplication extends Application {
    private static final String TAG = "AgitaApp";

    @Override
    public void onCreate() {
        super.onCreate();
        purgeWebViewStorageOnce();
        new Handler(Looper.getMainLooper()).postDelayed(() -> {
            try {
                WebView tmp = new WebView(this);
                tmp.clearCache(true);
                tmp.destroy();
                Log.i(TAG, "cache do WebView limpo");
            } catch (Exception e) {
                Log.w(TAG, "falha ao limpar cache", e);
            }
        }, 300);
    }

    // UMA vez por instalação: apaga do disco os diretórios onde o WebView
    // guarda service worker e caches (HTTP/code/GPU). Versões antigas do
    // app registravam um SW com precache — ele servia a UI velha pra sempre.
    // Roda ANTES do WebView existir → a primeira pintura já é a versão nova.
    // Local Storage/Cookies/IndexedDB ficam intactos → sessão preservada.
    private void purgeWebViewStorageOnce() {
        SharedPreferences prefs = getSharedPreferences("agita", MODE_PRIVATE);
        if (prefs.getBoolean("webview_purged_v17", false)) return;
        prefs.edit().putBoolean("webview_purged_v17", true).apply();
        File base = new File(getApplicationInfo().dataDir, "app_webview");
        String[] targets = {"Service Worker", "Cache", "Code Cache", "GPUCache"};
        File def = new File(base, "Default");
        for (String t : targets) {
            deleteRecursive(new File(def, t));
            deleteRecursive(new File(base, t)); // algumas ROMs não usam "Default"
        }
        Log.i(TAG, "storage de SW/cache do WebView removida");
    }

    private static void deleteRecursive(File f) {
        if (!f.exists()) return;
        if (f.isDirectory()) {
            File[] kids = f.listFiles();
            if (kids != null) for (File k : kids) deleteRecursive(k);
        }
        f.delete();
    }
}
