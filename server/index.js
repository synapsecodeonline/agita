import 'express-async-errors';
import express from 'express';
import http from 'http';
import { Server } from 'socket.io';
import cors from 'cors';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { fileURLToPath } from 'url';
import { createHmac, randomBytes } from 'crypto';
import Stripe from 'stripe';
import admin from 'firebase-admin';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import db from './db.js';
import { uuid, hashPass, haversineM, inBrazil, STYLES, PARTY_TYPES, partyType, DEFAULT_PARTY_TYPE, anonName, cleanPartyName, EVENT_CATEGORIES, eventCategory, drugHit, pornHit } from './utils.js';
import { startEngine, refreshMediator } from './engine.js';
import { startEventCollector, mapEventVisible, localEventsFor, isCentroidCoord, collectProgressFor, todaySP, titleEventDate, spDayKeyOf, aiJson } from './events.js';
import { busyTonight, venueIcon, venueLabel } from './besttime.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const execFileP = promisify(execFile);

// iOS/Safari não toca webm/opus: normaliza TODA voz pra audio/mp4 (AAC) via ffmpeg.
// Se o ffmpeg falhar, devolve o original (melhor tentar do que perder o áudio).
const VOICE_EXT = { webm: 'webm', ogg: 'ogg', mp4: 'm4a', 'mpeg': 'mp3', 'mp3': 'mp3', 'x-m4a': 'm4a', aac: 'aac', wav: 'wav' };
async function voiceToMp4(dataUrl) {
  const m = /^data:(audio\/[\w.+-]+);base64,(.+)$/s.exec(dataUrl || '');
  if (!m) return dataUrl;
  const mime = m[1].toLowerCase();
  if (mime === 'audio/mp4' || mime === 'audio/x-m4a' || mime === 'audio/aac') return dataUrl;
  const sub = mime.split('/')[1].split(';')[0];
  const ext = VOICE_EXT[sub] || 'bin';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agita-'));
  const inFile = path.join(dir, 'in.' + ext);
  const outFile = path.join(dir, 'out.m4a');
  try {
    fs.writeFileSync(inFile, Buffer.from(m[2], 'base64'));
    await execFileP('ffmpeg', ['-y', '-i', inFile, '-vn', '-c:a', 'aac', '-b:a', '64k', '-movflags', '+faststart', outFile], { timeout: 25000 });
    return 'data:audio/mp4;base64,' + fs.readFileSync(outFile).toString('base64');
  } catch (e) {
    console.warn('voice transcode falhou, manda original:', e?.message);
    return dataUrl;
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }
}

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

// CORS: só origens conhecidas — o app é servido no mesmo domínio (PUBLIC_URL),
// mais dev local e webviews do Capacitor. Request sem Origin (app nativo,
// curl, server-to-server) passa; browser de site aleatório é bloqueado.
const allowedOrigins = new Set([
  'http://localhost:5173', 'http://localhost:3100',
  'http://127.0.0.1:5173', 'http://127.0.0.1:3100',
  'capacitor://localhost', 'ionic://localhost',
]);
try { if (process.env.PUBLIC_URL) allowedOrigins.add(new URL(process.env.PUBLIC_URL).origin); } catch {}
const corsOrigin = (origin, cb) => cb(null, !origin || allowedOrigins.has(origin));
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: corsOrigin } });

app.use(cors({ origin: corsOrigin }));

// headers de segurança em TODA resposta (app, site e API)
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(self),microphone=(self),geolocation=(self)');
  // login social abre popup — same-origin puro quebraria o fluxo
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  res.setHeader('Content-Security-Policy', [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline' https://appleid.cdn-apple.com",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data: blob: https:",
    "media-src 'self' data: blob:",
    "connect-src 'self'",
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "frame-ancestors 'self'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
  ].join('; '));
  next();
});

// rate limit por IP+rota em memória — protege auth, check-in e endpoints quentes
const buckets = new Map(); // key -> [timestamps]
setInterval(() => {
  const t = Date.now();
  for (const [k, v] of buckets) {
    const f = v.filter(x => t - x < 120000);
    if (f.length) buckets.set(k, f); else buckets.delete(k);
  }
}, 60000).unref();
function rateLimit(max, windowMs) {
  return (req, res, next) => {
    const key = req.ip + '|' + req.baseUrl + req.path;
    const now = Date.now();
    const arr = (buckets.get(key) || []).filter(t => now - t < windowMs);
    if (arr.length >= max) {
      res.setHeader('Retry-After', String(Math.ceil(windowMs / 1000)));
      return res.status(429).json({ error: 'muitas requisições. Aguenta um pouco' });
    }
    arr.push(now);
    buckets.set(key, arr);
    next();
  };
}
// rede de segurança global: nenhum IP passa de 900 req/min na API inteira
app.use('/api', rateLimit(900, 60000));
// limites por prefixo de rota
// /auth/pending é isento do balde de 40/min: o app faz polling a cada 2.5s
// enquanto deslogado e divide o IP com outros devices (NAT de operadora),
// estourava o limite e o client exibia o 429 como "erro de login"
const authLimit = rateLimit(40, 60000);
app.use('/api/auth/pending', rateLimit(240, 60000));
app.use('/api/auth', (req, res, next) => req.path === '/pending' ? next() : authLimit(req, res, next));
app.use('/api/checkin', rateLimit(30, 60000));
app.use('/api/stripe', rateLimit(30, 60000));     // webhook do Stripe é esparso
app.use('/api/push', rateLimit(60, 60000));
app.use('/api/geo-log', rateLimit(300, 60000));   // telemetria dispara a cada fix de GPS

// ---------- Stripe: webhook precisa do body CRU (assinatura) — antes do express.json ----------
const stripe = process.env.STRIPE_SECRET_KEY ? new Stripe(process.env.STRIPE_SECRET_KEY) : null;
async function setPremiumByUser(uid, on, extra = {}) {
  if (!uid) return;
  const cols = ['is_premium = ?'];
  const vals = [on ? 1 : 0];
  if (extra.customer) { cols.push('stripe_customer_id = ?'); vals.push(extra.customer); }
  if (extra.subscription) { cols.push('stripe_subscription_id = ?'); vals.push(extra.subscription); }
  vals.push(uid);
  await db.prepare(`UPDATE users SET ${cols.join(', ')} WHERE id = ?`).run(...vals);
}
app.post('/api/stripe/webhook', express.raw({ type: 'application/json' }), async (req, res) => {
  if (!stripe || !process.env.STRIPE_WEBHOOK_SECRET)
    return res.status(503).json({ error: 'webhook não configurado' });
  let event;
  try {
    event = stripe.webhooks.constructEvent(req.body, req.headers['stripe-signature'], process.env.STRIPE_WEBHOOK_SECRET);
  } catch {
    return res.status(400).send('assinatura inválida');
  }
  try {
    const obj = event.data.object;
    if (event.type === 'checkout.session.completed') {
      // client_reference_id = user.id (setado no checkout)
      setPremiumByUser(obj.client_reference_id, true, { customer: obj.customer, subscription: obj.subscription }).catch(() => {});
      console.log('[stripe] premium ativado p/', String(obj.client_reference_id).slice(0, 8));
    } else if (event.type === 'customer.subscription.updated' || event.type === 'customer.subscription.deleted') {
      const uid = (await db.prepare('SELECT id FROM users WHERE stripe_subscription_id = ?').get(obj.id))?.id;
      const active = ['active', 'trialing'].includes(obj.status);
      if (uid) setPremiumByUser(uid, event.type === 'customer.subscription.updated' ? active : false).catch(() => {});
      console.log('[stripe]', event.type, 'sub', String(obj.id).slice(0, 12), 'status=' + obj.status, 'uid=' + String(uid || '-').slice(0, 8));
    } else if (event.type === 'invoice.paid' && obj.subscription) {
// invoice.paid chega na 1ª cobrança E em toda renovação — busca a assinatura
      // pra pegar o user_id que gravamos no metadata do checkout
      try {
        const sub = await stripe.subscriptions.retrieve(obj.subscription);
        const uid = sub.metadata?.user_id
          || (await db.prepare('SELECT id FROM users WHERE stripe_subscription_id = ?').get(sub.id))?.id;
        if (uid) {
          setPremiumByUser(uid, true, { customer: obj.customer || sub.customer, subscription: sub.id }).catch(() => {});
          console.log('[stripe] invoice.paid → premium ON p/', String(uid).slice(0, 8), 'sub', String(sub.id).slice(0, 12));
        }
      } catch (e) { console.log('[stripe] invoice.paid erro:', e.message); }
    } else if (event.type === 'invoice.payment_failed') {
      console.log('[stripe] pagamento falhou, sub', String(obj.subscription || '').slice(0, 12));
    }
    res.json({ received: true });
  } catch (e) {
    console.error('[stripe] webhook erro:', e.message);
    res.status(500).json({ error: 'webhook falhou' });
  }
});

// vídeos do chat chegam em base64 (~14MB no teto da rota) — 5mb original
// derrubava com 413 qualquer vídeo acima de ~3,7MB
app.use(express.json({ limit: '20mb' }));

// segredo dos action buttons de confirmação (HMAC) — gerado 1x e persistido
const PUSH_SECRET_FILE = path.join(__dirname, 'data', 'push_secret');
let PUSH_SECRET;
try { PUSH_SECRET = fs.readFileSync(PUSH_SECRET_FILE, 'utf8').trim(); } catch {}
if (!PUSH_SECRET || PUSH_SECRET.length < 32) {
  PUSH_SECRET = uuid() + uuid();
  fs.mkdirSync(path.dirname(PUSH_SECRET_FILE), { recursive: true });
  fs.writeFileSync(PUSH_SECRET_FILE, PUSH_SECRET);
}
const actionToken = (reqId, userId) =>
  createHmac('sha256', PUSH_SECRET).update(reqId + ':' + userId).digest('hex');

// migração única: todos os anônimos atuais viram alias aleatório de cena (roda 1x só)
(async function renameLegacyAnons() {
  if (await db.prepare(`SELECT value FROM meta WHERE key='anon_alias_v1'`).get()) return;
  const olds = await db.prepare(`SELECT id FROM users WHERE is_anon = 1`).all();
  const taken = new Set((await db.prepare('SELECT display_name FROM users').all()).map(u => u.display_name));
  for (const u of olds) {
    let name = null;
    for (let i = 0; i < 100 && !name; i++) {
      const cand = anonName();
      if (!taken.has(cand)) name = cand;
    }
    if (!name) name = `${anonName()} ${Math.floor(Math.random() * 90 + 10)}`;
    taken.add(name);
    await db.prepare('UPDATE users SET display_name = ? WHERE id = ?').run(name, u.id);
  }
  await db.prepare(`INSERT INTO meta (key, value) VALUES ('anon_alias_v1', '1')`).run();
  if (olds.length) console.log(`🎭 ${olds.length} anônimos renomeados`);
})();

// push via FCM. Broadcasts (rolê novo / ao vivo) levam notification+data:
// com o app morto o próprio FCM exibe na bandeja; foreground/background com
// processo vivo cai no nosso serviço (data-only) que monta a notificação.
// Navegador não recebe push — eventos chegam in-app via socket/polling.
function sendPushToAll(title, body, url) {
  // notification+data: app morto/em background o próprio FCM exibe a
  // notificação na bandeja (não depende do processo do app acordar);
  // foreground continua chegando via onMessageReceived com o data.
  sendFcmToAll({ title, body, url: url || '/' }, { title, body }).catch(() => {});
}

// ---------- FCM (push nativo do APK → aparece como app "Agita", não Chrome) ----------
// ativa quando FIREBASE_SERVICE_ACCOUNT_JSON (JSON da service account) ou
// GOOGLE_APPLICATION_CREDENTIALS (caminho do JSON) está configurado
let fcmMessaging = null;
try {
  if (process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
    admin.initializeApp({ credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON)) });
    fcmMessaging = admin.messaging();
  } else if (process.env.GOOGLE_APPLICATION_CREDENTIALS) {
    admin.initializeApp();
    fcmMessaging = admin.messaging();
  }
} catch (e) { console.warn('FCM init falhou:', e.message); }

async function sendFcmToAll(data, notification) {
  if (!fcmMessaging) return;
  const tokens = (await db.prepare('SELECT token FROM fcm_tokens').all()).map(t => t.token);
  if (!tokens.length) return;
  // data-only: garante que onMessageReceived rode no app (notification+data
  // em background é exibida pelo FCM sem passar pelo nosso serviço).
  // `notification` opcional: pra broadcasts que precisam APARECER com o app
  // morto (rolê novo / rolê ao vivo) — o FCM exibe direto na bandeja.
  const payload = Object.fromEntries(Object.entries(data).map(([k, v]) => [k, String(v ?? '')]));
  const res = await fcmMessaging.sendEachForMulticast({
    tokens,
    data: payload,
    ...(notification ? { notification } : {}),
    android: { priority: 'high' }
  }).catch(() => null);
  if (!res) return;
  res.responses.forEach(async (r, i) => {
    const code = r.error?.code;
    if (!r.success && ['messaging/registration-token-not-registered', 'messaging/invalid-registration-token', 'messaging/invalid-argument'].includes(code))
      await db.prepare('DELETE FROM fcm_tokens WHERE token=?').run(tokens[i]);
  });
}

async function sendFcmToUser(userId, data, notification) {
  if (!fcmMessaging) return;
  const tokens = (await db.prepare('SELECT token FROM fcm_tokens WHERE user_id = ?').all(userId)).map(t => t.token);
  if (!tokens.length) return;
  const payload = Object.fromEntries(Object.entries(data).map(([k, v]) => [k, String(v ?? '')]));
  const res = await fcmMessaging.sendEachForMulticast({
    tokens,
    data: payload,
    // notification = push que APARECE com o app morto (digest/live perto).
    // Sem ela, data-only depende do processo do app estar vivo.
    ...(notification ? { notification } : {}),
    android: { priority: 'high' }
  }).catch(() => null);
  if (!res) return;
  res.responses.forEach(async (r, i) => {
    const code = r.error?.code;
    if (!r.success && ['messaging/registration-token-not-registered', 'messaging/invalid-registration-token', 'messaging/invalid-argument'].includes(code))
      await db.prepare('DELETE FROM fcm_tokens WHERE token=?').run(tokens[i]);
  });
}

// última posição conhecida por usuário (users.last_lat/lng/geo_at) —
// base dos pushes personalizados ("live perto de você", digest das 18h).
// Escreve no máx 1x/10min por usuário OU se moveu >2km — o Home chama
// /api/events a cada 15s, sem throttle isso seria um UPDATE por poll.
const userPosCache = new Map(); // userId -> {lat,lng,at}
async function touchUserPos(userId, lat, lng) {
  if (!userId || !isFinite(lat) || !isFinite(lng)) return;
  const c = userPosCache.get(userId);
  if (c && Date.now() - c.at < 10 * 60e3 && haversineM(c.lat, c.lng, lat, lng) < 2000) return;
  userPosCache.set(userId, { lat, lng, at: Date.now() });
  db.prepare(`UPDATE users SET last_lat=?, last_lng=?, last_geo_at=datetime('now') WHERE id=?`)
    .run(lat, lng, userId).catch(() => {});
}

// push FCM pra quem tá no rolê (check-in ativo), exceto o autor
async function pushPartyUsers(partyId, excludeUserId, data) {
  const uids = (await db.prepare(`
    SELECT DISTINCT c.user_id FROM checkins c
    JOIN fcm_tokens f ON f.user_id = c.user_id
    WHERE c.party_id = ? AND c.user_id != ?
      AND c.last_seen > datetime('now', '-45 minutes')
  `).all(partyId, excludeUserId || '')).map(r => r.user_id);
  for (const uid of uids) sendFcmToUser(uid, data).catch(() => {});
}

// ---------- auth ----------
const sessions = {
  async create(userId) {
    const token = uuid() + uuid();
    await db.prepare(`INSERT INTO sessions (token, user_id, expires_at) VALUES (?,?,datetime('now','+30 days'))`)
      .run(token, userId);
    return token;
  },
  async user(token) {
    if (!token) return null;
    const row = await db.prepare(`
      SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token = ? AND s.expires_at > datetime('now')
    `).get(token);
    return row || null;
  },
};

async function auth(req, res, next) {
  const token = (req.headers.authorization || '').replace('Bearer ', '');
  const user = await sessions.user(token);
  if (!user) return res.status(401).json({ error: 'auth' });
  req.user = user;
  next();
}

app.post('/api/auth/logout', auth, async (req, res) => {
  const token = (req.headers.authorization || '').replace('Bearer ', '');
  // avisa no chat das festas onde estava antes de sair
  const logoutParties = await db.prepare(`
    SELECT DISTINCT party_id FROM checkins
    WHERE user_id=? AND last_seen > datetime('now','-45 minutes')`).all(req.user.id);
  for (const p of logoutParties) {
    postSystem(p.party_id, req.user.id, `🚪 ${req.user.display_name} saiu da conta, modo anônimo`);
  }
  await db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
  // o participante logado sai da festa — ao voltar anônimo, é uma conta nova
  await db.prepare('DELETE FROM checkins WHERE user_id = ?').run(req.user.id);
  res.json({ ok: true });
});

// anon recém-criado após logout: não anuncia "chegou na festa" (só vale o "saiu da conta")
const quietJoins = new Map(); // userId -> ts
const isQuietJoin = (uid) => {
  const t = quietJoins.get(uid);
  return !!t && Date.now() - t < 60000;
};

app.post('/api/auth/anon', async (req, res) => {
  const { device_id, display_name, quiet } = req.body || {};
  // aparelho já reivindicado por uma conta (login social anterior): entra logado, sem criar anon
  if (device_id) {
    const claimed = await db.prepare('SELECT * FROM users WHERE device_id = ? AND is_anon = 0 LIMIT 1').get(device_id);
    if (claimed) return res.json({ token: await sessions.create(claimed.id), user: claimed });
  }
  let user = device_id
    ? await db.prepare('SELECT * FROM users WHERE device_id = ? AND is_anon = 1 ORDER BY rowid LIMIT 1').get(device_id)
    : null;
  if (!user) {
    const id = uuid();
    let name = display_name;
    if (!name) {
      // alias aleatório de cena ("Neon Rider") — único entre todos os usuários
      for (let i = 0; i < 100; i++) {
        const cand = anonName();
        if (!(await db.prepare('SELECT id FROM users WHERE display_name = ?').get(cand))) { name = cand; break; }
      }
      if (!name) name = `${anonName()} ${Math.floor(Math.random() * 90 + 10)}`;
    }
    try {
      await db.prepare('INSERT INTO users (id, display_name, is_anon, device_id) VALUES (?,?,1,?)')
        .run(id, name, device_id || null);
    } catch {
      // corrida: outro request criou o anon do mesmo aparelho primeiro — reutiliza
      user = await db.prepare('SELECT * FROM users WHERE device_id = ? AND is_anon = 1 ORDER BY rowid LIMIT 1').get(device_id);
      if (user) return res.json({ token: await sessions.create(user.id), user });
      throw new Error('falha ao criar anon');
    }
    user = await db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  }
  if (quiet) quietJoins.set(user.id, Date.now());
  res.json({ token: await sessions.create(user.id), user });
});

app.post('/api/auth/register', async (req, res) => {
  const { username, password, display_name } = req.body || {};
  if (!username || !password || password.length < 4)
    return res.status(400).json({ error: 'username e senha (mín. 4) obrigatórios' });
  if (await db.prepare('SELECT id FROM users WHERE username = ?').get(username))
    return res.status(409).json({ error: 'username já existe' });
  const id = uuid();
  await db.prepare('INSERT INTO users (id, username, pass_hash, display_name, is_anon) VALUES (?,?,?,?,0)')
    .run(id, username, hashPass(password), display_name || username);
  const user = await db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  res.json({ token: await sessions.create(user.id), user });
});

app.post('/api/auth/login', async (req, res) => {
  const { username, password } = req.body || {};
  const user = await db.prepare('SELECT * FROM users WHERE username = ?').get(username || '');
  if (!user || user.pass_hash !== hashPass(password || ''))
    return res.status(401).json({ error: 'credenciais inválidas' });
  res.json({ token: await sessions.create(user.id), user });
});

app.get('/api/me', auth, (req, res) => res.json({ user: req.user }));

// diagnóstico do client (login popup, falhas de auth) — sem auth, só loga
app.post('/api/client-diag', (req, res) => {
  try {
    const d = typeof req.body === 'string' ? req.body.slice(0, 2000) : JSON.stringify(req.body || {}).slice(0, 2000);
    console.log('🔬 client-diag:', d);
  } catch {}
  res.json({ ok: true });
});

// ICE servers da live (WebRTC) configuráveis por env — RTC_ICE_SERVERS é um
// JSON array de iceServer (ex: TURN próprio do Metered). Sem env, o client
// usa os STUN/TURN públicos embutidos.
let rtcIceServers = null;
try { rtcIceServers = process.env.RTC_ICE_SERVERS ? JSON.parse(process.env.RTC_ICE_SERVERS) : null; }
catch { console.error('RTC_ICE_SERVERS inválido — ignorado'); }
app.get('/api/config', (req, res) => res.json({
  googleClientId: process.env.GOOGLE_CLIENT_ID || null,
  appleClientId: process.env.APPLE_CLIENT_ID || null,
  rtcIceServers,
  partyTypes: Object.fromEntries(Object.entries(PARTY_TYPES).map(([k, v]) => [k, { label: v.label, icon: v.icon, desc: v.desc, prompts: v.prompts }])),
  eventCategories: Object.fromEntries(Object.entries(EVENT_CATEGORIES).map(([k, v]) => [k, { label: v.label, icon: v.icon, color: v.color, desc: v.desc }]))
}));

// contagens agregadas do que está rolando AGORA numa posição (ou sem
// posição = tudo que existe). Compartilhado pelo /api/hook (onboarding)
// e pelo digest das 18h — só números, nenhum dado pessoal.
async function regionStats(pos) {
  const near = (la, ln) => !pos || haversineM(la, ln, pos[0], pos[1]) <= 80000;

  // rolês orgânicos ativos: fora privados e bate-papos de evento.
  // people = sinal fresco (45min), mesma régua do /api/parties
  const parties = (await db.prepare(`
    SELECT p.lat, p.lng, p.status,
      (SELECT COUNT(DISTINCT c.user_id) FROM checkins c
       WHERE c.party_id = p.id AND c.last_seen > datetime('now','-45 minutes')) people
    FROM parties p
    WHERE p.status NOT IN ('ENDED','ARCHIVED') AND p.is_private = 0 AND p.event_id IS NULL
  `).all()).filter(p => near(p.lat, p.lng));

  // eventos de hoje: mesma régua do /api/events — SÓ eventos que
  // começam hoje (data SP do starts_at), categoria reclassificada,
  // veto de mapa, geo verificado, raio 80km
  const t = todaySP();
  const todayKey = `${t.y}-${t.m}-${t.d}`;
  const nowMs = Date.now();
  const events = (await db.prepare(`
    SELECT name, description, venue, category, lat, lng, starts_at, ends_at, geo_fallback
    FROM scheduled_events
  `).all())
    .map(e => ({ ...e, category: eventCategory(`${e.name || ''} ${e.description || ''} ${e.venue || ''}`) }))
    .filter(e => {
      const s = e.starts_at ? new Date(e.starts_at).getTime() : NaN;
      const en = e.ends_at ? new Date(e.ends_at).getTime() : (isFinite(s) ? s + 6 * 3600e3 : NaN);
      // mesma régua do /api/events: sem data nunca conta; a data de
      // início em SP é a que manda (festa de ontem que termina hoje é
      // evento de ontem); já acabou some na hora
      if (!isFinite(s) || spDayKeyOf(e.starts_at) !== todayKey) return false;
      if (en < nowMs) return false;
      if (e.geo_fallback || isCentroidCoord(e.lat, e.lng)) return false;
      return mapEventVisible(e) && near(e.lat, e.lng);
    }).length;

  return {
    parties: parties.length,
    live: parties.filter(p => p.status === 'LIVE').length,
    people: parties.reduce((a, p) => a + (p.people || 0), 0),
    events,
  };
}

// hook público do onboarding: contagens agregadas do que está rolando
// AGORA na região do usuário (GPS ou IP). Só números — nenhum dado
// pessoal — pra tela de entrada vender o app antes do login
// ("hoje tem X rolês perto de você"). Sem auth de propósito.
app.get('/api/hook', async (req, res) => {
  try {
    const latQ = parseFloat(req.query.lat), lonQ = parseFloat(req.query.lon ?? req.query.lng);
    const pos = isFinite(latQ) && isFinite(lonQ) ? [latQ, lonQ] : await ipGeo(req.ip);
    const stats = await regionStats(pos);
    res.json({ ok: true, located: !!pos, ...stats });
  } catch { res.json({ ok: false }); }
});

