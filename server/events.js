// Coletor de eventos agendados (Rolebom → mapa do Agita).
// Estratégia: página de calendário do dia (/pt-br/brasilia/calendar/Y/M/D)
// lista TODOS os eventos de hoje server-side (~16-50) — nada de varrer o
// sitemap de 5.700 páginas. Pra cada um, fetch da página do evento extrai
// o JSON-LD (nome, data, local, descrição) → filtro eletrônica → geocode.
// O app só expõe os eventos de HOJE (scheduled_events), reconstruída a
// cada coleta — evento de ontem some sozinho.
import db from './db.js';

const CITY = 'brasilia';
const UA = { 'User-Agent': 'agita-events/1.0 (+https://agita.onrender.com)' };
const CONCURRENCY = 6;
const REFRESH_MS = 3600 * 1000; // revalida a cada 1h (pega eventos novos + vira o dia)

// ---------- classificação ----------
// termos que indicam música eletrônica no nome/descrição do evento.
// "festival"/"show"/"festa" sozinhos NÃO entram — são genéricos demais;
// só conta quando junto de termo do gênero.
const ELECTRONIC_RE = /\b(techno|house|psy[-\s]?trance|\bpsy\b|rave|open[-\s]?air|drum\s*(and|n'?n?)\s*bass|\bdnb\b|dubstep|trance|electro|phonk|baile funk|funk 150|hardstyle|breakbeat|synthwave|future rave|edm|melodic|festival de m[uú]sica eletr[oô]nica|m[uú]sica eletr[oô]nica|bass|trap|grave)\b/i;
// TEMP de teste: mostra TODOS os eventos de hoje (qualquer gênero) no mapa.
// Voltar pra false quando o usuário terminar os testes.
const TEST_ALL_TODAY = true;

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

// tags de categoria da página do evento (<span ...>musica</span> etc.)
function extractTags(html) {
  const tags = [];
  for (const m of html.matchAll(/<span class="border border-ink\/20 bg-white px-2 py-0\.5 text-\[11px\] font-semibold uppercase">([^<]+)<\/span>/g)) {
    tags.push(m[1].trim());
  }
  return tags;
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

// "hoje" no fuso de Brasília (SP não tem mais horário de verão → -03:00 fixo)
function todaySP() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(new Date());
  const get = t => parts.find(p => p.type === t).value;
  return { y: get('year'), m: get('month'), d: get('day') };
}

// slugs dos eventos do dia a partir da página de calendário (SSR)
function calendarSlugs(html) {
  const slugs = new Set();
  for (const m of html.matchAll(/href="\/pt-br\/[^"]*\/events\/([a-z0-9][a-z0-9-]*)"/g)) {
    const s = m[1];
    if (!/^\d+$/.test(s)) slugs.add(s); // ignora IDs numéricos de tracking
  }
  return [...slugs];
}

// ---------- Sympla ----------
// /eventos/brasilia-df é SSR: os carrosséis vêm embutidos no payload
// RSC (self.__next_f.push) como JSON — inclui lat/lon exatos do local,
// sem precisar geocodificar nem chamar API interna.
function flightTexts(html) {
  const out = [];
  const re = /self\.__next_f\.push\(\[1,"((?:\\.|[^"\\])*)"\]\)/g;
  let m;
  while ((m = re.exec(html))) {
    try { out.push(JSON.parse('"' + m[1] + '"')); } catch { /* payload parcial */ }
  }
  return out.join('');
}

// fecha o bracket matching do array "data":[ ... ] dentro do flight text
function matchBracket(s, start) {
  let d = 0, inStr = false, esc = false;
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (esc) { esc = false; continue; }
    if (c === '\\') { esc = true; continue; }
    if (c === '"') { inStr = !inStr; continue; }
    if (inStr) continue;
    if (c === '[') d++;
    else if (c === ']') { d--; if (d === 0) return i; }
  }
  return -1;
}

function symplaEvents(html) {
  const flight = flightTexts(html);
  const events = [];
  let idx = 0;
  while ((idx = flight.indexOf('"data":[', idx)) >= 0) {
    const start = flight.indexOf('[', idx);
    const end = matchBracket(flight, start);
    if (end < 0) { idx += 7; continue; }
    try {
      const arr = JSON.parse(flight.slice(start, end + 1));
      if (Array.isArray(arr) && arr[0]?.start_date) events.push(...arr);
    } catch { /* próximo */ }
    idx = end + 1;
  }
  return events;
}

// sobrepõe o dia de hoje em America/Sao_Paulo?
function overlapsTodaySP(startISO, endISO) {
  const { y, m, d } = todaySP();
  const dayStart = new Date(`${y}-${m}-${d}T00:00:00-03:00`);
  const dayEnd = new Date(dayStart.getTime() + 86400e3);
  const s = startISO ? new Date(startISO) : null;
  const e = endISO ? new Date(endISO) : s;
  return s && e && s < dayEnd && e > dayStart;
}

