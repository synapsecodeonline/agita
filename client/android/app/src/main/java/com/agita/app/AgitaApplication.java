package com.agita.app;

import android.app.Application;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.webkit.WebView;

// zera o cache HTTP do WebView a cada abertura do app — sem isso o
// Android pode servir a UI velha do cache mesmo com APK novo
public class AgitaApplication extends Application {
    private static final String TAG = "AgitaApp";

    @Override
    public void onCreate() {
        super.onCreate();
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
}