// ---------- prompt do dado via IA ----------
// gera frase quebra-gelo coerente com o contexto real da festa (tipo, horário, estilos, som)
const aiPromptLast = new Map();
const aiPromptHistory = new Map(); // party_id -> frases já usadas (dedup)
app.post('/api/parties/:id/ai-prompt', auth, async (req, res) => {
  const party = await db.prepare('SELECT * FROM parties WHERE id = ?').get(req.params.id);
  if (!party) return res.status(404).json({ error: 'esse rolê não existe mais' });
  // throttle: 1 chamada a cada 8s por usuário
  const now = Date.now();
  if (now - (aiPromptLast.get(req.user.id) || 0) < 8000) return res.json({ prompt: null });
  aiPromptLast.set(req.user.id, now);

  const pt = partyType(party.party_type);
  const hour = new Date().getHours();
  const periodo = hour >= 1 && hour < 6 ? 'madrugada (1h-6h)' : hour < 12 ? 'manhã' : hour < 18 ? 'tarde' : 'noite';
  const people = (await db.prepare(`SELECT COUNT(DISTINCT user_id) n FROM checkins WHERE party_id=? AND last_seen > datetime('now','-45 minutes')`).get(party.id)).n;
  const styles = tallyStyles(party.style_votes);
  const hist = aiPromptHistory.get(party.id) || [];
  const recent = hist.slice(-15);
  const sys = 'Você escreve prompts de quebra-gelo para o chat de rolês e festas no app Agita (Brasil — feito em Brasília/DF, público 22-38). Estilo: inteligente, elegante e espirituoso — como um DJ veterano puxando assunto com classe, nada brega, nada de meme forçado, nada de "kkk". Português brasileiro com vocabulário real da noite (grave, drop, set, lineup, after, open air, dance, groove) e tempero de Brasília/DF quando natural ("candango", "tá ligado", "suave", "da hora", "brabo", "manda ver", "trem", "doideira") — sem forçar. O evento é SEMPRE "rolê" — nunca "festa", "festança" ou "pista". Tom adulto e provocante com classe: pode insinuar tensão e paquera, NUNCA explícito/vulgar. Perguntas devem ser respondíveis por qualquer pessoa do rolê e fazer sentido no contexto: a música/DJ, a estrutura do rolê, a galera, ou o clima da noite. 1 frase só, máximo 100 caracteres, no máximo 1 emoji, cada frase ÚNICA — varie ângulo e vocabulário a cada resposta.';
  const base = `Contexto do rolê: nome "${party.name}", tipo "${pt.label}" (${pt.desc}), ${people} pessoas presentes, ${periodo}, estilos mais votados: ${styles.join(', ') || 'diversos'}.`;
  const avoid = recent.length ? ` Frases JÁ USADAS neste rolê — NÃO repita nem faça variações delas: ${recent.join(' | ')}.` : '';
  try {
    const usr = `${base}${avoid} Escreva UMA frase quebra-gelo nova e diferente que faça sentido total nesse contexto.`;
    const text = await aiJson(sys, usr, 300, 9000, 1.15) || '';
    const cand = text.trim().replace(/^["'“”]+|["'“”]+$/g, '').split('\n')[0].slice(0, 140);
    const clean = cand && !hist.includes(cand) ? cand : '';
    if (clean) {
      hist.push(clean);
      if (hist.length > 300) hist.splice(0, hist.length - 300);
      aiPromptHistory.set(party.id, hist);
    }
    res.json({ prompt: clean || null });
  } catch (e) {
    console.error('ai-prompt:', e.message);
    res.json({ prompt: null });
  }
});

app.post('/api/auth/google', async (req, res) => {
  const { credential } = req.body || {};
  if (!credential) return res.status(400).json({ error: 'credential ausente' });
  try {
    const r = await fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(credential));
    const info = await r.json();
    if (!r.ok || !info.sub || (info.email_verified !== 'true' && info.email_verified !== true))
      return res.status(401).json({ error: 'login Google inválido' });
    if (process.env.GOOGLE_CLIENT_ID && info.aud !== process.env.GOOGLE_CLIENT_ID)
      return res.status(401).json({ error: 'client id não confere' });
    let user = await db.prepare('SELECT * FROM users WHERE google_id = ?').get(info.sub);
    if (user && info.picture && user.photo_url !== info.picture)
      await db.prepare('UPDATE users SET photo_url=? WHERE id=?').run(info.picture, user.id);
    if (!user) {
      const id = uuid();
      const email = info.email || '';
      const username = email || 'g_' + info.sub.slice(0, 12);
      await db.prepare(`INSERT INTO users (id, username, display_name, is_anon, google_id, photo_url)
                  VALUES (?,?,?,0,?,?)
                  ON CONFLICT(username) DO NOTHING`)
        .run(id, username, info.name || username, info.sub, info.picture || null);
      user = (await db.prepare('SELECT * FROM users WHERE google_id = ?').get(info.sub))
          || (await db.prepare('SELECT * FROM users WHERE username = ?').get(username));
      if (user && !user.google_id) await db.prepare('UPDATE users SET google_id=? WHERE id=?').run(info.sub, user.id);
      if (user && info.picture && !user.photo_url) await db.prepare('UPDATE users SET photo_url=? WHERE id=?').run(info.picture, user.id);
      user = await db.prepare('SELECT * FROM users WHERE id = ?').get(user.id);
    } else {
      user = await db.prepare('SELECT * FROM users WHERE id=?').get(user.id);
    }
    claimAnonFor(user, String(req.body?.device_id || '')).catch(() => {});
    res.json({ token: await sessions.create(user.id), user });
  } catch (e) {
    res.status(502).json({ error: 'falha ao verificar com Google' });
  }
});

// ---------- Google OAuth redirect (app nativo / fallback web) ----------
const oauthStates = new Map(); // state -> expiry
// login OAuth do APK: o deep link agita:// nem sempre chega no WebView
// (Chrome exige gesto do usuário pra scheme customizado) — o app faz
// polling aqui pelo device_id e busca o token sozinho. Uso único, expira.
const pendingLogins = new Map(); // device_id -> {token|error, exp}
const PENDING_LOGIN_TTL = 10 * 60 * 1000;
const pendingHits = new Map();   // device_id -> ts do último log de poll (anti-spam)
app.get('/api/auth/pending', (req, res) => {
  const id = String(req.query.device_id || '');
  const peek = req.query.peek === '1'; // telinha /auth-app-done consulta sem consumir
  const p = id ? pendingLogins.get(id) : null;
  if (!p || p.exp < Date.now()) {
    if (p && !peek) pendingLogins.delete(id);
    return res.status(204).end();
  }
  // log no máx 1x a cada 15s por device — confirma se o app está fazendo polling
  const last = pendingHits.get(id) || 0;
  if (Date.now() - last > 15000) {
    pendingHits.set(id, Date.now());
    console.log('[pending] poll', id.slice(0, 8));
  }
  if (peek) return res.json({ waiting: true });
  pendingLogins.delete(id); // uso único — o app consome na primeira leitura
  console.log('[pending] consumed', id.slice(0, 8), p.error ? 'error' : 'token');
  res.json(p.error ? { error: p.error } : { token: p.token });
});
function publicUrl(req) {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL;
  const proto = req.get('x-forwarded-proto') || req.protocol;
  return `${proto}://${req.get('host')}`;
}
async function googleUserFromInfo(info) {
  let user = await db.prepare('SELECT * FROM users WHERE google_id = ?').get(info.sub);
  if (user) {
    if (info.picture && user.photo_url !== info.picture)
      await db.prepare('UPDATE users SET photo_url=? WHERE id=?').run(info.picture, user.id);
    return await db.prepare('SELECT * FROM users WHERE id=?').get(user.id);
  }
  const id = uuid();
  const email = info.email || '';
  const username = email || 'g_' + info.sub.slice(0, 12);
  await db.prepare(`INSERT INTO users (id, username, display_name, is_anon, google_id, photo_url)
              VALUES (?,?,?,0,?,?)
              ON CONFLICT(username) DO NOTHING`)
    .run(id, username, info.name || username, info.sub, info.picture || null);
  user = (await db.prepare('SELECT * FROM users WHERE google_id = ?').get(info.sub))
      || (await db.prepare('SELECT * FROM users WHERE username = ?').get(username));
  if (user && !user.google_id) await db.prepare('UPDATE users SET google_id=? WHERE id=?').run(info.sub, user.id);
  if (user && info.picture && !user.photo_url) await db.prepare('UPDATE users SET photo_url=? WHERE id=?').run(info.picture, user.id);
  return await db.prepare('SELECT * FROM users WHERE id = ?').get(user.id);
}

app.get('/api/auth/google/start', (req, res) => {
  const clientId = process.env.GOOGLE_CLIENT_ID;
  const secret = process.env.GOOGLE_CLIENT_SECRET;
  if (!clientId || !secret) return res.status(503).json({ error: 'Google login não configurado' });
  const state = uuid();
  const next = String(req.query.next || '');
  oauthStates.set(state, {
    exp: Date.now() + 10 * 60 * 1000,
    app: req.query.app === '1',
    popup: req.query.popup === '1',
    device_id: String(req.query.device_id || ''),
    next: next.startsWith('/') && !next.startsWith('//') ? next : '/',
  });
  const redirect = encodeURIComponent(publicUrl(req) + '/api/auth/google/callback');
  const url = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
    client_id: clientId,
    redirect_uri: publicUrl(req) + '/api/auth/google/callback',
    response_type: 'code',
    scope: 'openid email profile',
    state,
    access_type: 'online',
    prompt: 'select_account',
  });
  res.redirect(url);
});

app.get('/api/auth/google/callback', async (req, res) => {
  const { code, state, error } = req.query;
  const st = oauthStates.get(state);
  const isApp = !!st?.app;
  const isPopup = !!st?.popup;
  oauthStates.delete(state);
  const popupDone = (params) => '/auth-popup-done?' + new URLSearchParams({
    ...params, next: st?.next || '/'
  }).toString();
  const stash = (payload) => {
    if (isApp && st?.device_id) {
      pendingLogins.set(st.device_id, { ...payload, exp: Date.now() + PENDING_LOGIN_TTL });
      console.log('[pending] stash', st.device_id.slice(0, 8), payload.error ? 'error' : 'token');
    }
  };
  const done = (token) => {
    if (isPopup) return res.redirect(popupDone({ token }));
    // app: deixa o token pendente pro polling do app + cai na telinha
    // /auth-app-done que ainda tenta o deep link (funciona em alguns devices)
    if (isApp) {
      stash({ token });
      return res.redirect('/auth-app-done?' + new URLSearchParams({ token, next: st?.next || '/', device: st?.device_id || '' }));
    }
    return res.redirect((st.next || '/') + (st.next?.includes('?') ? '&' : '?') + 'g_token=' + encodeURIComponent(token));
  };
  const fail = (msg) => {
    if (isPopup) return res.redirect(popupDone({ error: msg }));
    if (isApp) {
      stash({ error: msg });
      return res.redirect('/auth-app-done?' + new URLSearchParams({ error: msg, next: st?.next || '/', device: st?.device_id || '' }));
    }
    return res.redirect((st?.next || '/') + (st?.next?.includes('?') ? '&' : '?') + 'g_error=' + encodeURIComponent(msg));
  };
  if (error) return fail('login cancelado');
  if (!code || !st || st.exp < Date.now()) return fail('sessão expirada, tenta de novo');
  try {
    const redirectUri = publicUrl(req) + '/api/auth/google/callback';
    const tok = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code, client_id: process.env.GOOGLE_CLIENT_ID,
        client_secret: process.env.GOOGLE_CLIENT_SECRET,
        redirect_uri: redirectUri, grant_type: 'authorization_code',
      }),
    }).then(r => r.json());
    if (!tok.id_token) return fail(tok.error_description || 'falha no Google');
    const info = await fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(tok.id_token)).then(r => r.json());
    if (!info.sub || (info.email_verified !== 'true' && info.email_verified !== true)) return fail('login inválido');
    if (process.env.GOOGLE_CLIENT_ID && info.aud !== process.env.GOOGLE_CLIENT_ID) return fail('client id não confere');
    const user = await googleUserFromInfo(info);
    claimAnonFor(user, st.device_id).catch(() => {});
    done(await sessions.create(user.id));
  } catch (e) {
    fail('falha ao verificar com Google');
  }
});

// ---------- Sign in with Apple (JS SDK → identity token) ----------
const appleJWKS = createRemoteJWKSet(new URL('https://appleid.apple.com/auth/keys'));
async function appleUserFromInfo(payload, nameHint) {
  const sub = payload.sub;
  let user = await db.prepare('SELECT * FROM users WHERE apple_sub = ?').get(sub);
  if (user) return user;
  const id = uuid();
  const username = 'a_' + sub.slice(0, 16);
  const display = nameHint || (payload.email ? payload.email.split('@')[0] : 'Festeiro Apple');
  await db.prepare(`INSERT INTO users (id, username, display_name, is_anon, apple_sub)
              VALUES (?,?,?,0,?)
              ON CONFLICT(username) DO NOTHING`)
    .run(id, username, display.slice(0, 30), sub);
  user = (await db.prepare('SELECT * FROM users WHERE apple_sub = ?').get(sub))
      || (await db.prepare('SELECT * FROM users WHERE username = ?').get(username));
  if (user && !user.apple_sub) await db.prepare('UPDATE users SET apple_sub=? WHERE id=?').run(sub, user.id);
  return await db.prepare('SELECT * FROM users WHERE id = ?').get(user.id);
}

app.post('/api/auth/apple', async (req, res) => {
  try {
    const token = String(req.body?.identity_token || '');
    if (!token) return res.status(400).json({ error: 'token ausente' });
    if (!process.env.APPLE_CLIENT_ID) return res.status(503).json({ error: 'Apple login não configurado' });
    const { payload } = await jwtVerify(token, appleJWKS, {
      issuer: 'https://appleid.apple.com',
      audience: process.env.APPLE_CLIENT_ID,
    });
    const name = req.body?.name?.firstName
      ? [req.body.name.firstName, req.body.name.lastName].filter(Boolean).join(' ')
      : null;
    const user = await appleUserFromInfo(payload, name);
    claimAnonFor(user, String(req.body?.device_id || '')).catch(() => {});
    res.json({ token: await sessions.create(user.id), user });
  } catch (e) {
    res.status(401).json({ error: 'login Apple inválido' });
  }
});

app.post('/api/me/profile', auth, async (req, res) => {
  const name = String(req.body?.display_name ?? req.user.display_name).trim().slice(0, 30);
  const color = req.body?.color === '' ? '' :
    ['#f97316', '#22c55e', '#38bdf8', '#e879f9', '#facc15', '#fb7185', '#a78bfa', '#34d399'].includes(req.body?.color) ? req.body.color : null;
  const avatar = typeof req.body?.avatar === 'string' && req.body.avatar.length <= 4 ? req.body.avatar : null;
  if (!name) return res.status(400).json({ error: 'nome vazio' });
  await db.prepare('UPDATE users SET display_name = ?, color = COALESCE(?, color), avatar = COALESCE(?, avatar) WHERE id = ?')
    .run(name, color, avatar, req.user.id);
  const user = await db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  res.json({ ok: true, user });
});

// merge: o(s) anônimo(s) deste aparelho viram o usuário logado
// (check-ins e mensagens transferidos, conta anônima apagada)
async function claimAnonFor(user, device_id) {
  if (user.is_anon || !device_id) return;
  const anons = await db.prepare('SELECT id FROM users WHERE device_id=? AND is_anon=1 AND id!=?').all(device_id, user.id);
  if (anons.length) {
    // marca o aparelho como "reivindicado" ANTES de apagar: /auth/anon nesse device
    // já volta logado e nunca cria um anon fantasma no meio do merge
    await db.prepare('UPDATE users SET device_id=? WHERE id=?').run(device_id, user.id);
  }
  for (const anon of anons) {
    // antes de apagar: pega nome do anon e festas onde ele estava — pra avisar no chat
    const anonUser = await db.prepare('SELECT display_name FROM users WHERE id=?').get(anon.id);
    const anonParties = await db.prepare(`
      SELECT DISTINCT party_id FROM checkins
      WHERE user_id=? AND last_seen > datetime('now','-45 minutes')`).all(anon.id);
    await db.prepare(`DELETE FROM checkins WHERE user_id=? AND party_id IN (SELECT party_id FROM checkins WHERE user_id=?)`)
      .run(user.id, anon.id);
    await db.prepare('UPDATE checkins SET user_id=? WHERE user_id=?').run(user.id, anon.id);
    await db.prepare('UPDATE messages SET user_id=? WHERE user_id=?').run(user.id, anon.id);
    // festas criadas pelo anon passam a ser do usuário logado (created_by tem FK sem cascade)
    await db.prepare('UPDATE parties SET created_by=? WHERE created_by=?').run(user.id, anon.id);
    await db.prepare('UPDATE confirm_requests SET requester_id=? WHERE requester_id=?').run(user.id, anon.id);
    await db.prepare('UPDATE confirm_requests SET target_id=? WHERE target_id=?').run(user.id, anon.id);
    await db.prepare('UPDATE confirmations SET requester_id=? WHERE requester_id=?').run(user.id, anon.id);
    await db.prepare('UPDATE confirmations SET confirmer_id=? WHERE confirmer_id=?').run(user.id, anon.id);
    // caronas, acessos a rolês secretos e tokens de push também migram
    await db.prepare('UPDATE rides SET user_id=? WHERE user_id=?').run(user.id, anon.id);
    await db.prepare('UPDATE ride_calls SET caller_id=? WHERE caller_id=?').run(user.id, anon.id);
    await db.prepare('UPDATE OR IGNORE party_access SET user_id=? WHERE user_id=?').run(user.id, anon.id);
    await db.prepare('UPDATE fcm_tokens SET user_id=? WHERE user_id=?').run(user.id, anon.id);
    await db.prepare('UPDATE push_subs SET user_id=? WHERE user_id=?').run(user.id, anon.id);
    // co-mediação, chats salvos e "ao vivo" também migram pro usuário logado
    await db.prepare('UPDATE OR IGNORE party_cmods SET user_id=? WHERE user_id=?').run(user.id, anon.id);
    await db.prepare('UPDATE OR IGNORE saved_chats SET user_id=? WHERE user_id=?').run(user.id, anon.id);
    await db.prepare('UPDATE parties SET live_by=? WHERE live_by=?').run(user.id, anon.id);
    // paquera recebida apontava pro id do anon — reponta pro usuário logado
    await db.prepare(`UPDATE messages SET body = REPLACE(body, '"t":"' || ?, '"t":"' || ?)
      WHERE kind='flirt' AND body LIKE '%"t":"' || ? || '"%'`).run(anon.id, user.id, anon.id);
    await db.prepare('DELETE FROM sessions WHERE user_id=?').run(anon.id);
    await db.prepare('DELETE FROM users WHERE id=?').run(anon.id);
    // avisa no chat de cada festa: "Fulano virou Beltrano"
    if (anonUser && anonParties.length) {
      for (const p of anonParties) {
        postSystem(p.party_id, user.id, `🔀 ${anonUser.display_name} virou ${user.display_name} ✨`);
      }
    }
  }
  if (anons.length) console.log(`🔀 ${anons.length} anon(s) mesclados em ${user.display_name}`);
}

// após login social: o anônimo deste aparelho vira o usuário logado (check-ins transferidos)
app.post('/api/me/claim', auth, (req, res) => {
  claimAnonFor(req.user, String(req.body?.device_id || '')).catch(() => {});
  res.json({ ok: true });
});

app.post('/api/me/display-name', auth, async (req, res) => {
  const name = String(req.body?.display_name || '').trim().slice(0, 30);
  if (!name) return res.status(400).json({ error: 'nome vazio' });
  await db.prepare('UPDATE users SET display_name = ? WHERE id = ?').run(name, req.user.id);
  const user = await db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  res.json({ ok: true, user });
});

// ---------- helpers de festa ----------
function tallyStyles(json) {
  try {
    const votes = JSON.parse(json || '{}');
    const counts = {};
    for (const s of Object.values(votes)) counts[s] = (counts[s] || 0) + 1;
    return Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([s]) => s);
  } catch { return []; }
}
function partyWithStyles(p) {
  return { ...p, top_styles: tallyStyles(p.style_votes) };
}
function partyWithLastMsg(p) {
  let last_msg = null;
  try { last_msg = p.last_msg ? JSON.parse(p.last_msg) : null; } catch {}
  return { ...partyWithStyles(p), last_msg };
}
async function broadcastParty(partyId) {
  const p = await db.prepare('SELECT * FROM parties WHERE id = ?').get(partyId);
  if (p) {
    io.emit('party:update', { id: p.id, top_styles: tallyStyles(p.style_votes), now_playing: p.now_playing, status: p.status, mediator_id: p.mediator_id, chat_locked: p.chat_locked });
  }
}

// ---------- check-in / heartbeat ----------
async function postSystem(party_id, user_id, body) {
  try {
    const r = await db.prepare(`INSERT INTO messages (party_id, user_id, body, kind) VALUES (?,?,?,'system')`).run(party_id, user_id, body);
    const msg = await db.prepare(`SELECT m.*, u.display_name, u.is_anon, u.color, u.avatar, u.photo_url FROM messages m LEFT JOIN users u ON u.id=m.user_id WHERE m.id=?`).get(r.lastInsertRowid);
    io.to('party:' + party_id).emit('message', msg);
    return msg;
  } catch (e) { console.error('postSystem:', e.message); }
}

// reverse-geocode do check-in → "Rua X, Bairro". OSM/Nominatim primeiro
// (rua+bairro em zoom=18; se vier vazio, zoom=14 pega distrito/cidade);
// se o Nominatim falhar (rate-limit do IP do Render é comum), cai pro
// BigDataCloud (grátis, sem chave).
function pickPlaceParts(a, poiName) {
  const road = a.road || a.pedestrian || a.footway || a.path;
  const parts = [];
  const push = (v) => { if (v && !parts.includes(v)) parts.push(v); };
  // TODOS os níveis disponíveis, do mais específico pro mais geral:
  // POI → número → rua → bairro → submunicípio → cidade → UF
  push(poiName);
  push(a.house_number);
  push(road);
  for (const k of ['neighbourhood', 'suburb', 'quarter', 'city_district', 'village', 'town', 'city', 'county', 'state'])
    push(a[k]);
  if (!parts.length) push(a.state);
  return parts;
}

// cache por ~110m de grade: vários check-ins no mesmo rolê não martelam
// o Nominatim (rate-limit de IP de datacenter é o que mais derruba isso)
const placeCache = new Map();
const PLACE_CACHE_MAX = 2000;

async function nearbyPlaceName(lat, lng) {
  const key = `${lat.toFixed(3)},${lng.toFixed(3)}`;
  if (placeCache.has(key)) return placeCache.get(key);
  const remember = (v) => {
    if (placeCache.size >= PLACE_CACHE_MAX) placeCache.clear();
    placeCache.set(key, v);
    return v;
  };

  // 1) Nominatim/OSM — rua+bairro em zoom=18, distrito/cidade em zoom=14
  for (const zoom of [18, 14]) {
    try {
      const r = await fetch(
        `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lng}&zoom=${zoom}&accept-language=pt-BR`,
        { headers: { 'User-Agent': 'agita-app/1.0 (festa detector)' }, signal: AbortSignal.timeout(4000) }
      );
      if (!r.ok) { console.error('geocode nominatim HTTP', r.status); break; }
      const j = await r.json();
      const a = j?.address || {};
      // nome do POI só em zoom alto — em zoom=14 é nome de bairro/genérico demais
      const poi = zoom === 18 ? (j?.name || null) : null;
      const parts = pickPlaceParts(a, poi);
      if (parts.length) return remember(parts.join(', '));
    } catch (e) { console.error('geocode nominatim:', e.message); break; }
  }

  // 2) Photon (komoot) — também OSM, às vezes responde quando o Nominatim
  //    está rate-limitado; retorna housenumber/street/district/city
  try {
    const r = await fetch(
      `https://photon.komoot.io/reverse?lat=${lat}&lon=${lng}&limit=1`,
      { headers: { 'User-Agent': 'agita-app/1.0' }, signal: AbortSignal.timeout(4000) }
    );
    if (r.ok) {
      const feat = (await r.json())?.features?.[0]?.properties || {};
      const parts = [feat.name && feat.name !== feat.street ? feat.name : null,
        feat.housenumber, feat.street, feat.district, feat.city, feat.state]
        .filter(Boolean).filter((v, i, arr) => arr.indexOf(v) === i);
      if (parts.length) return remember(parts.join(', '));
    }
  } catch (e) { console.error('geocode photon:', e.message); }

  // 3) BigDataCloud — inclui bairro via localityInfo.informative
  try {
    const r = await fetch(
      `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat}&longitude=${lng}&localityLanguage=pt`,
      { signal: AbortSignal.timeout(4000) }
    );
    const j = await r.json();
    // "city" do BDC às vezes é meta-nome tipo "Região Geográfica Imediata..." — pula
    const city = j.city && !/região geográfica/i.test(j.city) ? j.city : null;
    // bairro/setor vem em localityInfo.informative (ex.: "Setor H Norte")
    const hood = (j.localityInfo?.informative || [])
      .map(x => x.name)
      .find(n => n && n !== j.locality && n !== city && n !== j.countryName);
    const parts = [hood, j.locality, city, j.postcode, j.principalSubdivision]
      .filter(Boolean).filter((v, i, arr) => arr.indexOf(v) === i);
    if (parts.length) return remember(parts.join(', '));
  } catch (e) { console.error('geocode bigdatacloud:', e.message); }
  return remember(null);
}

// sufixo criativo pro nome do rolê quando o reverse-geocode não acha lugar.
// Pollinations gera um termo curto e seguro; null → caller usa só "Rolê agora".
async function aiPartySuffix() {
  const sys = 'Você batiza rolês e festas no app Agita (Brasil, público 22-38). Gere UM complemento curto e animado pra colar depois de "Rolê agora:" (máx 30 caracteres, minúsculas, sem aspas, no máx 1 emoji). Inspiração: clima da noite, música eletrônica, balada, festa de amigos. NUNCA use palavrões, drogas, conteúdo sexual, política, nomes de pessoas, marcas ou endereço. Responda APENAS o complemento.';
  const periodo = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', weekday: 'long', hour: 'numeric' }).format(new Date());
  const usr = `Momento: ${periodo}. Sem lugar identificado, invente um nome de clima, não de endereço.`;
  const txt = await aiJson(sys, usr, 60, 6000, 1.2);
  const clean = cleanPartyName((txt || '').split('\n')[0], 40);
  return clean ? clean.charAt(0).toLowerCase() + clean.slice(1) : null;
}

// presença de verdade = check-in fresco (<45min) E posição conhecida dentro do raio.
// coords: as que o client mandou na request; senão usa as gravadas no check-in
// (heartbeat atualiza a cada 60s). Sem coordenada nenhuma → não dá pra provar
// que tá na festa → tratado como "fora" (modo longe).
async function isHere(userId, party, coords) {
  const c = await db.prepare(`SELECT lat, lng, accuracy FROM checkins WHERE party_id=? AND user_id=? AND last_seen > datetime('now','-45 minutes')`).get(party.id, userId);
  if (!c) return false;
  const lat = (typeof coords?.lat === 'number' ? coords.lat : c.lat);
  const lng = (typeof coords?.lng === 'number' ? coords.lng : c.lng);
  if (typeof lat !== 'number' || typeof lng !== 'number') return false;
  // margem = raio + 200m fixos + accuracy do GPS (teto 500m): fix de rede/Wi-Fi
  // erra 100-500m e derrubava a presença em rolê de raio pequeno (300m)
  const acc = Math.min(
    typeof coords?.acc === 'number' ? coords.acc : (c.accuracy || 0), 500);
  return haversineM(lat, lng, party.lat, party.lng) <= party.radius_m + 200 + acc;
}

