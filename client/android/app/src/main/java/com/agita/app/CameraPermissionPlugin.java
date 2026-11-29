package com.agita.app;

import android.Manifest;

import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

@CapacitorPlugin(
    name = "CameraPermission",
    permissions = @Permission(alias = "camera", strings = { Manifest.permission.CAMERA })
)
public class CameraPermissionPlugin extends Plugin {

    @PluginMethod
    public void request(PluginCall call) {
        if (getPermissionState("camera") == PermissionState.GRANTED) {
            call.resolve();
            return;
        }
        requestPermissionForAlias("camera", call, "permResult");
    }

    @PermissionCallback
    private void permResult(PluginCall call) {
        if (getPermissionState("camera") == PermissionState.GRANTED) {
            call.resolve();
        } else {
            call.reject("camera negada");
        }
    }
}
