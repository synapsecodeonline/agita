import db from './db.js';
import { nightWeight } from './utils.js';

const ACTIVITY_WINDOW_MIN = +(process.env.ACTIVITY_WINDOW_MIN || 45); // sinal precisa sustentar isso
const COOLING_MIN = +(process.env.COOLING_MIN || 45);            // sem sinal por isso -> esfriando
const ENDED_MIN = +(process.env.ENDED_MIN || 120);               // esfriando por isso -> encerrada
const MIN_AGE_MIN = +(process.env.MIN_AGE_MIN || 20);             // idade mínima pra promover CANDIDATE->LIVE

const q = {
  activeParties: db.prepare(`
    SELECT DISTINCT p.* FROM parties p
    JOIN checkins c ON c.party_id = p.id
    WHERE c.last_seen > datetime('now', '-${ACTIVITY_WINDOW_MIN + COOLING_MIN + 60} minutes')
       OR p.status IN ('CANDIDATE','LIVE','COOLING')
  `),
  usersActive: db.prepare(`
    SELECT COUNT(DISTINCT user_id) n, MAX(last_seen) last
    FROM checkins WHERE party_id = ? AND last_seen > datetime('now', '-${ACTIVITY_WINDOW_MIN} minutes')
  `),
  // último sinal SEM janela de tempo — sem isso, quando o check-in passa de
  // 45min o MAX vira NULL → minsSinceSignal=Infinity → COOLING→ENDED em 1 tick
  lastSignal: db.prepare(`SELECT MAX(last_seen) last FROM checkins WHERE party_id = ?`),
  usersTotal: db.prepare(`
    SELECT COUNT(DISTINCT user_id) n FROM checkins WHERE party_id = ?
  `),
  promote: db.prepare(`UPDATE parties SET status='LIVE', live_since=datetime('now'), confidence=? WHERE id=?`),
  cooling: db.prepare(`UPDATE parties SET status='COOLING' WHERE id=? AND status='LIVE'`),
  relive: db.prepare(`UPDATE parties SET status='LIVE', live_since=datetime('now') WHERE id=? AND status='COOLING'`),
  end: db.prepare(`UPDATE parties SET status='ENDED', ended_at=datetime('now') WHERE id=?`),
  archive: db.prepare(`UPDATE parties SET status='ARCHIVED' WHERE id=? AND status='ENDED' AND ended_at < datetime('now', '-24 hours')`),
  peak: db.prepare(`UPDATE parties SET peak_users = MAX(peak_users, ?) WHERE id=?`),
  snapshot: db.prepare(`
    INSERT OR IGNORE INTO snapshots (party_id, date, duration_min, peak_users, total_messages, total_photos, summary)
    SELECT p.id, date(p.live_since),
      CAST((julianday(COALESCE(p.ended_at, datetime('now'))) - julianday(p.live_since)) * 24 * 60 AS INTEGER),
      p.peak_users,
      (SELECT COUNT(*) FROM messages m WHERE m.party_id = p.id),
      0,
      'O rolê durou ' || CAST((julianday(COALESCE(p.ended_at, datetime('now'))) - julianday(p.live_since)) * 24 * 60 AS INTEGER) || ' min com pico de ' || p.peak_users || ' pessoas.'
    FROM parties p WHERE p.id = ?
  `),
};

