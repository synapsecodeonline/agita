import { createClient } from '@libsql/client';
import { fileURLToPath } from 'url';
import path from 'path';
import fs from 'fs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// TURSO_DATABASE_URL/TURSO_AUTH_TOKEN → Turso Cloud (Render).
// Sem elas → arquivo SQLite local (docker-compose/dev), mesmo driver.
const dbFile = process.env.DB_PATH || path.join(__dirname, 'agita.db');
if (!process.env.TURSO_DATABASE_URL) fs.mkdirSync(path.dirname(dbFile), { recursive: true });
// painéis de env às vezes salvam o token colado com quebras de linha ou
// aspas — extrai só o JWT (eyJ...payload...sig) de qualquer sujeira em volta
const tursoToken = (process.env.TURSO_AUTH_TOKEN || '').match(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/)?.[0];
if (process.env.TURSO_DATABASE_URL) {
  console.log(`🗄️  Turso: ${process.env.TURSO_DATABASE_URL}`);
}
const client = createClient({
  url: process.env.TURSO_DATABASE_URL || `file:${dbFile}`,
  authToken: tursoToken || undefined,
});

// normaliza args pro formato do libsql (null/number/string/Uint8Array/bigint)
const normArgs = (args) => args.map(a =>
  a === undefined ? null :
  typeof a === 'boolean' ? (a ? 1 : 0) :
  a);

const exec = async (sql, args = []) => {
  const r = await client.execute({ sql, args: normArgs(args) });
  return {
    rows: r.rows,
    rowsAffected: r.rowsAffected,
    lastInsertRowid: r.lastInsertRowid == null ? r.lastInsertRowid : Number(r.lastInsertRowid),
  };
};

// wrapper com a mesma cara do better-sqlite3, mas async
const db = {
  prepare(sql) {
    return {
      get: (...args) => exec(sql, args).then(r => r.rows[0]),
      all: (...args) => exec(sql, args).then(r => r.rows),
      run: (...args) => exec(sql, args).then(r => ({ changes: r.rowsAffected, lastInsertRowid: r.lastInsertRowid })),
    };
  },
  exec: (sql) => client.executeMultiple(sql),
  pragma: (p) => client.execute(`PRAGMA ${p}`),
  _client: client,
};

await db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT UNIQUE,
  pass_hash TEXT,
  display_name TEXT NOT NULL,
  is_anon INTEGER NOT NULL DEFAULT 1,
  device_id TEXT,
  google_id TEXT UNIQUE,
  is_premium INTEGER NOT NULL DEFAULT 0,
  color TEXT,
  avatar TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- quem já abriu o link de uma festa secreta — libera ela na lista de chats
CREATE TABLE IF NOT EXISTS party_access (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  party_id TEXT NOT NULL REFERENCES parties(id) ON DELETE CASCADE,
  accessed_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, party_id)
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS parties (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  lat REAL NOT NULL,
  lng REAL NOT NULL,
  radius_m INTEGER NOT NULL DEFAULT 300,
  status TEXT NOT NULL DEFAULT 'CANDIDATE',
  confidence INTEGER NOT NULL DEFAULT 0,
  genre_tags TEXT NOT NULL DEFAULT '[]',
  created_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  live_since TEXT,
  ended_at TEXT,
  peak_users INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS checkins (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  party_id TEXT NOT NULL REFERENCES parties(id) ON DELETE CASCADE,
  lat REAL,
  lng REAL,
  last_seen TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(user_id, party_id)
);

-- quem saiu do chat de propósito: o heartbeat NÃO pode readicionar
-- (antes o INSERT OR IGNORE do heartbeat ressuscitava o participante
-- segundos depois do /leave — "sair" não saía de verdade). Some só
-- com check-in explícito (abrir o rolê de novo).
CREATE TABLE IF NOT EXISTS party_leaves (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  party_id TEXT NOT NULL REFERENCES parties(id) ON DELETE CASCADE,
  left_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, party_id)
);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  party_id TEXT NOT NULL REFERENCES parties(id) ON DELETE CASCADE,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  body TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'text',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_messages_party ON messages(party_id, id);

CREATE TABLE IF NOT EXISTS push_subs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL
);

