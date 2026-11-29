const TOKEN_KEY = 'agita_token';
const DEVICE_KEY = 'agita_device';
// travado no carregamento do módulo — antes de qualquer efeito limpar a URL.
// Só bloqueia anon por 20s: se o token social falhar, o app volta a criar anônimo
// em vez de ficar preso eternamente em "Entrando na festa..."
const SOCIAL_LOGIN_TS =
  typeof window !== 'undefined' &&
  (new URLSearchParams(window.location.search).has('g_token') ||
   new URLSearchParams(window.location.search).has('g_error'))
    ? Date.now() : 0;
const SOCIAL_LOGIN_PENDING = () => SOCIAL_LOGIN_TS && Date.now() - SOCIAL_LOGIN_TS < 8000;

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

// iOS antigo/modo privado pode lançar exceção até em localStorage — nunca deixar quebrar o app
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch {} },
  del(k) { try { localStorage.removeItem(k); } catch {} }
};

export function getToken() { return store.get(TOKEN_KEY); }
export function setToken(t) { t ? store.set(TOKEN_KEY, t) : store.del(TOKEN_KEY); }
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
// install_id: identifica o APARELHO de forma estável — nunca rotaciona.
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
    // só limpa se o token que falhou AINDA é o atual — um 401 de request velho
    // (token anônimo anterior ao login Google) não pode apagar o token novo.
    // Durante o pending do login social, um 401 é quase sempre transitório —
    // manter o token deixa a próxima tentativa funcionar em vez de esperar anon novo
    if (getToken() === sentToken && !SOCIAL_LOGIN_PENDING()) setToken(null);
    if (!opts._retried) {
      const user = await ensureAuth();
      if (user) return api(path, { ...opts, _retried: true });
    }
  }
  return { ok: res.ok, status: res.status, data };
}

function urlB64ToUint8Array(base64) {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4);
  const b64 = (base64 + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(b64);
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}

function bufToB64(buf) {
  return btoa(String.fromCharCode(...new Uint8Array(buf)));
}

const withTimeout = (p, ms, name) => Promise.race([
  p,
  new Promise((_, rej) => setTimeout(() => rej(new Error(name + ' timeout')), ms))
]);

async function trySubscribe() {
  const stage = (name, p) => p.catch(e => { throw new Error(name + ': ' + (e?.message || e)); });
  // 1) garante um SW registrado e ATIVO (sem SW ativo, push não existe)
  let reg = await Promise.race([
    navigator.serviceWorker.ready,
    new Promise(r => setTimeout(() => r(null), 8000))
  ]);
  if (!reg) {
    reg = await stage('sw-register', withTimeout(navigator.serviceWorker.register('/sw.js'), 15000, 'sw-register'));
  }
  // register() resolve antes do SW ativar — espera ficar active (máx ~10s)
  for (let i = 0; i < 40 && !reg.active; i++) {
    await new Promise(r => setTimeout(r, 250));
  }
  if (!reg.active) throw new Error('sw-inativo: service worker não ativou');
  if (!reg.pushManager) throw new Error('sem pushManager');
  // 2) chave VAPID
  const { data } = await stage('vapid', withTimeout(api('/push/vapid'), 10000, 'vapid'));
  if (!data.publicKey) throw new Error('servidor sem vapid');
  // 3) inscrição existente ou nova
  const fp = 'vapid:' + data.publicKey.slice(0, 24);
  let sub = await stage('get-sub', withTimeout(reg.pushManager.getSubscription(), 8000, 'get-sub'));
  // inscrição criada com outra chave VAPID nunca mais recebe push (403 no send)
  // — descarta e cria uma nova com a chave atual
  let oldFp = null;
  try { oldFp = localStorage.getItem('agita_vapid_fp'); } catch {}
  if (sub && oldFp !== fp) {
    try { await sub.unsubscribe(); } catch {}
    sub = null;
  }
  if (!sub) {
    sub = await stage('subscribe', withTimeout(reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlB64ToUint8Array(data.publicKey)
    }), 15000, 'subscribe'));
  }
  if (!sub) throw new Error('subscribe retornou vazio');
  // 4) manda pro servidor
  let payload;
  if (typeof sub.toJSON === 'function') {
    payload = sub.toJSON();
  } else {
    payload = {
      endpoint: sub.endpoint,
      keys: {
        p256dh: bufToB64(sub.getKey('p256dh')),
        auth: bufToB64(sub.getKey('auth'))
      }
    };
  }
  const res = await stage('push-api', withTimeout(api('/push/subscribe', { method: 'POST', body: JSON.stringify(payload) }), 10000, 'push-api'));
  if (!res.ok) throw new Error('servidor recusou: ' + res.status + ' ' + (res.data?.error || ''));
  try { localStorage.setItem('agita_vapid_fp', fp); } catch {}
  return true;
}

