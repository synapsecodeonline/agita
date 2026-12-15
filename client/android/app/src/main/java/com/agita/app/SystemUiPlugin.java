package com.agita.app;

import android.os.Build;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

// Tela cheia do bate-papo: esconde status bar + barra de navegação do
// Android (immersive sticky - voltam com um swipe). O CSS do body.chat-fs
// cuida do chrome do app; este plugin cuida das barras do sistema.
@CapacitorPlugin(name = "AgitaSystemUi")
public class SystemUiPlugin extends Plugin {

    @PluginMethod
    public void set(PluginCall call) {
        Boolean on = call.getBoolean("enabled");
        final boolean immersive = on != null && on;
        getActivity().runOnUiThread(() -> {
            try {
                Window w = getActivity().getWindow();
                if (Build.VERSION.SDK_INT >= 30) {
                    WindowInsetsController c = w.getInsetsController();
                    if (c != null) {
                        if (immersive) {
                            c.hide(WindowInsets.Type.systemBars());
                            c.setSystemBarsBehavior(
                                    WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                        } else {
                            c.show(WindowInsets.Type.systemBars());
                        }
                    }
                } else {
                    View d = w.getDecorView();
                    int base = View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                            | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                            | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION;
                    if (immersive) {
                        d.setSystemUiVisibility(base
                                | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                                | View.SYSTEM_UI_FLAG_FULLSCREEN
                                | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION);
                    } else {
                        d.setSystemUiVisibility(base);
                    }
                }
            } catch (Exception ignored) {}
            JSObject out = new JSObject();
            out.put("immersive", immersive);
            call.resolve(out);
        });
    }
}
