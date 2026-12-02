package com.agita.app;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Intent;
import android.graphics.BitmapFactory;
import android.os.Build;
import android.util.Log;

import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;

import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;

import java.util.Map;

// Recebe TODO push FCM (data-only) e monta a notificação do sistema.
// - rolê novo / acendeu / perto: notificação simples que abre o app no rolê
// - confirm_req: notificação com botões ✅ Confirmo / ❌ Não confirmo,
//   respondidos direto da barra via ConfirmActionReceiver → /api/push/confirm-action
public class AgitaMessagingService extends FirebaseMessagingService {
    static final String CHANNEL_ID = "agita";
    private static final String TAG = "AgitaFCM";

    @Override
    public void onCreate() {
        super.onCreate();
        ensureChannel();
    }

    private void ensureChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationChannel ch = new NotificationChannel(CHANNEL_ID, "Agita",
                NotificationManager.IMPORTANCE_HIGH);
        ch.setDescription("Rolês rolando e gente pertinho");
        ch.enableVibration(true);
        getSystemService(NotificationManager.class).createNotificationChannel(ch);
    }

    private PendingIntent openIntent(String url, int requestCode) {
        Intent i = new Intent(this, MainActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        if (url != null && !url.isEmpty()) i.putExtra("agita_url", url);
        return PendingIntent.getActivity(this, requestCode, i,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private void addAction(NotificationCompat.Builder b, String action, String label,
                           RemoteMessage msg, int requestCode) {
        Map<String, String> d = msg.getData();
        Intent i = new Intent(this, ConfirmActionReceiver.class)
                .putExtra("action", action)
                .putExtra("request_id", d.get("request_id"))
                .putExtra("action_token", d.get("action_token"));
        b.addAction(0, label, PendingIntent.getBroadcast(this, requestCode, i,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE));
    }

    @Override
    public void onMessageReceived(RemoteMessage msg) {
        Map<String, String> d = msg.getData();
        if (d.isEmpty()) return;
        ensureChannel();

        String type = d.get("type");
        String title = d.get("title");
        String body = d.get("body");
        String url = d.get("url");
        if (title == null || title.isEmpty()) title = "Agita";

        NotificationCompat.Builder b = new NotificationCompat.Builder(this, CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_notification)
                .setLargeIcon(BitmapFactory.decodeResource(getResources(), R.mipmap.ic_launcher))
                .setContentTitle(title)
                .setContentText(body == null ? "" : body)
                .setAutoCancel(true)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setContentIntent(openIntent(url, (url == null ? "" : url).hashCode()));

        int notifId;
        if ("confirm_req".equals(type)) {
            notifId = ("confirm:" + d.get("request_id")).hashCode();
            b.setStyle(new NotificationCompat.BigTextStyle()
                    .bigText((d.get("from_name") != null ? d.get("from_name") + " pediu confirmação de encontro\n" : "")
                            + (body == null ? "" : body)));
            addAction(b, "accept", "✅ Confirmo", msg, notifId * 2);
            addAction(b, "decline", "❌ Não confirmo", msg, notifId * 2 + 1);
        } else {
            notifId = (url == null ? "" : url).hashCode();
        }

        try {
            NotificationManagerCompat.from(this).notify(notifId, b.build());
        } catch (SecurityException e) {
            // POST_NOTIFICATIONS negado — nada a fazer
            Log.w(TAG, "sem permissão de notificação");
        }
    }

    @Override
    public void onNewToken(String token) {
        super.onNewToken(token);
        // o token novo chega ao servidor no próximo register() do plugin —
        // nada a fazer aqui
    }
}