async function collectSympla() {
  const html = await fetchText('https://www.sympla.com.br/eventos/brasilia-df', 15000);
  const all = symplaEvents(html);
  const rows = [];
  for (const e of all) {
    const loc = e.location || {};
    if ((loc.state || '').toUpperCase() !== 'DF') continue;
    if (!overlapsTodaySP(e.start_date, e.end_date)) continue;
    const lat = parseFloat(loc.lat), lng = parseFloat(loc.lon);
    if (!isFinite(lat) || !isFinite(lng)) continue;
    // a listagem não traz descrição — busca a página do evento e filtra
    // eletrônica em nome + descrição + organizador (bem mais preciso
    // que só o título). Só eventos de hoje no DF passam por aqui.
    let description = '', pageEv = null;
    try {
      const page = await fetchText(e.url || `https://www.sympla.com.br/evento/x/${e.id}`, 8000);
      pageEv = extractEvent(page);
      description = (pageEv?.description || '').slice(0, 500);
    } catch { /* sem página */ }
    const text = `${e.name} ${description} ${e.organizer?.name || ''} ${pageEv?.performer ? JSON.stringify(pageEv.performer) : ''}`;
    if (!TEST_ALL_TODAY && !ELECTRONIC_RE.test(text)) continue; // SÓ música eletrônica
    rows.push({
      id: `sympla-${e.id}`, name: (e.name || '').slice(0, 140), description, source: 'sympla',
      start_at: e.start_date || null, end_at: e.end_date || null,
      lat, lng, radius_m: eventRadius(e.name, description),
      url: e.url || `https://www.sympla.com.br/evento/x/${e.id}`,
      venue: (loc.name || loc.address || '').slice(0, 200)
    });
  }
  console.log(`📅 sympla: ${all.length} eventos na página, ${rows.length} eletrônicos de hoje`);
  return rows;
}

// ---------- coleta ----------
export async function collectEvents() {
  const { y, m, d } = todaySP();
  const calUrl = `https://rolebom.com/pt-br/${CITY}/calendar/${y}/${parseInt(m)}/${parseInt(d)}`;
  const html = await fetchText(calUrl, 15000);
  const slugs = calendarSlugs(html);
  console.log(`📅 events: ${slugs.length} eventos no calendário de hoje (${y}-${m}-${d})`);

  const rows = await mapPool(slugs, CONCURRENCY, async (slug) => {
    const url = `https://rolebom.com/pt-br/${CITY}/events/${slug}`;
    const page = await fetchText(url, 8000);
    const ev = extractEvent(page);
    if (!ev) return null;
    // nome+descrição do JSON-LD + tags de categoria + organizador —
    // descrições do Rolebom são pobres ("confira X em Brasília"), as
    // tags/org ajudam a não perder festa eletrônica sem keyword no título
    const org = ev.organizer?.name || '';
    const perf = [].concat(ev.performer || []).map(p => p?.name || '').join(' ');
    const text = `${ev.name} ${ev.description || ''} ${extractTags(page).join(' ')} ${org} ${perf}`;
    if (!TEST_ALL_TODAY && !ELECTRONIC_RE.test(text)) return null; // só eletrônica
    const { start, end } = eventDates(ev);
    if (!start && !end) return null;
    const loc = ev.location?.name || ev.location?.address?.streetAddress || '';
    const locality = ev.location?.address?.addressLocality || 'Brasília';
    const geo = await geocodeAddress(loc, locality);
    if (!geo) return null;
    return {
      slug, name: ev.name.slice(0, 140), description: (ev.description || '').slice(0, 500),
      start_at: start?.toISOString() || null, end_at: end?.toISOString() || null,
      lat: geo.lat, lng: geo.lng, radius_m: eventRadius(ev.name, ev.description),
      url: ev.url || url, venue: (loc || '').slice(0, 200)
    };
  });

  // Sympla primeiro: coordenada exata do local (sem geocode) e cobre
  // festinhas que o Rolebom não agrega. Falha nela não derruba o Rolebom.
  let symplaRows = [];
  try { symplaRows = await collectSympla(); }
  catch (e) { console.error('events sympla:', e.message); }

  const rolebomRows = rows.filter(Boolean).map(r => ({ ...r, id: r.slug, source: 'rolebom' }));
  const all = [...symplaRows, ...rolebomRows];
  // dedupe por nome normalizado + data — Rolebom agrega Sympla, o mesmo
  // evento aparece nas duas fontes; Sympla (1º) tem precedência
  const seen = new Set();
  const uniq = all.filter(e => {
    const key = `${(e.name || '').toLowerCase().replace(/[^a-z0-9]+/g, '')}|${(e.start_at || '').slice(0, 10)}`;
    if (!e.name || seen.has(key)) return false;
    seen.add(key); return true;
  });

  // scheduled_events = só os de HOJE. Upsert + delete dos que saíram:
  // nunca fica vazia no meio da reconstrução (evita marcador piscando
  // e cor trocando na tela)
  for (const e of uniq) {
    await db.prepare(`
      INSERT OR REPLACE INTO scheduled_events (id, name, description, lat, lng, radius_m, starts_at, ends_at, url, venue, source)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)
    `).run(e.id, e.name, e.description || '', e.lat, e.lng, e.radius_m, e.start_at, e.end_at, e.url, e.venue, e.source || 'rolebom');
  }
  if (uniq.length) {
    const ph = uniq.map(() => '?').join(',');
    await db.prepare(`DELETE FROM scheduled_events WHERE id NOT IN (${ph})`).run(...uniq.map(e => e.id));
  } else {
    await db.prepare('DELETE FROM scheduled_events').run();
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
  console.log(`📅 events: ${uniq.length} eventos eletrônicos de HOJE na agenda`);
  return { scanned: slugs.length, today: uniq.length };
}

export function startEventCollector() {
  const run = async () => {
    try { await collectEvents(); }
    catch (e) { console.error('events collector:', e.message); }
  };
  run(); // primeira coleta no boot
  setInterval(run, REFRESH_MS);
}