// permissão de GPS nativa pedida UMA vez por sessão — App.jsx e Home.jsx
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
  // canal precisa existir ANTES do primeiro push — sem ele o Android descarta a notificação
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
    // app aberto: FCM não mostra nada na bandeja — converte em LocalNotification na hora
    PushNotifications.addListener('pushNotificationReceived', async n => {
      try {
        const { LocalNotifications } = await import('@capacitor/local-notifications');
        await LocalNotifications.schedule({
          notifications: [{
            id: Math.floor(Math.random() * 1e9),
            title: n.title || 'Agita',
            body: n.body || '',
            channelId: 'agita',
            smallIcon: 'ic_notification',
            sound: 'default'
          }]
        });
      } catch {}
    });
    log('init');
    PushNotifications.requestPermissions().then(res => {
      log('perm:' + JSON.stringify(res));
      // registra mesmo se a permissão foi negada — o token já fica salvo e
      // quando o usuário liberar as notificações nos ajustes, o push funciona
      PushNotifications.register().catch(e => { log('reg-err:' + (e?.message || e)); });
    }).catch(e => { log('perm-err:' + (e?.message || e)); PushNotifications.register().catch(() => {}); });
  }).catch(() => {});
}

export async function subscribePush() {
  // app nativo: LocalNotifications (avisos locais) + FCM (push do servidor como "Agita")
  if (window.Capacitor?.isNativePlatform?.()) {
    initFcmPush();
    try {
      const { LocalNotifications } = await import('@capacitor/local-notifications');
      let p = (await LocalNotifications.checkPermissions()).display;
      if (p !== 'granted') p = (await LocalNotifications.requestPermissions()).display;
      if (p === 'granted') {
        // canal de alta importância: sem isso o Android mostra a notificação quieta, sem som nem heads-up
        await LocalNotifications.createChannel({
          id: 'agita', name: 'Agita', description: 'Festas rolando e gente pertinho',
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
  // iOS Safari só tem push se o app estiver instalado na Tela de Início
  const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isStandalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  if (isIOS && !isStandalone) return 'ios-browser';
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window))
    return 'unsupported';
  try {
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') return 'denied';
    try {
      await trySubscribe();
      return 'ok';
    } catch (e1) {
      console.warn('push subscribe 1ª tentativa falhou, retry em 2s', e1);
      await new Promise(r => setTimeout(r, 2000));
      await trySubscribe();
      return 'ok';
    }
  } catch (e) {
    console.error('push subscribe failed', e);
    return 'error:' + (e?.message || 'desconhecido');
  }
}

// silencioso: se a permissão já foi dada, garante que a inscrição está salva no servidor
// (cobre quem ativou antes de o subscribe funcionar / troca de SW / reinstalação)
export async function ensurePushSubscription() {
  if (window.Capacitor?.isNativePlatform?.()) { initFcmPush(); return; }
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return;
  if (Notification.permission !== 'granted') return;
  try { await trySubscribe(); } catch (e) { console.warn('push ensure failed', e); }
}

// depois do login social: some com o participante anônimo deste aparelho
export async function claimDevice() {
  if (!getToken()) return;
  // até 3 tentativas — cobre falha transitória e corrida com o check-in do login
  for (let i = 0; i < 3; i++) {
    try {
      await api('/me/claim', { method: 'POST', body: JSON.stringify({ device_id: getDeviceId() }) });
      return;
    } catch {}
    await new Promise(r => setTimeout(r, 1200 * (i + 1)));
  }
}

export async function ensureAuth() {
  try {
    if (getToken()) {
      // _retried: evita recursão — um 401 aqui não deve chamar ensureAuth de novo
      const me = await api('/me', { _retried: true });
      if (me.ok) return me.data.user;
    }
    // se um login Google/Apple está voltando na URL, não cria anon — o token real chega já já
    if (SOCIAL_LOGIN_PENDING()) return null;
    // entra como anônimo automaticamente
    let quiet = false;
    try { quiet = sessionStorage.getItem('agita_quiet_join') === '1'; } catch {}
    const res = await api('/auth/anon', {
      method: 'POST',
      body: JSON.stringify({ device_id: getDeviceId(), ...(quiet ? { quiet: true } : {}) })
    });
    if (res.ok) {
      setToken(res.data.token);
      if (quiet) { try { sessionStorage.removeItem('agita_quiet_join'); } catch {} }
      return res.data.user;
    }
  } catch (e) {
    console.error('auth failed', e);
  }
  return null;
}
