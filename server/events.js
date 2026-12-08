// Coletor de eventos agendados (Rolebom → mapa do Agita).
// Estratégia: sitemap XML por cidade (barato) → fetch seletivo das páginas
// com lastmod recente → JSON-LD schema.org/Event → geocode → catálogo.
// O app só expõe os eventos de HOJE (scheduled_events); o catálogo interno
// guarda o futuro pra não refazer milhares de requests.
import db from './db.js';

const SITEMAP_URL = 'https://rolebom.com/sitemaps/events/brasilia.xml';
const UA = { 'User-Agent': 'agita-events/1.0 (+https://agita.onrender.com)' };
const CONCURRENCY = 8;
const FULL_SCAN_EVERY_MS = 20 * 3600 * 1000; // scan completo ~1x/dia
const INCREMENTAL_DAYS = 3;

// ---------- classificação ----------
// termos que indicam música eletrônica no nome/descrição do evento.
// "festival"/"show"/"festa" sozinhos NÃO entram — são genéricos demais;
// só conta quando junto de termo do gênero.
const ELECTRONIC_RE = /\b(techno|house|psy[-\s]?trance|\bpsy\b|rave|open[-\s]?air|drum\s*(and|n'?n?)\s*bass|\bdnb\b|dubstep|trance|electro|phonk|baile funk|funk 150|hardstyle|breakbeat|synthwave|future rave|edm|melodic|festival de m[uú]sica eletr[oô]nica|m[uú]sica eletr[oô]nica|bass|trap|grave)\b/i;

// ---------- raio por tipo de evento ----------
function eventRadius(name, desc) {
  const t = `${name} ${desc || ''}`.toLowerCase();
  if (/festival|feira|parque|praia|camping|fundo de vale|rave|open.?air/.test(t)) return 1500;
  if (/turn[eê]|show|arena|est[aá]dio|casa de show|teatro|audit[oó]rio|espa[cç]o /.test(t)) return 500;
  if (/festa|balada|clube|boate|after|madrugada|festa junina/.test(t)) return 300;
  return 400;
}

// ---------- fetch helpers ----------
async function fetchText(url, timeoutMs = 8000) {
  const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(timeoutMs) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.text();
}

async function mapPool(items, size, fn) {
  const out = [];
  let i = 0;
  await Promise.all(Array.from({ length: size }, async () => {
    while (i < items.length) {
      const idx = i++;
      try { out[idx] = await fn(items[idx]); } catch (e) { out[idx] = null; }
    }
  }));
  return out;
}

// extrai o objeto Event do JSON-LD embutido na página
function extractEvent(html) {
  const re = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html))) {
    try {
      const data = JSON.parse(m[1]);
      const arr = Array.isArray(data) ? data : [data];
      for (const item of arr) {
        const nodes = item['@graph'] ? [item, ...item['@graph']] : [item];
        for (const n of nodes) {
          const types = [].concat(n?.['@type'] || []);
          if (types.includes('Event') && n.name && n.startDate) return n;
        }
      }
    } catch { /* próximo bloco */ }
  }
  return null;
}

// geocode forward: endereço → lat/lng. O "name" do JSON-LD costuma ser
// texto livre sujo ("CC Amazonas, Asa Sul, EXTERNA - Brasília/DF") — tenta
// uma CADEIA de queries da mais precisa pra mais geral antes de desistir.
const geoCache = new Map();
const DF_AREAS_RE = /(asa (sul|norte)|\b(sc[snfd]|sb[snfd]|sh[snfd]|sf[snfd]|sp[snfd]|sd[snfd]|sq[snfd]|sa[ens]|si[ao]|park ?way)\w*\b|noroeste|sudoeste|cruzeiro|lago (sul|norte)|taguatinga|ceil[aâ]ndia|samambaia|[aá]guas claras|guar[aá]|parano[aá]|gama|santa maria|sobradinho|planaltina|brazl[aâ]ndia|recanto|riacho fundo|setor [a-z]\s*(norte|sul)?|cidade [a-z]+)/i;

