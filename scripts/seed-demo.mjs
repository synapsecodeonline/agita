// Semeia dados fake-% (pinados pelo engine: nunca encerram, nunca saem do LIVE)
// pra prints de marketing. Roda contra o banco local (server/agita.db) ou Turso
// se TURSO_DATABASE_URL estiver no env — use com cuidado em prod.
// Uso: node scripts/seed-demo.mjs
import db from '../server/db.js';

const uid = i => `fake-u${String(i).padStart(2, '0')}`;
const mins = n => new Date(Date.now() - n * 60000).toISOString().slice(0, 19).replace('T', ' ');

const PEOPLE = [
  ['Marina', '#a78bfa', '🌊'], ['Rafael', '#f97316', '🎧'], ['Camila', '#ec4899', '✨'],
  ['Thiago', '#22c55e', '🏀'], ['Larissa', '#8b5cf6', '🎨'], ['Bruno', '#f59e0b', '🍻'],
  ['Fernanda', '#06b6d4', '📚'], ['Diego', '#ef4444', '🚗'], ['Patrícia', '#84cc16', '🌿'],
  ['André', '#d946ef', '🎸'], ['Juliana', '#0ea5e9', '💃'], ['Felipe', '#fb923c', '⚽'],
];
const avatar = name => `https://api.dicebear.com/9.x/personas/svg?seed=${encodeURIComponent(name)}`;

// fotos reais de festa eletrônica (Pexels, sem chave de API)
const LIVE_FRAME = 'https://images.pexels.com/photos/7192861/pexels-photo-7192861.jpeg?auto=compress&cs=tinysrgb&w=810&h=1440&fit=crop';
const FESTA_FOTO = 'https://images.pexels.com/photos/7192861/pexels-photo-7192861.jpeg?auto=compress&cs=tinysrgb&w=900&h=700&fit=crop';

// limpa seed anterior (cascade apaga checkins/messages/etc.)
await db.prepare(`DELETE FROM sessions WHERE token LIKE 'demo-%'`).run();
await db.prepare(`DELETE FROM parties WHERE id LIKE 'fake-%'`).run(); // cascade limpa messages/checkins
await db.prepare(`DELETE FROM users WHERE id LIKE 'fake-%'`).run();

// usuário "dono" das capturas de tela
await db.prepare(`INSERT INTO users (id, display_name, is_anon, color, avatar, photo_url) VALUES (?,?,?,?,?,?)`)
  .run('fake-me', 'Marina', 0, '#a78bfa', null, avatar('Marina'));
for (let i = 0; i < PEOPLE.length; i++) {
  const [name, color, av] = PEOPLE[i];
  await db.prepare(`INSERT INTO users (id, display_name, is_anon, color, avatar, photo_url) VALUES (?,?,?,?,?,?)`)
    .run(uid(i + 1), name, 0, color, av, avatar(name));
}
await db.prepare(`INSERT INTO sessions (token, user_id, expires_at) VALUES (?,?,datetime('now','+30 days'))`)
  .run('demo-token-marina', 'fake-me');
// Marina premium + dentro do rolê principal: libera 😘 (lista de pretendentes)
// e 🛻 (carona) nos prints
await db.prepare(`UPDATE users SET is_premium=1 WHERE id='fake-me'`).run();

// centro de Brasília; espalha ~3km
const JIT = (lat, lng, m) => [
  lat + ((Math.sin(m * 12.9898) * 43758.5453) % 1) * 0.012,
  lng + ((Math.sin(m * 78.233) * 12543.1234) % 1) * 0.012,
];

