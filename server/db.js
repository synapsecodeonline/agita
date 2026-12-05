import Database from 'better-sqlite3';
import { fileURLToPath } from 'url';
import path from 'path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const db = new Database(process.env.DB_PATH || path.join(__dirname, 'agita.db'));

db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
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
  lat REAL NOT NULL,
  lng REAL NOT NULL,
  last_seen TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(user_id, party_id)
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
CREATE TABLE IF NOT EXISTS waitlist (
  email TEXT PRIMARY KEY,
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
// indicações endurecidas: qualificação exige ATIVIDADE (1º check-in) e
// install_id deduplica aparelho — login sozinho não conta mais
const refCols = db.prepare('PRAGMA table_info(referrals)').all().map(c => c.name);
if (!refCols.includes('qualified_at')) {
  db.exec('ALTER TABLE referrals ADD COLUMN qualified_at TEXT');
  db.exec('ALTER TABLE referrals ADD COLUMN install_id TEXT');
  // legado: indicações antigas já contavam no login — preserva o status
  db.exec("UPDATE referrals SET qualified_at=created_at WHERE qualified_at IS NULL");
}

// ---------- migrações leves ----------
const msgCols = db.prepare('PRAGMA table_info(messages)').all().map(c => c.name);
if (!msgCols.includes('ref_id')) db.exec('ALTER TABLE messages ADD COLUMN ref_id INTEGER');
if (!msgCols.includes('from_far')) db.exec('ALTER TABLE messages ADD COLUMN from_far INTEGER NOT NULL DEFAULT 0');

const partyCols = db.prepare('PRAGMA table_info(parties)').all().map(c => c.name);
if (!partyCols.includes('flag_count')) db.exec('ALTER TABLE parties ADD COLUMN flag_count INTEGER NOT NULL DEFAULT 0');
if (!partyCols.includes('cover')) db.exec('ALTER TABLE parties ADD COLUMN cover TEXT');
if (!partyCols.includes('style_votes')) db.exec("ALTER TABLE parties ADD COLUMN style_votes TEXT NOT NULL DEFAULT '{}'");
if (!partyCols.includes('now_playing')) db.exec('ALTER TABLE parties ADD COLUMN now_playing TEXT');
if (!partyCols.includes('is_private')) db.exec('ALTER TABLE parties ADD COLUMN is_private INTEGER NOT NULL DEFAULT 0');
if (!partyCols.includes('pinned_message_id')) db.exec('ALTER TABLE parties ADD COLUMN pinned_message_id INTEGER');
if (!partyCols.includes('mediator_id')) db.exec('ALTER TABLE parties ADD COLUMN mediator_id TEXT');
if (!partyCols.includes('chat_locked')) db.exec('ALTER TABLE parties ADD COLUMN chat_locked INTEGER NOT NULL DEFAULT 0');
if (!partyCols.includes('live_by')) db.exec('ALTER TABLE parties ADD COLUMN live_by TEXT');
if (!partyCols.includes('live_started')) db.exec('ALTER TABLE parties ADD COLUMN live_started TEXT');
if (!partyCols.includes('live_frame')) db.exec('ALTER TABLE parties ADD COLUMN live_frame TEXT');
if (!partyCols.includes('party_type')) db.exec("ALTER TABLE parties ADD COLUMN party_type TEXT NOT NULL DEFAULT 'festinha'");
if (!partyCols.includes('dj_user_id')) db.exec('ALTER TABLE parties ADD COLUMN dj_user_id TEXT');
if (!partyCols.includes('dj_link')) db.exec('ALTER TABLE parties ADD COLUMN dj_link TEXT');
if (!partyCols.includes('banned_words')) db.exec("ALTER TABLE parties ADD COLUMN banned_words TEXT NOT NULL DEFAULT '[]'");

const checkinCols = db.prepare('PRAGMA table_info(checkins)').all().map(c => c.name);
if (!checkinCols.includes('install_id')) db.exec('ALTER TABLE checkins ADD COLUMN install_id TEXT');
if (!checkinCols.includes('accuracy')) db.exec('ALTER TABLE checkins ADD COLUMN accuracy REAL');

const rideCols = db.prepare('PRAGMA table_info(rides)').all().map(c => c.name);
if (!rideCols.includes('msg_id')) db.exec('ALTER TABLE rides ADD COLUMN msg_id INTEGER');

const userCols = db.prepare('PRAGMA table_info(users)').all().map(c => c.name);
if (!userCols.includes('google_id')) db.exec('ALTER TABLE users ADD COLUMN google_id TEXT');
if (!userCols.includes('apple_sub')) db.exec('ALTER TABLE users ADD COLUMN apple_sub TEXT');
if (!userCols.includes('is_premium')) db.exec('ALTER TABLE users ADD COLUMN is_premium INTEGER NOT NULL DEFAULT 0');
if (!userCols.includes('stripe_customer_id')) db.exec('ALTER TABLE users ADD COLUMN stripe_customer_id TEXT');
if (!userCols.includes('stripe_subscription_id')) db.exec('ALTER TABLE users ADD COLUMN stripe_subscription_id TEXT');
if (!userCols.includes('color')) db.exec('ALTER TABLE users ADD COLUMN color TEXT');
if (!userCols.includes('avatar')) db.exec('ALTER TABLE users ADD COLUMN avatar TEXT');
if (!userCols.includes('photo_url')) db.exec('ALTER TABLE users ADD COLUMN photo_url TEXT');
if (!userCols.includes('migrating_at')) db.exec('ALTER TABLE users ADD COLUMN migrating_at TEXT');

// um aparelho = um anon: impede contas anônimas duplicadas por corrida de requests
// duplicatas antigas perdem o device_id (viram órfãs inertes) pra liberar o índice único
db.exec(`UPDATE users SET device_id=NULL WHERE is_anon = 1 AND device_id IS NOT NULL AND rowid NOT IN (
  SELECT MIN(rowid) FROM users WHERE is_anon = 1 AND device_id IS NOT NULL GROUP BY device_id
)`);
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_device_anon ON users(device_id) WHERE is_anon = 1 AND device_id IS NOT NULL');

export default db;