// mediador dinâmico: primeiro usuário com presença ativa — logado tem
// prioridade, mas se o rolê todo for anônimo, um anônimo assume o 👑
// (senão o chat ficava limitado pra sempre).
export async function refreshMediator(partyId, io) {
  const party = await db.prepare('SELECT id, status, mediator_id, chat_locked FROM parties WHERE id = ?').get(partyId);
  if (!party || party.status === 'ENDED' || party.status === 'ARCHIVED') return;
  // quem chegar primeiro e ficar presente leva o 👑; logado ganha de anônimo
  const med = await db.prepare(`
    SELECT u.id, u.display_name, u.avatar FROM checkins c
    JOIN users u ON u.id = c.user_id
    WHERE c.party_id = ?
      AND c.last_seen > datetime('now', '-45 minutes')
    ORDER BY u.is_anon, c.id LIMIT 1
  `).get(partyId);
  const newMed = med?.id || null;
  if (newMed === party.mediator_id) return;

  const sysMsg = async body => {
    const r = await db.prepare(`INSERT INTO messages (party_id, user_id, body, kind) VALUES (?,NULL,?,'system')`).run(partyId, body);
    const m = await db.prepare('SELECT * FROM messages WHERE id=?').get(r.lastInsertRowid);
    io?.to('party:' + partyId).emit('message', m);
  };

  if (!newMed) {
    await db.prepare(`UPDATE parties SET mediator_id=NULL, pinned_message_id=NULL, chat_locked=0 WHERE id=?`).run(partyId);
    sysMsg('😶 O mediador saiu — o rolê segue sem mediação');
    io?.to('party:' + partyId).emit('party:pin', { party_id: partyId, message: null });
    io?.emit('party:update', { id: partyId, mediator_id: null, chat_locked: 0, limited: true });
  } else {
    await db.prepare('UPDATE parties SET mediator_id = ? WHERE id = ?').run(newMed, partyId);
    sysMsg(`👑 ${med.display_name}${med.avatar ? ' ' + med.avatar : ''} assumiu a mediação da festa`);
    io?.emit('party:update', { id: partyId, mediator_id: newMed, chat_locked: party.chat_locked || 0 });
  }
}