app.post('/api/checkin', auth, async (req, res) => {
  const { lat, lng, acc, party_id, event_id, name, private: isPrivate, type, install_id } = req.body || {};
  const hasCoords = typeof lat === 'number' && typeof lng === 'number';
  const accM = Math.min(Math.max(+acc || 0, 0), 500); // margem de erro do GPS
  // GPS bugado/fora do Brasil criava rolê em qualquer lugar do mapa —
  // coordenada impossível é rejeitada na entrada
  if (hasCoords && !inBrazil(lat, lng))
    return res.status(400).json({ error: 'localização inválida' });
  if (hasCoords) touchUserPos(req.user.id, lat, lng);
  if (!hasCoords && !party_id && !event_id)
    return res.status(400).json({ error: 'lat/lng obrigatórios' });
  if (isPrivate && !req.user.is_premium)
    return res.status(403).json({ error: 'Rolê secreto é recurso premium', premium: true });

  let party;
  if (event_id) {
    // evento agendado (Rolebom): cria/entra no rolê dele MESMO de longe —
    // quem tá distante participa no "modo longe" do chat
    const ev = await db.prepare('SELECT * FROM scheduled_events WHERE id = ?').get(event_id);
    if (!ev) return res.status(404).json({ error: 'esse evento não existe mais' });
    party = await db.prepare(`SELECT * FROM parties WHERE event_id = ? AND status NOT IN ('ENDED','ARCHIVED')`).get(ev.id);
    if (!party) {
      // CRIAÇÃO SÓ COM create:true — a página /evento manda a flag no
      // botão "Começar o bate-papo". Client antigo (bundle em cache)
      // que só abria o evento NÃO cria mais chat fantasma: recebe
      // needs_create e mostra aviso em vez de nascer um bate-papo
      // que ninguém pediu + push "Novo rolê" pra todo mundo.
      if (req.body?.create !== true)
        return res.status(409).json({ error: 'Abre o evento e toca em "Começar o bate-papo" pra criar o chat', needs_create: true });
      const id = uuid();
      // tipo do rolê do evento segue a CATEGORIA quando ela é
      // eletrônica (o chat vira "Eletrônica 🎧", não "Rolêzinho");
      // festival de eletrônica gigante continua "Festival".
      // Demais categorias caem na heurística de raio.
      const ptype = ev.category === 'eletronica'
        ? (ev.radius_m >= 1200 ? 'rave' : 'eletronica')
        : ev.radius_m >= 1200 ? 'rave' : ev.radius_m >= 600 ? 'openair' : 'festinha';
      const partyName_ = cleanPartyName(ev.name, 80) || 'Rolê agora';
      await db.prepare(`INSERT INTO parties (id, name, lat, lng, created_by, is_private, party_type, radius_m, event_id) VALUES (?,?,?,?,?,?,?,?,?)`)
        .run(id, partyName_, ev.lat, ev.lng, req.user.id, 0, ptype, ev.radius_m, ev.id);
      await db.prepare('UPDATE scheduled_events SET party_id=? WHERE id=?').run(id, ev.id);
      party = await db.prepare('SELECT * FROM parties WHERE id = ?').get(id);
      io.emit('party:new', party);
      sendPushToAll('🎧 Novo rolê no Agita!', partyName_, '/festa/' + id);
    }
  } else if (party_id) {
    party = await db.prepare('SELECT * FROM parties WHERE id = ?').get(party_id);
    if (!party) return res.status(404).json({ error: 'esse rolê não existe mais' });
    // TODO bate-papo aceita participante de longe (modo longe no chat):
    // a posição real continua gravada no check-in e a pessoa aparece
    // como "longe desse rolê" na lista — paquera/carona/live seguem
    // presenciais, o resto do chat libera normal
  } else {
    // acha festa próxima ou cria uma nova
    // auto-join num raio fixo de 400m — cobre o drift de GPS de aparelhos
    // diferentes no MESMO endereço (rolê não pode virar 2 chats). Antes era
    // 200m e ficava curto demais; mais que isso já pode ser outro lugar.
    // Entrar em festa existente também é pelo botão "confirmar presença"
    // (party_id), não só pelo check-in.
    const nearby = (await db.prepare(`
      SELECT * FROM parties
      WHERE status IN ('CANDIDATE','LIVE','COOLING')
        AND is_private = 0
        AND (lat - ?) * (lat - ?) + (lng - ?) * (lng - ?) < 0.01
    `).all(lat, lat, lng, lng))
      .map(p => ({ ...p, dist: haversineM(lat, lng, p.lat, p.lng) }))
      // raio de auto-join = radius_m DO TIPO do rolê (festinha 300m, after
      // 400m, open air 800m, rave 1500m, estúdio 200m) + margem do GPS
      // (até 120m — cobre drift sem fundir festinhas do mesmo bairro).
      // Cada tipo tem escala própria — rave cobre área grande, festinha
      // de quintal não pode vazar pra festa do quarteirão ao lado.
      .filter(p => p.dist <= (p.radius_m || 400) + Math.min(accM, 120))
      .sort((a, b) => a.dist - b.dist)[0];

    if (nearby && !isPrivate) {
      party = nearby;
    } else {
      const id = uuid();
      const ptype = PARTY_TYPES[type] ? type : DEFAULT_PARTY_TYPE;
      // nome vem do app: "Tipo do Rolê — Próximo ao <lugar do mapa>".
      // `name` só é usado se o client mandar um (ex.: festa privada nomeada à mão)
      // evento agendado (Rolebom) cobrindo esse ponto? O rolê herda o nome
      // real do evento — "Trema das Trevas" em vez de "Rolê agora — lug"
      const schedEvent = (await db.prepare('SELECT name, lat, lng, radius_m FROM scheduled_events').all())
        .map(e => ({ ...e, dist: haversineM(lat, lng, e.lat, e.lng) }))
        .filter(e => e.dist <= e.radius_m + Math.min(accM, 120))
        .sort((a, b) => a.dist - b.dist)[0];
      const eventName = schedEvent ? cleanPartyName(schedEvent.name, 80) : null;
      // CRÍTICO: o check-in responde RÁPIDO. O reverse-geocode+Gemini
      // levava até ~15s (Nominatim rate-limit no Render) e o client
      // abortava em 20s → "Toque para começar" parecia quebrado.
      // Cria com nome provisório e enriquece em background.
      const userGaveName = !!cleanPartyName(name, 80);
      let partyName_ = userGaveName ? cleanPartyName(name, 80) : (eventName || 'Rolê agora');
      // nome único entre festas ativas — colisão ganha sufixo romano
      const taken = new Set(
        (await db.prepare(`SELECT name FROM parties WHERE status IN ('CANDIDATE','LIVE','COOLING')`).all())
          .map(r => r.name)
      );
      if (taken.has(partyName_)) {
        const ROMAN = ['II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'];
        let i = 0;
        while (taken.has(`${partyName_} ${ROMAN[i] || (i + 2)}`)) i++;
        partyName_ = `${partyName_} ${ROMAN[i] || (i + 2)}`;
      }
      await db.prepare(`INSERT INTO parties (id, name, lat, lng, created_by, is_private, party_type, radius_m) VALUES (?,?,?,?,?,?,?,?)`)
        .run(id, partyName_, lat, lng, req.user.id, isPrivate ? 1 : 0, ptype, partyType(ptype).radius);
      party = await db.prepare('SELECT * FROM parties WHERE id = ?').get(id);
      io.emit('party:new', party);
      // festa nova = chat iniciado → push pra todo mundo (secreta nunca notifica)
      if (!isPrivate) sendPushToAll('🎧 Novo rolê no Agita!', partyName_, '/festa/' + id);
      // enriquece o nome EM BACKGROUND: geocode do lugar (ou Gemini se
      // não achar) → UPDATE + party:update pros clientes recarregarem.
      // Nome digitado à mão e evento agendado não passam por aqui.
      if (!userGaveName && !eventName) {
        (async () => {
          try {
            const place = await nearbyPlaceName(lat, lng);
            console.log(`checkin novo rolê @ ${lat},${lng} → lugar: ${place || 'NENHUM'}`);
            // endereço completo pode passar de 80 chars — limpa sem limite
            // e depois corta no último ", " antes de ~90 (nunca no meio)
            let safePlace = place ? cleanPartyName(place, 300) : null;
            if (safePlace && safePlace.length > 90) {
              const cut = safePlace.slice(0, 90);
              const i = cut.lastIndexOf(',');
              safePlace = (i > 20 ? cut.slice(0, i) : cut).replace(/[,\s]+$/, '').trim();
            }
            const suffix = safePlace ? null : await aiPartySuffix();
            const finalName = safePlace
              ? `Rolê agora: ${safePlace}`
              : (suffix ? `Rolê agora: ${suffix}` : 'Rolê agora');
            // dedupe de novo — o cenário pode ter mudado enquanto geocodava
            const taken2 = new Set(
              (await db.prepare(`SELECT name FROM parties WHERE status IN ('CANDIDATE','LIVE','COOLING') AND id != ?`).all(id))
                .map(r => r.name)
            );
            let nm = finalName;
            if (taken2.has(nm)) {
              const ROMAN = ['II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'];
              let i = 0;
              while (taken2.has(`${nm} ${ROMAN[i] || (i + 2)}`)) i++;
              nm = `${nm} ${ROMAN[i] || (i + 2)}`;
            }
            if (nm !== partyName_) {
              await db.prepare('UPDATE parties SET name=? WHERE id=?').run(nm, id);
              io.emit('party:update', { id });
            }
          } catch (e) { console.error('enrich party name:', e.message); }
        })();
      }
    }
  }

  // auto-join não ressuscita quem saiu de propósito (túmulo em
  // party_leaves): só check-in explícito — botão "entrar", criar rolê —
  // limpa a saída. Sem isso, abrir o chat de evento readicionava na
  // hora e o "sair" nunca valia nada
  if (req.body?.auto === true) {
    const tomb = await db.prepare('SELECT 1 FROM party_leaves WHERE user_id=? AND party_id=?').get(req.user.id, party.id);
    if (tomb) {
      const n = (await db.prepare(`SELECT COUNT(DISTINCT user_id) n FROM checkins WHERE party_id=? AND last_seen > datetime('now','-45 minutes')`).get(party.id))?.n || 0;
      return res.json({ party, people_here: n, rejoin_blocked: true });
    }
  }
  // sem coords do client, grava NULL — antes caía nas coords da festa e
  // qualquer checagem de distância via "distância zero" (bug do modo longe)
  const effLat = hasCoords ? lat : null;
  const effLng = hasCoords ? lng : null;
  const effAcc = hasCoords ? accM : null;
  // check-in sem coords não pode apagar posição conhecida (mesma regra
  // do heartbeat COALESCE) — senão um re-check-in "de longe" zerava a
  // posição e a pessoa perdia a presença que tinha
  const existed = await db.prepare('SELECT 1 FROM checkins WHERE user_id=? AND party_id=?').get(req.user.id, party.id);
  await db.prepare(`
    INSERT INTO checkins (user_id, party_id, lat, lng, accuracy, last_seen, install_id)
    VALUES (?,?,?,?,?,datetime('now'),?)
    ON CONFLICT(user_id, party_id) DO UPDATE SET last_seen=datetime('now'),
      lat=COALESCE(excluded.lat, checkins.lat), lng=COALESCE(excluded.lng, checkins.lng),
      accuracy=COALESCE(excluded.accuracy, checkins.accuracy), install_id=COALESCE(excluded.install_id, checkins.install_id)
  `).run(req.user.id, party.id, effLat, effLng, effAcc, install_id || null);
  // check-in explícito (abrir o rolê de novo, auto-join da página) limpa
  // o túmulo de saída — a partir daqui o heartbeat volta a valer
  await db.prepare('DELETE FROM party_leaves WHERE user_id=? AND party_id=?').run(req.user.id, party.id);
  // entrou num rolê secreto (criador ou convidado via link) → libera ele
  // na lista de chats/mapa dessa pessoa
  if (party.is_private)
    await db.prepare('INSERT OR IGNORE INTO party_access (user_id, party_id) VALUES (?,?)').run(req.user.id, party.id);
  // "chegou no rolê" só anuncia quem dá pra provar que tá NO rolê —
  // entrar na conversa de longe não é chegada
  const present = await isHere(req.user.id, party, hasCoords ? { lat, lng, acc: accM } : null);
  if (!existed && present && !isQuietJoin(req.user.id)) postSystem(party.id, req.user.id, `🙋 ${req.user.display_name} chegou no rolê`);

  const count = (await db.prepare(`SELECT COUNT(DISTINCT user_id) n FROM checkins WHERE party_id=?`).get(party.id)).n;
  refreshMediator(party.id, io).catch(() => {});
  io.to('party:' + party.id).emit('party:people_changed', { party_id: party.id });
  if (hasCoords) notifyNearby(party.id, req.user.id, lat, lng, io).catch(()=>{});
  emitPresence(party.id, io);
  res.json({ party, people_here: count });
});

// ---------- parties / messages ----------
// versão do estado do app: incrementada no reset admin — os clients
// comparam no polling e recarregam a tela sozinhos (rolês/pagamentos/
// logins zerados não podem ficar fantasma na UI de quem tá conectado)
async function getStateV() {
  const r = await db.prepare(`SELECT value FROM meta WHERE key = 'state_v'`).get();
  return r ? parseInt(r.value, 10) || 0 : 0;
}

app.get('/api/parties', auth, async (req, res) => {
  const { lat, lng, radius_km = 30 } = req.query;
  const stateV = await getStateV();
  let parties;
  if (lat && lng) {
    const dLat = radius_km / 111;
    const dLng = radius_km / (111 * Math.cos((lat * Math.PI) / 180));
    parties = (await db.prepare(`
      SELECT p.*,
        (SELECT COUNT(DISTINCT user_id) FROM checkins c WHERE c.party_id = p.id) people,
        (SELECT u.display_name FROM users u WHERE u.id = p.created_by) creator_name,
        (SELECT u.photo_url FROM users u WHERE u.id = p.created_by) creator_photo,
        (SELECT GROUP_CONCAT(dn, ', ') FROM (
          SELECT u2.display_name dn FROM checkins c5 JOIN users u2 ON u2.id = c5.user_id
          WHERE c5.party_id = p.id AND c5.last_seen > datetime('now','-45 minutes')
          GROUP BY c5.user_id ORDER BY MAX(c5.last_seen) DESC LIMIT 4)) present_names,
        EXISTS(SELECT 1 FROM checkins c3 WHERE c3.party_id = p.id AND c3.user_id = ?
          AND c3.last_seen > datetime('now','-45 minutes')) you_in,
        (SELECT json_object('body', m.body, 'kind', m.kind, 'created_at', m.created_at, 'name', COALESCE(u.display_name,'Sistema'))
         FROM messages m LEFT JOIN users u ON u.id = m.user_id
         WHERE m.party_id = p.id ORDER BY m.id DESC LIMIT 1) last_msg
      FROM parties p
      WHERE p.status NOT IN ('ENDED','ARCHIVED')
        AND ((p.is_private = 0 OR EXISTS (SELECT 1 FROM party_access pa WHERE pa.party_id = p.id AND pa.user_id = ?))
          OR EXISTS (SELECT 1 FROM checkins c2 WHERE c2.party_id = p.id AND c2.user_id = ?))
        AND ((p.lat BETWEEN ? AND ? AND p.lng BETWEEN ? AND ?)
          OR p.created_by = ?
          OR EXISTS (SELECT 1 FROM checkins c4 WHERE c4.party_id = p.id AND c4.user_id = ?
            AND c4.last_seen > datetime('now','-45 minutes')))
      ORDER BY CASE p.status WHEN 'LIVE' THEN 0 WHEN 'COOLING' THEN 1 ELSE 2 END, p.created_at DESC
      LIMIT 50
    `).all(req.user.id, req.user.id, req.user.id, +lat - dLat, +lat + dLat, +lng - dLng, +lng + dLng, req.user.id, req.user.id))
      .map(partyWithLastMsg);
  } else {
    parties = (await db.prepare(`
      SELECT p.*, (SELECT COUNT(DISTINCT user_id) FROM checkins c WHERE c.party_id = p.id) people,
        (SELECT u.display_name FROM users u WHERE u.id = p.created_by) creator_name,
        (SELECT u.photo_url FROM users u WHERE u.id = p.created_by) creator_photo,
        (SELECT GROUP_CONCAT(dn, ', ') FROM (
          SELECT u2.display_name dn FROM checkins c5 JOIN users u2 ON u2.id = c5.user_id
          WHERE c5.party_id = p.id AND c5.last_seen > datetime('now','-45 minutes')
          GROUP BY c5.user_id ORDER BY MAX(c5.last_seen) DESC LIMIT 4)) present_names,
        EXISTS(SELECT 1 FROM checkins c3 WHERE c3.party_id = p.id AND c3.user_id = ?
          AND c3.last_seen > datetime('now','-45 minutes')) you_in,
        (SELECT json_object('body', m.body, 'kind', m.kind, 'created_at', m.created_at, 'name', COALESCE(u.display_name,'Sistema'))
         FROM messages m LEFT JOIN users u ON u.id = m.user_id
         WHERE m.party_id = p.id ORDER BY m.id DESC LIMIT 1) last_msg
      FROM parties p WHERE p.status NOT IN ('ENDED','ARCHIVED')
        AND (p.is_private = 0 OR EXISTS (SELECT 1 FROM party_access pa WHERE pa.party_id = p.id AND pa.user_id = ?))
      ORDER BY CASE p.status WHEN 'LIVE' THEN 0 WHEN 'COOLING' THEN 1 ELSE 2 END, p.created_at DESC LIMIT 50
    `).all(req.user.id, req.user.id)).map(partyWithLastMsg);
  }
  res.json({ parties, state_v: stateV });
});

// app abriu com GPS → registra a cidade do usuário e dispara a coleta
// dos sites de festa dela (Sympla/Rolebom/Ingresse por cidade) se a
// última tiver mais de 20min. Responde na hora; a coleta roda em
// background e o client re-busca /api/events quando ela publicar.
app.get('/api/local-events', auth, async (req, res) => {
  const lat = parseFloat(req.query.lat), lon = parseFloat(req.query.lon ?? req.query.lng);
  if (!isFinite(lat) || !isFinite(lon)) return res.json({ ok: false });
  touchUserPos(req.user.id, lat, lon);
  try { res.json(await localEventsFor(lat, lon)); }
  catch { res.json({ ok: false }); }
});

// ---------- BestTime: venues quentes hoje à noite ----------
// previsão de movimento (não é lista de eventos): bares/casas com
// lotação prevista alta na janela 20-23h. Cache por célula ~5km/45min
// no besttime.js — a key privada nunca sai do server.
app.get('/api/busy-tonight', auth, async (req, res) => {
  const lat = parseFloat(req.query.lat), lng = parseFloat(req.query.lng);
  if (!isFinite(lat) || !isFinite(lng) || !inBrazil(lat, lng))
    return res.status(400).json({ error: 'lat/lng inválidos' });
  const venues = await busyTonight(lat, lng);
  res.json({ ok: true, venues: venues.map(v => ({ ...v, icon: venueIcon(v.type), label: venueLabel(v.type) })) });
});

// "abrir bate-papo" num venue quente: se já tem rolê ativo num raio de
// ~300m do ponto, entra nele; senão cria um ancorado no venue
// (fixed_anchor=1 — a âncora é o bar, não deriva com quem tá longe).
// SEM sendPushToAll: sugestão sob demanda, não pode virar spam de
// "novo rolê" pra base inteira toda vez que alguém toca no card.
app.post('/api/party-at', auth, async (req, res) => {
  const { lat, lng, name } = req.body || {};
  if (typeof lat !== 'number' || typeof lng !== 'number' || !inBrazil(lat, lng))
    return res.status(400).json({ error: 'lat/lng inválidos' });
  // já existe rolê ativo colado nesse ponto? reusa — dois cards do
  // mesmo quarteirão não podem virar dois chats
  const near = (await db.prepare(`
    SELECT * FROM parties
    WHERE status IN ('CANDIDATE','LIVE','COOLING') AND is_private = 0
      AND (lat - ?) * (lat - ?) + (lng - ?) * (lng - ?) < 0.002
  `).all(lat, lat, lng, lng))
    .map(p => ({ ...p, dist: haversineM(lat, lng, p.lat, p.lng) }))
    .filter(p => p.dist <= 350)
    .sort((a, b) => a.dist - b.dist)[0];
  if (near) return res.json({ ok: true, party: near, existing: true });

  const id = uuid();
  let partyName_ = cleanPartyName(name, 80) || 'Rolê agora';
  const taken = new Set(
    (await db.prepare(`SELECT name FROM parties WHERE status IN ('CANDIDATE','LIVE','COOLING')`).all())
      .map(r => r.name)
  );
  if (taken.has(partyName_)) {
    const ROMAN = ['II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'];
    let i = 0;
    while (taken.has(`${partyName_} ${ROMAN[i] || (i + 2)}`)) i++;
    partyName_ = `${partyName_} ${ROMAN[i] || (i + 2)}`;
  }
  const radius = partyType('festinha').radius;
  await db.prepare(`INSERT INTO parties (id, name, lat, lng, created_by, is_private, party_type, radius_m, fixed_anchor) VALUES (?,?,?,?,?,?,?,?,1)`)
    .run(id, partyName_, lat, lng, req.user.id, 0, 'festinha', radius);
  const party = await db.prepare('SELECT * FROM parties WHERE id = ?').get(id);
  io.emit('party:new', party);
  res.json({ ok: true, party });
});

// eventos agendados de HOJE (Sympla, Rolebom, Ingresse, Bilheteria) —
// marcadores no mapa por categoria, sem chat.
// A festa só vira rolê quando alguém faz check-in dentro do raio.
app.get('/api/events', auth, async (req, res) => {
  const events = await db.prepare(`
    SELECT se.*, p.id AS linked_party_id, p.status AS party_status,
      (SELECT COUNT(DISTINCT user_id) FROM checkins c WHERE c.party_id = p.id AND c.last_seen > datetime('now','-45 minutes')) AS people
    FROM scheduled_events se
    LEFT JOIN parties p ON p.event_id = se.id AND p.status NOT IN ('ENDED','ARCHIVED')
    ORDER BY se.starts_at
  `).all();
  // REGRA DURAS: o mapa mostra SÓ eventos que COMEÇAM hoje
  // (America/Sao_Paulo) — a data do starts_at é a que manda.
  // Evento que começou ontem e "vaza" pro hoje pelo ends_at NÃO
  // aparece: é evento de ontem, não de hoje. Festival multi-dia
  // que começa hoje e segue amanhã continua aparecendo hoje.
  // scheduled_events é reconstruída a cada coleta, mas se uma coleta
  // falhar ou uma linha ficar stale, filtra na leitura — evento de outro
  // dia NUNCA pode vazar pro mapa.
  const spParts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit',
    day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false
  }).formatToParts(new Date());
  const spGet = t => spParts.find(p => p.type === t)?.value;
  const todayKey = `${spGet('year')}-${spGet('month')}-${spGet('day')}`;
  const spFmt = iso => {
    const d = new Date(iso);
    if (isNaN(d)) return null;
    const p = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit',
      day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false
    }).formatToParts(d);
    const g = t => p.find(x => x.type === t)?.value;
    return `${g('year')}-${g('month')}-${g('day')} ${g('hour')}:${g('minute')}`;
  };
  const todayOnly = events.filter(e => {
    const s = e.starts_at ? spFmt(e.starts_at) : null;
    // SEM DATA = NUNCA mostra. Antes retornava true "confiando na
    // coleta" — uma linha podre sem starts_at poluía o mapa todo dia.
    if (!s) return false;
    // SÓ eventos cuja data de início (SP) é hoje — overlap com o dia
    // não basta, festa de ontem que termina hoje é evento de ontem.
    if (s.slice(0, 10) !== todayKey) return false;
    // ÚLTIMA LINHA DE DEFESA: se o título declara UMA data e o
    // starts_at continua noutra, o sanitize da publicação falhou ou a
    // linha é anterior ao deploy — evento de outra data NUNCA aparece.
    const td = titleEventDate(e.name);
    if (td) {
      const tdKey = `${td.y}-${String(td.m).padStart(2, '0')}-${String(td.d).padStart(2, '0')}`;
      if (spDayKeyOf(e.starts_at) !== tdKey) return false;
    }
    // JÁ ACABOU = some na hora, sem esperar a próxima coleta: o horário
    // de fim é o que manda. Sem ends_at da fonte, assume start+6h
    // (festa típica) — mesmo critério do eventStillOn na publicação.
    const nowMs = Date.now();
    const enMs = e.ends_at ? new Date(e.ends_at).getTime() : NaN;
    const sMs = e.starts_at ? new Date(e.starts_at).getTime() : NaN;
    const effEnd = isFinite(enMs) ? enMs : (isFinite(sMs) ? sMs + 6 * 3600e3 : NaN);
    return !isFinite(effEnd) || effEnd >= nowMs;
  });
  // reclassifica na leitura: a categoria gravada pode estar errada/stale
  // (o classificador evoluiu, ou a fonte classificou com texto parcial).
  // Custo irrisório — são ~4-20 linhas por dia.
  const reclassified = todayOnly.map(e => ({
    ...e,
    category: eventCategory(`${e.name || ''} ${e.description || ''} ${e.venue || ''}`),
  }));
  // REGRA DURA: evento sem localização verificada NUNCA vai pro mapa —
  // pin de centróide/cidade é localização errada. geo_fallback marca os
  // que a coleta não conseguiu resolver; isCentroidCoord pega linhas
  // antigas gravadas antes da flag existir.
  const visible = reclassified.filter(e =>
    mapEventVisible(e) && !e.geo_fallback && !isCentroidCoord(e.lat, e.lng));
  // ETA por evento quando o client manda a posição (?lat&lon) — o popup
  // lê ev.eta_min direto, sem fetch extra por popup. Cache de 10min no
  // routeEta torna o refetch barato. Sem GPS, cai na posição do IP
  // (aproximada ~cidade) — melhor ETA aproximado que nenhum.
  const latQ = parseFloat(req.query.lat), lonQ = parseFloat(req.query.lon);
  // posição explícita do GPS (não o fallback de IP) atualiza o "onde o
  // usuário está" usado pelos pushes personalizados
  if (isFinite(latQ) && isFinite(lonQ)) touchUserPos(req.user.id, latQ, lonQ);
  const userPos = isFinite(latQ) && isFinite(lonQ) ? [latQ, lonQ] : await ipGeo(req.ip);
  // clat/clon = centro do MAPA que o usuário está vendo — o raio de 80km
  // passa a seguir a vista (arrastou o mapa, atualiza pros eventos dali).
  // Sem eles, cai na posição do usuário como antes.
  const cLatQ = parseFloat(req.query.clat), cLonQ = parseFloat(req.query.clon);
  const filterPos = isFinite(cLatQ) && isFinite(cLonQ) ? [cLatQ, cLonQ] : userPos;
  // mapa = agenda DA CIDADE do usuário: só eventos a <=80km (cobre a
  // região metropolitana inteira — Águas Lindas, Luziânia, Valparaíso
  // pra Brasília; Grande SP pro paulistano) e corta evento de outro
  // estado que por acaso tenha pin errado perto do usuário. Pin de
  // fonte errado a >80km simplesmente não aparece — distância exibida
  // no popup é sempre real.
  let near = visible;
  if (filterPos) {
    near = visible
      .map(e => ({ ...e, _d: haversineM(e.lat, e.lng, filterPos[0], filterPos[1]) }))
      .filter(e => e._d <= 80000)
      .sort((a, b) => a._d - b._d)
      .slice(0, 100);
  } else {
    near = visible.slice(0, 200); // sem posição: amostra por data, sem ETA
  }
  if (userPos) {
    // lotes de 3 — o OSRM público estrangula rajada maior e as rotas
    // do fim do Promise.all voltavam vazias (popup sem ETA)
    for (let i = 0; i < near.length; i += 3) {
      await Promise.all(near.slice(i, i + 3).map(async e => {
        let eta = await routeEta(userPos, [e.lat, e.lng]);
        // venue dentro de parque/quadra pode não ter rota de carro —
        // tenta a pé antes de desistir (popup mostra 🚶 nesse caso)
        let walk = false;
        if (!eta) { eta = await routeEta(userPos, [e.lat, e.lng], 'pedestrian'); walk = !!eta; }
        if (eta) { e.eta_min = eta.minutes; e.eta_km = eta.km; if (walk) e.eta_walk = 1; }
      }));
    }
  }
  // collected_at = última coleta de cidade concluída — o client usa pra
  // saber quando a atualização pedida no app-open terminou (barra de
  // progresso da tela Encontrar)
  let collectedAt = null;
  try {
    collectedAt = (await db.prepare(`SELECT MAX(last_collect) m FROM local_cities`).get())?.m || null;
  } catch {}
  // progresso real da coleta da cidade que o MAPA está mostrando
  // (clat/clon) — não a do GPS: arrastar pra outra cidade tem que
  // reportar o progresso DAQUELA cidade, senão a barra mente
  const sync = filterPos ? await collectProgressFor(filterPos[0], filterPos[1]) : null;
  res.json({ events: near, collected_at: collectedAt, sync });
});

// posição aproximada por IP (ip-api.com free, sem key) — fallback de
// ETA pra quem não compartilha GPS. Cache 30min por IP de cliente.
const ipGeoCache = new Map();
const IP_PRIVATE = /^(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.|127\.|::1|fc|fd|fe80)/i;
async function ipGeo(ip) {
  if (!ip || IP_PRIVATE.test(ip)) return null;
  const hit = ipGeoCache.get(ip);
  if (hit && Date.now() - hit.at < 30 * 60e3) return hit.pos;
  try {
    const r = await fetch(`http://ip-api.com/json/${encodeURIComponent(ip)}?fields=status,lat,lon`,
      { signal: AbortSignal.timeout(5000) });
    const j = r.ok ? await r.json() : {};
    const pos = j.status === 'success' && isFinite(j.lat) && isFinite(j.lon) ? [j.lat, j.lon] : null;
    if (ipGeoCache.size > 2000) ipGeoCache.clear();
    ipGeoCache.set(ip, { at: Date.now(), pos });
    return pos;
  } catch { return null; }
}

