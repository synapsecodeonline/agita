package com.agita.app;

import android.content.Intent;

import androidx.core.content.ContextCompat;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "LiveService")
public class LiveServicePlugin extends Plugin {

    @PluginMethod
    public void start(PluginCall call) {
        try {
            Intent i = LiveForegroundService.intent(getContext());
            ContextCompat.startForegroundService(getContext(), i);
            call.resolve();
        } catch (Exception e) {
            call.reject("falha ao iniciar live service: " + e.getMessage());
        }
    }

    @PluginMethod
    public void stop(PluginCall call) {
        try {
            getContext().stopService(LiveForegroundService.intent(getContext()));
            call.resolve();
        } catch (Exception e) {
            call.reject(e.getMessage());
        }
    }
}
