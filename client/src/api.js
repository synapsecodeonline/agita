const TOKEN_KEY = 'agita_token';
const DEVICE_KEY = 'agita_device';
// travado no carregamento do módulo, antes de qualquer efeito limpar a URL.
// Só bloqueia anon por 20s: se o token social falhar, o app volta a criar anônimo
// em vez de ficar preso eternamente em "Entrando na festa..."
const SOCIAL_LOGIN_TS =
  typeof window !== 'undefined' &&
  (new URLSearchParams(window.location.search).has('g_token') ||
   new URLSearchParams(window.location.search).has('g_error'))
    ? Date.now() : 0;
const SOCIAL_LOGIN_PENDING = () => SOCIAL_LOGIN_TS && Date.now() - SOCIAL_LOGIN_TS < 8000;

// janela do popup de login social, a principal fecha quando o login
// termina (pai fechando filho sempre funciona; o window.close() da
// telinha final falha quando o navegador corta o vínculo de "aberta por
// script" no meio do redirect do Google)
export const loginPopup = { current: null };

// fecha o popup de login por qualquer caminho: referência viva, ou
// re-aquisição pela janela nomeada 'agita_login' quando a aba principal
// recarregou no meio do OAuth (SW update / F5) e a ref se perdeu -
// window.open com URL vazia devolve a janela existente sem navegar nela.
// A flag em sessionStorage evita abrir uma janela em branco à toa.
export function closeLoginPopup() {
  try {
    let w = loginPopup.current;
    if (!w || w.closed) {
      try {
        if (sessionStorage.getItem('agita_login_popup') === '1')
          w = window.open('', 'agita_login');
      } catch {}
    }
    if (w && w !== window && !w.closed) w.close();
  } catch {}
  loginPopup.current = null;
  try { sessionStorage.removeItem('agita_login_popup'); } catch {}
}

// iPhone/iPad: o iPadOS em "modo desktop" manda UA de Mac, sem o check de
// touch points ele caía no fluxo de popup e o Safari não fechava
export function isTouchMobile() {
  const ua = navigator.userAgent || '';
  return /android|iphone|ipad|ipod/i.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

// iOS/Safari antigo não tem crypto.randomUUID (<15.4) nem AbortSignal.timeout (<16)
function uuid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
    const r = Math.random() * 16 | 0;
    return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
  });
}
export function timeoutSignal(ms) {
  if (AbortSignal.timeout) return AbortSignal.timeout(ms);
  const c = new AbortController();
  setTimeout(() => c.abort(), ms);
  return c.signal;
}

// iOS antigo/modo privado pode lançar exceção até em localStorage, nunca deixar quebrar o app
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch {} },
  del(k) { try { localStorage.removeItem(k); } catch {} }
};

export function getToken() { return store.get(TOKEN_KEY); }
// quando o token foi gravado, um 401 logo após o login social é quase sempre
// transitório (sessão replicando, request velho); não pode apagar o token novo
let tokenSetAt = 0;
export function setToken(t) {
  if (t) { store.set(TOKEN_KEY, t); tokenSetAt = Date.now(); }
  else { store.del(TOKEN_KEY); tokenSetAt = 0; }
}
const freshToken = () => tokenSetAt && Date.now() - tokenSetAt < 30000;
let memDevice = null;
export function getDeviceId() {
  const d = store.get(DEVICE_KEY);
  if (d) return d;
  memDevice = memDevice || uuid();
  store.set(DEVICE_KEY, memDevice);
  return memDevice;
}
export function rotateDeviceId() {
  memDevice = uuid();
  store.set(DEVICE_KEY, memDevice);
}
// install_id: identifica o APARELHO de forma estável, nunca rotaciona.
// device_id muda no logout e difere entre PWA/browser; install_id é o mesmo
// pra sempre naquele aparelho → usado pra não alertar a própria pessoa na proximidade
const INSTALL_KEY = 'agita_install';
export function getInstallId() {
  let d = store.get(INSTALL_KEY);
  if (!d) { d = uuid(); store.set(INSTALL_KEY, d); }
  return d;
}