async function geocodeQuery(q) {
  // Nominatim primeiro (melhor em endereço BR); Photon/komoot como
  // fallback — o Nominatim estrangula IP de datacenter depois de ~1 req/s
  try {
    const j = JSON.parse(await fetchText(
      `https://nominatim.openstreetmap.org/search?format=jsonv2&q=${encodeURIComponent(q)}&countrycodes=br&limit=1&accept-language=pt-BR`,
      6000));
    if (j?.[0]) {
      const lat = parseFloat(j[0].lat), lng = parseFloat(j[0].lon);
      if (isFinite(lat) && isFinite(lng)) return { lat, lng };
    }
  } catch (e) { console.error('events geocode nominatim:', e.message); }
  try {
    const j = JSON.parse(await fetchText(
      `https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=1&lang=pt`,
      6000));
    const c = j?.features?.[0]?.geometry?.coordinates;
    if (c) return { lat: c[1], lng: c[0] };
  } catch (e) { console.error('events geocode photon:', e.message); }
  return null;
}

async function geocodeAddress(loc, locality) {
  const raw = (loc || '').trim();
  if (!raw && !locality) return null;
  const key = `${raw}|${locality || ''}`.toLowerCase();
  if (geoCache.has(key)) return geoCache.get(key);

  const candidates = [];
  const cep = raw.match(/\b\d{5}-?\d{3}\b/);
  if (cep) candidates.push(`${cep[0]}, Brasil`);
  const area = raw.match(DF_AREAS_RE);
  if (area) candidates.push(`${area[0]}, ${locality || 'Brasília'}, Brasil`);
  if (raw) candidates.push(`${raw}, Brasil`);
  if (locality && raw) candidates.push(`${raw.split(',').pop().trim()}, ${locality}, Brasil`);

  let result = null;
  for (const q of candidates) {
    result = await geocodeQuery(q);
    if (result) break;
  }
  geoCache.set(key, result);
  return result;
}

function eventDates(ev) {
  const start = ev.startDate ? new Date(ev.startDate) : null;
  const end = ev.endDate ? new Date(ev.endDate) : start;
  return { start, end };
}

// é hoje em America/Sao_Paulo? (evento que começou ontem e termina hoje conta)
function isTodayEvent(start, end) {
  const now = new Date();
  const sp = new Date(now.toLocaleString('en-US', { timeZone: 'America/Sao_Paulo' }));
  const dayStart = new Date(sp); dayStart.setHours(0, 0, 0, 0);
  const dayEnd = new Date(sp); dayEnd.setHours(23, 59, 59, 999);
  const s = start || end, e = end || start;
  return s && e && s <= dayEnd && e >= dayStart;
}