// ETA via OSRM público (router.project-osrm.org, sem key, grátis) —
// usada por /api/route e por /api/events (que já devolve eta_min/eta_km
// por evento quando o client manda ?lat&lon). Cache 10min por par de
// coords (~110m) — popup abre/fecha o tempo todo.
// Sem trânsito ao vivo (OSRM é tempo livre em fluxo); se um dia voltar
// provedor com tráfego, é só trocar o miolo daqui.
const routeCache = new Map();
const ROUTE_TTL = 10 * 60e3;
async function routeEta(f, t, mode = 'car') {
  if (!f || !t) return null;
  const ck = [f[0].toFixed(3), f[1].toFixed(3), t[0].toFixed(3), t[1].toFixed(3), mode].join('|');
  const hit = routeCache.get(ck);
  if (hit && Date.now() - hit.at < ROUTE_TTL) return hit.data;
  // OSRM recebe lng,lat (ordem inversa do nosso) e perfil por modo;
  // demo público tem driving/bike/foot — se o perfil falhar cai em driving
  const profiles = mode === 'pedestrian' ? ['foot', 'driving'] : ['driving'];
  try {
    let data = null;
    for (const profile of profiles) {
      const url = `https://router.project-osrm.org/route/v1/${profile}/` +
        `${f[1]},${f[0]};${t[1]},${t[0]}?overview=false&steps=false`;
      const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
      if (!r.ok) continue;
      const j = await r.json();
      const rt = j?.routes?.[0];
      if (rt?.duration) {
        data = {
          minutes: Math.max(1, Math.round(rt.duration / 60)),
          km: Math.round((rt.distance || 0) / 100) / 10
        };
        break;
      }
    }
    // falha/sem-rota NÃO cacheia — um blip de rede não pode deixar o
    // evento sem ETA por 10min
    if (data) {
      if (routeCache.size > 500) routeCache.clear();
      routeCache.set(ck, { at: Date.now(), data });
    }
    return data;
  } catch { return null; }
}
app.get('/api/route', auth, async (req, res) => {
  const f = String(req.query.from || '').split(',').map(Number);
  const t = String(req.query.to || '').split(',').map(Number);
  const ok = a => a.length === 2 && a.every(n => isFinite(n) && Math.abs(n) <= 180);
  if (!ok(f) || !ok(t)) return res.status(400).json({ error: 'coords' });
  res.json((await routeEta(f, t, req.query.mode === 'pedestrian' ? 'pedestrian' : 'car')) || {});
});

app.get('/api/parties/:id', auth, async (req, res) => {
  refreshMediator(req.params.id, io).catch(() => {});
  const party = await db.prepare('SELECT * FROM parties WHERE id = ?').get(req.params.id);
  if (!party) return res.status(404).json({ error: 'não existe' });
  // abriu o link de festa secreta → libera ela na lista de chats dele
  if (party.is_private)
    await db.prepare('INSERT OR IGNORE INTO party_access (user_id, party_id) VALUES (?,?)').run(req.user.id, party.id);
  const { lat, lng, acc } = req.query;
  const accM = Math.min(Math.max(+acc || 0, 0), 500); // margem de erro do GPS (teto 500m)
  const distance_m = (lat && lng) ? Math.round(haversineM(+lat, +lng, party.lat, party.lng)) : null;
  const within_radius = distance_m !== null ? distance_m <= party.radius_m + 200 + accM : null;
  const people = (await db.prepare(`
    SELECT COUNT(DISTINCT user_id) n FROM checkins
    WHERE party_id = ? AND last_seen > datetime('now','-45 minutes')
  `).get(party.id)).n;
  const youCoords = (lat && lng) ? { lat: +lat, lng: +lng, acc: accM } : null;
  const you = await isHere(req.user.id, party, youCoords);
  // participante = check-in fresco, dentro OU fora do raio — separa
  // "tá no rolê conversando de longe" de "só abriu a página"
  const youParticipant = !!(await db.prepare(`
    SELECT 1 FROM checkins WHERE party_id=? AND user_id=?
      AND last_seen > datetime('now','-45 minutes')`).get(party.id, req.user.id));
  const peopleList = await db.prepare(`
    SELECT u.id, u.display_name, u.is_anon, u.is_premium, u.color, u.avatar, u.photo_url, c.lat, c.lng, c.accuracy, MAX(c.last_seen) last_seen
    FROM checkins c JOIN users u ON u.id = c.user_id
    WHERE c.party_id = ? AND c.last_seen > datetime('now','-45 minutes')
    GROUP BY u.id ORDER BY u.display_name LIMIT 60
  `).all(party.id);
  const mediator = party.mediator_id
    ? await db.prepare('SELECT id, display_name, is_anon, avatar, color FROM users WHERE id = ?').get(party.mediator_id)
    : null;
  const pinned = party.pinned_message_id
    ? await db.prepare(`SELECT m.*, u.display_name, u.is_anon, u.color, u.avatar, u.photo_url FROM messages m LEFT JOIN users u ON u.id=m.user_id WHERE m.id=?`).get(party.pinned_message_id)
    : null;
  let yourVotes = {};
  try { yourVotes = JSON.parse(party.style_votes || '{}'); } catch {}
  const myStyle = yourVotes[req.user.id] || null;
  const liveFresh = party.live_started &&
    (Date.now() - new Date(party.live_started + 'Z').getTime()) < 90 * 1000;
  const liveUser = liveFresh && party.live_by
    ? await db.prepare('SELECT id, display_name, is_anon, avatar, color FROM users WHERE id=?').get(party.live_by)
    : null;
  const djUser = party.dj_user_id
    ? await db.prepare('SELECT id, display_name, is_anon, avatar, color, photo_url FROM users WHERE id=?').get(party.dj_user_id)
    : null;
  const isMod = mediator?.id === req.user.id || await isComod(req.user.id, party.id);
  // painel de moderação: mediador vê quem tá silenciado e quantas
  // denúncias abertas existem no rolê
  const mutes = isMod ? await db.prepare(`
    SELECT m.user_id, m.muted_by, m.reason, m.created_at,
           u.display_name, u.is_anon, u.avatar
    FROM party_mutes m JOIN users u ON u.id = m.user_id
    WHERE m.party_id = ? ORDER BY m.created_at DESC`).all(party.id) : [];
  const openReports = isMod ? (await db.prepare(`
    SELECT COUNT(*) n FROM reports WHERE party_id=? AND status='open'`).get(party.id)).n : 0;
  res.json({
    party: partyWithStyles(party),
    people_here: people,
    you_are_here: !!you,
    you_participant: youParticipant,
    people_list: peopleList.map(p => {
      const d = (p.lat != null && p.lng != null)
        ? Math.round(haversineM(p.lat, p.lng, party.lat, party.lng)) : null;
      const hereLimit = party.radius_m + 200 + Math.min(p.accuracy || 0, 500);
      // sem coordenada nenhuma = mesma regra do isHere: não dá pra provar
      // presença → "longe" (antes voltava null e o participante sem GPS
      // ficava sem nenhum selo de distância)
      const presence = d === null ? 'far'
        : d <= hereLimit ? 'here'
        : d <= hereLimit * 3 ? 'near' : 'far';
      return {
        ...p,
        is_mediator: mediator && p.id === mediator.id,
        is_dj: p.id === party.dj_user_id,
        same_style: !!(myStyle && yourVotes[p.id] === myStyle),
        dist_m: d,
        presence,
      };
    }),
    your_style: myStyle,
    mediator,
    pinned_message: pinned,
    banned_words: JSON.parse(party.banned_words || '[]'),
    is_mediator: isMod,
    mutes,
    open_reports: openReports,
    chat_limited: !party.mediator_id,
    distance_m,
    within_radius,
    live: liveUser ? {
      by: liveUser,
      started: party.live_started,
      frame: party.live_frame || null,
      is_me: party.live_by === req.user.id,
    } : null,
    dj: djUser ? { ...djUser, link: party.dj_link || null } : null,
    confirm_reqs: await db.prepare(`
      SELECT cr.id, cr.requester_id, cr.created_at, u.display_name, u.avatar, u.is_anon
      FROM confirm_requests cr JOIN users u ON u.id = cr.requester_id
      WHERE cr.party_id = ? AND cr.target_id = ? AND cr.status = 'pending'
      ORDER BY cr.created_at DESC LIMIT 5
    `).all(party.id, req.user.id),
  });
});

// ---------- mediador (dinâmico: primeiro logado presente) + co-mediadores ----------
async function isComod(userId, partyId) {
  return !!(await db.prepare('SELECT 1 FROM party_cmods WHERE party_id=? AND user_id=?').get(partyId, userId));
}
async function isModerator(userId, party) {
  return party.mediator_id === userId || await isComod(userId, party.id);
}
async function requireMediator(req, res) {
  const party = await db.prepare('SELECT * FROM parties WHERE id = ?').get(req.params.id);
  if (!party) { res.status(404).json({ error: 'esse rolê não existe mais' }); return null; }
  if (!await isModerator(req.user.id, party)) { res.status(403).json({ error: 'só o mediador pode fazer isso' }); return null; }
  return party;
}

// co-mediadores: o mediador principal convida quem já tá no rolê
app.get('/api/parties/:id/comods', auth, async (req, res) => {
  const party = await db.prepare('SELECT * FROM parties WHERE id = ?').get(req.params.id);
  if (!party) return res.status(404).json({ error: 'esse rolê não existe mais' });
  const comods = await db.prepare(`
    SELECT u.id, u.display_name, u.avatar, u.is_anon
    FROM party_cmods c JOIN users u ON u.id = c.user_id
    WHERE c.party_id = ?
  `).all(party.id);
  res.json({ comods });
});

app.post('/api/parties/:id/comods', auth, async (req, res) => {
  const party = await requireMediator(req, res);
  if (!party) return;
  if (party.mediator_id !== req.user.id)
    return res.status(403).json({ error: 'só o mediador principal convida co-mediador' });
  const targetId = String(req.body?.user_id || '');
  if (!targetId || targetId === req.user.id) return res.status(400).json({ error: 'alvo inválido' });
  const target = await db.prepare(`SELECT u.id, u.display_name FROM users u WHERE u.id=?`).get(targetId);
  if (!target) return res.status(404).json({ error: 'pessoa não existe' });
  if (!await isHere(targetId, party)) return res.status(400).json({ error: 'a pessoa precisa estar no rolê' });
  await db.prepare('INSERT OR IGNORE INTO party_cmods (party_id, user_id) VALUES (?,?)').run(party.id, targetId);
  postSystem(party.id, req.user.id, `👥 ${req.user.display_name} chamou ${target.display_name} pra mídia`);
  io.emit('party:update', { id: party.id });
  res.json({ ok: true });
});

app.delete('/api/parties/:id/comods/:uid', auth, async (req, res) => {
  const party = await requireMediator(req, res);
  if (!party) return;
  if (party.mediator_id !== req.user.id && req.params.uid !== req.user.id)
    return res.status(403).json({ error: 'só o mediador principal remove co-mediador' });
  await db.prepare('DELETE FROM party_cmods WHERE party_id=? AND user_id=?').run(party.id, req.params.uid);
  const target = await db.prepare('SELECT display_name FROM users WHERE id=?').get(req.params.uid);
  postSystem(party.id, req.user.id, `👥 ${target?.display_name || 'Alguém'} saiu da mídia`);
  io.emit('party:update', { id: party.id });
  res.json({ ok: true });
});

// ---------- DJ do rolê (1 por vez; mediador marca/desmarca; link = conteúdo dele) ----------
async function djPayload(party) {
  if (!party.dj_user_id) return null;
  const u = await db.prepare('SELECT id, display_name, is_anon, avatar, color, photo_url FROM users WHERE id=?').get(party.dj_user_id);
  return u ? { ...u, link: party.dj_link || null } : null;
}
async function emitDj(partyId) {
  const p = await db.prepare('SELECT dj_user_id, dj_link FROM parties WHERE id=?').get(partyId);
  io.to('party:' + partyId).emit('party:dj', { party_id: partyId, dj: p ? await djPayload(p) : null });
}

app.post('/api/parties/:id/dj', auth, async (req, res) => {
  const party = await requireMediator(req, res);
  if (!party) return;
  const targetId = String(req.body?.user_id || '');
  // sem user_id = remover o DJ atual
  if (!targetId) {
    if (!party.dj_user_id) return res.json({ ok: true });
    const old = await db.prepare('SELECT display_name FROM users WHERE id=?').get(party.dj_user_id);
    await db.prepare(`UPDATE parties SET dj_user_id=NULL, dj_link=NULL WHERE id=?`).run(party.id);
    postSystem(party.id, req.user.id, `🎧 ${old?.display_name || 'O artista'} deixou de ser artista do rolê`);
    emitDj(party.id).catch(()=>{});
    io.emit('party:update', { id: party.id });
    return res.json({ ok: true });
  }
  const target = await db.prepare('SELECT id, display_name, is_anon FROM users WHERE id=?').get(targetId);
  if (!target) return res.status(404).json({ error: 'pessoa não existe' });
  if (target.is_anon) return res.status(400).json({ error: 'só conta logada pode ser artista' });
  if (!await isHere(targetId, party)) return res.status(400).json({ error: 'a pessoa precisa estar no rolê' });
  const same = party.dj_user_id === targetId;
  await db.prepare(`UPDATE parties SET dj_user_id=?, dj_link=NULL WHERE id=?`).run(targetId, party.id);
  if (!same) postSystem(party.id, req.user.id, `🎧 ${req.user.display_name} marcou ${target.display_name} como artista do rolê`);
  emitDj(party.id).catch(()=>{});
  io.emit('party:update', { id: party.id });
  res.json({ ok: true });
});

