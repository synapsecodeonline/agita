package com.agita.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.util.Log;

import org.json.JSONObject;

import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;

import java.nio.charset.StandardCharsets;

// Botão ✅/❌ da notificação de confirmação de encontro.
// Chama o endpoint sem sessão — a prova é o HMAC (action_token) gerado pelo servidor.
public class ConfirmActionReceiver extends BroadcastReceiver {
    private static final String TAG = "AgitaConfirm";
    private static final String API = "https://slicer-rebel-catering.ngrok-free.dev/api/push/confirm-action";

    @Override
    public void onReceive(Context context, Intent intent) {
        final String action = intent.getStringExtra("action");
        final String requestId = intent.getStringExtra("request_id");
        final String token = intent.getStringExtra("action_token");
        if (action == null || requestId == null || token == null) return;

        final PendingResult pending = goAsync();
        new Thread(() -> {
            try {
                JSONObject body = new JSONObject()
                        .put("request_id", requestId)
                        .put("action", action)
                        .put("token", token);
                HttpURLConnection c = (HttpURLConnection) new URL(API).openConnection();
                c.setRequestMethod("POST");
                c.setRequestProperty("Content-Type", "application/json");
                c.setConnectTimeout(8000);
                c.setReadTimeout(8000);
                c.setDoOutput(true);
                try (OutputStream os = c.getOutputStream()) {
                    os.write(body.toString().getBytes(StandardCharsets.UTF_8));
                }
                int code = c.getResponseCode();
                Log.i(TAG, "confirm-action " + action + " -> HTTP " + code);
                c.disconnect();
            } catch (Exception e) {
                Log.w(TAG, "confirm-action falhou: " + e.getMessage());
            } finally {
                pending.finish();
            }
        }).start();
    }
}