const PARTIES = [
  { id: 'fake-p1', name: 'Festival Neon — Eletrônica no Parque', type: 'rave', lat: -15.7860, lng: -47.8870, status: 'LIVE', live: true,
    tags: ['techno', 'eletronica'], msgs: mainChat() },
  { id: 'fake-p2', name: 'Rave dos Cosmos — Set 4', type: 'rave', lat: -15.8020, lng: -47.8650, status: 'LIVE', live: true,
    tags: ['techno', 'rave'], msgs: chat2() },
  { id: 'fake-p3', name: 'After do Bloco da Saída', type: 'after', lat: -15.8150, lng: -47.9050, status: 'LIVE',
    tags: ['eletronica'], msgs: chat3() },
  { id: 'fake-p4', name: 'Casa da Ju — Aniversário 29', type: 'festinha', lat: -15.7700, lng: -47.9100, status: 'CANDIDATE',
    tags: [], msgs: chat4() },
  { id: 'fake-p5', name: 'Open Air no Parque da Cidade', type: 'openair', lat: -15.8350, lng: -47.9450, status: 'CANDIDATE',
    tags: ['mpb'], msgs: chat5() },
  { id: 'fake-p6', name: 'Estúdio 22 — Bossa & Caipira', type: 'estudio', lat: -15.7500, lng: -47.8700, status: 'LIVE', live: true,
    tags: ['bossa'], msgs: chat6() },
  { id: 'fake-p7', name: 'Boteco do Zé — Samba de Boteco', type: 'festinha', lat: -15.7950, lng: -47.8600, status: 'CANDIDATE',
    tags: ['samba'], msgs: chat7() },
];

const TYPE_RADIUS = { festinha: 300, after: 400, openair: 800, rave: 500, estudio: 300 };

for (const p of PARTIES) {
  const creator = uid(1 + (parseInt(p.id.slice(-1)) % PEOPLE.length));
  await db.prepare(`INSERT INTO parties (id, name, lat, lng, radius_m, status, confidence, genre_tags, created_by, created_at, live_since, ended_at, peak_users, party_type, mediator_id)
    VALUES (?,?,?,?,?,?,-1,?,?,?,?,NULL,?,?,?)`)
    .run(p.id, p.name, p.lat, p.lng, TYPE_RADIUS[p.type] || 400, p.status, JSON.stringify(p.tags),
      creator, mins(180), p.status === 'LIVE' ? mins(95) : null,
      8 + (parseInt(p.id.slice(-1)) % 5) * 4, p.type, creator);
  if (p.live) {
    await db.prepare(`UPDATE parties SET live_by=?, live_started=?, live_frame=? WHERE id=?`)
      .run(uid(3 + (parseInt(p.id.slice(-1)) % 6)), mins(0), LIVE_FRAME, p.id);
  }
  const n = 5 + (parseInt(p.id.slice(-1)) % 5);
  for (let i = 0; i < n; i++) {
    const u = uid(1 + ((i * 3 + parseInt(p.id.slice(-1))) % PEOPLE.length));
    const [la, ln] = JIT(p.lat, p.lng, i + parseInt(p.id.slice(-1)));
    await db.prepare(`INSERT OR IGNORE INTO checkins (user_id, party_id, lat, lng, last_seen) VALUES (?,?,?,?,?)`)
      .run(u, p.id, la, ln, mins(0));
  }
  for (const m of p.msgs) {
    const r = await db.prepare(`INSERT INTO messages (party_id, user_id, body, kind, ref_id, in_live, created_at) VALUES (?,?,?,?,?,?,?)`)
      .run(p.id, m.u ? uid(m.u) : null, m.b, m.k || 'text', m.ref || null, m.live ? 1 : 0, m.t);
    m.id = r.lastInsertRowid;
  }
  // replies apontam pro id real da mensagem original (refIdx = índice no array)
  for (const m of p.msgs) {
    if (m.refIdx != null && p.msgs[m.refIdx]?.id) {
      await db.prepare(`UPDATE messages SET ref_id=? WHERE id=?`).run(p.msgs[m.refIdx].id, m.id);
    }
  }
  // reações nas mensagens principais do fake-p1
  if (p.id === 'fake-p1') {
    const react = async (msgIdx, emojis) => {
      for (const [u, e] of emojis) {
        await db.prepare(`INSERT INTO messages (party_id, user_id, body, kind, ref_id, created_at) VALUES (?,?,?, 'reaction', ?, ?)`)
          .run(p.id, uid(u), e, p.msgs[msgIdx].id, mins(5));
      }
    };
    await react(4, [[2, '🔥'], [3, '🔥'], [5, '👏'], [7, '❤️']]);   // foto da roda
    await react(13, [[4, '😂'], [8, '🔥']]);                    // poll
    await react(16, [[6, '🙌'], [9, '🙌'], [10, '💯']]);         // energia
    await react(20, [[11, '😂'], [12, '😂']]);                  // piada do táxi
  }
}