-- carona dentro do rolê (premium): quem oferece e quem precisa
CREATE TABLE IF NOT EXISTS rides (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  party_id TEXT NOT NULL REFERENCES parties(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  direction TEXT NOT NULL,           -- 'offer' (posso levar) | 'request' (preciso de carona)
  note TEXT NOT NULL DEFAULT '',     -- ex: "saindo 4h", "vou pro Plano Piloto"
  status TEXT NOT NULL DEFAULT 'open', -- open | done | cancelled
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_rides_party ON rides(party_id, status);

-- chamada de carona: quem vê a carona do outro chama pra combinar
CREATE TABLE IF NOT EXISTS ride_calls (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ride_id INTEGER NOT NULL REFERENCES rides(id) ON DELETE CASCADE,
  caller_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending',   -- pending | accepted | declined
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_ride_calls_ride ON ride_calls(ride_id, status);

-- co-mediadores do rolê (premium): o mediador divide os poderes
CREATE TABLE IF NOT EXISTS party_cmods (
  party_id TEXT NOT NULL REFERENCES parties(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (party_id, user_id)
);

CREATE TABLE IF NOT EXISTS fcm_tokens (
  token TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  platform TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS confirm_requests (
  id TEXT PRIMARY KEY,
  party_id TEXT NOT NULL,
  requester_id TEXT NOT NULL,
  target_id TEXT NOT NULL,
  requester_name TEXT,
  chat_posted INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS confirmations (
  id TEXT PRIMARY KEY,
  party_id TEXT NOT NULL,
  requester_id TEXT NOT NULL,
  confirmer_id TEXT NOT NULL,
  requester_name TEXT,
  confirmer_name TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  party_id TEXT NOT NULL REFERENCES parties(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  duration_min INTEGER,
  peak_users INTEGER,
  total_messages INTEGER,
  total_photos INTEGER,
  summary TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(party_id)
);
CREATE TABLE IF NOT EXISTS claim_tokens (
  token TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
-- indicações: quem trouxe quem. Só conta quando o indicado vira usuário real
CREATE TABLE IF NOT EXISTS referrals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  referrer_id TEXT NOT NULL,
  referee_id TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_referrals_referrer ON referrals(referrer_id);
`);
await db.pragma('foreign_keys = ON');

// indicações endurecidas: qualificação exige ATIVIDADE (1º check-in) e
// install_id deduplica aparelho — login sozinho não conta mais
const refCols = (await db.prepare('PRAGMA table_info(referrals)').all()).map(c => c.name);
if (!refCols.includes('qualified_at')) {
  await db.exec('ALTER TABLE referrals ADD COLUMN qualified_at TEXT');
  await db.exec('ALTER TABLE referrals ADD COLUMN install_id TEXT');
  // legado: indicações antigas já contavam no login — preserva o status
  await db.exec("UPDATE referrals SET qualified_at=created_at WHERE qualified_at IS NULL");
}

// ---------- migrações leves ----------
const msgCols = (await db.prepare('PRAGMA table_info(messages)').all()).map(c => c.name);
if (!msgCols.includes('ref_id')) await db.exec('ALTER TABLE messages ADD COLUMN ref_id INTEGER');
if (!msgCols.includes('from_far')) await db.exec('ALTER TABLE messages ADD COLUMN from_far INTEGER NOT NULL DEFAULT 0');
if (!msgCols.includes('in_live')) await db.exec('ALTER TABLE messages ADD COLUMN in_live INTEGER NOT NULL DEFAULT 0');

const partyCols = (await db.prepare('PRAGMA table_info(parties)').all()).map(c => c.name);
if (!partyCols.includes('flag_count')) await db.exec('ALTER TABLE parties ADD COLUMN flag_count INTEGER NOT NULL DEFAULT 0');
if (!partyCols.includes('cover')) await db.exec('ALTER TABLE parties ADD COLUMN cover TEXT');
if (!partyCols.includes('style_votes')) await db.exec("ALTER TABLE parties ADD COLUMN style_votes TEXT NOT NULL DEFAULT '{}'");
if (!partyCols.includes('now_playing')) await db.exec('ALTER TABLE parties ADD COLUMN now_playing TEXT');
if (!partyCols.includes('is_private')) await db.exec('ALTER TABLE parties ADD COLUMN is_private INTEGER NOT NULL DEFAULT 0');
if (!partyCols.includes('pinned_message_id')) await db.exec('ALTER TABLE parties ADD COLUMN pinned_message_id INTEGER');
if (!partyCols.includes('mediator_id')) await db.exec('ALTER TABLE parties ADD COLUMN mediator_id TEXT');
if (!partyCols.includes('chat_locked')) await db.exec('ALTER TABLE parties ADD COLUMN chat_locked INTEGER NOT NULL DEFAULT 0');
if (!partyCols.includes('live_by')) await db.exec('ALTER TABLE parties ADD COLUMN live_by TEXT');
if (!partyCols.includes('live_started')) await db.exec('ALTER TABLE parties ADD COLUMN live_started TEXT');
if (!partyCols.includes('live_frame')) await db.exec('ALTER TABLE parties ADD COLUMN live_frame TEXT');
if (!partyCols.includes('party_type')) await db.exec("ALTER TABLE parties ADD COLUMN party_type TEXT NOT NULL DEFAULT 'festinha'");
if (!partyCols.includes('dj_user_id')) await db.exec('ALTER TABLE parties ADD COLUMN dj_user_id TEXT');
if (!partyCols.includes('dj_link')) await db.exec('ALTER TABLE parties ADD COLUMN dj_link TEXT');
if (!partyCols.includes('banned_words')) await db.exec("ALTER TABLE parties ADD COLUMN banned_words TEXT NOT NULL DEFAULT '[]'");
if (!partyCols.includes('event_id')) await db.exec('ALTER TABLE parties ADD COLUMN event_id TEXT');
// fixed_anchor=1: bate-papo ancorado num venue (BestTime "quente hoje à
// noite") — a âncora NÃO pode derivar pro centroide dos check-ins de
// quem tá longe esperando a festa (engine.js pula o recenter)
if (!partyCols.includes('fixed_anchor')) await db.exec('ALTER TABLE parties ADD COLUMN fixed_anchor INTEGER NOT NULL DEFAULT 0');
// bar_id existiu numa versão (bares do OpenStreetMap) - feature removida:
// apaga os bate-papos de bar (filhos caem por cascade/expurgo manual)
// e dropa a coluna de vez
if (partyCols.includes('bar_id')) {
  const barParties = (await db.prepare('SELECT id FROM parties WHERE bar_id IS NOT NULL').all()).map(r => r.id);
  for (const pid of barParties) {
    for (const t of ['checkins', 'messages', 'party_leaves', 'party_access', 'rides', 'party_cmods', 'snapshots', 'confirm_requests', 'confirmations']) {
      try { await db.prepare(`DELETE FROM ${t} WHERE party_id=?`).run(pid); } catch {}
    }
  }
  await db.prepare('DELETE FROM parties WHERE bar_id IS NOT NULL').run();
  try { await db.exec('ALTER TABLE parties DROP COLUMN bar_id'); } catch {}
}

// ---------- eventos agendados (Rolebom → mapa) ----------
// event_catalog: TODOS os eventos já raspados, todos os gêneros (futuro incluso)
// scheduled_events: SÓ os de hoje — reconstruída a cada coleta, apaga ontem
await db.exec(`
CREATE TABLE IF NOT EXISTS event_catalog (
  slug TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  start_at TEXT,
  end_at TEXT,
  lat REAL NOT NULL,
  lng REAL NOT NULL,
  radius_m INTEGER NOT NULL DEFAULT 400,
  url TEXT,
  venue TEXT,
  electronic INTEGER NOT NULL DEFAULT 0,
  fetched_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS scheduled_events (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  lat REAL NOT NULL,
  lng REAL NOT NULL,
  radius_m INTEGER NOT NULL DEFAULT 400,
  starts_at TEXT,
  ends_at TEXT,
  url TEXT,
  venue TEXT,
  party_id TEXT
);
CREATE INDEX IF NOT EXISTS idx_scheduled_events_date ON scheduled_events(starts_at);
`);
const seCols = (await db.prepare('PRAGMA table_info(scheduled_events)').all()).map(c => c.name);
if (!seCols.includes('party_id')) await db.exec('ALTER TABLE scheduled_events ADD COLUMN party_id TEXT');
if (!seCols.includes('description')) await db.exec('ALTER TABLE scheduled_events ADD COLUMN description TEXT');
if (!seCols.includes('source')) await db.exec('ALTER TABLE scheduled_events ADD COLUMN source TEXT DEFAULT \'rolebom\'');
if (!seCols.includes('category')) await db.exec('ALTER TABLE scheduled_events ADD COLUMN category TEXT DEFAULT \'outros\'');
if (!seCols.includes('geo_fallback')) await db.exec('ALTER TABLE scheduled_events ADD COLUMN geo_fallback INTEGER DEFAULT 0');
if (!seCols.includes('city')) await db.exec('ALTER TABLE scheduled_events ADD COLUMN city TEXT DEFAULT \'\'');
const ecCols = (await db.prepare('PRAGMA table_info(event_catalog)').all()).map(c => c.name);
if (!ecCols.includes('source')) await db.exec('ALTER TABLE event_catalog ADD COLUMN source TEXT');
if (!ecCols.includes('category')) await db.exec('ALTER TABLE event_catalog ADD COLUMN category TEXT');
if (!ecCols.includes('geo_fallback')) await db.exec('ALTER TABLE event_catalog ADD COLUMN geo_fallback INTEGER DEFAULT 0');
if (!ecCols.includes('trusted')) await db.exec('ALTER TABLE event_catalog ADD COLUMN trusted INTEGER DEFAULT 0');

const checkinCols = (await db.prepare('PRAGMA table_info(checkins)').all()).map(c => c.name);
if (!checkinCols.includes('install_id')) await db.exec('ALTER TABLE checkins ADD COLUMN install_id TEXT');
if (!checkinCols.includes('accuracy')) await db.exec('ALTER TABLE checkins ADD COLUMN accuracy REAL');
// join de longe grava lat/lng NULL (presença não pode ser provada) — bancos
// antigos têm NOT NULL e o INSERT quebrava com 500. Recria a tabela sem a
// restrição quando detectar o schema velho.
{
  const info = await db.prepare('PRAGMA table_info(checkins)').all();
  const latCol = info.find(c => c.name === 'lat');
  if (latCol && latCol.notnull) {
    await db.exec(`
      CREATE TABLE checkins_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        party_id TEXT NOT NULL REFERENCES parties(id) ON DELETE CASCADE,
        lat REAL, lng REAL,
        last_seen TEXT NOT NULL DEFAULT (datetime('now')),
        install_id TEXT, accuracy REAL,
        UNIQUE(user_id, party_id)
      );
      INSERT INTO checkins_new (id, user_id, party_id, lat, lng, last_seen, install_id, accuracy)
        SELECT id, user_id, party_id, lat, lng, last_seen, install_id, accuracy FROM checkins;
      DROP TABLE checkins;
      ALTER TABLE checkins_new RENAME TO checkins;
    `);
    console.log('🔧 checkins: lat/lng agora aceitam NULL (modo longe)');
  }
}

const rideCols = (await db.prepare('PRAGMA table_info(rides)').all()).map(c => c.name);
if (!rideCols.includes('msg_id')) await db.exec('ALTER TABLE rides ADD COLUMN msg_id INTEGER');

const userCols = (await db.prepare('PRAGMA table_info(users)').all()).map(c => c.name);
if (!userCols.includes('google_id')) await db.exec('ALTER TABLE users ADD COLUMN google_id TEXT');
if (!userCols.includes('apple_sub')) await db.exec('ALTER TABLE users ADD COLUMN apple_sub TEXT');
if (!userCols.includes('is_premium')) await db.exec('ALTER TABLE users ADD COLUMN is_premium INTEGER NOT NULL DEFAULT 0');
if (!userCols.includes('stripe_customer_id')) await db.exec('ALTER TABLE users ADD COLUMN stripe_customer_id TEXT');
if (!userCols.includes('stripe_subscription_id')) await db.exec('ALTER TABLE users ADD COLUMN stripe_subscription_id TEXT');
if (!userCols.includes('color')) await db.exec('ALTER TABLE users ADD COLUMN color TEXT');
if (!userCols.includes('avatar')) await db.exec('ALTER TABLE users ADD COLUMN avatar TEXT');
if (!userCols.includes('photo_url')) await db.exec('ALTER TABLE users ADD COLUMN photo_url TEXT');
if (!userCols.includes('migrating_at')) await db.exec('ALTER TABLE users ADD COLUMN migrating_at TEXT');
if (!userCols.includes('google_purchase_token')) await db.exec('ALTER TABLE users ADD COLUMN google_purchase_token TEXT');
if (!userCols.includes('google_product_id')) await db.exec('ALTER TABLE users ADD COLUMN google_product_id TEXT');
if (!userCols.includes('google_expiry_at')) await db.exec('ALTER TABLE users ADD COLUMN google_expiry_at TEXT');
// última posição conhecida do usuário (check-in/eventos com GPS) — base
// dos pushes personalizados ("live perto de você", digest das 18h)
if (!userCols.includes('last_lat')) await db.exec('ALTER TABLE users ADD COLUMN last_lat REAL');
if (!userCols.includes('last_lng')) await db.exec('ALTER TABLE users ADD COLUMN last_lng REAL');
if (!userCols.includes('last_geo_at')) await db.exec('ALTER TABLE users ADD COLUMN last_geo_at TEXT');

// bloqueio mútuo de chat (moderação UGC — exigência do Google Play)
await db.exec(`
CREATE TABLE IF NOT EXISTS blocks (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  blocked_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, blocked_id)
);
CREATE TABLE IF NOT EXISTS party_mutes (
  party_id TEXT NOT NULL REFERENCES parties(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  muted_by TEXT NOT NULL DEFAULT 'auto',
  reason TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (party_id, user_id)
);
CREATE TABLE IF NOT EXISTS reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  reporter_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  target_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  message_id INTEGER,
  party_id TEXT,
  reason TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  status TEXT NOT NULL DEFAULT 'open'
);
`);

// um aparelho = um anon: impede contas anônimas duplicadas por corrida de requests
// duplicatas antigas perdem o device_id (viram órfãs inertes) pra liberar o índice único
await db.exec(`UPDATE users SET device_id=NULL WHERE is_anon = 1 AND device_id IS NOT NULL AND rowid NOT IN (
  SELECT MIN(rowid) FROM users WHERE is_anon = 1 AND device_id IS NOT NULL GROUP BY device_id
)`);
await db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_device_anon ON users(device_id) WHERE is_anon = 1 AND device_id IS NOT NULL');

export default db;