export async function tick(io) {
  const weight = nightWeight();
  const transitions = [];

  // dados demo (ids 'fake-%', seed de prints/marketing) ficam pinados:
  // check-ins renovados e status forçado a LIVE a cada tick — nunca
  // esfriam, encerram ou viram arquivo
  await db.prepare(`
    UPDATE checkins SET last_seen = datetime('now')
    WHERE party_id IN (SELECT id FROM parties WHERE id LIKE 'fake-%')
  `).run();
  await db.prepare(`
    UPDATE parties SET status='LIVE' WHERE id LIKE 'fake-%' AND status != 'LIVE'
  `).run();

  const parties = await q.activeParties.all();

  for (const p of parties) {
    const { n: activeUsers } = await q.usersActive.get(p.id);
    const { last } = await q.lastSignal.get(p.id);
    const ageMin = (Date.now() - new Date(p.created_at + 'Z').getTime()) / 60000;

    // telemetria: recentraliza a festa no centroide dos check-ins ativos (GPS da multidão)
    const pts = await db.prepare(`
      SELECT AVG(lat) la, AVG(lng) ln, COUNT(*) n FROM checkins
      WHERE party_id = ? AND last_seen > datetime('now','-45 minutes')
    `).get(p.id);
    // fixed_anchor (bate-papo de venue do BestTime): a âncora é o BAR,
    // não a multidão — quem tá longe esperando a festa não pode puxar
    // o pin pra casa dele
    if (!p.fixed_anchor && pts.n >= 3 && pts.la !== null) {
      // move 25% do caminho até o centroide por tick — suaviza sem pular
      const nlat = p.lat + (pts.la - p.lat) * 0.25;
      const nlng = p.lng + (pts.ln - p.lng) * 0.25;
      if (Math.abs(nlat - p.lat) > 1e-7 || Math.abs(nlng - p.lng) > 1e-7) {
        await db.prepare('UPDATE parties SET lat=?, lng=? WHERE id=?').run(nlat, nlng, p.id);
        p.lat = nlat; p.lng = nlng;
      }
    }

    // atualiza pico
    const { n: totalUsers } = await q.usersTotal.get(p.id);
    await q.peak.run(totalUsers, p.id);

    const minsSinceSignal = last
      ? (Date.now() - new Date(last + 'Z').getTime()) / 60000
      : Infinity;

    if (p.status === 'CANDIDATE' || p.status === 'COOLING') {
      // promoção: 1 pessoa com presença basta, mas o rolê precisa ter
      // MIN_AGE_MIN de vida — sem isso virava AO VIVO no primeiro tick
      // e o chat já abria mostrando "role aconteceu"
      const effectiveUsers = Math.max(0, activeUsers - (p.flag_count || 0));
      if (effectiveUsers >= 1 && ageMin >= MIN_AGE_MIN) {
        await q.promote.run(Math.min(100, Math.round(activeUsers * 20 * weight)), p.id);
        transitions.push({ party: p, from: p.status, to: 'LIVE', people: activeUsers });
        p.status = 'LIVE';
      }
    }

    if (p.status === 'LIVE' && minsSinceSignal > COOLING_MIN) {
      await q.cooling.run(p.id);
      transitions.push({ party: p, from: 'LIVE', to: 'COOLING' });
      p.status = 'COOLING';
    } else if (p.status === 'COOLING' && minsSinceSignal <= ACTIVITY_WINDOW_MIN && activeUsers >= 2) {
      await q.relive.run(p.id);
      transitions.push({ party: p, from: 'COOLING', to: 'LIVE', people: activeUsers });
      p.status = 'LIVE';
    } else if (p.status === 'COOLING') {
      if (minsSinceSignal > ENDED_MIN) {
        await q.end.run(p.id);
        await q.snapshot.run(p.id);
        transitions.push({ party: p, from: 'COOLING', to: 'ENDED' });
        p.status = 'ENDED';
      }
    }

    await q.archive.run(p.id);
    refreshMediator(p.id, io).catch(() => {});
  }

  // bate-papo de EVENTO só existe no dia do evento — virou 0h (Brasília,
  // UTC-3 fixo), encerra. created_at é UTC → '-3 hours' compara a data local.
  // parties fake-% ficam isentas (demo pinada).
  const staleEvents = await db.prepare(`
    SELECT id, name, is_private, status FROM parties
    WHERE event_id IS NOT NULL AND status NOT IN ('ENDED','ARCHIVED')
      AND id NOT LIKE 'fake-%'
      AND date(created_at, '-3 hours') < date('now', '-3 hours')
  `).all();
  for (const p of staleEvents) {
    await q.end.run(p.id);
    await q.snapshot.run(p.id);
    transitions.push({ party: p, from: p.status, to: 'ENDED' });
  }
  return transitions;
}

export function startEngine(io, onTransition, intervalMs = 30000) {
  setInterval(async () => {
    try {
      const transitions = await tick(io);
      broadcastStates(io).catch(e => console.error('broadcastStates', e));
      for (const t of transitions) {
        io.emit('party:state', { id: t.party.id, status: t.to });
        // party:update é o que o Party.jsx escuta pra expulsar todo mundo
        // pra home quando o rolê encerra (auto-end ou virada do dia)
        io.emit('party:update', { id: t.party.id, status: t.to });
        if (t.to === 'LIVE' && t.from !== 'LIVE') {
          if (!t.party.is_private) {
            io.emit('party:live', { id: t.party.id, name: t.party.name, people: t.people });
          }
          const r = await db.prepare(`INSERT INTO messages (party_id, user_id, body, kind) VALUES (?,NULL,?,'system')`)
            .run(t.party.id, `🎉 ${t.party.name} confirmada AO VIVO — ${t.people} pessoas agitando!`);
          const msg = await db.prepare(`SELECT * FROM messages WHERE id=?`).get(r.lastInsertRowid);
          io.to('party:' + t.party.id).emit('message', msg);
          onTransition?.(t);
        }
      }
    } catch (e) {
      console.error('engine tick error', e);
    }
  }, intervalMs);
}

async function broadcastStates(io) {
  const live = await db.prepare(`SELECT id, status, peak_users FROM parties WHERE status IN ('CANDIDATE','LIVE','COOLING')`).all();
  io.emit('party:states', live);
}