// link de conteúdo do DJ (Spotify/YouTube/etc) — só o artista ou o mediador
app.post('/api/parties/:id/dj/link', auth, async (req, res) => {
  const party = await db.prepare('SELECT * FROM parties WHERE id = ?').get(req.params.id);
  if (!party) return res.status(404).json({ error: 'esse rolê não existe mais' });
  if (party.dj_user_id !== req.user.id && !await isModerator(req.user.id, party))
    return res.status(403).json({ error: 'só o artista ou o mediador' });
  if (!party.dj_user_id) return res.status(400).json({ error: 'não tem DJ nesse rolê' });
  const url = String(req.body?.url || '').trim().slice(0, 500);
  if (url && !/^https?:\/\//i.test(url)) return res.status(400).json({ error: 'link inválido — começa com http' });
  await db.prepare('UPDATE parties SET dj_link=? WHERE id=?').run(url || null, party.id);
  emitDj(party.id).catch(()=>{});
  res.json({ ok: true });
});

// filtro de palavras do chat: o mediador bane termos do rolê
app.post('/api/parties/:id/banned-words', auth, async (req, res) => {
  const party = await requireMediator(req, res);
  if (!party) return;
  const words = Array.isArray(req.body?.words)
    ? req.body.words.map(w => String(w).trim().toLowerCase().slice(0, 40)).filter(Boolean).slice(0, 50)
    : [];
  await db.prepare('UPDATE parties SET banned_words = ? WHERE id = ?').run(JSON.stringify(words), party.id);
  postSystem(party.id, req.user.id, words.length
    ? `🚫 ${req.user.display_name} atualizou o filtro do chat (${words.length} termo${words.length > 1 ? 's' : ''})`
    : `🚫 ${req.user.display_name} liberou o filtro do chat`);
  res.json({ ok: true, words });
});

app.post('/api/parties/:id/end', auth, async (req, res) => {
  const party = await requireMediator(req, res);
  if (!party) return;
  await db.prepare(`UPDATE parties SET status='ENDED', ended_at=datetime('now') WHERE id=?`).run(party.id);
  finalizeLive(party.id).catch(()=>{}); // se tinha live rolando, gera o recap dela também
  await db.prepare(`
    INSERT OR IGNORE INTO snapshots (party_id, date, duration_min, peak_users, total_messages, total_photos, summary)
    SELECT p.id, date(p.live_since),
      CAST((julianday(COALESCE(p.ended_at, datetime('now'))) - julianday(p.live_since)) * 24 * 60 AS INTEGER),
      p.peak_users,
      (SELECT COUNT(*) FROM messages m WHERE m.party_id = p.id),
      (SELECT COUNT(*) FROM messages m WHERE m.party_id = p.id AND m.kind IN ('photo','video')),
      'O mediador encerrou o rolê.'
    FROM parties p WHERE p.id = ?
  `).run(party.id);
  const r = await db.prepare(`INSERT INTO messages (party_id, user_id, body, kind) VALUES (?,?,?,'system')`)
    .run(party.id, req.user.id, `🏁 ${req.user.display_name} fechou o rolê. Valeu por agitar!`);
  const msg = await db.prepare(`SELECT m.*, u.display_name, u.is_anon, u.color, u.avatar, u.photo_url FROM messages m LEFT JOIN users u ON u.id=m.user_id WHERE m.id=?`).get(r.lastInsertRowid);
  io.to('party:' + party.id).emit('message', msg);
  io.emit('party:state', { id: party.id, status: 'ENDED' });
  broadcastParty(party.id).catch(()=>{});
  res.json({ ok: true });
});

app.post('/api/parties/:id/name', auth, async (req, res) => {
  const party = await requireMediator(req, res);
  if (!party) return;
  const name = String(req.body?.name || '').trim().slice(0, 60);
  if (!name) return res.status(400).json({ error: 'nome vazio' });
  await db.prepare('UPDATE parties SET name = ? WHERE id = ?').run(name, party.id);
  const r = await db.prepare(`INSERT INTO messages (party_id, user_id, body, kind) VALUES (?,?,?,'system')`)
    .run(party.id, req.user.id, `✏️ Rolê renomeado pra "${name}"`);
  const msg = await db.prepare(`SELECT m.*, u.display_name, u.is_anon, u.color, u.avatar, u.photo_url FROM messages m LEFT JOIN users u ON u.id=m.user_id WHERE m.id=?`).get(r.lastInsertRowid);
  io.to('party:' + party.id).emit('message', msg);
  broadcastParty(party.id).catch(()=>{});
  res.json({ ok: true, name });
});

app.post('/api/parties/:id/pin', auth, async (req, res) => {
  const party = await requireMediator(req, res);
  if (!party) return;
  const mid = req.body?.message_id ? +req.body.message_id : null;
  if (mid) {
    const msg = await db.prepare('SELECT id FROM messages WHERE id = ? AND party_id = ?').get(mid, party.id);
    if (!msg) return res.status(404).json({ error: 'mensagem não existe' });
  }
  await db.prepare('UPDATE parties SET pinned_message_id = ? WHERE id = ?').run(mid, party.id);
  if (mid) {
    const m = await db.prepare(`SELECT m.*, u.display_name, u.is_anon, u.color, u.avatar, u.photo_url FROM messages m LEFT JOIN users u ON u.id=m.user_id WHERE m.id=?`).get(mid);
    io.to('party:' + party.id).emit('party:pin', { party_id: party.id, message: m });
  } else {
    io.to('party:' + party.id).emit('party:pin', { party_id: party.id, message: null });
  }
  res.json({ ok: true });
});

app.post('/api/parties/:id/lock', auth, async (req, res) => {
  const party = await requireMediator(req, res);
  if (!party) return;
  const locked = req.body?.locked ? 1 : 0;
  await db.prepare('UPDATE parties SET chat_locked = ? WHERE id = ?').run(locked, party.id);
  const r = await db.prepare(`INSERT INTO messages (party_id, user_id, body, kind) VALUES (?,?,?,'system')`)
    .run(party.id, req.user.id, locked ? '🔒 O mediador trancou o chat' : '🔓 O mediador abriu o chat');
  const msg = await db.prepare(`SELECT m.*, u.display_name, u.is_anon, u.color, u.avatar, u.photo_url FROM messages m LEFT JOIN users u ON u.id=m.user_id WHERE m.id=?`).get(r.lastInsertRowid);
  io.to('party:' + party.id).emit('message', msg);
  broadcastParty(party.id).catch(()=>{});
  res.json({ ok: true, chat_locked: locked });
});

app.post('/api/parties/:id/style', auth, async (req, res) => {
  const { style } = req.body || {};
  const party = await db.prepare('SELECT id, style_votes FROM parties WHERE id = ?').get(req.params.id);
  if (!party) return res.status(404).json({ error: 'esse rolê não existe mais' });
  if (style !== null && style !== undefined && !STYLES.includes(style))
    return res.status(400).json({ error: 'estilo inválido' });
  let votes = {};
  try { votes = JSON.parse(party.style_votes || '{}'); } catch {}
  if (!style || votes[req.user.id] === style) delete votes[req.user.id];
  else votes[req.user.id] = style;
  await db.prepare('UPDATE parties SET style_votes = ? WHERE id = ?').run(JSON.stringify(votes), party.id);
  broadcastParty(party.id).catch(()=>{});
  res.json({ ok: true, your_style: votes[req.user.id] || null });
});


app.post('/api/parties/:id/leave', auth, async (req, res) => {
  const party = await db.prepare('SELECT id, event_id, status FROM parties WHERE id = ?').get(req.params.id);
  if (!party) return res.status(404).json({ error: 'esse rolê não existe mais' });
  const r = await db.prepare('DELETE FROM checkins WHERE user_id = ? AND party_id = ?').run(req.user.id, party.id);
  // túmulo de saída: sem ele o heartbeat do socket (INSERT OR IGNORE)
  // recriava o check-in e o participante nunca saía de verdade
  await db.prepare(`INSERT OR REPLACE INTO party_leaves (user_id, party_id, left_at) VALUES (?,?,datetime('now'))`).run(req.user.id, party.id);
  // rolê orgânico que ficou VAZIO encerra na hora — antes o criador
  // "saía" mas a festa continuava LIVE no mapa por horas ("não sai
  // de verdade"). Rolê de evento (event_id) NÃO encerra: o bate-papo
  // é permanente e o histórico importa.
  const remaining = (await db.prepare(`SELECT COUNT(DISTINCT user_id) n FROM checkins WHERE party_id=?`).get(party.id))?.n || 0;
  if (!party.event_id && !['ENDED', 'ARCHIVED'].includes(party.status) && remaining === 0) {
    await db.prepare(`UPDATE parties SET status='ENDED', ended_at=datetime('now') WHERE id=?`).run(party.id);
    io.emit('party:state', { id: party.id, status: 'ENDED' });
    broadcastParty(party.id).catch(() => {});
  }
  refreshMediator(party.id, io).catch(() => {});
  if (r.changes) { io.to('party:' + party.id).emit('party:people_changed', { party_id: party.id }); emitPresence(party.id, io); }
  res.json({ ok: true });
});

app.post('/api/parties/:id/cover', auth, async (req, res) => {
  const party = await requireMediator(req, res);
  if (!party) return;
  const { cover } = req.body || {};
  if (!cover || !cover.startsWith('data:image/') || cover.length > 3_000_000)
    return res.status(400).json({ error: 'capa inválida' });
  await db.prepare('UPDATE parties SET cover = ? WHERE id = ?').run(cover, party.id);
  res.json({ ok: true });
});

app.delete('/api/parties/:id/messages/:mid', auth, async (req, res) => {
  const msg = await db.prepare('SELECT * FROM messages WHERE id = ? AND party_id = ?').get(req.params.mid, req.params.id);
  if (!msg) return res.status(404).json({ error: 'mensagem não existe' });
  if (msg.user_id !== req.user.id) return res.status(403).json({ error: 'só o autor apaga' });
  await db.prepare('DELETE FROM messages WHERE id = ?').run(msg.id);
  io.to('party:' + req.params.id).emit('message:deleted', { id: msg.id });
  res.json({ ok: true });
});

app.post('/api/parties/:id/flag', auth, async (req, res) => {
  const party = await db.prepare('SELECT id FROM parties WHERE id = ?').get(req.params.id);
  if (!party) return res.status(404).json({ error: 'esse rolê não existe mais' });
  await db.prepare('UPDATE parties SET flag_count = flag_count + 1 WHERE id = ?').run(party.id);
  res.json({ ok: true });
});

app.get('/api/parties/:id/messages', auth, async (req, res) => {
  const after = +(req.query.after || 0);
  // bloqueio vale nos dois sentidos: não vejo mensagens de quem bloqueei
  // nem de quem me bloqueou
  const blocked = (await db.prepare('SELECT blocked_id FROM blocks WHERE user_id = ?').all(req.user.id)).map(b => b.blocked_id);
  const blockers = (await db.prepare('SELECT user_id FROM blocks WHERE blocked_id = ?').all(req.user.id)).map(b => b.user_id);
  const hidden = [...new Set([...blocked, ...blockers])];
  let sql = `
    SELECT m.*, u.display_name, u.is_anon, u.color, u.avatar, u.photo_url
    FROM messages m LEFT JOIN users u ON u.id = m.user_id
    WHERE m.party_id = ? AND m.id > ?`;
  const args = [req.params.id, after];
  if (hidden.length) {
    sql += ` AND (m.user_id IS NULL OR m.user_id NOT IN (${hidden.map(() => '?').join(',')}))`;
    args.push(...hidden);
  }
  sql += ' ORDER BY m.id ASC LIMIT 200';
  // filtros globais de drogas e pornografia também ESCONDEM mensagens
  // antigas que já estavam no banco — vale pra texto, reply, paquera,
  // enquete, ETA e ponto de encontro (system/foto/voz não são escaneados)
  const FILTER_KINDS = new Set(['text', 'reply', 'flirt', 'poll', 'eta', 'meetup']);
  const messages = (await db.prepare(sql).all(...args))
    .filter(m => !(FILTER_KINDS.has(m.kind) && (drugHit(m.body) || pornHit(m.body))));
  res.json({ messages });
});

app.post('/api/parties/:id/messages', auth, async (req, res) => {
  const { body, kind = 'text', ref_id, lat, lng, in_live } = req.body || {};
  const allowed = ['text', 'reaction', 'photo', 'video', 'system', 'reply', 'poll', 'prompt', 'meetup', 'flirt', 'eta', 'voice'];
  if (!allowed.includes(kind)) return res.status(400).json({ error: 'tipo inválido' });
  const maxLen = kind === 'photo' ? 4_000_000 : kind === 'video' ? 14_000_000 : kind === 'voice' ? 1_500_000 : kind === 'poll' ? 2000 : 500;
  if (!body || body.length > maxLen) return res.status(400).json({ error: 'mensagem inválida' });
  const party = await db.prepare('SELECT * FROM parties WHERE id = ?').get(req.params.id);
  if (!party) return res.status(404).json({ error: 'esse rolê não existe mais' });
  // rolê encerrado = HISTÓRICO só leitura — a API também barra (o client
  // já esconde o campo, mas POST direto não pode escrever no passado)
  if (['ENDED', 'ARCHIVED'].includes(party.status) && kind !== 'system')
    return res.status(403).json({ error: 'esse rolê já acabou, é só histórico', ended: true });
  if (party.chat_locked && kind !== 'reaction')
    return res.status(403).json({ error: '🔒 Chat trancado pelo mediador', chat_locked: true });
  // chat liberado pra quem tá longe: TODA mensagem vale (foto, voz,
  // enquete, encontro, paquera...) — a única restrição presencial é a
  // live (/live/start exige isHere). from_far marca a mensagem pra UI
  // mostrar o selo "longe do rolê".
  const msgCoords = (typeof lat === 'number' && typeof lng === 'number') ? { lat, lng } : null;
  const present = await isHere(req.user.id, party, msgCoords);
  // anônimo tem tudo do free liberado — só os 3 premium exigem conta paga

  let finalBody = body;
  if (kind === 'meetup') {
    try {
      const m = JSON.parse(body);
      if (typeof m.lat !== 'number' || typeof m.lng !== 'number' || Math.abs(m.lat) > 90 || Math.abs(m.lng) > 180)
        throw new Error('bad meetup');
      finalBody = JSON.stringify({ lat: m.lat, lng: m.lng, label: String(m.label || '').slice(0, 60) });
    } catch {
      return res.status(400).json({ error: 'ponto de encontro inválido' });
    }
  }
  if (kind === 'eta') {
    finalBody = String(body).slice(0, 140);
  }
  if (kind === 'voice') {
    try {
      const v = JSON.parse(body);
      if (typeof v.a !== 'string' || !v.a.startsWith('data:audio/') || v.a.length > 1_400_000)
        throw new Error('bad voice');
      const secs = Math.min(120, Math.max(1, Math.round(+v.d || 1)));
      // normaliza pra mp4/aac — iPhone/Safari não reproduz webm/opus
      const a = await voiceToMp4(v.a);
      finalBody = JSON.stringify({ a, d: secs });
    } catch {
      return res.status(400).json({ error: 'áudio inválido' });
    }
  }
  if (kind === 'flirt') {
    try {
      const f = JSON.parse(body);
      if (typeof f.t !== 'string' || typeof f.line !== 'string' || !f.line.trim())
        throw new Error('bad flirt');
      finalBody = JSON.stringify({ t: f.t.slice(0, 60), n: String(f.n || '').slice(0, 60), line: String(f.line).slice(0, 120) });
    } catch {
      return res.status(400).json({ error: 'paquera inválida' });
    }
    // paquera: só CONTA manda — mas pode mandar pra anônimo também,
    // que passa a ver o contador "😘 N" (a lista continua premium)
    if (req.user.is_anon)
      return res.status(403).json({ error: '😘 Paquera é só entre contas, cria a sua!', login: true });
    const ft = await db.prepare('SELECT id FROM users WHERE id=?').get(JSON.parse(finalBody).t);
    if (!ft)
      return res.status(404).json({ error: 'pessoa não encontrada' });
  }
  if (kind === 'poll') {
    try {
      const p = JSON.parse(body);
      if (!p.q || !Array.isArray(p.options) || p.options.length < 2 || p.options.length > 5)
        throw new Error('bad poll');
      p.options = p.options.map(o => ({ t: String(o).slice(0, 60), votes: [] }));
      finalBody = JSON.stringify({ q: String(p.q).slice(0, 140), options: p.options });
    } catch {
      return res.status(400).json({ error: 'enquete inválida' });
    }
  }

  // filtro de palavras do mediador: vale pra texto, reply, paquera e enquete
  if (['text', 'reply', 'flirt', 'poll'].includes(kind) && party.banned_words) {
    try {
      const banned = JSON.parse(party.banned_words || '[]');
      if (banned.length) {
        const hay = String(finalBody).toLowerCase();
        const hit = banned.find(w => hay.includes(String(w).toLowerCase()));
        if (hit) return res.status(400).json({ error: '🚫 Essa palavra tá banida nesse rolê' });
      }
    } catch {}
  }

  // filtro global de drogas: nome literal ou gíria → mensagem nem entra.
  // Cobre texto, reply, paquera, enquete, ETA e rótulo de ponto de encontro.
  if (['text', 'reply', 'flirt', 'poll', 'eta', 'meetup'].includes(kind) && drugHit(finalBody))
    return res.status(400).json({ error: '🚫 Essa mensagem não pode ser enviada' });

  // filtro global de pornografia: termos explícitos → mensagem nem entra.
  // Mesmo conjunto de kinds do filtro de drogas; flerte leve passa.
  if (['text', 'reply', 'flirt', 'poll', 'eta', 'meetup'].includes(kind) && pornHit(finalBody))
    return res.status(400).json({ error: '🚫 Essa mensagem não pode ser enviada' });

  // usuário silenciado no rolê (pelo mediador ou automaticamente por
  // denúncias) não manda nada — vale pra todo tipo de mensagem
  if (await db.prepare('SELECT 1 FROM party_mutes WHERE party_id=? AND user_id=?').get(party.id, req.user.id))
    return res.status(403).json({ error: '🔇 Você foi silenciado nesse rolê', muted: true });

  // rate limit: 30 msgs/min pra todo mundo
  const rateLimited = ['text', 'photo', 'video', 'reply', 'poll', 'prompt', 'meetup', 'flirt', 'eta', 'voice'].includes(kind);
  const limit = 30;
  const recent = (await db.prepare(`SELECT COUNT(*) n FROM messages WHERE user_id=? AND kind IN ('text','photo','video','reply','poll','prompt','meetup','flirt','eta','voice') AND created_at > datetime('now','-1 minute')`).get(req.user.id)).n;
  if (rateLimited && recent >= limit) return res.status(429).json({ error: 'calma aí, muitas mensagens seguidas' });

  const finalKind = kind;
  // comentário feito dentro da live leva a marca "ao vivo" no chat —
  // só vale pra texto/reply (o input da live só manda esses tipos)
  const inLive = in_live && (kind === 'text' || kind === 'reply') ? 1 : 0;
  const r = await db.prepare('INSERT INTO messages (party_id, user_id, body, kind, ref_id, from_far, in_live) VALUES (?,?,?,?,?,?,?)')
    .run(party.id, req.user.id, finalBody, finalKind, ref_id || null, present ? 0 : 1, inLive);
  const msg = await db.prepare(`
    SELECT m.*, u.display_name, u.is_anon, u.color, u.avatar, u.photo_url FROM messages m
    LEFT JOIN users u ON u.id = m.user_id WHERE m.id = ?
  `).get(r.lastInsertRowid);
  io.to('party:' + party.id).emit('message', msg);

  // quem escreve "carona" no chat ganha sugestão da funcionalidade 🛻 (1x a cada 10min por pessoa)
  if ((finalKind === 'text' || finalKind === 'reply') && /\bcaronas?\b/i.test(String(finalBody))) {
    const tipCount = (await db.prepare(`SELECT COUNT(*) n FROM messages WHERE party_id=? AND user_id=? AND kind='system' AND body LIKE '💡 Dica: combine carona%' AND created_at > datetime('now','-10 minutes')`).get(party.id, req.user.id)).n;
    if (!tipCount) {
      const tr = await db.prepare(`INSERT INTO messages (party_id, user_id, body, kind) VALUES (?,?,?,'system')`)
        .run(party.id, req.user.id, '💡 Dica: combine carona pela funcionalidade 🛻 do rolê, fica registrado e é mais seguro que combinar no chat');
      const tmsg = await db.prepare(`SELECT m.*, u.display_name, u.is_anon, u.color, u.avatar, u.photo_url FROM messages m LEFT JOIN users u ON u.id=m.user_id WHERE m.id=?`).get(tr.lastInsertRowid);
      io.to('party:' + party.id).emit('message', tmsg);
    }
  }

  // @menção: varre o texto atrás de "@Nome" dos membros do rolê e notifica.
  // Casa por display_name com fronteira de palavra pra não pegar substring.
  if ((finalKind === 'text' || finalKind === 'reply') && finalBody.includes('@')) {
    const members = await db.prepare(`
      SELECT DISTINCT u.id, u.display_name FROM checkins c
      JOIN users u ON u.id = c.user_id
      WHERE c.party_id = ? AND c.last_seen > datetime('now','-45 minutes')
    `).all(party.id);
    const esc = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const snippet = String(finalBody).slice(0, 80);
    for (const mb of members) {
      if (mb.id === req.user.id || !mb.display_name) continue;
      const re = new RegExp('@' + esc(mb.display_name) + '(?![\\p{L}\\p{N}])', 'iu');
      if (!re.test(finalBody)) continue;
      io.to('party:' + party.id).emit('party:mention', {
        party_id: party.id, to_id: mb.id, from_id: req.user.id,
        from_name: req.user.display_name, snippet,
      });
      sendFcmToUser(mb.id, {
        title: '📣 Menção no rolê',
        body: `${req.user.display_name} te marcou: "${snippet}"`,
        url: '/festa/' + party.id
      }).catch(() => {});
    }
  }

  // push pro APK de quem tá no rolê (navegador não recebe — toast in-app via socket)
  let flirtTargetPremium = null;
  if (finalKind !== 'system') {
    const url = '/festa/' + party.id;
    if (finalKind === 'flirt') {
      try {
        const f = JSON.parse(finalBody);
        // paquera de free é anônima: push não pode entregar nome nem texto
        const tgt = await db.prepare('SELECT is_premium FROM users WHERE id=?').get(f.t);
        flirtTargetPremium = !!tgt?.is_premium;
        sendFcmToUser(f.t, tgt?.is_premium ? {
          title: '😘 Paquera!',
          body: `${req.user.display_name}: “${String(f.line || '').slice(0, 80)}”`,
          url
        } : {
          title: '😘 Paquera!',
          body: 'Alguém flertou com você! Seja Premium pra ver quem foi 💌',
          url
        }).catch(() => {});
      } catch {}
    } else {
      let snippet;
      if (finalKind === 'meetup') {
        try { snippet = '📍 ' + (JSON.parse(finalBody).label || 'Ponto de encontro'); } catch { snippet = '📍 Ponto de encontro'; }
      } else if (finalKind === 'photo') snippet = '📸 Enviou uma foto';
      else if (finalKind === 'voice') snippet = '🎤 Mensagem de voz';
      else if (finalKind === 'poll') { try { snippet = '📊 ' + JSON.parse(finalBody).q; } catch { snippet = '📊 Enquete'; } }
      else if (finalKind === 'eta') snippet = '🚗 Avisou que tá chegando';
      else if (finalKind === 'prompt') snippet = '🎲 Pergunta quebra-gelo';
      else snippet = String(finalBody).slice(0, 100);
      pushPartyUsers(party.id, req.user.id, { title: req.user.display_name, body: snippet, url }).catch(()=>{});
    }
  }
  res.json({ message: msg, flirt_target_premium: flirtTargetPremium });
});

// "continuar no app": navegador gera token, app resgata e herda a sessão do anon
async function adoptUser(dst, srcId) {
  const src = await db.prepare('SELECT id, display_name, is_anon, avatar, color, photo_url FROM users WHERE id=?').get(srcId);
  if (!src || !src.is_anon || src.id === dst.id) return false;
  // anon→anon: o app herda a identidade do navegador (nome/avatar escolhidos lá)
  // — sem isso o participante "virava" o anon aleatório criado na abertura do APK
  if (dst.is_anon) {
    await db.prepare('UPDATE users SET display_name=?, avatar=?, color=?, photo_url=? WHERE id=?')
      .run(src.display_name, src.avatar, src.color, src.photo_url, dst.id);
    dst.display_name = src.display_name;
  }
  const srcParties = await db.prepare(`SELECT DISTINCT party_id FROM checkins WHERE user_id=? AND last_seen > datetime('now','-45 minutes')`).all(srcId);
  await db.prepare(`DELETE FROM checkins WHERE user_id=? AND party_id IN (SELECT party_id FROM checkins WHERE user_id=?)`).run(dst.id, srcId);
  await db.prepare('UPDATE checkins SET user_id=? WHERE user_id=?').run(dst.id, srcId);
  await db.prepare('UPDATE messages SET user_id=? WHERE user_id=?').run(dst.id, srcId);
  await db.prepare('UPDATE parties SET created_by=? WHERE created_by=?').run(dst.id, srcId);
  await db.prepare('UPDATE confirm_requests SET requester_id=? WHERE requester_id=?').run(dst.id, srcId);
  await db.prepare('UPDATE confirm_requests SET target_id=? WHERE target_id=?').run(dst.id, srcId);
  await db.prepare('UPDATE confirmations SET requester_id=? WHERE requester_id=?').run(dst.id, srcId);
  await db.prepare('UPDATE confirmations SET confirmer_id=? WHERE confirmer_id=?').run(dst.id, srcId);
  await db.prepare('UPDATE rides SET user_id=? WHERE user_id=?').run(dst.id, srcId);
  await db.prepare('UPDATE ride_calls SET caller_id=? WHERE caller_id=?').run(dst.id, srcId);
  await db.prepare('UPDATE OR IGNORE party_access SET user_id=? WHERE user_id=?').run(dst.id, srcId);
  await db.prepare('UPDATE fcm_tokens SET user_id=? WHERE user_id=?').run(dst.id, srcId);
  await db.prepare('UPDATE push_subs SET user_id=? WHERE user_id=?').run(dst.id, srcId);
  await db.prepare('UPDATE OR IGNORE party_cmods SET user_id=? WHERE user_id=?').run(dst.id, srcId);
  await db.prepare('UPDATE OR IGNORE saved_chats SET user_id=? WHERE user_id=?').run(dst.id, srcId);
  await db.prepare('UPDATE parties SET live_by=? WHERE live_by=?').run(dst.id, srcId);
  await db.prepare(`UPDATE messages SET body = REPLACE(body, '"t":"' || ?, '"t":"' || ?) WHERE kind='flirt' AND body LIKE '%"t":"' || ? || '"%'`).run(srcId, dst.id, srcId);
  await db.prepare('DELETE FROM sessions WHERE user_id=?').run(srcId);
  await db.prepare('DELETE FROM users WHERE id=?').run(srcId);
  for (const p of srcParties) {
    const txt = src.display_name === dst.display_name
      ? `🔗 ${src.display_name} continua no app ✨`
      : `🔗 ${src.display_name} continua no app como ${dst.display_name} ✨`;
    postSystem(p.party_id, dst.id, txt);
  }
  return true;
}

app.post('/api/claim-token', auth, async (req, res) => {
  const token = randomBytes(12).toString('hex');
  await db.prepare('DELETE FROM claim_tokens WHERE user_id=?').run(req.user.id);
  await db.prepare('INSERT INTO claim_tokens (token,user_id) VALUES (?,?)').run(token, req.user.id);
  res.json({ token });
});

app.post('/api/claim', auth, async (req, res) => {
  const token = String(req.body?.token || '');
  const row = await db.prepare(`SELECT * FROM claim_tokens WHERE token=? AND created_at > datetime('now','-15 minutes')`).get(token);
  if (!row) return res.status(404).json({ error: 'código expirado, gera outro no navegador' });
  await db.prepare('DELETE FROM claim_tokens WHERE token=?').run(token);
  res.json({ ok: true, merged: await adoptUser(req.user, row.user_id) });
});

// mata a sessão do anon no navegador: check-ins/sessões/tokens/device_id morrem,
// a row fica (mensagens preservadas no histórico do chat)
async function killBrowserAnon(u, msg) {
  const parties = await db.prepare(`SELECT DISTINCT party_id FROM checkins WHERE user_id=? AND last_seen > datetime('now','-45 minutes')`).all(u.id);
  for (const p of parties) postSystem(p.party_id, u.id, msg);
  await db.prepare('DELETE FROM checkins WHERE user_id=?').run(u.id);
  await db.prepare('DELETE FROM sessions WHERE user_id=?').run(u.id);
  await db.prepare('DELETE FROM fcm_tokens WHERE user_id=?').run(u.id);
  await db.prepare('DELETE FROM push_subs WHERE user_id=?').run(u.id);
  await db.prepare('DELETE FROM claim_tokens WHERE user_id=?').run(u.id);
  await db.prepare("UPDATE users SET device_id=NULL, migrating_at=NULL WHERE id=?").run(u.id);
}

// navegador clicou "baixar o app": o participante morre NA HORA — sem merge,
// sem janela. O app cria o próprio participante; o navegador vira "Acessar o app"
app.post('/api/migrate-intent', auth, (req, res) => {
  if (req.user.is_anon) {
    killBrowserAnon(req.user, `🎉 ${req.user.display_name} baixou o app, continua por lá agora ✨`).catch(() => {});
  }
  res.json({ ok: true });
});

// sweep: compat com anons marcados por versões antigas do fluxo (migrating_at)
setInterval(async () => {
  try {
    const expired = await db.prepare(`SELECT id, display_name FROM users WHERE is_anon=1 AND migrating_at IS NOT NULL AND migrating_at < datetime('now','-10 minutes')`).all();
    for (const u of expired) {
      killBrowserAnon(u, `👋 ${u.display_name} saiu do navegador, tinha baixado o app 🎉`).catch(() => {});
    }
  } catch (e) { console.error('migrate sweep:', e.message); }
}, 30000).unref();

// ---------- quem te paquerou (premium vê a lista; free vê só a contagem) ----------
app.get('/api/parties/:id/flirts', auth, async (req, res) => {
  const party = await db.prepare('SELECT * FROM parties WHERE id = ?').get(req.params.id);
  if (!party) return res.status(404).json({ error: 'esse rolê não existe mais' });
  // histórico de paquera: rolê encerrado libera pra quem JÁ participou
  // (check-in histórico, sem janela de 45min — isHere nunca mais passa)
  const histOk = ['ENDED', 'ARCHIVED'].includes(party.status) &&
    await db.prepare('SELECT 1 FROM checkins WHERE party_id=? AND user_id=?').get(party.id, req.user.id);
  if (!histOk && !await isHere(req.user.id, party)) return res.status(403).json({ error: 'precisa estar no rolê' });
  const rows = await db.prepare(`
    SELECT m.user_id, m.body, m.created_at,
      u.display_name, u.is_anon, u.avatar, u.photo_url
    FROM messages m JOIN users u ON u.id = m.user_id
    WHERE m.party_id = ? AND m.kind = 'flirt'
    ORDER BY m.id DESC LIMIT 300
  `).all(party.id);
  const suitors = [];
  for (const r of rows) {
    let f = null;
    try { f = JSON.parse(r.body); } catch {}
    if (f?.t === req.user.id && r.user_id !== req.user.id && !r.is_anon) {
      suitors.push({
        user_id: r.user_id, display_name: r.display_name, is_anon: r.is_anon,
        avatar: r.avatar, photo_url: r.photo_url,
        line: String(f.line || '').slice(0, 120), created_at: r.created_at,
      });
    }
  }
  res.json({ count: suitors.length, premium: !!req.user.is_premium, suitors: req.user.is_premium ? suitors : [] });
});

// ---------- carona (premium): oferecer ou pedir carona dentro do rolê ----------
async function listRides(partyId) {
  const rides = await db.prepare(`
    SELECT r.id, r.direction, r.note, r.status, r.created_at,
      u.id AS user_id, u.display_name, u.is_anon, u.avatar
    FROM rides r JOIN users u ON u.id = r.user_id
    WHERE r.party_id = ? AND r.status = 'open'
    ORDER BY r.created_at DESC LIMIT 50
  `).all(partyId);
  // chamadas das caronas abertas — dono vê todas, chamador vê as suas
  const calls = await db.prepare(`
    SELECT c.id, c.ride_id, c.caller_id, c.status, u.display_name AS caller_name
    FROM ride_calls c JOIN users u ON u.id = c.caller_id
    WHERE c.status IN ('pending','accepted','declined')
      AND c.ride_id IN (SELECT id FROM rides WHERE party_id=? AND status='open')
  `).all(partyId);
  for (const r of rides) r.calls = calls.filter(c => c.ride_id === r.id);
  return rides;
}
// cada usuário só vê: as chamadas das próprias caronas + as chamadas que ELE fez
function filterRideCalls(rides, uid) {
  return rides.map(r => ({
    ...r,
    calls: (r.calls || []).filter(c => r.user_id === uid || c.caller_id === uid),
  }));
}
async function emitRides(partyId) {
  // carona é premium: o emit vai só pros sockets de quem é premium —
  // sem isso free/anônimo recebiam a lista pelo socket mesmo com o REST bloqueado
  const room = io.sockets.adapter.rooms.get('party:' + partyId);
  if (!room) return;
  const payload = { party_id: partyId, rides: await listRides(partyId) };
  for (const sid of room) {
    const s = io.sockets.sockets.get(sid);
    const u = s?.data?.user;
    if (u && !u.is_anon) s.emit('party:rides', { ...payload, rides: filterRideCalls(payload.rides, u.id) });
  }
}

app.get('/api/parties/:id/rides', auth, async (req, res) => {
  const party = await db.prepare('SELECT * FROM parties WHERE id = ?').get(req.params.id);
  if (!party) return res.status(404).json({ error: 'esse rolê não existe mais' });
  // histórico de carona: mesmo critério do /flirts — encerrado libera
  // pra quem já foi participante
  const histOk = ['ENDED', 'ARCHIVED'].includes(party.status) &&
    await db.prepare('SELECT 1 FROM checkins WHERE party_id=? AND user_id=?').get(party.id, req.user.id);
  if (!histOk && !await isHere(req.user.id, party)) return res.status(403).json({ error: 'precisa estar no rolê' });
  if (req.user.is_anon) return res.status(403).json({ error: '🛻 Carona é só pra contas, cria a sua!', login: true });
  res.json({ rides: filterRideCalls(await listRides(party.id), req.user.id) });
});

app.post('/api/parties/:id/rides', auth, async (req, res) => {
  const party = await db.prepare('SELECT * FROM parties WHERE id = ?').get(req.params.id);
  if (!party) return res.status(404).json({ error: 'esse rolê não existe mais' });
  if (!await isHere(req.user.id, party)) return res.status(403).json({ error: 'precisa estar no rolê' });
  const direction = req.body?.direction === 'offer' ? 'offer' : req.body?.direction === 'request' ? 'request' : null;
  if (!direction) return res.status(400).json({ error: 'direção inválida' });
  // pedir carona = premium; oferecer carona = qualquer conta logada
  if (req.user.is_anon)
    return res.status(403).json({ error: '🛻 Carona é só pra contas, cria a sua!', login: true });
  if (direction === 'request' && !req.user.is_premium)
    return res.status(403).json({ error: 'Pedir carona é recurso premium', premium: true });
  const note = String(req.body?.note || '').trim().slice(0, 140);
  // quem tem carona combinada não pode postar oferta nem pedido — desfaz o combinado antes
  const hasCombo = await db.prepare(`
    SELECT c.id FROM ride_calls c JOIN rides r ON r.id=c.ride_id
    WHERE r.party_id=? AND c.status='accepted' AND (c.caller_id=? OR r.user_id=?)
  `).get(party.id, req.user.id, req.user.id);
  if (hasCombo)
    return res.status(403).json({ error: '🚗 Você já tem carona combinada, desfaz o combinado pra oferecer de novo', combined: true });
  // 1 carona aberta por pessoa por rolê — repostar cancela a anterior
  // e a mensagem antiga no chat é marcada como cancelada (nada de info velha)
  const olds = await db.prepare(`SELECT id, msg_id FROM rides WHERE party_id=? AND user_id=? AND status='open'`)
    .all(party.id, req.user.id);
  await db.prepare(`UPDATE rides SET status='cancelled' WHERE party_id=? AND user_id=? AND status='open'`)
    .run(party.id, req.user.id);
  for (const o of olds) {
    if (o.msg_id) await db.prepare(`UPDATE messages SET body = body || ' · cancelada' WHERE id=? AND kind='system'`).run(o.msg_id);
  }
  const rideId = (await db.prepare(`INSERT INTO rides (party_id, user_id, direction, note) VALUES (?,?,?,?)`)
    .run(party.id, req.user.id, direction, note)).lastInsertRowid;
  const safetyTip = ' · combine pela funcionalidade 🛻, fica registrado e é mais seguro';
  const r = await db.prepare(`INSERT INTO messages (party_id, user_id, body, kind) VALUES (?,?,?,'system')`)
    .run(party.id, req.user.id, direction === 'offer'
      ? `🛻 ${req.user.display_name} pode dar carona${note ? ` · ${note}` : ''}${safetyTip}`
      : `🛻 ${req.user.display_name} tá precisando de carona${note ? ` · ${note}` : ''}${safetyTip}`);
  await db.prepare('UPDATE rides SET msg_id=? WHERE id=?').run(r.lastInsertRowid, rideId);
  const msg = await db.prepare(`SELECT m.*, u.display_name, u.is_anon, u.color, u.avatar, u.photo_url FROM messages m LEFT JOIN users u ON u.id=m.user_id WHERE m.id=?`).get(r.lastInsertRowid);
  io.to('party:' + party.id).emit('message', msg);
  emitRides(party.id).catch(()=>{});
  res.json({ ok: true, rides: filterRideCalls(await listRides(party.id), req.user.id) });
});

app.post('/api/parties/:id/rides/:rid/close', auth, async (req, res) => {
  const party = await db.prepare('SELECT * FROM parties WHERE id = ?').get(req.params.id);
  if (!party) return res.status(404).json({ error: 'esse rolê não existe mais' });
  const ride = await db.prepare(`SELECT * FROM rides WHERE id=? AND party_id=? AND status='open'`).get(req.params.rid, party.id);
  if (!ride) return res.status(404).json({ error: 'carona não existe' });
  if (ride.user_id !== req.user.id)
    return res.status(403).json({ error: 'só quem postou pode fechar a carona' });
  const status = req.body?.status === 'done' ? 'done' : 'cancelled';
  await db.prepare(`UPDATE rides SET status=? WHERE id=?`).run(status, ride.id);
  if (ride.msg_id)
    await db.prepare(`UPDATE messages SET body = body || ? WHERE id=? AND kind='system'`)
      .run(status === 'done' ? ' · combinada!' : ' · cancelada', ride.msg_id);
  emitRides(party.id).catch(()=>{});
  res.json({ ok: true, rides: filterRideCalls(await listRides(party.id), req.user.id) });
});

// chamar pra combinar carona: quem oferece fala com quem pediu e vice-versa
app.post('/api/parties/:id/rides/:rid/call', auth, async (req, res) => {
  const party = await db.prepare('SELECT * FROM parties WHERE id = ?').get(req.params.id);
  if (!party) return res.status(404).json({ error: 'esse rolê não existe mais' });
  if (req.user.is_anon) return res.status(403).json({ error: '🛻 Carona é só pra contas', login: true });
  // quem já tem carona combinada não chama outra — desfaz o combinado antes
  const hasCombo = await db.prepare(`
    SELECT c.id FROM ride_calls c JOIN rides r ON r.id=c.ride_id
    WHERE r.party_id=? AND c.status='accepted' AND (c.caller_id=? OR r.user_id=?)
  `).get(party.id, req.user.id, req.user.id);
  if (hasCombo)
    return res.status(403).json({ error: '🚗 Você já tem carona combinada, desfaz o combinado pra chamar de novo', combined: true });
  const ride = await db.prepare(`SELECT r.*, u.display_name, u.is_anon FROM rides r JOIN users u ON u.id=r.user_id WHERE r.id=? AND r.party_id=? AND r.status='open'`).get(req.params.rid, party.id);
  if (!ride) return res.status(404).json({ error: 'carona não existe mais' });
  if (ride.user_id === req.user.id) return res.status(400).json({ error: 'essa carona é sua' });
  if (!await isHere(req.user.id, party)) return res.status(403).json({ error: 'precisa estar no rolê' });
  // chamada nos dois sentidos: oferta → quem pede (premium) chama;
  // pedido → quem oferece (qualquer conta) chama pra dizer "eu levo"
  if (ride.direction === 'offer' && !req.user.is_premium)
    return res.status(403).json({ error: 'Chamar carona é recurso premium', premium: true });
  // recusou uma vez = não chama essa pessoa de novo nesse rolê
  const declined = await db.prepare(`
    SELECT c.id FROM ride_calls c JOIN rides r ON r.id = c.ride_id
    WHERE c.caller_id=? AND c.status='declined' AND r.user_id=? AND r.party_id=?
  `).get(req.user.id, ride.user_id, party.id);
  if (declined) return res.status(403).json({ error: '❌ Essa pessoa recusou sua chamada', declined: true });
  const accepted = await db.prepare(`
    SELECT c.id FROM ride_calls c JOIN rides r ON r.id = c.ride_id
    WHERE c.caller_id=? AND c.status='accepted' AND r.user_id=? AND r.party_id=?
  `).get(req.user.id, ride.user_id, party.id);
  if (accepted) return res.status(400).json({ error: 'vocês já combinaram carona 🤝' });
  // 1 chamada pendente por pessoa por carona — chamar de novo só atualiza.
  // Re-chamada NÃO re-notifica: push/socket/mensagem no chat só saem quando
  // a chamada é nova — senão cada retry/toque duplo vira "carona fantasma".
  const pend = await db.prepare(`SELECT id FROM ride_calls WHERE ride_id=? AND caller_id=? AND status='pending'`).get(ride.id, req.user.id);
  const isNewCall = !pend;
  if (!pend) {
    await db.prepare(`INSERT INTO ride_calls (ride_id, caller_id) VALUES (?,?)`).run(ride.id, req.user.id);
  } else {
    await db.prepare(`UPDATE ride_calls SET status='pending', created_at=datetime('now') WHERE id=?`).run(pend.id);
  }
  emitRides(party.id).catch(()=>{});
  if (!isNewCall) return res.json({ ok: true, again: true });
  // aviso no chat + ping direto pro dono da carona
  const r = await db.prepare(`INSERT INTO messages (party_id, user_id, body, kind) VALUES (?,?,?,'system')`)
    .run(party.id, req.user.id, `🛻 ${req.user.display_name} chamou ${ride.display_name} pra combinar carona 🤝 · mais seguro pela funcionalidade, fica registrado`);
  const msg = await db.prepare(`SELECT m.*, u.display_name, u.is_anon, u.color, u.avatar, u.photo_url FROM messages m LEFT JOIN users u ON u.id=m.user_id WHERE m.id=?`).get(r.lastInsertRowid);
  io.to('party:' + party.id).emit('message', msg);
  io.to('party:' + party.id).emit('ride:call', {
    party_id: party.id, from_id: req.user.id, from_name: req.user.display_name,
    to_id: ride.user_id, ride_id: ride.id, direction: ride.direction,
  });
  sendFcmToUser(ride.user_id, {
    title: '🛻 Carona',
    body: `${req.user.display_name} te chamou pra combinar carona!`,
    url: '/festa/' + party.id
  }).catch(() => {});
  res.json({ ok: true });
});

// dono da carona responde à chamada: aceitou = combinada, recusou = declined
app.post('/api/parties/:id/rides/calls/:cid/respond', auth, async (req, res) => {
  const party = await db.prepare('SELECT * FROM parties WHERE id = ?').get(req.params.id);
  if (!party) return res.status(404).json({ error: 'esse rolê não existe mais' });
  const call = await db.prepare(`
    SELECT c.*, r.user_id AS owner_id, r.status AS ride_status, u.display_name AS caller_name
    FROM ride_calls c JOIN rides r ON r.id = c.ride_id JOIN users u ON u.id = c.caller_id
    WHERE c.id = ? AND r.party_id = ?
  `).get(req.params.cid, party.id);
  if (!call || call.status !== 'pending') return res.status(404).json({ error: 'chamada não existe' });
  if (call.owner_id !== req.user.id) return res.status(403).json({ error: 'só o dono da carona responde' });
  const accept = req.body?.accept === true;
  await db.prepare(`UPDATE ride_calls SET status=? WHERE id=?`).run(accept ? 'accepted' : 'declined', call.id);
  const ownerName = req.user.display_name;
  if (accept) {
    const r = await db.prepare(`INSERT INTO messages (party_id, user_id, body, kind) VALUES (?,?,?,'system')`)
      .run(party.id, req.user.id, `🤝 ${call.caller_name} e ${ownerName} vão de carona, combinem o ponto pela funcionalidade 🛻 📍`);
    const msg = await db.prepare(`SELECT m.*, u.display_name, u.is_anon, u.color, u.avatar, u.photo_url FROM messages m LEFT JOIN users u ON u.id=m.user_id WHERE m.id=?`).get(r.lastInsertRowid);
    io.to('party:' + party.id).emit('message', msg);
  }
  emitRides(party.id).catch(()=>{});
  io.to('party:' + party.id).emit('ride:call_result', {
    party_id: party.id, call_id: call.id, ride_id: call.ride_id,
    accepted: accept, caller_id: call.caller_id, caller_name: call.caller_name,
    owner_id: call.owner_id, owner_name: ownerName,
  });
  sendFcmToUser(call.caller_id, {
    title: '🛻 Carona',
    body: accept
      ? `🤝 ${ownerName} aceitou. Combinados pra carona!`
      : `❌ ${ownerName} não pode agora`,
    url: '/festa/' + party.id
  }).catch(() => {});
  res.json({ ok: true, accepted: accept });
});

// "Desfazer combinado": rollback lógico — some o post de carona dos dois lados,
// cancela a chamada e libera os dois. Mensagens antigas do chat ficam.
app.post('/api/parties/:id/rides/uncombine', auth, async (req, res) => {
  const party = await db.prepare('SELECT * FROM parties WHERE id = ?').get(req.params.id);
  if (!party) return res.status(404).json({ error: 'esse rolê não existe mais' });
  const call = await db.prepare(`
    SELECT c.id, c.ride_id, c.caller_id, r.user_id AS owner_id
    FROM ride_calls c JOIN rides r ON r.id = c.ride_id
    WHERE r.party_id = ? AND c.status = 'accepted' AND (c.caller_id = ? OR r.user_id = ?)
  `).get(party.id, req.user.id, req.user.id);
  if (!call) return res.status(404).json({ error: 'não tem carona combinada' });
  const caller = await db.prepare('SELECT display_name FROM users WHERE id=?').get(call.caller_id);
  const owner = await db.prepare('SELECT display_name FROM users WHERE id=?').get(call.owner_id);
  // cancela a oferta (ride dona da chamada) marcando a msg do chat
  const offerRide = await db.prepare('SELECT msg_id FROM rides WHERE id=?').get(call.ride_id);
  await db.prepare(`UPDATE rides SET status='cancelled' WHERE id=?`).run(call.ride_id);
  if (offerRide?.msg_id)
    await db.prepare(`UPDATE messages SET body = body || ' · desfeita' WHERE id=? AND kind='system'`).run(offerRide.msg_id);
  // cancela o pedido do chamador nesse rolê, se existir
  const reqRide = await db.prepare(`SELECT id, msg_id FROM rides WHERE party_id=? AND user_id=? AND status='open'`).get(party.id, call.caller_id);
  if (reqRide) {
    await db.prepare(`UPDATE rides SET status='cancelled' WHERE id=?`).run(reqRide.id);
    if (reqRide.msg_id)
      await db.prepare(`UPDATE messages SET body = body || ' · desfeita' WHERE id=? AND kind='system'`).run(reqRide.msg_id);
  }
  await db.prepare(`UPDATE ride_calls SET status='cancelled' WHERE id=?`).run(call.id);
  // aviso no chat
  const r = await db.prepare(`INSERT INTO messages (party_id, user_id, body, kind) VALUES (?,?,?,'system')`)
    .run(party.id, req.user.id, `🛻 ${caller.display_name} e ${owner.display_name} desfizeram a combinação de carona`);
  const msg = await db.prepare(`SELECT m.*, u.display_name, u.is_anon, u.color, u.avatar, u.photo_url FROM messages m LEFT JOIN users u ON u.id=m.user_id WHERE m.id=?`).get(r.lastInsertRowid);
  io.to('party:' + party.id).emit('message', msg);
  emitRides(party.id).catch(()=>{});
  res.json({ ok: true, rides: filterRideCalls(await listRides(party.id), req.user.id) });
});

// ---------- live (1 transmissor por vez) ----------
// histórico: amostra 1 frame a cada ~4s em disco durante a live; quando ela
// encerra, ffmpeg costura tudo num timelapse MP4 postado no chat NA HORA —
// na timeline fica exatamente onde a live aconteceu.
const LIVE_DIR = path.join(__dirname, 'data', 'lives');
const liveSampleAt = new Map(); // partyId -> ts do último frame salvo
const LIVE_SAMPLE_MS = 4000;
// cada live tem sua própria pasta de frames (s_<ts>): antes todas as
// lives do rolê dividiam LIVE_DIR/partyId e o ffmpeg do recap de uma
// costurava frames da live seguinte/joint — "recap com imagens de 2 lives"
const liveSessions = new Map(); // partyId -> { dir, closed }
function newLiveSession(partyId) {
  const s = {
    dir: path.join(LIVE_DIR, partyId, `s_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`),
    closed: false,
  };
  liveSessions.set(partyId, s);
  return s;
}

function sampleLiveFrame(partyId, dataUrl) {
  const now = Date.now();
  if (now - (liveSampleAt.get(partyId) || 0) < LIVE_SAMPLE_MS) return;
  const m = /^data:image\/\w+;base64,(.+)$/s.exec(dataUrl || '');
  if (!m) return;
  let s = liveSessions.get(partyId);
  if (!s) s = newLiveSession(partyId); // live iniciada antes do deploy/restart
  if (s.closed) return; // sessão já encerrada — frame atrasado não entra
  liveSampleAt.set(partyId, now);
  try {
    fs.mkdirSync(s.dir, { recursive: true });
    fs.writeFileSync(path.join(s.dir, `f_${now}.jpg`), Buffer.from(m[1], 'base64'));
  } catch (e) { console.warn('[live] sample falhou:', e.message); }
}

// chamado quando a live morre de qualquer jeito — costura o timelapse e
// posta como mensagem de vídeo no chat (na posição cronológica do fim)
async function finalizeLive(partyId, fallbackUid) {
  let s = liveSessions.get(partyId);
  liveSessions.delete(partyId);
  if (!s) {
    // servidor reiniciou/deployou no meio da live — a sessão de frames
    // ficou no disco; recupera a mais recente em vez de perder o recap
    try {
      const base = path.join(LIVE_DIR, partyId);
      const sessions = fs.readdirSync(base).filter(d => d.startsWith('s_')).sort();
      const last = sessions[sessions.length - 1];
      if (last) s = { dir: path.join(base, last), closed: true };
    } catch {}
  }
  if (!s) return; // sem sessão gravada → nada a costurar
  s.closed = true; // frames atrasados do ex-transmissor não abrem sessão nova
  const dir = s.dir;
  liveSampleAt.delete(partyId);
  let frames;
  try { frames = fs.readdirSync(dir).filter(f => /^f_\d+\.jpg$/.test(f)).sort(); }
  catch { return; }
  if (frames.length < 6) { fs.rmSync(dir, { recursive: true, force: true }); return; }
  const party = await db.prepare('SELECT live_by, name FROM parties WHERE id=?').get(partyId);
  const uid = party?.live_by || fallbackUid || null;
  if (!uid) { fs.rmSync(dir, { recursive: true, force: true }); return; }
  const out = path.join(dir, 'recap.mp4');
  // SEM cartão de abertura: a capa do recap é o 1º frame da live de
  // verdade — o cartão com logo aparecia como "imagem de play" no lugar
  // da cena e o usuário pediu imagem da live desde o início
  execFileP('ffmpeg', [
    '-y', '-framerate', '4', '-pattern_type', 'glob', '-i', path.join(dir, 'f_*.jpg'),
    '-vf', 'scale=360:640:force_original_aspect_ratio=decrease,pad=360:640:(ow-iw)/2:(oh-ih)/2:black,fps=4',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-b:v', '250k', '-movflags', '+faststart', out
  ], { timeout: 120000 }).then(async () => {
    try {
      const size = fs.statSync(out).size;
      // teto ~12MB em base64 — acima disso a mensagem ficaria pesada demais
      if (size > 0 && size * 1.4 < 14_000_000) {
        const b64 = fs.readFileSync(out).toString('base64');
        const mins = Math.max(1, Math.round(frames.length * LIVE_SAMPLE_MS / 60000));
        const sys = await db.prepare(`INSERT INTO messages (party_id, user_id, body, kind) VALUES (?,?,?,'system')`)
          .run(partyId, uid, `🎬 Live encerrada. O recap de ~${mins}min ficou salvo aqui embaixo`);
        const sysMsg = await db.prepare(`SELECT m.*, u.display_name, u.is_anon, u.color, u.avatar, u.photo_url FROM messages m LEFT JOIN users u ON u.id=m.user_id WHERE m.id=?`).get(sys.lastInsertRowid);
        io.to('party:' + partyId).emit('message', sysMsg);
        const r = await db.prepare(`INSERT INTO messages (party_id, user_id, body, kind) VALUES (?,?,?,'video')`)
          .run(partyId, uid, 'data:video/mp4;base64,' + b64);
        const msg = await db.prepare(`SELECT m.*, u.display_name, u.is_anon, u.color, u.avatar, u.photo_url FROM messages m LEFT JOIN users u ON u.id=m.user_id WHERE m.id=?`).get(r.lastInsertRowid);
        io.to('party:' + partyId).emit('message', msg);
        console.log(`[live] recap postado p/ ${partyId} (${frames.length} frames, ${(size/1048576).toFixed(1)}MB)`);
      } else {
        console.warn(`[live] recap grande demais (${(size/1048576).toFixed(1)}MB) — descartado p/ ${partyId}`);
      }
    } catch (e) { console.warn('[live] recap post falhou:', e.message); }
    fs.rmSync(dir, { recursive: true, force: true });
  }).catch(e => {
    console.warn('[live] ffmpeg recap falhou:', e.message);
    fs.rmSync(dir, { recursive: true, force: true });
  });
}

// faxina de lives órfãs (rolê apagado/servidor reiniciado no meio)
try {
  const cutoff = Date.now() - 24 * 3600 * 1000;
  for (const d of fs.readdirSync(LIVE_DIR)) {
    const p = path.join(LIVE_DIR, d);
    try { if (fs.statSync(p).mtimeMs < cutoff) fs.rmSync(p, { recursive: true, force: true }); } catch {}
  }
} catch {}

// ---------- live perto de você (push) ----------
// quem tem posição conhecida a <2km do rolê e NÃO tá nele recebe aviso
// quando a live começa — quem já tá dentro vê a live-bar sozinho.
// Dedupe por party: cada /live/start zera o set, 1 push por user por live.
const liveNearPinged = new Map(); // party_id -> Set<user_id>
async function liveNearPing(party, broadcasterId, broadcasterName) {
  try {
    liveNearPinged.set(party.id, new Set());
    const uids = (await db.prepare(`
      SELECT u.id, u.last_lat, u.last_lng FROM users u
      JOIN fcm_tokens f ON f.user_id = u.id
      WHERE u.last_lat IS NOT NULL AND u.last_lng IS NOT NULL
        AND u.last_geo_at > datetime('now','-48 hours')
        AND u.id != ?
        AND NOT EXISTS (SELECT 1 FROM checkins c WHERE c.party_id=? AND c.user_id=u.id
          AND c.last_seen > datetime('now','-45 minutes'))
    `).all(broadcasterId, party.id));
    const seen = liveNearPinged.get(party.id);
    const url = '/festa/' + party.id;
    const title = '🔴 Live rolando perto de você';
    const body = `${broadcasterName || 'Alguém'} tá transmitindo ao vivo em ${party.name}`;
    for (const u of uids) {
      if (haversineM(u.last_lat, u.last_lng, party.lat, party.lng) > 2000) continue;
      if (seen.has(u.id)) continue;
      seen.add(u.id);
      sendFcmToUser(u.id, { title, body, url }, { title, body }).catch(() => {});
    }
    if (liveNearPinged.size > 500) liveNearPinged.clear();
  } catch {}
}

// live que morreu abrupta (app do transmissor fechou/travou/reiniciou):
// os frames param → live_started expira → sem esse sweeper a live só
// "sumia" da tela e o recap nunca era postado. A cada 60s varre lives
// paradas há >90s, encerra e manda pro finalizeLive costurar o recap.
setInterval(async () => {
  try {
    const stale = await db.prepare(
      `SELECT id, live_by FROM parties WHERE live_by IS NOT NULL
       AND live_started < datetime('now','-90 seconds')`).all();
    for (const p of stale) {
      liveFrameRun.delete(p.id);
      await db.prepare(`UPDATE parties SET live_by=NULL, live_started=NULL, live_frame=NULL WHERE id=?`).run(p.id);
      finalizeLive(p.id, p.live_by).catch(()=>{});
      io.to('party:' + p.id).emit('party:live_state', { party_id: p.id, live_by: null });
      console.log(`[live] sweeper encerrou live parada ${p.id}`);
    }
  } catch (e) { console.warn('[live] sweeper falhou:', e.message); }
}, 60000);

// ---------- digest das 18h (horário de Brasília) ----------
// push personalizado por usuário: "hoje tem X rolês rolando perto de
// você". Só pra quem tem posição conhecida recente (<36h) E conteúdo
// real na região — digest vazio é spam e queima o canal de notificação.
function spHM() {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit', hour12: false
  }).formatToParts(new Date());
  const g = t => parts.find(p => p.type === t)?.value;
  return `${g('hour')}:${g('minute')}`;
}
function spDayKey() {
  const t = todaySP();
  return `${t.y}-${t.m}-${t.d}`;
}
async function eveningDigest() {
  const users = await db.prepare(`
    SELECT DISTINCT u.id, u.last_lat, u.last_lng FROM users u
    JOIN fcm_tokens f ON f.user_id = u.id
    WHERE u.last_lat IS NOT NULL AND u.last_lng IS NOT NULL
      AND u.last_geo_at > datetime('now','-36 hours')
  `).all();
  let sent = 0;
  for (const u of users) {
    const s = await regionStats([u.last_lat, u.last_lng]);
    // venues quentes hoje à noite (BestTime) — cache por célula no
    // besttime.js, então usuários da mesma cidade dividem 1 chamada
    const venues = await busyTonight(u.last_lat, u.last_lng).catch(() => []);
    if (!s.parties && !s.events && !venues.length) continue;
    const bits = [];
    if (s.parties) bits.push(`${s.parties} rolê${s.parties !== 1 ? 's' : ''} rolando${s.live ? ` (${s.live} ao vivo)` : ''}`);
    if (s.events) bits.push(`${s.events} evento${s.events !== 1 ? 's' : ''} hoje`);
    if (venues.length) bits.push(`🔥 ${venues[0].name}${venues.length > 1 ? ` +${venues.length - 1}` : ''} quentes hoje à noite`);
    const title = '🌙 Hoje à noite no Agita';
    const body = bits.join(' · ') + ', bora?';
    sendFcmToUser(u.id, { title, body, url: '/' }, { title, body }).catch(() => {});
    sent++;
  }
  console.log(`🌙 digest 18h: ${sent}/${users.length} pushes enviados`);
}
let lastDigestDay = '';
setInterval(() => {
  try {
    // janela de 2min (18:00-18:01 SP): tick de 60s pode cair fora da hora
    // exata se o server estiver ocupado — melhor 1min atrasado que nunca
    const hm = spHM();
    if (hm !== '18:00' && hm !== '18:01') return;
    const day = spDayKey();
    if (lastDigestDay === day) return;
    lastDigestDay = day;
    eveningDigest().catch(e => console.warn('digest 18h falhou:', e.message));
  } catch {}
}, 60000).unref();