// comentários da live no bate-papo (in_live=1)
const liveComments = ['Essa vista tá absurda 🔥', 'O som tá chedíssimo', 'Cheguei agora, cadê a galera?', 'Esse DJ é brabo demais', 'Manda o set inteiro depois'];
for (const [i, b] of liveComments.entries()) {
  await db.prepare(`INSERT INTO messages (party_id, user_id, body, kind, in_live, created_at) VALUES (?,?,?, 'text', 1, ?)`)
    .run('fake-p1', uid(2 + i), b, mins(4 + i * 3));
}

// Marina dentro do rolê principal (check-in depois das parties existirem)
await db.prepare(`INSERT INTO checkins (user_id, party_id, lat, lng, last_seen) VALUES ('fake-me','fake-p1',-15.786,-47.887,datetime('now'))`).run();

// paquera: flirts mirando a Marina (kind='flirt', body {t,n,line})
const FLIRTS = [
  [2, 'Com esse look você roubou a cena hoje 🔥'],
  [4, 'Se não sair comigo depois do set eu vou ficar triste'],
  [6, 'A pista tá lotada mas eu só consigo te ver'],
  [9, ' salva um espaço na roda pra mim? '],
  [11, 'Amo o que você posta, bora tomar um depois?'],
];
for (const [u, line] of FLIRTS) {
  const name = PEOPLE[u - 1][0];
  await db.prepare(`INSERT INTO messages (party_id, user_id, body, kind, created_at) VALUES (?,?,?, 'flirt', ?)`)
    .run('fake-p1', uid(u), JSON.stringify({ t: 'fake-me', n: name, line: line.trim() }), mins(20 + u * 4));
}

// carona: ofertas e pedidos abertos no rolê
const RIDES = [
  ['offer', 'Saindo 23h do Plano Piloto, volto 4h', 3],
  ['offer', 'Moto até o Setor Norte, mando áudio', 8],
  ['request', 'Preciso de carona ida e volta, saio do Guará', 5],
  ['request', 'Alguém vindo do Plano Piloto?', 10],
  ['offer', 'Carro, aceito dividir a corrida', 12],
];
for (const [dir, note, u] of RIDES) {
  const r = await db.prepare(`INSERT INTO rides (party_id, user_id, direction, note, status, created_at) VALUES (?,?,?,?,'open',?)`)
    .run('fake-p1', uid(u), dir, note, mins(30 + u * 3));
  // algumas caronas já com chamada aceita, pra lista parecer movimentada
  if (u === 3 || u === 8) {
    await db.prepare(`INSERT INTO ride_calls (ride_id, caller_id, status, created_at) VALUES (?,?,'accepted',?)`)
      .run(r.lastInsertRowid, uid((u + 2) % PEOPLE.length + 1), mins(15));
  }
}

console.log('🌱 seed demo ok:', PARTIES.length, 'rolês,', PEOPLE.length + 1, 'usuários');
process.exit(0);

