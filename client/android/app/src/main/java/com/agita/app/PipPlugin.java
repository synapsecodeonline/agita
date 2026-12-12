package com.agita.app;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

// Picture-in-Picture: quando o viewer de uma live sai do app, o MainActivity
// entra em PiP (telinha flutuante do Android) e o vídeo continua rodando.
// O JS liga/desliga a flag conforme o estado da live; a decisão de entrar
// em PiP acontece no onUserLeaveHint da Activity, antes do app ir pro fundo.
@CapacitorPlugin(name = "AgitaPip")
public class PipPlugin extends Plugin {
    static volatile boolean enabled = false;

    @PluginMethod
    public void set(PluginCall call) {
        Boolean on = call.getBoolean("enabled");
        enabled = on != null && on;
        JSObject out = new JSObject();
        out.put("enabled", enabled);
        call.resolve(out);
    }
}