app.post('/api/parties/:id/live/start', auth, async (req, res) => {
  const party = await db.prepare('SELECT * FROM parties WHERE id = ?').get(req.params.id);
  if (!party) return res.status(404).json({ error: 'esse rolê não existe mais' });
  const { lat, lng } = req.body || {};
  const coords = (typeof lat === 'number' && typeof lng === 'number') ? { lat, lng } : null;
  if (!await isHere(req.user.id, party, coords))
    return res.status(403).json({ error: '📍 Transmitir ao vivo só pra quem tá no rolê', presence: true });
  const liveFresh = party.live_started &&
    (Date.now() - new Date(party.live_started + 'Z').getTime()) < 90 * 1000;
  const isPartyDj = party.dj_user_id === req.user.id;
  const hadLive = liveFresh && party.live_by && party.live_by !== req.user.id;
  const ownLive = liveFresh && party.live_by === req.user.id;
  if (hadLive && !isPartyDj)
    return res.status(409).json({ error: 'Já tem alguém ao vivo', live_by: party.live_by });
  // DJ entrando ao vivo derruba qualquer transmissão rolando — o outro recebe push
  const displacedId = hadLive ? party.live_by : null;
  if (displacedId) finalizeLive(party.id, displacedId).catch(()=>{}); // live_by ainda é do deslocado aqui
  const displacedName = displacedId
    ? ((await db.prepare('SELECT display_name FROM users WHERE id=?').get(displacedId))?.display_name || 'a outra transmissão')
    : null;
  await db.prepare(`UPDATE parties SET live_by=?, live_started=datetime('now'), live_frame=NULL WHERE id=?`)
    .run(req.user.id, party.id);
  liveFrameRun.delete(party.id);
  const liveBody = isPartyDj
    ? (displacedName
        ? `🎧 Live do artista: ${req.user.display_name} assumiu o palco, a live de ${displacedName} foi encerrada`
        : `🎧 Live do artista: ${req.user.display_name} entrou ao vivo`)
    : `📡 ${req.user.display_name} entrou ao vivo`;
  const r = await db.prepare(`INSERT INTO messages (party_id, user_id, body, kind) VALUES (?,?,?,'system')`)
    .run(party.id, req.user.id, liveBody);
  const msg = await db.prepare(`SELECT m.*, u.display_name, u.is_anon, u.color, u.avatar, u.photo_url FROM messages m LEFT JOIN users u ON u.id=m.user_id WHERE m.id=?`).get(r.lastInsertRowid);
  io.to('party:' + party.id).emit('message', msg);
  io.to('party:' + party.id).emit('party:live_state', { party_id: party.id, live_by: req.user.id, live_started: new Date().toISOString() });
  // anuncia "Live do DJ" só em entrada nova (não quando o próprio DJ dá refresh na live)
  if (isPartyDj && !ownLive) {
    const url = '/festa/' + party.id;
    const announce = displacedId || !hadLive;
    if (announce) {
      if (displacedId) sendFcmToUser(displacedId, {
        title: '🎧 Live do artista',
        body: `${req.user.display_name} começou a live do artista, sua transmissão foi encerrada`,
        url
      }).catch(() => {});
      const others = (await db.prepare(`
        SELECT DISTINCT c.user_id FROM checkins c
        JOIN fcm_tokens f ON f.user_id = c.user_id
        WHERE c.party_id = ? AND c.user_id NOT IN (?,?)
          AND c.last_seen > datetime('now','-45 minutes')
      `).all(party.id, req.user.id, displacedId || '')).map(x => x.user_id);
      for (const uid of others) sendFcmToUser(uid, {
        title: '🎧 Live do artista',
        body: `${req.user.display_name} tá transmitindo ao vivo`,
        url
      }).catch(() => {});
    }
  }
  // quem NÃO tá no rolê mas está a <2km recebe "live perto de você"
  liveNearPing(party, req.user.id, req.user.display_name).catch(() => {});
  res.json({ ok: true });
});

app.post('/api/parties/:id/live/stop', auth, async (req, res) => {
  const party = await db.prepare('SELECT * FROM parties WHERE id = ?').get(req.params.id);
  if (!party) return res.status(404).json({ error: 'esse rolê não existe mais' });
  if (party.live_by !== req.user.id) return res.status(403).json({ error: 'você não tá ao vivo' });
  await db.prepare(`UPDATE parties SET live_by=NULL, live_started=NULL, live_frame=NULL WHERE id=?`).run(party.id);
  liveFrameRun.delete(party.id);
  finalizeLive(party.id, req.user.id).catch(()=>{});
  const r = await db.prepare(`INSERT INTO messages (party_id, user_id, body, kind) VALUES (?,?,?,'system')`)
    .run(party.id, req.user.id, `📡 ${req.user.display_name} saiu do ao vivo`);
  const msg = await db.prepare(`SELECT m.*, u.display_name, u.is_anon, u.color, u.avatar, u.photo_url FROM messages m LEFT JOIN users u ON u.id=m.user_id WHERE m.id=?`).get(r.lastInsertRowid);
  io.to('party:' + party.id).emit('message', msg);
  io.to('party:' + party.id).emit('party:live_state', { party_id: party.id, live_by: null });
  res.json({ ok: true });
});

const lastFrameAt = new Map();
// detecção de live congelada: frame idêntico por >12s = câmera morta
// (app em background sem foreground service, câmera revogada, etc).
// Sem isso o canvas do transmissor reenvia o MESMO jpeg pra sempre e
// todo mundo fica olhando imagem parada — a live "nunca morre".
const liveFrameRun = new Map(); // partyId -> { data, since }
const FROZEN_MS = 12000;

async function killFrozenLive(party, userId) {
  liveFrameRun.delete(party.id);
  await db.prepare(`UPDATE parties SET live_by=NULL, live_started=NULL, live_frame=NULL WHERE id=?`).run(party.id);
  finalizeLive(party.id, userId).catch(()=>{});
  io.to('party:' + party.id).emit('party:live_state', { party_id: party.id, live_by: null });
  const r = await db.prepare(`INSERT INTO messages (party_id, user_id, body, kind) VALUES (?,?,?,'system')`)
    .run(party.id, userId, '📡 Live encerrada. A imagem congelou (app saiu do ar ou câmera travou)');
  const msg = await db.prepare(`SELECT m.*, u.display_name, u.is_anon, u.color, u.avatar, u.photo_url FROM messages m LEFT JOIN users u ON u.id=m.user_id WHERE m.id=?`).get(r.lastInsertRowid);
  io.to('party:' + party.id).emit('message', msg);
}

// frames de live: legítimo chega a ~2/s (fallback JPEG) — 400/min cobre burst
// de reconexão sem deixar flood aberto
app.post('/api/parties/:id/live/frame', auth, rateLimit(400, 60000), async (req, res) => {
  const { data } = req.body || {};
  const party = await db.prepare('SELECT id, live_by FROM parties WHERE id = ?').get(req.params.id);
  if (!party) return res.status(404).json({ error: 'esse rolê não existe mais' });
  if (party.live_by !== req.user.id) return res.status(403).json({ error: 'você não tá ao vivo' });
  if (typeof data !== 'string' || data.length > 800_000 || !data.startsWith('data:image'))
    return res.status(400).json({ error: 'frame inválido' });
  const now = Date.now();
  if (now - (lastFrameAt.get(party.id + req.user.id) || 0) < 300)
    return res.status(429).json({ error: 'calma, 1 frame a cada ~0.3s' });
  lastFrameAt.set(party.id + req.user.id, now);
  // a cada ~30s confere se o transmissor ainda tá na festa — senão derruba o live
  const liveCheckKey = 'lc:' + party.id + req.user.id;
  if (now - (lastFrameAt.get(liveCheckKey) || 0) > 30_000) {
    lastFrameAt.set(liveCheckKey, now);
    const pfull = await db.prepare('SELECT * FROM parties WHERE id=?').get(party.id);
    if (pfull && !await isHere(req.user.id, pfull)) {
      await db.prepare(`UPDATE parties SET live_by=NULL, live_started=NULL, live_frame=NULL WHERE id=?`).run(party.id);
      liveFrameRun.delete(party.id);
      finalizeLive(party.id, req.user.id).catch(()=>{});
      io.to('party:' + party.id).emit('party:live_state', { party_id: party.id, live_by: null });
      return res.status(403).json({ error: '📍 Você se afastou, live encerrada', presence: true });
    }
  }
  // frame renova live_started — sem isso o live morre sozinho após 90s
  const run = liveFrameRun.get(party.id);
  const frozen = run && run.data === data;
  if (frozen) {
    if (Date.now() - run.since > FROZEN_MS) {
      killFrozenLive(party, req.user.id).catch(()=>{});
      return res.status(403).json({ error: 'imagem congelada, live encerrada', frozen: true });
    }
  } else {
    liveFrameRun.set(party.id, { data, since: Date.now() });
  }
  await db.prepare(`UPDATE parties SET live_frame=?, live_started=datetime('now') WHERE id=?`).run(data, party.id);
  // frame idêntico (vídeo congelado, ex.: app em background) não entra no
  // recap — antes o sampler gravava o mesmo JPEG parado a cada ~4s e o
  // vídeo final começava/travava nessa imagem
  if (!frozen) sampleLiveFrame(party.id, data);
  io.to('party:' + party.id).emit('party:live_frame', { party_id: party.id, data });
  res.json({ ok: true });
});