// ---------- coleta ----------
export async function collectEvents({ fullScan = false } = {}) {
  const xml = await fetchText(SITEMAP_URL, 15000);
  const urls = [...xml.matchAll(/<loc>(https:\/\/rolebom\.com\/pt-br\/brasilia\/events\/[^<]+)<\/loc>[\s\S]*?<lastmod>([^<]+)<\/lastmod>/g)]
    .map(m => ({ url: m[1], slug: m[1].split('/events/')[1], lastmod: new Date(m[2]) }));
  console.log(`📅 events: ${urls.length} URLs no sitemap`);

  // incremental: só páginas modificadas nos últimos N dias; scan completo
  // pega tudo (roda ~1x/dia — 5.7k páginas em pool de 8)
  const cutoff = Date.now() - INCREMENTAL_DAYS * 86400e3;
  let targets = fullScan ? urls : urls.filter(u => u.lastmod.getTime() >= cutoff || !u.lastmod);
  // sem lastmod não dá pra saber — inclui por segurança
  console.log(`📅 events: ${targets.length} páginas pra varrer (${fullScan ? 'scan completo' : 'incremental'})`);

  let done = 0, found = 0;
  const rows = await mapPool(targets, CONCURRENCY, async ({ url, slug }) => {
    const html = await fetchText(url, 8000);
    const ev = extractEvent(html);
    if (!ev) { done++; return null; }
    const text = `${ev.name} ${ev.description || ''}`;
    const electronic = ELECTRONIC_RE.test(text) ? 1 : 0;
    const { start, end } = eventDates(ev);
    if (!start && !end) { done++; return null; }
    const loc = ev.location?.name || ev.location?.address?.streetAddress || '';
    const locality = ev.location?.address?.addressLocality || '';
    const geo = await geocodeAddress(loc, locality);
    if (!geo) { done++; return null; }
    found++;
    if (++done % 500 === 0) console.log(`📅 events: ${done}/${targets.length} páginas, ${found} com dados`);
    return {
      slug, name: ev.name.slice(0, 140), description: (ev.description || '').slice(0, 500),
      start_at: start?.toISOString() || null, end_at: end?.toISOString() || null,
      lat: geo.lat, lng: geo.lng, radius_m: eventRadius(ev.name, ev.description),
      url: ev.url || url, electronic: electronic ? 1 : 0,
      venue: (loc || '').slice(0, 200)
    };
  });

  // upsert no catálogo
  const valid = rows.filter(Boolean);
  for (const r of valid) {
    await db.prepare(`
      INSERT INTO event_catalog (slug, name, description, start_at, end_at, lat, lng, radius_m, url, venue, electronic, fetched_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,datetime('now'))
      ON CONFLICT(slug) DO UPDATE SET name=excluded.name, description=excluded.description,
        start_at=excluded.start_at, end_at=excluded.end_at, lat=excluded.lat, lng=excluded.lng,
        radius_m=excluded.radius_m, url=excluded.url, venue=excluded.venue,
        electronic=excluded.electronic, fetched_at=datetime('now')
    `).run(r.slug, r.name, r.description, r.start_at, r.end_at, r.lat, r.lng, r.radius_m, r.url, r.venue, r.electronic);
  }
  console.log(`📅 events: ${valid.length} eventos catalogados (${rows.filter(r => r?.electronic).length} eletrônicos)`);

  // scheduled_events = só os de HOJE (reconstrói do catálogo — apaga ontem).
  // dedupe por nome normalizado + data: agregadores repetem o mesmo evento
  // com slugs diferentes ("ingressos-para-X-123", "X-2026" etc.)
  const catalog = await db.prepare(`SELECT * FROM event_catalog WHERE electronic = 1`).all();
  const seen = new Set();
  const todays = [];
  for (const r of catalog) {
    if (!isTodayEvent(new Date(r.start_at), new Date(r.end_at))) continue;
    const key = `${r.name.toLowerCase().replace(/[^a-z0-9]+/g, '')}|${(r.start_at || '').slice(0, 10)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    todays.push(r);
  }
  await db.prepare('DELETE FROM scheduled_events').run();
  for (const e of todays) {
    await db.prepare(`
      INSERT INTO scheduled_events (id, name, lat, lng, radius_m, starts_at, ends_at, url, venue)
      VALUES (?,?,?,?,?,?,?,?,?)
    `).run(e.slug, e.name, e.lat, e.lng, e.radius_m, e.start_at, e.end_at, e.url, e.venue);
  }
  // revincula rolês que já existem pra esses eventos (a tabela é
  // reconstruída do zero a cada coleta — party_id se perderia)
  await db.exec(`
    UPDATE scheduled_events SET party_id = (
      SELECT p.id FROM parties p
      WHERE p.event_id = scheduled_events.id
        AND p.status NOT IN ('ENDED','ARCHIVED')
      LIMIT 1
    )
  `);
  console.log(`📅 events: ${todays.length} eventos de HOJE na agenda`);
  return { scanned: targets.length, cataloged: valid.length, today: todays.length };
}

let lastFullScan = 0;
export function startEventCollector() {
  const run = async () => {
    try {
      const full = Date.now() - lastFullScan > FULL_SCAN_EVERY_MS;
      await collectEvents({ fullScan: full });
      if (full) lastFullScan = Date.now();
    } catch (e) { console.error('events collector:', e.message); }
  };
  run(); // primeira coleta no boot
  setInterval(run, 6 * 3600 * 1000); // revalida a cada 6h
}