// ---------- catálogos de mensagens ----------
function mainChat() {
  const out = [];
  let t = 130;
  const add = (u, b, k, extra = {}) => { out.push({ u, b, k, t: mins(t--), ...extra }); return out.length - 1; };
  add(3, 'O set do Nexus começou, que energia é essa');
  add(6, 'Tô saindo do Setor Norte, 15 min');
  add(9, 'Levei a caixinha de som, o grave tá insuportável de bom');
  add(2, 'O drop das 23h vai ser BRUTO, segura');
  add(5, FESTA_FOTO, 'photo');
  add(4, 'JA TO DENTRO, olha o tamanho da pista', 'reply', { refIdx: 4 });
  add(8, 'Alguém tem gogó? A voz já era');
  add(10, 'Tenho, te espero no palco principal');
  add(1, 'Bora marcar o ponto de encontro na entrada leste?');
  add(6, 'Combinado, eu levo a rede de descanso', 'reply', { refIdx: 8 });
  add(3, 'House até 1h, techno depois, confia no lineup');
  add(7, 'Alguém sabe se vai chover mais tarde?');
  add(2, 'Confia no homem do tempo candango: não vai');
  out.push({ u: 1, b: JSON.stringify({ q: 'Qual gênero não pode faltar hoje?', options: [
    { t: 'Techno', votes: [uid(1), uid(2), uid(3), uid(5), uid(7), uid(9)] },
    { t: 'Drum & bass', votes: [uid(4), uid(8), uid(11)] },
    { t: 'House', votes: [uid(6), uid(10)] },
    { t: 'Bass', votes: [] }] }), k: 'poll', t: mins(22) });
  add(5, 'Techno até o sol nascer');
  add(9, 'Drum & bass é o que salva o after');
  add(11, 'Essa energia tá contagiante 🔥');
  add(12, 'Manda a localização exata do palco?');
  add(3, 'Entrada leste do parque, segue o neon', 'reply', { refIdx: 17 });
  add(8, 'Já tô pronto, só falta o tanque cheio');
  add(10, 'Alguém pra dividir o app de volta?');
  add(4, 'Eu vou de app, mas se alguém quiser junto eu aviso', 'reply', { refIdx: 20 });
  return out;
}
function chat2() {
  return [
    { u: 2, b: 'O drop das 23h foi ABSURDO', t: mins(40) },
    { u: 5, b: 'Esse set é pra poucos, respeita', t: mins(35) },
    { u: 8, b: 'Alguém sabe quando acaba?', t: mins(30) },
    { u: 3, b: 'Só quando o sol nascer, relaxa', t: mins(28) },
    { u: 6, b: 'Tô desde as 22h e não quero ir embora', t: mins(20) },
    { u: 9, b: 'Água pra quem tá na pista 🥤', t: mins(12) },
  ];
}
function chat3() {
  return [
    { u: 4, b: 'After tá bombando, olha isso', t: mins(50) },
    { u: 7, b: 'Me busca às 4h? tô no Serinfer', t: mins(45) },
    { u: 1, b: 'Só se for na moto, rsrs', t: mins(40) },
    { u: 10, b: 'Tem pão de alho ainda?', t: mins(25) },
    { u: 5, b: 'Tem sim, o Zé não deixa acabar', t: mins(18) },
  ];
}
function chat4() {
  return [
    { u: 6, b: 'Porta aberta, entra à vontade', t: mins(70) },
    { u: 8, b: 'Levei a sobremesa, cadê a galera?', t: mins(60) },
    { u: 11, b: 'Tô chegando, trânsito do Guará kkk', t: mins(30) },
    { u: 1, b: 'Bolo no forno, 10 min', t: mins(15) },
  ];
}
function chat5() {
  return [
    { u: 9, b: 'Som no parque tá ótimo hoje', t: mins(90) },
    { u: 12, b: 'Alguém pra dividir a toalha?', t: mins(55) },
    { u: 3, b: 'A roda de samba começou, vem', t: mins(20) },
  ];
}
function chat6() {
  return [
    { u: 2, b: 'Esse violão tá surreal', t: mins(35) },
    { u: 10, b: 'Bossa nova de verdade, coisa boa', t: mins(22) },
    { u: 4, b: 'Pede a próxima: Garota de Ipanema', t: mins(8) },
  ];
}
function chat7() {
  return [
    { u: 5, b: 'Sábado tem pagode aqui, anota', t: mins(80) },
    { u: 7, b: 'O pastel de queijo é obrigatório', t: mins(45) },
    { u: 1, b: 'Chegando, guarda uma mesa', t: mins(10) },
  ];
}