// diagnóstico do PiP: o client loga cada chamada do plugin AgitaPip —
// permite saber se o JS disparou e se o nativo respondeu, sem adb
app.post('/api/piplog', async (req, res) => {
  const b = req.body || {};
  console.log(`[piplog] ${String(b.ev || '?').slice(0, 30)} ${JSON.stringify(b).slice(0, 200)}`);
  res.json({ ok: true });
});

// ---------- confirmação de encontro (segurança) ----------
function reqUser(u) {
  return u ? { id: u.id, display_name: u.display_name, avatar: u.avatar, is_anon: u.is_anon } : null;
}

// aplica accept/decline de um pedido — usado pelo endpoint autenticado e
// pelo action button da notificação nativa (sem sessão, só o HMAC vale)
async function resolveConfirmRequest(cr, accept, actor) {
  await db.prepare(`UPDATE confirm_requests SET status=? WHERE id=?`).run(accept ? 'accepted' : 'declined', cr.id);
  const requester = await db.prepare('SELECT id, display_name, is_anon, avatar FROM users WHERE id=?').get(cr.requester_id);
  if (!accept) {
    const r = await db.prepare(`INSERT INTO messages (party_id, user_id, body, kind) VALUES (?,?,?,'system')`)
      .run(cr.party_id, actor.id, `🚫 ${actor.display_name} não confirmou encontro com ${requester?.display_name || 'alguém'}`);
    const msg = await db.prepare(`SELECT m.*, u.display_name, u.is_anon, u.color, u.avatar, u.photo_url FROM messages m LEFT JOIN users u ON u.id=m.user_id WHERE m.id=?`).get(r.lastInsertRowid);
    io.to('party:' + cr.party_id).emit('message', msg);
    io.to('party:' + cr.party_id).emit('party:confirm_done', { request_id: cr.id, accepted: false });
    return { ok: true, accepted: false };
  }
  const cid = uuid();
  await db.prepare(`INSERT INTO confirmations (id, party_id, requester_id, confirmer_id, requester_name, confirmer_name) VALUES (?,?,?,?,?,?)`)
    .run(cid, cr.party_id, cr.requester_id, actor.id, requester?.display_name || '', actor.display_name);
  if (cr.chat_posted) {
    const r = await db.prepare(`INSERT INTO messages (party_id, user_id, body, kind) VALUES (?,?,?,'system')`)
      .run(cr.party_id, actor.id, `🛡️ ${actor.display_name} confirmou encontro com ${requester?.display_name || 'alguém'}`);
    const msg = await db.prepare(`SELECT m.*, u.display_name, u.is_anon, u.color, u.avatar, u.photo_url FROM messages m LEFT JOIN users u ON u.id=m.user_id WHERE m.id=?`).get(r.lastInsertRowid);
    io.to('party:' + cr.party_id).emit('message', msg);
  }
  io.to('party:' + cr.party_id).emit('party:confirm_done', { request_id: cr.id, accepted: true, confirmation_id: cid });
  return { ok: true, accepted: true };
}

app.post('/api/parties/:id/confirm', auth, async (req, res) => {
  const party = await db.prepare('SELECT * FROM parties WHERE id = ?').get(req.params.id);
  if (!party) return res.status(404).json({ error: 'esse rolê não existe mais' });
  const targetId = String(req.body?.target_id || '');
  if (!targetId || targetId === req.user.id) return res.status(400).json({ error: 'alvo inválido' });
  // requester precisa tá na festa (check-in + posição no raio)
  if (!await isHere(req.user.id, party)) return res.status(403).json({ error: 'confirma presença no rolê primeiro' });
  // target precisa tá na festa
  const target = await db.prepare(`SELECT u.id, u.display_name, u.is_anon, u.avatar FROM users u WHERE u.id=?`).get(targetId);
  if (!target || !await isHere(targetId, party)) return res.status(404).json({ error: 'essa pessoa não tá no rolê' });
  const dup = await db.prepare(`SELECT id FROM confirm_requests WHERE party_id=? AND requester_id=? AND target_id=? AND status='pending'`).get(party.id, req.user.id, targetId);
  if (dup) return res.status(409).json({ error: 'pedido já enviado' });
  const id = uuid();
  await db.prepare(`INSERT INTO confirm_requests (id, party_id, requester_id, target_id, requester_name, chat_posted) VALUES (?,?,?,?,?,1)`)
    .run(id, party.id, req.user.id, targetId, req.user.display_name);
  // pedido sempre visível no chat — confirmação de encontro não pode ser secreta
  const r = await db.prepare(`INSERT INTO messages (party_id, user_id, body, kind) VALUES (?,?,?,'system')`)
    .run(party.id, req.user.id, `🛡️ ${req.user.display_name} pediu confirmação de encontro com ${target.display_name}`);
  const msg = await db.prepare(`SELECT m.*, u.display_name, u.is_anon, u.color, u.avatar, u.photo_url FROM messages m LEFT JOIN users u ON u.id=m.user_id WHERE m.id=?`).get(r.lastInsertRowid);
  io.to('party:' + party.id).emit('message', msg);
  io.to('party:' + party.id).emit('party:confirm_req', {
    request_id: id, party_id: party.id, target_id: targetId,
    from: reqUser(req.user), created_at: new Date().toISOString(),
  });
  // push pro alvo: no APK vira notificação com botões ✅/❌ na barra do sistema
  sendFcmToUser(targetId, {
    type: 'confirm_req',
    title: '🛡️ Confirmação de encontro',
    body: `${req.user.display_name} pediu confirmação, toca pra responder`,
    url: '/festa/' + party.id,
    request_id: id,
    party_id: party.id,
    from_name: req.user.display_name,
    action_token: actionToken(id, targetId),
  }).catch(() => {});
  res.json({ ok: true });
});

app.post('/api/parties/:id/confirm/:reqId', auth, async (req, res) => {
  const cr = await db.prepare(`SELECT * FROM confirm_requests WHERE id=? AND party_id=? AND status='pending'`).get(req.params.reqId, req.params.id);
  if (!cr) return res.status(404).json({ error: 'pedido não existe' });
  if (cr.target_id !== req.user.id) return res.status(403).json({ error: 'só a pessoa convidada pode responder' });
  res.json(await resolveConfirmRequest(cr, !!req.body?.accept, req.user));
});

// action button da notificação nativa: sem sessão — o HMAC prova que o
// pedido é real e que quem responde é o alvo do pedido
app.post('/api/push/confirm-action', async (req, res) => {
  const { request_id, action, token } = req.body || {};
  const cr = await db.prepare(`SELECT * FROM confirm_requests WHERE id=? AND status='pending'`).get(String(request_id || ''));
  if (!cr) return res.status(404).json({ error: 'pedido não existe' });
  if (!token || token !== actionToken(cr.id, cr.target_id)) return res.status(403).json({ error: 'token inválido' });
  if (action !== 'accept' && action !== 'decline') return res.status(400).json({ error: 'ação inválida' });
  const target = await db.prepare('SELECT id, display_name FROM users WHERE id=?').get(cr.target_id);
  if (!target) return res.status(404).json({ error: 'usuário não existe' });
  res.json(await resolveConfirmRequest(cr, action === 'accept', target));
});

app.post('/api/parties/:id/messages/:mid/poll-vote', auth, async (req, res) => {
  const msg = await db.prepare('SELECT * FROM messages WHERE id = ? AND party_id = ?').get(req.params.mid, req.params.id);
  if (!msg || msg.kind !== 'poll') return res.status(404).json({ error: 'enquete não existe' });
  const optIdx = +req.body?.option;
  let poll;
  try { poll = JSON.parse(msg.body); } catch { return res.status(400).json({ error: 'enquete corrompida' }); }
  if (!Number.isInteger(optIdx) || !poll.options?.[optIdx]) return res.status(400).json({ error: 'opção inválida' });
  const opt = poll.options[optIdx];
  const i = opt.votes.indexOf(req.user.id);
  if (i >= 0) opt.votes.splice(i, 1); else opt.votes.push(req.user.id);
  await db.prepare('UPDATE messages SET body = ? WHERE id = ?').run(JSON.stringify(poll), msg.id);
  const fresh = await db.prepare(`
    SELECT m.*, u.display_name, u.is_anon, u.color, u.avatar, u.photo_url FROM messages m
    LEFT JOIN users u ON u.id = m.user_id WHERE m.id = ?
  `).get(msg.id);
  io.to('party:' + req.params.id).emit('message:update', fresh);
  res.json({ message: fresh });
});

// ---------- billing: Stripe Checkout (assinatura premium) ----------
app.post('/api/billing/checkout', auth, async (req, res) => {
  if (req.user.is_anon)
    return res.status(403).json({ error: 'Cria uma conta pra assinar o Premium', premium: true, need_account: true });
  if (!stripe || !process.env.STRIPE_PRICE_ID)
    return res.status(503).json({ error: 'pagamento indisponível' });
  if (req.user.is_premium) return res.json({ ok: true, already: true });
  const base = (process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
  // ret=site: checkout contratado na página /premium do site institucional —
  // volta do Stripe pra lá em vez de /billing/return (que é rota do app)
  const retSite = req.query.ret === 'site';
  const okUrl = retSite ? '/premium?sub=ok' : '/billing/return?sub=ok';
  const cancelUrl = retSite ? '/premium?sub=cancel' : '/billing/return?sub=cancel';
  try {
    const session = await stripe.checkout.sessions.create({
      mode: 'subscription',
      line_items: [{ price: process.env.STRIPE_PRICE_ID, quantity: 1 }],
      customer_email: req.user.email || undefined,
      client_reference_id: req.user.id,
      subscription_data: { metadata: { user_id: req.user.id } },
      // /billing/return tenta agita://premium (funciona SEM App Links
      // verificados) e cai na web se o app não abrir — success_url direto
      // em /premium caía no navegador e criava participante novo 👻
      success_url: base + okUrl,
      cancel_url: base + cancelUrl,
      locale: 'pt-BR',
    });
    res.json({ url: session.url });
  } catch (e) {
    console.error('[stripe] checkout erro:', e.message);
    res.status(500).json({ error: 'não consegui abrir o checkout' });
  }
});

// ---------- billing: portal do cliente (cancelar/trocar cartão/faturas) ----------
app.post('/api/billing/portal', auth, async (req, res) => {
  if (req.user.is_anon)
    return res.status(403).json({ error: 'Cria uma conta pra gerenciar a assinatura' });
  if (!stripe) return res.status(503).json({ error: 'pagamento indisponível' });
  const customer = req.user.stripe_customer_id;
  if (!customer) return res.status(400).json({ error: 'você não tem assinatura' });
  const base = (process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
  try {
    const session = await stripe.billingPortal.sessions.create({
      customer,
      return_url: base + '/app/premium',
    });
    res.json({ url: session.url });
  } catch (e) {
    console.error('[stripe] portal erro:', e.message);
    res.status(500).json({ error: 'não consegui abrir o portal' });
  }
});

// ---------- billing: Google Play (assinatura via Play Billing) ----------
// App instalado pela Play Store usa Play Billing; Stripe fica pro site/APK.
// A conta premium é a mesma (users.is_premium) — canal não importa.
const PLAY_PACKAGE = process.env.GOOGLE_PLAY_PACKAGE || 'com.agita.app';
let _playAuth = null;
function playAuth() {
  if (_playAuth) return _playAuth;
  const raw = process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON;
  if (!raw) return null;
  try {
    const sa = typeof raw === 'string' && raw.trim().startsWith('{')
      ? JSON.parse(raw) : null;
    if (!sa?.client_email || !sa?.private_key) return null;
    const { JWT } = require('google-auth-library');
    _playAuth = new JWT({
      email: sa.client_email, key: sa.private_key,
      scopes: ['https://www.googleapis.com/auth/androidpublisher'],
    });
    return _playAuth;
  } catch { return null; }
}
async function fetchPlaySubscription(purchaseToken) {
  const auth = playAuth();
  if (!auth) throw new Error('play_not_configured');
  const { token } = await auth.getAccessToken();
  const url = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${PLAY_PACKAGE}/purchases/subscriptionsv2/tokens/${encodeURIComponent(purchaseToken)}`;
  const r = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (!r.ok) throw new Error('play_api_' + r.status);
  return r.json();
}
// subscriptionsv2 → {premium, expiry}: premium enquanto não expirou
// (CANCELED ainda vale até expiryTime; EXPIRED/PAUSED/etc. não)
function playSubState(sub) {
  const expiry = sub?.lineItems?.[0]?.expiryTime || null;
  const expired = expiry ? new Date(expiry).getTime() <= Date.now() : true;
  return { premium: !!expiry && !expired, expiry };
}
async function applyPlaySubscription(userId, sub) {
  const { premium, expiry } = playSubState(sub);
  await db.prepare(`UPDATE users SET is_premium = ?, google_expiry_at = ? WHERE id = ?`)
    .run(premium ? 1 : 0, expiry, userId);
  return premium;
}
app.post('/api/billing/google/verify', auth, async (req, res) => {
  if (req.user.is_anon)
    return res.status(403).json({ error: 'Cria uma conta pra assinar o Premium', premium: true, need_account: true });
  const token = String(req.body?.purchaseToken || '').slice(0, 500);
  if (!token) return res.status(400).json({ error: 'token inválido' });
  try {
    const sub = await fetchPlaySubscription(token);
    const productId = sub?.lineItems?.[0]?.productId || null;
    await db.prepare('UPDATE users SET google_purchase_token = ?, google_product_id = ? WHERE id = ?')
      .run(token, productId, req.user.id);
    const premium = await applyPlaySubscription(req.user.id, sub);
    res.json({ ok: true, premium });
  } catch (e) {
    if (e.message === 'play_not_configured')
      return res.status(503).json({ error: 'pagamento indisponível' });
    console.error('[gplay] verify erro:', e.message);
    res.status(400).json({ error: 'compra não reconhecida' });
  }
});
// Real-time Developer Notifications: Pub/Sub push → revalida na Play API
// (sem confiar no payload — estado real sempre vem da API)
app.post('/api/billing/google/rtdn', async (req, res) => {
  try {
    const data = req.body?.message?.data;
    if (!data) return res.json({ ok: true });
    const notif = JSON.parse(Buffer.from(data, 'base64').toString('utf8'));
    const sn = notif?.subscriptionNotification;
    if (!sn?.purchaseToken) return res.json({ ok: true });
    const user = await db.prepare('SELECT id FROM users WHERE google_purchase_token = ?').get(sn.purchaseToken);
    if (!user) return res.json({ ok: true });
    const sub = await fetchPlaySubscription(sn.purchaseToken);
    await applyPlaySubscription(user.id, sub);
    console.log('[gplay] rtdn', sn.notificationType, 'uid', String(user.id).slice(0, 8));
  } catch (e) {
    console.error('[gplay] rtdn erro:', e.message);
  }
  res.json({ ok: true });
});

// ---------- moderação UGC: bloqueio e denúncia ----------
app.post('/api/block', auth, async (req, res) => {
  const target = String(req.body?.user_id || '');
  if (!target || target === req.user.id) return res.status(400).json({ error: 'inválido' });
  const exists = await db.prepare('SELECT id FROM users WHERE id = ?').get(target);
  if (!exists) return res.status(404).json({ error: 'usuário não existe' });
  const cur = await db.prepare('SELECT 1 FROM blocks WHERE user_id = ? AND blocked_id = ?').get(req.user.id, target);
  if (cur) {
    await db.prepare('DELETE FROM blocks WHERE user_id = ? AND blocked_id = ?').run(req.user.id, target);
    return res.json({ ok: true, blocked: false });
  }
  await db.prepare('INSERT OR IGNORE INTO blocks (user_id, blocked_id) VALUES (?, ?)').run(req.user.id, target);
  res.json({ ok: true, blocked: true });
});
app.get('/api/blocks', auth, async (req, res) => {
  const mine = await db.prepare('SELECT blocked_id FROM blocks WHERE user_id = ?').all(req.user.id);
  const theirs = await db.prepare('SELECT user_id FROM blocks WHERE blocked_id = ?').all(req.user.id);
  res.json({
    blocked: mine.map(r => r.blocked_id),
    blockers: theirs.map(r => r.user_id),
  });
});
// moderadores do rolê (mediador principal + co-mediadores) — recebem
// push de denúncia e podem silenciar/reativar gente
async function partyModerators(partyId) {
  const p = await db.prepare('SELECT mediator_id FROM parties WHERE id=?').get(partyId);
  const ids = new Set();
  if (p?.mediator_id) ids.add(p.mediator_id);
  const comods = await db.prepare('SELECT user_id FROM party_cmods WHERE party_id=?').all(partyId);
  comods.forEach(c => ids.add(c.user_id));
  return [...ids];
}

async function notifyModerators(partyId, title, body, url) {
  for (const uid of await partyModerators(partyId))
    sendFcmToUser(uid, { type: 'moderation', url: url || `/festa/${partyId}` }, { title, body }).catch(() => {});
}

const AUTO_MUTE_REPORTS = 3; // denúncias abertas do mesmo alvo no mesmo rolê → silencia automático

app.post('/api/report', auth, async (req, res) => {
  const { user_id, message_id, party_id, reason } = req.body || {};
  let target = user_id ? String(user_id) : null;
  const mid = message_id ? +message_id : null;
  const pid = party_id ? String(party_id).slice(0, 60) : null;
  // denúncia por mensagem sem user_id: resolve o autor da mensagem
  if (!target && mid) {
    const m = await db.prepare('SELECT user_id FROM messages WHERE id=?').get(mid);
    target = m?.user_id || null;
  }
  if (!target && !mid) return res.status(400).json({ error: 'nada pra denunciar' });
  if (target === req.user.id) return res.status(400).json({ error: 'não dá pra denunciar a si mesmo' });
  await db.prepare(`INSERT INTO reports (reporter_id, target_user_id, message_id, party_id, reason)
    VALUES (?, ?, ?, ?, ?)`)
    .run(req.user.id, target, mid || null, pid, String(reason || '').slice(0, 300));

  // com rolê identificado: avisa os moderadores e conta denúncias do alvo
  if (pid && target) {
    const [reporter, reported] = await Promise.all([
      db.prepare('SELECT display_name FROM users WHERE id=?').get(req.user.id),
      db.prepare('SELECT display_name FROM users WHERE id=?').get(target),
    ]);
    const rName = reporter?.display_name || 'Alguém';
    const tName = reported?.display_name || 'alguém';
    await notifyModerators(pid, '🚨 Denúncia no rolê',
      `${rName} denunciou ${tName}`, `/festa/${pid}`);

    // auto-moderação: 3+ denúncias abertas do mesmo alvo no mesmo rolê
    // → o app silencia o usuário e avisa no chat quem é mediador
    const open = (await db.prepare(`
      SELECT COUNT(*) n FROM reports
      WHERE party_id=? AND target_user_id=? AND status='open'`).get(pid, target)).n;
    const already = await db.prepare('SELECT 1 FROM party_mutes WHERE party_id=? AND user_id=?').get(pid, target);
    if (open >= AUTO_MUTE_REPORTS && !already) {
      await db.prepare(`INSERT OR REPLACE INTO party_mutes (party_id, user_id, muted_by, reason)
        VALUES (?,?,?,?)`).run(pid, target, 'auto', `${open} denúncias`);
      postSystem(pid, req.user.id,
        `🤖 ${tName} foi silenciado automaticamente por denúncias repetidas. O mediador pode reativar.`);
      await notifyModerators(pid, '🔇 Silêncio automático',
        `${tName} foi silenciado por ${open} denúncias`, `/festa/${pid}`);
      io.emit('party:update', { id: pid });
    }
  }
  res.json({ ok: true });
});

// ---------- silenciamento por rolê (mediador) ----------
app.get('/api/parties/:id/mutes', auth, async (req, res) => {
  const party = await db.prepare('SELECT * FROM parties WHERE id = ?').get(req.params.id);
  if (!party) return res.status(404).json({ error: 'esse rolê não existe mais' });
  const mutes = await db.prepare(`
    SELECT m.user_id, m.muted_by, m.reason, m.created_at,
           u.display_name, u.is_anon, u.avatar
    FROM party_mutes m JOIN users u ON u.id = m.user_id
    WHERE m.party_id = ? ORDER BY m.created_at DESC`).all(party.id);
  // qualquer participante vê a lista (transparência); moderar é só de mediador
  res.json({ mutes });
});

app.post('/api/parties/:id/mutes', auth, async (req, res) => {
  const party = await requireMediator(req, res);
  if (!party) return;
  const targetId = String(req.body?.user_id || '');
  if (!targetId || targetId === req.user.id) return res.status(400).json({ error: 'alvo inválido' });
  const target = await db.prepare('SELECT id, display_name FROM users WHERE id=?').get(targetId);
  if (!target) return res.status(404).json({ error: 'pessoa não existe' });
  const reason = String(req.body?.reason || '').slice(0, 120);
  await db.prepare(`INSERT OR REPLACE INTO party_mutes (party_id, user_id, muted_by, reason)
    VALUES (?,?,?,?)`).run(party.id, targetId, req.user.id, reason);
  postSystem(party.id, req.user.id, `🔇 ${req.user.display_name} silenciou ${target.display_name} nesse rolê`);
  sendFcmToUser(targetId, { type: 'moderation', url: `/festa/${party.id}` },
    { title: '🔇 Silenciado', body: `Você foi silenciado no rolê ${party.name || ''}` }).catch(() => {});
  io.emit('party:update', { id: party.id });
  res.json({ ok: true });
});

app.delete('/api/parties/:id/mutes/:uid', auth, async (req, res) => {
  const party = await requireMediator(req, res);
  if (!party) return;
  await db.prepare('DELETE FROM party_mutes WHERE party_id=? AND user_id=?').run(party.id, req.params.uid);
  const target = await db.prepare('SELECT display_name FROM users WHERE id=?').get(req.params.uid);
  postSystem(party.id, req.user.id, `🔊 ${target?.display_name || 'Alguém'} voltou a falar nesse rolê`);
  io.emit('party:update', { id: party.id });
  res.json({ ok: true });
});

// ---------- exclusão de conta (LGPD + exigência do Google Play) ----------
app.post('/api/me/delete', auth, async (req, res) => {
  const uid = req.user.id;
  // cancela assinatura Stripe se houver (best effort — não bloqueia a exclusão)
  if (stripe && req.user.stripe_subscription_id) {
    try { await stripe.subscriptions.cancel(req.user.stripe_subscription_id); }
    catch (e) { console.log('[account] stripe cancel falhou:', e.message); }
  }
  // rolês criados ficam, mas sem dono (a festa é dos presentes, não da conta)
  await db.prepare('UPDATE parties SET created_by = NULL WHERE created_by = ?').run(uid);
  // sessões morrem junto; checkins/messages caem em cascade/set null do schema
  await db.prepare('DELETE FROM users WHERE id = ?').run(uid);
  console.log('[account] excluída:', String(uid).slice(0, 8));
  res.json({ ok: true });
});

// ---------- admin (premium manual) ----------
app.post('/api/admin/premium', async (req, res) => {
  const token = String(req.headers['x-admin-token'] || '');
  const expected = String(process.env.ADMIN_TOKEN || '');
  // timingSafeEqual evita timing attack na comparação do token
  const ok = expected.length > 0 && token.length === expected.length
    && createHmac('sha256', 'cmp').update(token).digest().equals(createHmac('sha256', 'cmp').update(expected).digest());
  if (!ok) return res.status(403).json({ error: 'admin token inválido' });
  const { username, user_id, premium } = req.body || {};
  const user = user_id
    ? await db.prepare('SELECT id FROM users WHERE id = ?').get(user_id)
    : await db.prepare('SELECT id FROM users WHERE username = ?').get(username || '');
  if (!user) return res.status(404).json({ error: 'usuário não existe' });
  await db.prepare('UPDATE users SET is_premium = ? WHERE id = ?').run(premium ? 1 : 0, user.id);
  res.json({ ok: true, user_id: user.id, is_premium: premium ? 1 : 0 });
});

// ---------- admin: reset de dados de teste ----------
// POST /api/admin/reset  header x-wipe-token: <WIPE_TOKEN>
// body: { "scope": "all" | "chats" | "payments" | "logins" }  (default "all")
//   chats    → apaga rolês e tudo que pendura neles (msgs, check-ins, caronas...)
//   payments → zera is_premium + stripe_* + google_play_* de todos os usuários
//   logins   → apaga sessões e usuários anônimos (todo mundo reloga)
//   all      → os três + state_v++ (clients recarregam a home sozinhos)
app.post('/api/admin/reset', async (req, res) => {
  const token = String(req.headers['x-wipe-token'] || '');
  const expected = String(process.env.WIPE_TOKEN || '');
  const ok = expected.length > 0 && token.length === expected.length
    && createHmac('sha256', 'cmp').update(token).digest().equals(createHmac('sha256', 'cmp').update(expected).digest());
  if (!ok) return res.status(403).json({ error: 'token inválido' });
  const scope = req.body?.scope || 'all';
  const deleted = {};
  if (scope === 'all' || scope === 'chats') {
    const tables = ['messages','checkins','rides','ride_calls','party_cmods','party_mutes','confirm_requests','confirmations','snapshots','push_subs','claim_tokens','party_access','parties'];
    for (const t of tables) deleted[t] = (await db.prepare(`DELETE FROM ${t}`).run()).changes;
  }
  if (scope === 'all' || scope === 'payments') {
    deleted.users_premium_reset = (await db.prepare(`UPDATE users SET is_premium=0, stripe_customer_id=NULL, stripe_subscription_id=NULL, google_purchase_token=NULL, google_product_id=NULL, google_expiry_at=NULL`).run()).changes;
  }
  if (scope === 'all' || scope === 'logins') {
    deleted.sessions = (await db.prepare('DELETE FROM sessions').run()).changes;
    deleted.anon_users = (await db.prepare('DELETE FROM users WHERE is_anon = 1').run()).changes;
  }
  // bump de versão: todo client que faz polling em /api/parties vê o
  // state_v novo e recarrega a home — nada de rolê fantasma na tela
  const v = (await getStateV()) + 1;
  await db.prepare(`INSERT OR REPLACE INTO meta (key, value) VALUES ('state_v', ?)`).run(String(v));
  console.log(`🧹 admin reset (${scope}): state_v=${v}`, deleted);
  res.json({ ok: true, scope, deleted, state_v: v });
});

app.get('/api/archive', auth, async (req, res) => {
  if (!req.user.is_premium)
    return res.status(403).json({ error: 'O histórico de rolês é premium', premium: true });
  const parties = await db.prepare(`
    SELECT p.*, s.duration_min, s.peak_users AS snap_peak, s.total_messages
    FROM parties p LEFT JOIN snapshots s ON s.party_id = p.id
    WHERE p.status IN ('ENDED','ARCHIVED')
      AND (p.mediator_id = ? OR p.created_by = ?
        OR EXISTS (SELECT 1 FROM checkins c WHERE c.party_id = p.id AND c.user_id = ?)
        OR EXISTS (SELECT 1 FROM messages m WHERE m.party_id = p.id AND m.user_id = ?))
    ORDER BY p.ended_at DESC LIMIT 50
  `).all(req.user.id, req.user.id, req.user.id, req.user.id);
  // estatísticas da noite: todo mundo que participou vê
  {
    const msgStats = db.prepare(`
      SELECT COUNT(*) msgs,
        SUM(CASE WHEN kind IN ('photo','video') THEN 1 ELSE 0 END) photos,
        (SELECT CAST(strftime('%H', created_at, '-3 hours') AS INTEGER) h FROM messages
          WHERE party_id=? GROUP BY h ORDER BY COUNT(*) DESC LIMIT 1) peak_hour
      FROM messages WHERE party_id=?
    `);
    const peopleStats = db.prepare(`SELECT COUNT(DISTINCT user_id) n FROM checkins WHERE party_id=?`);
    for (const p of parties) {
      const ms = await msgStats.get(p.id, p.id);
      p.stats = {
        peak: p.snap_peak || p.peak_users || 0,
        duration_min: p.duration_min || null,
        messages: ms?.msgs || 0,
        photos: ms?.photos || 0,
        people: (await peopleStats.get(p.id))?.n || 0,
        peak_hour: ms?.peak_hour ?? null,
        top_styles: tallyStyles(p.style_votes),
      };
    }
  }
  res.json({ parties, premium: !!req.user.is_premium });
});

// diagnóstico do pipeline de GPS do client (chat demora pra localizar?)
app.post('/api/geo-log', auth, (req, res) => {
  const { event, ...rest } = req.body || {};
  console.log('🧭 geo-log:', req.user?.id?.slice(0, 8), event, JSON.stringify(rest).slice(0, 300));
  res.json({ ok: true });
});

// ---------- push ----------
// log de diagnóstico do fluxo FCM no app (sem token — só eventos)
app.post('/api/push/fcm-log', auth, (req, res) => {
  console.log('📱 fcm-log:', req.user?.id?.slice(0, 8), req.body?.event);
  res.json({ ok: true });
});

// token FCM do APK (push nativo → aparece como app "Agita")
app.post('/api/push/fcm', auth, async (req, res) => {
  const { token, platform } = req.body || {};
  if (!token || typeof token !== 'string' || token.length > 4096) return res.status(400).json({ error: 'token inválido' });
  await db.prepare(`
    INSERT INTO fcm_tokens (token, user_id, platform, updated_at) VALUES (?,?,?,datetime('now'))
    ON CONFLICT(token) DO UPDATE SET user_id=excluded.user_id, platform=excluded.platform, updated_at=datetime('now')
  `).run(token, req.user.id, platform || null);
  res.json({ ok: true });
});

// telinha do login no APP Android: o callback do Google cai aqui (https,
// mesma origem) e a página dispara o deep link agita://auth?token= via JS.
// O 302 direto pro scheme customizado era bloqueado pelo Chrome no meio do
// redirect OAuth — a sessão era criada mas o app nunca via o token.
// Fallbacks: botão "Abrir no app" + "continuar no navegador" (?g_token=).
app.get('/auth-app-done', (req, res) => {
  res.type('html').send(`<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Agita: login</title>
<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#14101f;color:#fff;font-family:system-ui,sans-serif}div{text-align:center;padding:24px;max-width:340px}h1{font-size:20px}p{color:#9d8fb8;font-size:14px;line-height:1.5}a.btn{display:inline-block;margin-top:18px;padding:14px 26px;background:#ff5a3c;color:#1a0e08;border-radius:12px;text-decoration:none;font-weight:700;font-size:15px}a.alt{display:inline-block;margin-top:14px;color:#9d8fb8;font-size:13px}</style></head>
<body><div><div style="font-size:44px" id="ic">✅</div><h1 id="t">Login feito!</h1><p id="s">Volta pro app. Ele termina o login sozinho.</p>
<p style="margin-top:22px"><a class="btn" id="openapp" href="#">📲 Voltar pro app</a></p>
<p><a class="alt" id="web" href="#">Continuar no navegador</a></p></div>
<script>
const p = new URLSearchParams(location.search);
const token = p.get('token'), err = p.get('error');
const dev = p.get('device') || '';
const rawNext = p.get('next') || '/app';
const next = rawNext.startsWith('/') && !rawNext.startsWith('//') ? rawNext : '/app';
const enc = encodeURIComponent;
// destino web: o fluxo ?g_token= do App.jsx loga no navegador também
const sep = next.includes('?') ? '&' : '?';
const webDest = next + sep + (token ? 'g_token=' + enc(token) : 'g_error=' + enc(err || 'erro'));
const appUrl = token
  ? 'agita://auth?token=' + enc(token)
  : 'agita://auth?token=__error__&msg=' + enc(err || 'erro');
// botão principal: agita://open só traz o app pra frente (o polling já
// entregou o token) — sem efeito colateral de re-login
document.getElementById('openapp').href = 'agita://open';
document.getElementById('web').href = webDest;
if (err) {
  document.getElementById('ic').textContent = '⚠️';
  document.getElementById('t').textContent = 'Login falhou';
  document.getElementById('s').textContent = err || '';
} else {
  // dispara os deep links por JS: iframe (tentativa silenciosa) + location
  // (navegação de verdade). agita://open traz o app pra frente; o auth?token
  // é backup caso o polling não pegue. Repete — se nada acontecer, o botão salva.
  const kick = (u) => {
    try {
      const f = document.createElement('iframe');
      f.style.display = 'none'; f.src = u;
      document.body.appendChild(f); setTimeout(() => f.remove(), 1500);
    } catch {}
    try { location.href = u; } catch {}
  };
  kick('agita://open'); kick(appUrl);
  setTimeout(() => kick('agita://open'), 800);
  setTimeout(() => kick(appUrl), 1200);
  setTimeout(() => kick('agita://open'), 2200);
  setTimeout(() => kick(appUrl), 2800);
  setTimeout(() => kick('agita://open'), 4000);
  setTimeout(() => { document.getElementById('s').textContent = 'Volta pro app Agita. O login entra sozinho lá.'; }, 5000);
}
// o app consome o token pendente por polling — a telinha vigia sem consumir
// (peek). Quando a entrada some, o app já logou: avisa e traz pra frente.
if (dev) {
  // device_id só vai na URL quando o stash aconteceu — 204 = app já consumiu
  const iv = setInterval(async () => {
    try {
      const r = await fetch('/api/auth/pending?device_id=' + enc(dev) + '&peek=1');
      if (r.status !== 204) return;
      clearInterval(iv);
      document.getElementById('s').textContent = 'Login concluído, voltando pro app…';
      try { location.href = 'agita://open'; } catch {}
      setTimeout(() => { try { location.href = 'agita://open'; } catch {} }, 700);
    } catch {}
  }, 2000);
}
</script></body></html>`);
});

// telinha que a aba de login abre no fim do OAuth popup: passa o token via localStorage e se fecha
app.get('/auth-popup-done', (req, res) => {
  res.type('html').send(`<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Agita: login</title>
<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#14101f;color:#fff;font-family:system-ui,sans-serif}div{text-align:center;padding:24px}h1{font-size:20px}p{color:#9d8fb8;font-size:14px}</style></head>
<body><div><div style="font-size:44px">✅</div><h1 id="t">Login feito!</h1><p id="s">Pode fechar esta aba, o chat já atualizou.</p></div>
<script>
const p = new URLSearchParams(location.search);
const token = p.get('token'), err = p.get('error');
const next = (p.get('next') || '/').startsWith('/') && !p.get('next').startsWith('//') ? p.get('next') : '/';
// diagnóstico: estado da janela no fim do OAuth — vai pro log do server
// pra gente ver se o popup perdeu opener/nome (caso da "imagem com Agita" presa)
const diag = () => {
  try {
    const d = JSON.stringify({
      op: !!window.opener, nm: window.name || '', tok: !!token, err: err || '',
      w: outerWidth, h: outerHeight, aw: screen.availWidth, ah: screen.availHeight,
      ua: (navigator.userAgent || '').slice(0, 120)
    });
    fetch('/api/client-diag', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: d, keepalive: true }).catch(() => {});
  } catch {}
};
diag();
if (token || err) {
  const payload = JSON.stringify({ token, error: err, ts: Date.now() });
  try { localStorage.setItem('agita_social_token', payload); } catch {}
  // BroadcastChannel alcança todas as abas/janelas do app na hora (não depende de opener)
  try { new BroadcastChannel('agita-auth').postMessage(JSON.parse(payload)); } catch {}
}
if (token) document.getElementById('t').textContent = 'Login feito!';
else { document.getElementById('t').textContent = 'Login falhou'; document.getElementById('s').textContent = err || ''; }
// Popup = janela pequena (~520px do popup=yes) OU opener/nome. Antes só
// opener/nome contavam: se o navegador cortava os dois (COOP etc.), a telinha
// navegava pro app DENTRO do popup → ficava a tela "Agita" presa.
// Janela desktop comum tem >640px de largura — não cai aqui; celular idem.
const smallWin = outerWidth < 640 && outerWidth < screen.availWidth * 0.75 && outerHeight < screen.availHeight * 0.75;
const isPopup = !!window.opener || window.name === 'agita_login' || smallWin;
if (isPopup && token) {
  // janela de login: espera ~1s pra telinha pintar, depois tenta fechar sem
  // parar — nunca navega pro app aqui: popup com app dentro é a tela presa.
  // Se o navegador nunca deixar fechar, fica a telinha "pode fechar".
  const tryClose = () => { try { window.close(); } catch {} };
  setTimeout(tryClose, 1000);
  let n = 0;
  const iv = setInterval(() => {
    tryClose();
    if (++n === 5) document.getElementById('s').textContent = 'Não consegui fechar sozinho, fecha essa aba, o chat já atualizou.';
    if (n >= 60) clearInterval(iv);
  }, 1000);
} else {
  // mesma aba (popup bloqueado) ou falha: volta pro chat na página certa
  setTimeout(() => {
    document.getElementById('s').textContent = 'Voltou pro chat...';
    location.href = next;
  }, 1200);
}
</script></body></html>`);
});

// retorno do checkout Stripe: App Links já verificam sozinhos (assetlinks
// com fingerprint debug+release) — na prática o Android abre o app direto
// no /premium antes mesmo dessa página aparecer. Aqui fica só o caminho
// manual: agita:// abre o app sem depender de verificação; fallback web
// curto pra não deixar ninguém preso se o app não estiver instalado.
app.get('/billing/return', (req, res) => {
  const sub = req.query.sub === 'ok' ? 'ok' : 'cancel';
  const title = sub === 'ok' ? '✅ Pagamento confirmado!' : 'Pagamento cancelado';
  res.type('html').send(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Agita</title>
<style>body{background:#1a0e08;color:#fff;font-family:sans-serif;text-align:center;padding:60px 20px}a.btn{color:#1a0e08;display:inline-block;margin-top:16px;padding:14px 26px;background:#ff5a3c;border-radius:12px;text-decoration:none;font-weight:700}a.alt{color:#c9b8ad;display:inline-block;margin-top:14px}p{color:#c9b8ad}</style></head>
<body><h2>${title}</h2>
<p>Abrindo o app…</p>
<p style="margin-top:24px"><a class="btn" href="agita://premium?sub=${sub}">📲 Abrir no app Agita</a></p>
<p><a class="alt" href="/app/premium?sub=${sub}">Continuar no navegador</a></p>
<script>
  var SUB = '${sub}';
  function tryApp() {
    try {
      var f = document.createElement('iframe');
      f.style.display = 'none';
      f.src = 'agita://premium?sub=' + SUB;
      document.body.appendChild(f);
      setTimeout(function(){ f.remove(); }, 2000);
    } catch (e) {}
  }
  tryApp(); setTimeout(tryApp, 1500); setTimeout(tryApp, 3000);
  // fallback web só se continuar visível — app aberto deixa a aba hidden
  setTimeout(function(){ if(!document.hidden) location.href='/app/premium?sub='+SUB; }, 10000);
</script></body></html>`);
});

