import React, { useEffect, useState } from 'react';
import { api, getDeviceId, loginPopup, closeLoginPopup, isTouchMobile, requestNativeGeoPermission, requestNotifPermissionOnly } from '../api.js';
import { getGeo } from '../geo.js';

// Tela de entrada obrigatória: vídeo de intro + login Google.
// Não existe mais modo anônimo, sem conta o app não abre o mapa nem os rolê.
export default function IntroGate() {
  const [googleReady, setGoogleReady] = useState(false);
  // prova social ao vivo: contagens reais do /api/hook (público, só
  // números agregados) — "hoje tem X rolê perto de você" antes do login
  const [hook, setHook] = useState(null);
  // vídeo só aparece quando o play real começa, antes disso o WebView do
  // Android mostra o poster/1º frame (a arte do logo com cara de "play")
  // por um instante na abertura do app
  const [vidOn, setVidOn] = useState(false);
  // passou de ~15s na tela de entrada → avisa que pode ser instabilidade
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setSlow(true), 15000);
    return () => clearTimeout(t);
  }, []);

  useEffect(() => {
    api('/config').then(r => {
      if (r.ok && r.data.googleClientId) setGoogleReady(true);
    }).catch(() => {});
    // posição do cache (sessões anteriores) → contagens da região real;
    // sem cache o server cai pro IP (~cidade) — sempre tem número pra mostrar
    const g = getGeo(7 * 86400000);
    api('/hook' + (g ? `?lat=${g.lat}&lon=${g.lng}` : ''))
      .then(r => { if (r.ok && r.data?.ok) setHook(r.data); })
      .catch(() => {});
  }, []);

  // APK: pede os 2 diálogos de permissão ANTES do login, localização e
  // notificação, um de cada vez (o Android só mostra um por vez). O token
  // FCM só registra depois do login, no Home, já autenticado.
  useEffect(() => {
    if (!window.Capacitor?.isNativePlatform?.()) return;
    (async () => {
      try {
        const { Geolocation } = await import('@capacitor/geolocation');
        requestNativeGeoPermission(); // 1º diálogo: localização
        let perm = 'prompt';
        for (let i = 0; i < 30 && (perm === 'prompt' || perm === 'prompt-with-rationale'); i++) {
          await new Promise(r => setTimeout(r, 2000));
          perm = (await Geolocation.checkPermissions().catch(() => ({}))).location || 'prompt';
        }
        requestNotifPermissionOnly(); // 2º diálogo: notificação
      } catch {}
    })();
  }, []);

  // mesmo fluxo do AuthModal: APK abre o navegador do sistema e volta por
  // deep link (agita://auth?token=); desktop web usa popup; mobile web cai
  // em redirect na mesma aba, o ?g_token= é processado no App.jsx
  async function googleLogin() {
    // next = path atual do app (/app ou /app/festa/x), '/' puro cai no site
    // institucional, nunca no app. Mantém o deep link se a pessoa abriu um rolê.
    const here = window.location.pathname + window.location.search;
    const next = here === '/' ? '/app' : here;
    try { sessionStorage.setItem('agita_login_from', next); } catch {}
    const params = new URLSearchParams({ device_id: getDeviceId(), next });
    if (window.Capacitor?.isNativePlatform?.()) {
      params.set('app', '1');
      const url = window.location.origin + '/api/auth/google/start?' + params.toString();
      try {
        const { Browser } = await import('@capacitor/browser');
        await Browser.open({ url });
        return;
      } catch {
        window.open(url, '_blank');
        return;
      }
    }
    if (!isTouchMobile()) params.set('popup', '1');
    const url = window.location.origin + '/api/auth/google/start?' + params.toString();
    if (!isTouchMobile()) {
      const w = window.open(url, 'agita_login', 'popup=yes,width=520,height=700');
      if (w && w !== window) {
        loginPopup.current = w;
        try { sessionStorage.setItem('agita_login_popup', '1'); } catch {}
        return; // popup abriu, a janela principal fecha quando o login terminar
      }
    }
    window.location.href = url;
  }

  return (
    <div className="intro-gate">
      <video
        className={`intro-video${vidOn ? ' on' : ''}`}
        src="/intro.mp4"
        autoPlay loop muted playsInline preload="auto"
        onPlaying={() => setVidOn(true)}
        onError={() => setVidOn(true)}
      />
      <div className="intro-shade" />
      <div className="intro-content">
        <h1 className="intro-title">Agita<span className="brand-dot">.</span></h1>
        <p className="intro-sub">
          Os rolês rolando perto de você, mapa ao vivo, bate-papo, fotos e paquera.
          Entra pra ver quem tá na festa e chamar a galera.
        </p>
        {hook && (hook.parties > 0 || hook.events > 0 || hook.people > 0) && (
          <div className="intro-hook">
            <div className="intro-hook-radar" aria-hidden="true">
              <i className="intro-hook-ring" />
              <i className="intro-hook-ring" />
              <i className="intro-hook-sweep" />
              <span className="intro-hook-dot d1" />
              <span className="intro-hook-dot d2" />
              <span className="intro-hook-dot d3" />
            </div>
            <div className="intro-hook-text">
              {hook.events > 0 && (
                <b className="intro-hook-events">🎟️ {hook.events} evento{hook.events !== 1 ? 's' : ''} hoje{hook.located ? ' perto de você' : ''}</b>
              )}
              {hook.live > 0 && (
                <b className="intro-hook-live"><i className="intro-hook-pulse" />{hook.live} rolê{hook.live !== 1 ? 's' : ''} ao vivo agora</b>
              )}
              {(hook.parties > 0 || hook.people > 0) && (
                <span>
                  {hook.parties > 0 ? `${hook.parties} rolê${hook.parties !== 1 ? 's' : ''} rolando · ` : ''}
                  {hook.people > 0 ? `${hook.people} pessoa${hook.people !== 1 ? 's' : ''} na galera` : ''}
                </span>
              )}
            </div>
          </div>
        )}
        {googleReady ? (
          <button type="button" className="btn-google intro-login" onClick={googleLogin}>
            <svg className="google-g" viewBox="0 0 48 48" aria-hidden="true">
              <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.9 1.2 8 3l5.7-5.7C34 6.1 29.3 4 24 4 13 4 4 13 4 24s9 20 20 20 20-9 20-20c0-1.3-.1-2.4-.4-3.5z" />
              <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.9 1.2 8 3l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
              <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
              <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C36.9 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
            </svg>
            Entrar com Google
          </button>
        ) : (
          <p className="intro-sub">Login indisponível no momento, tenta de novo já já.</p>
        )}
        <p className="intro-legal">
          Ao continuar você aceita os <a href="/site/termos.html" target="_blank" rel="noreferrer">Termos de Uso</a> e a <a href="/site/privacidade.html" target="_blank" rel="noreferrer">Política de Privacidade</a>
        </p>
        {slow && (
          <p className="intro-legal" style={{ marginTop: 10, color: '#ffb08a' }}>
            🐌 Tá demorando? Se o app não responder, fecha e tenta de novo em alguns segundos.
          </p>
        )}
      </div>
    </div>
  );
}
