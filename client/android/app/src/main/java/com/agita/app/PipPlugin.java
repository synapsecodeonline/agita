package com.agita.app;

import android.app.PictureInPictureParams;
import android.os.Build;
import android.util.Rational;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

// Picture-in-Picture: quando o viewer de uma live sai do app, o app entra
// em PiP (telinha flutuante do Android) e o vídeo continua rodando.
// Duas vias: autoEnter (API 31+, gesto de home do Android 12+) e
// onUserLeaveHint no MainActivity (API 26-30 + fallback).
@CapacitorPlugin(name = "AgitaPip")
public class PipPlugin extends Plugin {
    static volatile boolean enabled = false;

    @PluginMethod
    public void set(PluginCall call) {
        Boolean on = call.getBoolean("enabled");
        enabled = on != null && on;
        // setAutoEnterEnabled: o sistema entra em PiP sozinho quando o
        // usuário sai do app — cobre navegação por gesto que nem sempre
        // passa pelo onUserLeaveHint. Tem que rodar na UI thread.
        if (Build.VERSION.SDK_INT >= 31 && getActivity() != null) {
            final boolean en = enabled;
            getActivity().runOnUiThread(() -> {
                try {
                    getActivity().setPictureInPictureParams(new PictureInPictureParams.Builder()
                            .setAspectRatio(new Rational(16, 9))
                            .setAutoEnterEnabled(en)
                            .build());
                } catch (Exception ignored) {}
            });
        }
        JSObject out = new JSObject();
        out.put("enabled", enabled);
        call.resolve(out);
    }
}