// App Links: prova pro Android que este domínio pertence ao app Agita
app.get('/.well-known/assetlinks.json', (req, res) => {
  res.type('application/json').send([{
    relation: ['delegate_permission/common.handle_all_urls'],
    target: {
      namespace: 'android_app',
      package_name: 'com.agita.app',
      // release (upload keystore) + debug — sem a debug os APKs de teste
      // nunca verificavam o domínio e o Android exigia ativar manualmente.
      // D1:30 = debug.keystore desta máquina (build-apk.sh = assembleDebug)
      sha256_cert_fingerprints: [
        '46:BF:C9:D7:41:6B:56:E9:53:89:4B:5F:3C:BF:2A:7E:33:33:A9:EA:73:94:0E:FF:D4:56:F1:DA:8E:BE:23:0B',
        '33:16:32:22:5F:E7:46:6A:FE:87:3B:6A:5A:BA:D0:0C:A2:2C:B0:D6:BA:7E:59:3E:24:9F:07:1D:E9:14:11:4C',
        'D1:30:9E:EE:AB:5A:46:2B:C7:2E:DD:35:FF:CD:FB:2B:9A:2B:50:D6:20:29:52:72:FC:85:6C:20:AD:3A:6C:3D'
      ]
    }
  }]);
});

// ---------- site institucional (/site/) ----------
const siteDir = path.join(__dirname, '..', 'site');
if (fs.existsSync(siteDir)) {
  app.use('/site', (req, res, next) => {
    // URL limpa: /site/privacidade → privacidade.html
    if (req.path !== '/' && !path.extname(req.path) && fs.existsSync(path.join(siteDir, req.path + '.html'))) {
      req.url = req.path + '.html';
    }
    next();
  }, express.static(siteDir, {
    setHeaders: (res) => {
      // site é pequeno e muda direto (logo, textos): no-store em TUDO —
      // cada refresh baixa do zero, deploy aparece na hora sem depender
      // de revalidação/304
      res.setHeader('Cache-Control', 'no-store');
    },
  }));
  app.get('/site/*', (req, res) => res.redirect('/site/'));
}

// /premium = página de assinatura do SITE (não abre o app). No Android com
// o app instalado o App Link verificado intercepta antes e abre o app.
app.get('/premium', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.sendFile(path.join(siteDir, 'premium.html'));
});

// raiz = site institucional; o app vive em /app (e continua respondendo
// nos paths legados /festa/x etc. pra não quebrar links já compartilhados)
app.get('/', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.redirect('/site/');
});

// ---------- static (frontend build) ----------
const dist = path.join(__dirname, '..', 'client', 'dist');
app.get('/Agita.apk', (req, res) => {
  const apk = path.join(dist, 'Agita.apk');
  if (!fs.existsSync(apk)) return res.status(404).end();
  // nome fixo: o Chrome retoma download interrompido pelo nome do arquivo —
  // nome randômico quebrava o resume e o download recomeçava do zero em loop.
  // no-store já garante que nunca vem build velho do cache.
  res.setHeader('Cache-Control', 'no-store');
  res.download(apk, 'Agita.apk');
});
// versão do APK disponível — o app compara com a versão instalada e mostra
// banner de atualização. Gravado por scripts/build-apk.sh em client/public/
// (o vite copia pra dist). Se não existir, responde 0 = sem update.
app.get('/api/app-version', (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    const v = JSON.parse(fs.readFileSync(path.join(dist, 'app-version.json'), 'utf8'));
    res.json({ versionCode: v.versionCode || 0, versionName: v.versionName || '' });
  } catch { res.json({ versionCode: 0, versionName: '' }); }
});
// hash do bundle atual — o APK compara com o JS carregado e recarrega se o
// WebView serviu index.html velho do cache (versão antiga após update)
app.get('/api/client-version', (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    const html = fs.readFileSync(path.join(dist, 'index.html'), 'utf8');
    const m = html.match(/assets\/index-([A-Za-z0-9_-]+)\.js/);
    res.json({ v: m ? m[1] : '' });
  } catch { res.json({ v: '' }); }
});
if (fs.existsSync(dist)) {
  app.use(express.static(dist, {
    setHeaders: (res, filePath) => {
      if (filePath.includes(`${path.sep}assets${path.sep}`)) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      else res.setHeader('Cache-Control', 'no-cache');
    },
  }));
  // /app e sub-rotas do SPA (o build usa base '/', então assets ficam em /assets/*)
  app.get(['/app', '/app/*'], (req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(dist, 'index.html'));
  });
  app.get('*', (req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(dist, 'index.html'));
  });
}

// ---------- presença em tempo real ----------
// heartbeat/check-in mudam coords e membros → recalcula o tier
// (aqui/perto/longe) de todo mundo e emite 'party:presence' SÓ quando
// alguém muda. O client atualiza os chips na hora; quem mudou o próprio
// tier recarrega distância/banner/live sem esperar o polling.
const partyPresenceCache = new Map(); // party_id -> {user_id: 'here'|'near'|'far'}
async function emitPresence(party_id, io) {
  try {
    const party = await db.prepare('SELECT lat, lng, radius_m FROM parties WHERE id=?').get(party_id);
    if (!party) return;
    const rows = await db.prepare(`
      SELECT c.user_id, c.lat, c.lng, c.accuracy FROM checkins c
      WHERE c.party_id=? AND c.last_seen > datetime('now','-45 minutes')`).all(party_id);
    const now = {};
    for (const r of rows) {
      const d = (r.lat != null && r.lng != null)
        ? Math.round(haversineM(r.lat, r.lng, party.lat, party.lng)) : null;
      const hereLimit = party.radius_m + 200 + Math.min(r.accuracy || 0, 500);
      now[r.user_id] = d === null ? 'far'
        : d <= hereLimit ? 'here' : d <= hereLimit * 3 ? 'near' : 'far';
    }
    const prev = partyPresenceCache.get(party_id) || {};
    const keys = new Set([...Object.keys(prev), ...Object.keys(now)]);
    if ([...keys].every(k => prev[k] === now[k])) return;
    partyPresenceCache.set(party_id, now);
    io.to('party:' + party_id).emit('party:presence', { party_id, presences: now });
  } catch {}
}

// ---------- socket.io ----------
io.on('connection', async (socket) => {
  const token = socket.handshake.auth?.token;
  const user = await sessions.user(token);
  if (user) socket.data.user = user;

  // re-auth tardio: o client emite 'auth' quando o token (ex: anon recém-
  // criado) chega DEPOIS do socket conectar. Guarda o token e resolve o
  // user lazy no primeiro uso — sem isso socket.data.user ficava null pra
  // sempre e o relay da live (WebRTC) descartava tudo silenciosamente
  socket.on('auth', ({ token: t } = {}) => {
    socket.data.pendingToken = t || null;
    if (!t) socket.data.user = null;
  });
  const resolveUser = async () => {
    if (socket.data.user) return socket.data.user;
    if (socket.data.pendingToken) {
      socket.data.user = await sessions.user(socket.data.pendingToken).catch(() => null);
    }
    return socket.data.user;
  };

  socket.on('join', async partyId => {
    socket.join('party:' + partyId);
    // se tem live rolando, manda o estado + último frame pra quem acabou de entrar/reconectar
    const p = await db.prepare(`SELECT live_by, live_frame FROM parties WHERE id = ? AND live_by IS NOT NULL AND live_started > datetime('now','-90 seconds')`).get(partyId);
    if (p) {
      socket.emit('party:live_state', { party_id: partyId, live_by: p.live_by });
      if (p.live_frame) socket.emit('party:live_frame', { party_id: partyId, data: p.live_frame });
    }
    // entrega avisos de proximidade que dispararam antes deste socket entrar na sala
    const uid = (await resolveUser())?.id;
    if (uid) {
      const pend = nearPending.get(uid);
      if (pend?.length) {
        const now = Date.now();
        const fresh = pend.filter(e => now - e.ts < 10 * 60000);
        nearPending.set(uid, fresh.filter(e => e.party_id !== partyId));
        fresh.filter(e => e.party_id === partyId).forEach(e => socket.emit('party:nearby', e));
      }
    }
  });
  socket.on('leave', (partyId) => socket.leave('party:' + partyId));

  socket.on('typing', async (partyId) => {
    const u = await resolveUser();
    if (!u || !partyId) return;
    socket.to('party:' + partyId).emit('typing', {
      name: u.display_name,
      is_anon: u.is_anon
    });
  });

  // relay de sinalização WebRTC da live (offer/answer/ice entre transmissor e viewers)
  socket.on('live:rtc', async ({ party_id, to, ...data }) => {
    const u = await resolveUser();
    if (!u || !party_id || !to) {
      if (!u) console.log('[rtc] drop sem user', { party_id, to, type: data.type });
      return;
    }
    if (data.type !== 'ice') console.log('[rtc]', data.type, 'party', party_id, 'from', u.id, '→ to', to);
    socket.to('party:' + party_id).emit('live:rtc', {
      party_id, to, from: u.id, ...data
    });
  });

  // diagnóstico do client (estado ICE, tracks, erros) — só log, sem relay
  socket.on('live:rtc_diag', (d) => {
    console.log('[rtc-diag]', socket.data.user?.id || '?', JSON.stringify(d).slice(0, 300));
  });

  // heartbeat: mantém last_seen fresco enquanto app aberto numa festa
  socket.on('heartbeat', async ({ party_id, lat, lng, acc, install_id }) => {
    const hbUser = await resolveUser();
    if (!hbUser || !party_id) return;
    // usuário pode ter sido mesclado/apagado depois do connect — ignora
    if (!(await db.prepare('SELECT 1 FROM users WHERE id=?').get(hbUser.id))) {
      socket.data.user = null;
      return;
    }
    // saiu de propósito (/leave): heartbeat NÃO readiciona — antes o
    // INSERT OR IGNORE abaixo recriava o check-in e o participante
    // voltava sozinho segundos depois de sair
    if (await db.prepare('SELECT 1 FROM party_leaves WHERE user_id=? AND party_id=?').get(hbUser.id, party_id)) return;
    // abrir um rolê ENCERRADO não pode te readicionar como participante —
    // é histórico, o INSERT OR IGNORE abaixo ressuscitaria o check-in
    const pst = await db.prepare('SELECT status FROM parties WHERE id=?').get(party_id);
    if (!pst || ['ENDED', 'ARCHIVED'].includes(pst.status)) return;
    const accM = Math.min(Math.max(+acc || 0, 0), 500);
    // presença antes vs agora — a transição "longe → aqui" é o que autoriza
    // o aviso "chegou no rolê" (join de longe na conversa não anuncia)
    let wasHere = false, nowHere = false;
    if (typeof lat === 'number' && typeof lng === 'number') {
      const p = await db.prepare('SELECT lat, lng, radius_m, event_id, is_private FROM parties WHERE id = ?').get(party_id);
      if (p) {
        const prev = await db.prepare('SELECT lat, lng, accuracy FROM checkins WHERE user_id=? AND party_id=?').get(socket.data.user.id, party_id);
        const lim = p.radius_m + 200;
        wasHere = !!(prev && prev.lat != null && prev.lng != null &&
          haversineM(prev.lat, prev.lng, p.lat, p.lng) <= lim + Math.min(prev.accuracy || 0, 500));
        nowHere = haversineM(lat, lng, p.lat, p.lng) <= lim + accM;
        // TODO bate-papo aceita participante de longe (modo longe) —
        // antes o heartbeat chutava quem entrou de longe num rolê
        // orgânico ~60s depois ("participante sumiu do nada")
      }
    }
    // heartbeat pode vir sem coords (GPS falhou no client) — COALESCE
    // preserva a última posição conhecida em vez de zerar
    await db.prepare(`
      UPDATE checkins SET last_seen=datetime('now'),
        lat=COALESCE(?, lat), lng=COALESCE(?, lng),
        accuracy=COALESCE(?, accuracy), install_id=COALESCE(?, install_id)
      WHERE user_id=? AND party_id=?
    `).run(typeof lat === 'number' ? lat : null, typeof lng === 'number' ? lng : null,
      typeof lat === 'number' ? accM : null, install_id || null, socket.data.user.id, party_id);
    await db.prepare(`
      INSERT OR IGNORE INTO checkins (user_id, party_id, lat, lng, accuracy, last_seen, install_id)
      VALUES (?,?,?,?,?,datetime('now'),?)
    `).run(socket.data.user.id, party_id, typeof lat === 'number' ? lat : null, typeof lng === 'number' ? lng : null,
      typeof lat === 'number' ? accM : null, install_id || null);
    // "chegou no rolê" SÓ com prova de presença: entrou já dentro do raio
    // (primeiro check-in aqui) ou era longe e acabou de entrar no raio.
    // Join de longe na conversa não é chegada — não anuncia nada.
    if (nowHere && !wasHere && !isQuietJoin(socket.data.user.id)) {
      const u = await db.prepare('SELECT display_name FROM users WHERE id=?').get(socket.data.user.id);
      postSystem(party_id, socket.data.user.id, `🙋 ${u?.display_name || 'Alguém'} chegou no rolê`);
    }
    emitPresence(party_id, io);
    notifyNearby(party_id, socket.data.user.id, lat, lng, io).catch(()=>{});
  });
});

// ---------- proximidade: avisa quando dois participantes ficam a <=100m ----------
const nearPinged = new Map(); // pairKey -> ts (cooldown de 10min por dupla)
const nearPending = new Map(); // user_id -> [evt] — avisos que chegaram antes do socket entrar na sala
async function notifyNearby(party_id, user_id, lat, lng, io) {
  if (typeof lat !== 'number' || typeof lng !== 'number') return;
  const me = await db.prepare('SELECT display_name, device_id, avatar, color FROM users WHERE id=?').get(user_id);
  // install_id do MEU check-in nesta festa — identifica o aparelho de forma estável
  const myInstall = (await db.prepare('SELECT install_id FROM checkins WHERE user_id=? AND party_id=?').get(user_id, party_id))?.install_id || null;
  const others = await db.prepare(`
    SELECT c.user_id, c.lat, c.lng, c.install_id, u.display_name, u.avatar, u.color
    FROM checkins c JOIN users u ON u.id = c.user_id
    WHERE c.party_id=? AND c.user_id != ? AND c.lat IS NOT NULL AND c.lng IS NOT NULL
      AND c.last_seen > datetime('now','-45 minutes')
      AND (u.device_id IS NULL OR ? IS NULL OR u.device_id != ?)
  `).all(party_id, user_id, me?.device_id || null, me?.device_id || null);
  for (const o of others) {
    // mesmo APARELHO nunca se alerta: install_id idêntico = mesma instalação do app
    // (device_id rotaciona no logout e difere entre PWA/browser — install_id não).
    // Fora isso, QUALQUER conta diferente alerta — mesmo nome, mesma pessoa:
    // pro sistema são participantes distintos e o usuário quer saber
    if (myInstall && o.install_id === myInstall) continue;
    const d = haversineM(lat, lng, o.lat, o.lng);
    if (d > 100) continue;
    const key = party_id + '|' + [user_id, o.user_id].sort().join('|');
    if (Date.now() - (nearPinged.get(key) || 0) < 10 * 60000) continue;
    nearPinged.set(key, Date.now());
    if (nearPinged.size > 5000) nearPinged.clear();
    const evt = {
      party_id,
      a_id: user_id, b_id: o.user_id,
      name_a: me?.display_name || 'Alguém',
      name_b: o.display_name || 'Alguém',
      dist: Math.round(d),
      ts: Date.now(),
    };
    io.to('party:' + party_id).emit('party:nearby', evt);
    // guarda pendente pros dois: quem ainda não entrou na sala recebe ao dar join
    for (const uid of [user_id, o.user_id]) {
      const arr = (nearPending.get(uid) || []).filter(e => Date.now() - e.ts < 10 * 60000);
      arr.push(evt);
      nearPending.set(uid, arr.slice(-10));
    }
  }
}

// db agora é async (@libsql): handlers socket/setInterval não passam por
// middleware de erro — loga rejeições soltas em vez de derrubar o processo
process.on('unhandledRejection', (e) => console.error('unhandledRejection:', e?.message || e));

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`🎉 Agita rodando em http://localhost:${PORT}`);
  startEngine(io, (t) => {
    if (t.to === 'LIVE' && !t.party.is_private) {
      sendPushToAll('🎧 Rolê agora!', `Dá uma olhada: ${t.party.name}, ${t.people} pessoas no rolê`, `/festa/${t.party.id}`);
    }
  });
  startEventCollector();
});