export async function api(path, opts = {}) {
  const sentToken = getToken();
  const res = await fetch('/api' + path, {
    ...opts,
    signal: opts.signal || timeoutSignal(20000),
    headers: {
      'Content-Type': 'application/json',
      ...(sentToken ? { Authorization: 'Bearer ' + sentToken } : {}),
      ...(opts.headers || {})
    }
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) {
    // só limpa se o token que falhou AINDA é o atual, um 401 de request velho
    // (token anônimo anterior ao login Google) não pode apagar o token novo.
    // Durante o pending do login social, um 401 é quase sempre transitório -
    // manter o token deixa a próxima tentativa funcionar em vez de esperar anon novo
    if (getToken() === sentToken && !SOCIAL_LOGIN_PENDING() && !freshToken()) {
      setToken(null);
      // sessão morreu de verdade (token apagado no server, wipe, expiração)
      // → a UI precisa voltar pro login; sem isso o App mantém o user velho
      try { window.dispatchEvent(new Event('agita:auth-lost')); } catch {}
    }
    if (!opts._retried) {
      const user = await ensureAuth();
      if (user) return api(path, { ...opts, _retried: true });
    }
  }
  return { ok: res.ok, status: res.status, data };
}

// permissão de GPS nativa pedida UMA vez por sessão - App.jsx e Home.jsx
// chamam juntos na abertura e o Android só mostra um diálogo; a 2ª chamada
// voltava "negada" e o mapa nunca recuperava (bug do primeiro boot)
let geoPermP = null;
export function requestNativeGeoPermission() {
  if (!geoPermP) {
    geoPermP = import('@capacitor/geolocation')
      .then(({ Geolocation }) => Geolocation.requestPermissions())
      .then(r => r.location)
      .catch(() => 'error');
  }
  return geoPermP;
}

// FCM: token nativo → servidor manda push que aparece como notificação do app "Agita"
let fcmInit = false;
function initFcmPush() {
  if (fcmInit) return;
  fcmInit = true;
  // canal precisa existir ANTES do primeiro push, sem ele o Android descarta a notificação
  import('@capacitor/local-notifications').then(({ LocalNotifications }) =>
    LocalNotifications.createChannel({
      id: 'agita', name: 'Agita', description: 'Festas rolando e gente pertinho',
      importance: 5, visibility: 1
    }).catch(() => {})
  ).catch(() => {});
  import('@capacitor/push-notifications').then(({ PushNotifications }) => {
    const log = ev => api('/push/fcm-log', { method: 'POST', body: JSON.stringify({ event: ev }) }).catch(() => {});
    PushNotifications.addListener('registration', async t => {
      log('token-ok');
      const { Capacitor } = await import('@capacitor/core');
      api('/push/fcm', { method: 'POST', body: JSON.stringify({ token: t.value, platform: Capacitor.getPlatform() }) }).catch(() => {});
    });
    PushNotifications.addListener('registrationError', e => { console.warn('fcm registrationError', e); log('reg-err:' + (e?.message || e)); });
    // as notificações são montadas pelo serviço nativo (AgitaMessagingService)
    //, foreground e background caem na barra do sistema do mesmo jeito
    log('init');
    // se já foi negada antes, não pede de novo (Android não mostra 2x) -
    // registra o token mesmo assim; quem quiser ativa depois nos ajustes
    PushNotifications.checkPermissions().then(cp => {
      if (cp?.receive === 'granted') return Promise.resolve(cp);
      if (cp?.receive === 'denied') return Promise.resolve(cp);
      return PushNotifications.requestPermissions();
    }).then(res => {
      log('perm:' + JSON.stringify(res));
      // registra mesmo se a permissão foi negada, o token já fica salvo e
      // quando o usuário liberar as notificações nos ajustes, o push funciona
      PushNotifications.register().catch(e => { log('reg-err:' + (e?.message || e)); });
    }).catch(e => { log('perm-err:' + (e?.message || e)); PushNotifications.register().catch(() => {}); });
  }).catch(() => {});
}

export async function subscribePush() {
  // push só existe no app nativo (FCM → barra do sistema). No navegador os
  // eventos chegam in-app via socket, sem web push, sem service worker de push.
  if (!window.Capacitor?.isNativePlatform?.()) return 'unsupported';
  initFcmPush();
  try {
    const { LocalNotifications } = await import('@capacitor/local-notifications');
    let p = (await LocalNotifications.checkPermissions()).display;
    if (p !== 'granted') p = (await LocalNotifications.requestPermissions()).display;
    if (p === 'granted') {
      // canal de alta importância: sem isso o Android mostra a notificação quieta, sem som nem heads-up
      await LocalNotifications.createChannel({
        id: 'agita', name: 'Agita', description: 'Rolê rolando e gente pertinho',
        importance: 5, visibility: 1
      }).catch(() => {});
      return 'ok';
    }
    if (p === 'denied') return 'denied';
    return 'error:permissão retornou ' + p;
  } catch (e) {
    return 'error:' + (e?.message || 'plugin indisponível');
  }
}

// garante o registro do token FCM, no-op fora do app nativo
export function ensurePushSubscription() {
  if (window.Capacitor?.isNativePlatform?.()) initFcmPush();
}

// só o DIÁLOGO de permissão de notificação, sem registrar o token FCM -
// usado no IntroGate (antes do login, /push/fcm exige auth). Depois do
// login o Home chama ensurePushSubscription e o token registra normal.
export async function requestNotifPermissionOnly() {
  if (!window.Capacitor?.isNativePlatform?.()) return;
  try {
    const { PushNotifications } = await import('@capacitor/push-notifications');
    const cp = await PushNotifications.checkPermissions().catch(() => null);
    if (cp?.receive === 'granted' || cp?.receive === 'denied') return;
    await PushNotifications.requestPermissions().catch(() => {});
  } catch {}
}

// foreground service nativa: sem ela o Android congela a câmera e os timers
// do WebView quando o app vai pro background → a live "trava" pra todo mundo.
// start/stop são no-op fora do APK.
export function liveServiceStart() {
  if (!window.Capacitor?.isNativePlatform?.()) return;
  import('@capacitor/core').then(({ registerPlugin }) => {
    try { registerPlugin('LiveService').start().catch(() => {}); } catch {}
  }).catch(() => {});
}
export function liveServiceStop() {
  if (!window.Capacitor?.isNativePlatform?.()) return;
  import('@capacitor/core').then(({ registerPlugin }) => {
    try { registerPlugin('LiveService').stop().catch(() => {}); } catch {}
  }).catch(() => {});
}

// picture-in-picture do Android: assistindo live de outra pessoa, sair do
// app coloca o vídeo na telinha flutuante em vez de congelar em background
function _piplog(ev, extra) {
  try { api('/piplog', { method: 'POST', body: JSON.stringify({ ev, ...extra }) }).catch(() => {}); } catch {}
}
export function setLivePip(on) {
  if (!window.Capacitor?.isNativePlatform?.()) return;
  _piplog('set', { on: !!on });
  import('@capacitor/core').then(({ registerPlugin }) => {
    try {
      registerPlugin('AgitaPip').set({ enabled: !!on })
        .then(r => _piplog('set-ok', { enabled: r?.enabled }))
        .catch(e => _piplog('set-err', { err: String(e?.message || e) }));
    } catch (e) { _piplog('set-throw', { err: String(e) }); }
  }).catch(e => _piplog('reg-err', { err: String(e) }));
}
export function enterLivePip() {
  if (!window.Capacitor?.isNativePlatform?.()) return;
  _piplog('enter');
  import('@capacitor/core').then(({ registerPlugin }) => {
    try {
      registerPlugin('AgitaPip').enter()
        .then(() => _piplog('enter-ok'))
        .catch(e => _piplog('enter-err', { err: String(e?.message || e) }));
    } catch (e) { _piplog('enter-throw', { err: String(e) }); }
  }).catch(e => _piplog('reg-err', { err: String(e) }));
}

// geofencing nativo: registra cercas nos rolê com gente no bate-papo -
// o Android acorda o app quando o usuário entra, mesmo fechado.
// Só roda no APK; no-op fora dele. Dedup por assinatura: sync idêntica
// não chama o plugin de novo (load() roda a cada 15s).
let _geoSig = '';
export function syncGeofences(parties) {
  if (!window.Capacitor?.isNativePlatform?.()) return;
  const list = (parties || [])
    .filter(p => !p.you_in && ((p.people || 0) > 0 || p.status === 'LIVE') && p.lat && p.lng)
    .slice(0, 90)
    .map(p => ({ id: String(p.id), name: p.name, lat: p.lat, lng: p.lng,
      radius: Math.min((p.radius_m || 300) + 150, 800) }));
  const sig = list.map(f => f.id).sort().join(',');
  if (sig === _geoSig) return;
  _geoSig = sig;
  import('@capacitor/core').then(({ registerPlugin }) => {
    try {
      const g = registerPlugin('Geofence');
      g.ensurePermissions?.().catch(() => {});
      g.sync({ fences: list }).catch(() => { _geoSig = ''; });
    } catch {}
  }).catch(() => {});
}

// depois do login social: some com o participante anônimo deste aparelho
export async function claimDevice() {
  if (!getToken()) return;
  // até 3 tentativas, cobre falha transitória e corrida com o check-in do login
  for (let i = 0; i < 3; i++) {
    try {
      await api('/me/claim', { method: 'POST', body: JSON.stringify({ device_id: getDeviceId() }) });
      return;
    } catch {}
    await new Promise(r => setTimeout(r, 1200 * (i + 1)));
  }
}

// claim fresco (<10min): o usuário mandou a sessão pro app, se o token
// morreu, NÃO recria anon (senão vira participante fantasma na festa)
export function claimPending() {
  try {
    const raw = localStorage.getItem('agita_claim_sent');
    if (!raw) return false;
    const ts = parseInt(raw.split('|')[1]);
    return ts && Date.now() - ts < 600000;
  } catch { return false; }
}

// "Acessar o app": depois de baixar o APK o participante do navegador morreu
// de propósito, flag permanente impede recriar anon aqui (seria fantasma)
export function appOnlyMode() {
  try { return !!localStorage.getItem('agita_app_only'); } catch { return false; }
}
export function setAppOnlyMode(v) {
  try { v ? localStorage.setItem('agita_app_only', '1') : localStorage.removeItem('agita_app_only'); } catch {}
}

// Login obrigatório: valida a sessão existente e NUNCA cria anônimo.
// Sessão anônima antiga também retorna null, o app cai na tela de entrada
// (IntroGate) e o login Google junta o histórico do device via claimAnonFor.
// O endpoint /auth/anon segue no server só pra versões antigas do APK.
export async function ensureAuth() {
  try {
    if (!getToken()) return null;
    // _retried: evita recursão, um 401 aqui não deve chamar ensureAuth de novo
    const me = await api('/me', { _retried: true });
    if (me.ok) return me.data.user.is_anon ? null : me.data.user;
  } catch (e) {
    console.error('auth failed', e);
  }
  return null;
}
