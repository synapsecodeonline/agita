package com.agita.app;

import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;

import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.gms.location.Geofence;
import com.google.android.gms.location.GeofencingClient;
import com.google.android.gms.location.GeofencingRequest;
import com.google.android.gms.location.LocationServices;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

// Geofencing: o Android registra "cercas" nos rolês com gente no bate-papo
// e acorda o app quando o usuário entra — notificação com app fechado.
// Metadados (nome do rolê, cooldown) ficam em SharedPreferences pro
// GeofenceReceiver ler sem depender do app estar vivo.
@CapacitorPlugin(name = "Geofence")
public class GeofencePlugin extends Plugin {
    static final String ACTION = "com.agita.app.GEOFENCE_EVENT";
    static final String PREFS = "agita_geofences";
    private GeofencingClient client;

    private GeofencingClient client() {
        if (client == null) client = LocationServices.getGeofencingClient(getContext());
        return client;
    }

    static PendingIntent pendingIntent(Context ctx) {
        Intent i = new Intent(ctx, GeofenceReceiver.class).setAction(ACTION);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 31) flags |= PendingIntent.FLAG_MUTABLE;
        return PendingIntent.getBroadcast(ctx, 0, i, flags);
    }

    private boolean hasFine() {
        return ContextCompat.checkSelfPermission(getContext(),
            android.Manifest.permission.ACCESS_FINE_LOCATION)
            == android.content.pm.PackageManager.PERMISSION_GRANTED;
    }

    @PluginMethod
    public void ensurePermissions(PluginCall call) {
        JSObject out = new JSObject();
        if (!hasFine()) {
            String[] perms = Build.VERSION.SDK_INT >= 29
                ? new String[]{android.Manifest.permission.ACCESS_FINE_LOCATION,
                               android.Manifest.permission.ACCESS_BACKGROUND_LOCATION}
                : new String[]{android.Manifest.permission.ACCESS_FINE_LOCATION};
            ActivityCompat.requestPermissions(getActivity(), perms, 7700);
        }
        out.put("granted", hasFine());
        call.resolve(out);
    }

    @PluginMethod
    public void sync(PluginCall call) {
        if (!hasFine()) { call.reject("sem permissão de localização"); return; }
        JSArray arr = call.getArray("fences");
        if (arr == null) { call.resolve(); return; }
        SharedPreferences prefs = getContext().getSharedPreferences(PREFS, 0);
        SharedPreferences.Editor ed = prefs.edit();
        List<Geofence> fences = new ArrayList<>();
        Set<String> newIds = new HashSet<>();
        try {
            for (int i = 0; i < arr.length(); i++) {
                JSONObject o = arr.getJSONObject(i);
                String id = o.getString("id");
                double lat = o.getDouble("lat"), lng = o.getDouble("lng");
                float radius = (float) o.optDouble("radius", 400);
                String name = o.optString("name", "Rolê");
                if (name.length() > 60) name = name.substring(0, 60);
                fences.add(new Geofence.Builder()
                    .setRequestId(id)
                    .setCircularRegion(lat, lng, Math.max(radius, 100))
                    .setExpirationDuration(Geofence.NEVER_EXPIRE)
                    .setTransitionTypes(Geofence.GEOFENCE_TRANSITION_ENTER)
                    .build());
                newIds.add(id);
                ed.putString("name_" + id, name);
            }
        } catch (JSONException e) { call.reject(e.getMessage()); return; }

        // diff contra a última sync: remove cercas de rolês que saíram
        // (encerrados/sem gente) e limpa metadados órfãos
        try {
            JSONArray ja = new JSONArray(prefs.getString("last_ids", "[]"));
            List<String> stale = new ArrayList<>();
            for (int i = 0; i < ja.length(); i++) {
                String id = ja.getString(i);
                if (!newIds.contains(id)) {
                    stale.add(id);
                    ed.remove("name_" + id);
                    ed.remove("ping_" + id);
                }
            }
            ed.putString("last_ids", new JSONArray(new ArrayList<>(newIds)).toString());
            ed.apply();

            if (stale.isEmpty() && fences.isEmpty()) { call.resolve(); return; }
            if (!stale.isEmpty()) client().removeGeofences(stale);
            if (fences.isEmpty()) { call.resolve(); return; }

            // re-adiciona tudo: Play Services substitui por requestId —
            // evita erro de "duplicate geofence" em syncs repetidas
            List<String> refresh = new ArrayList<>(newIds);
            client().removeGeofences(refresh);
            GeofencingRequest req = new GeofencingRequest.Builder()
                .setInitialTrigger(0)
                .addGeofences(fences).build();
            client().addGeofences(req, pendingIntent(getContext()))
                .addOnSuccessListener(u -> call.resolve())
                .addOnFailureListener(e -> call.reject(e.getMessage()));
        } catch (Exception e) { call.reject(e.getMessage()); }
    }

    @PluginMethod
    public void clear(PluginCall call) {
        SharedPreferences prefs = getContext().getSharedPreferences(PREFS, 0);
        try {
            JSONArray ja = new JSONArray(prefs.getString("last_ids", "[]"));
            List<String> ids = new ArrayList<>();
            for (int i = 0; i < ja.length(); i++) ids.add(ja.getString(i));
            if (!ids.isEmpty()) client().removeGeofences(ids);
            prefs.edit().clear().apply();
            call.resolve();
        } catch (Exception e) { call.reject(e.getMessage()); }
    }
}
