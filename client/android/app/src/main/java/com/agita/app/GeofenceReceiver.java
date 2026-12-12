package com.agita.app;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;

import androidx.core.app.NotificationCompat;

import com.google.android.gms.location.Geofence;
import com.google.android.gms.location.GeofencingEvent;

// Disparado pelo Play Services quando o usuário ENTRA numa cerca.
// Lê nome/cooldown do SharedPreferences (app pode estar morto) e posta
// notificação que abre o app direto no rolê via deep link /festa/{id}.
public class GeofenceReceiver extends BroadcastReceiver {
    private static final String CHANNEL = "agita";
    private static final long COOLDOWN_MS = 6 * 3600 * 1000L;

    @Override
    public void onReceive(Context ctx, Intent intent) {
        GeofencingEvent evt = GeofencingEvent.fromIntent(intent);
        if (evt == null || evt.getGeofenceTransition() != Geofence.GEOFENCE_TRANSITION_ENTER) return;
        if (evt.getTriggeringGeofences() == null) return;

        SharedPreferences prefs = ctx.getSharedPreferences(GeofencePlugin.PREFS, 0);
        NotificationManager nm = ctx.getSystemService(NotificationManager.class);
        if (nm == null) return;
        if (Build.VERSION.SDK_INT >= 26) {
            nm.createNotificationChannel(new NotificationChannel(
                CHANNEL, "Agita", NotificationManager.IMPORTANCE_HIGH));
        }
        long now = System.currentTimeMillis();
        for (Geofence g : evt.getTriggeringGeofences()) {
            String id = g.getRequestId();
            if (now - prefs.getLong("ping_" + id, 0) < COOLDOWN_MS) continue;
            prefs.edit().putLong("ping_" + id, now).apply();
            String name = prefs.getString("name_" + id, "Rolê");

            Intent open = new Intent(ctx, MainActivity.class);
            open.putExtra("agita_url", "/festa/" + id);
            open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            int flags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= 31) flags |= PendingIntent.FLAG_MUTABLE;
            PendingIntent pi = PendingIntent.getActivity(ctx,
                (int) (now % 2147483647), open, flags);

            nm.notify((int) (now % 2147483647), new NotificationCompat.Builder(ctx, CHANNEL)
                .setSmallIcon(R.drawable.ic_notification)
                .setContentTitle("🎧 Rolê perto de você!")
                .setContentText(name + " — tem gente no bate-papo.")
                .setAutoCancel(true)
                .setContentIntent(pi)
                .build());
        }
    }
}
