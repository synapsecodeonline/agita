// Coletor de eventos agendados (Rolebom → mapa do Agita).
// Estratégia: página de calendário do dia (/pt-br/brasilia/calendar/Y/M/D)
// lista TODOS os eventos de hoje server-side (~16-50) — nada de varrer o
// sitemap de 5.700 páginas. Pra cada um, fetch da página do evento extrai
// o JSON-LD (nome, data, local, descrição) → categoria → geocode.
// O app só expõe os eventos de HOJE (scheduled_events), reconstruída a
// cada coleta — evento de ontem some sozinho.
import db from './db.js';
import { uuid, cleanPartyName, eventCategory, isElectronicText, inBrazil, haversineM } from './utils.js';

const CITY = 'brasilia';
const UA = { 'User-Agent': 'agita-events/1.0 (+https://agitaweb.tech; contato@agitaweb.tech)' };
// Cloudflare das ticketeiras bloqueia UA de bot — browser UA passa
const BROWSER_UA = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.8'
};
const CONCURRENCY = 8;
const REFRESH_MS = 10 * 60 * 1000; // fontes do dia revalidam a cada 10min
const CATALOG_EVERY_MS = 3 * 3600 * 1000; // catálogo multi-dia: ~8x ao dia

// centro de Brasília + raio máximo aceito pra coordenada de fonte do DF.
// As fontes (Bilheteria/Ingresse/Sympla/MeuBilhete/Rolebom) são do Distrito Federal —
// um lat/lng a >150km do centro é ERRADO com certeza (a Bilheteria já
// mandou evento do DF com pin na Bahia/Fortaleza por causa do campo
// "coordenadas" ser o default da ticketeira quando o local é "A definir").
// 150km cobre DF + Entorno (Luziânia, Valparaíso, Águas Lindas, Formosa).
const DF_CENTER = { lat: -15.7935, lng: -47.8829 };
function nearDF(lat, lng, maxKm = 150) {
  if (typeof lat !== 'number' || typeof lng !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  return haversineM(lat, lng, DF_CENTER.lat, DF_CENTER.lng) <= maxKm * 1000;
}

// ---------- classificação ----------
// O mapa mostra SÓ farra com bebida: eletrônica (raves/festas) e shows
// de música ao vivo / eventos de bar. Todo o resto — teatro, infantil,
// comédia/stand-up, esportes, religioso, político/jurídico/educação/
// governo e "outros" — é classificado mas não aparece. O filtro é aqui
// no servidor: vale pra todo cliente.
const MAP_CATEGORIES = new Set(['eletronica', 'shows', 'festa', 'bares']);
// veto religioso: gospel/culto/igreja NUNCA aparece no mapa, mesmo que o
// evento também tenha cara de show ("show gospel", "missaShow")
const RELIGIOUS_VETO = new RegExp(
  '(?<![\\p{L}\\p{N}])(?:culto|missa|igreja|templo|assembleia de deus|cat[oó]lic[oa]s?|evang[eé]lic[oa]s?|adventista|batista|metodista|umbanda|candombl[eé]|terreiro|louvor|adora[cç][aã]o|prega[cç][aã]o|gospel|biblia|jeov[aá]|santu[aá]rio|paroquia|par[oó]quia)(?![\\p{L}\\p{N}])',
  'iu');
// veto cultural: evento temático/de plateia (natal, coro, orquestra,
// concerto, ópera, balé, apresentação escolar...) não é contexto de
// farra/festa — vale pra TODA categoria, inclusive eletrônica (uma
// "apresentação de alunos" mal etiquetada como eletrônica não é rave).
const NON_PARTY_VETO = new RegExp(
  '(?<![\\p{L}\\p{N}])(?:natal\\w*|coroencena|coro|coral|orquestra\\w*|concert\\w*|recital|[óo]pera|ballet|bal[eé]|planet[aá]rio|imersiv\\w*|' +
  // político / eleitoral
  'pol[ií]tic\\w*|elei[cç]\\w*|campanha\\w*|debate\\w*|candidat\\w*|vota[cç][aã]o|plebiscito|referendo|' +
  // jurídico / institucional
  'jur[ií]dic\\w*|magistratura|tribunal\\w*|oab\\b|audi[eê]ncia|j[uú]ri\\b|defensoria|' +
  // educação / corporativo / escolar
  'palestra\\w*|semin[aá]rio\\w*|curso\\w*|aula\\w*|oficina\\w*|workshop\\w*|congress\\w*|simp[oó]sio\\w*|f[oó]rum\\w*|summit\\w*|capacita\\w*|treinamento|' +
  'formatura|apresenta[cç][aã]o\\s+(?:dos?\\s+)?alunos|espet[aá]culo\\s+(?:de|dos)\\s+alunos|alunos\\s+da\\s+escola|escola\\s+(?:municipal|estadual|particular|privada|p[uú]blica|bil[ií]ngue)|ensino\\s+(?:fundamental|m[eé]dio|infantil)|creche|' +
  // governo / oficial
  'prefeitura|prefeit\\w*|governo\\w*|c[aâ]mara\\w*|assembleia legislativa|ministerio|secretaria\\w*|vereador\\w*|deputad\\w*|senador\\w*|inaugura\\w*|posse\\b|' +
  // lixo de fonte (Bilheteria manda "Ambiente de Testes")
  'ambiente de testes|' +
  // feira / exposição / formal
  'mostra\\b|feira\\b|expo\\w*|exposi\\w*|cerim[oó]nia|conclave)(?![\\p{L}\\p{N}])',
  'iu');

// O mapa só mostra evento de contexto de farra/festa. Fonte única da
// regra — usada na coleta E na leitura (/api/events), então nem linha
// velha/stale escapa.
export function mapEventVisible(e) {
  const cat = e.category || 'outros';
  if (!MAP_CATEGORIES.has(cat)) return false;
  const txt = `${e.name || ''} ${e.description || ''} ${e.venue || ''}`;
  if (RELIGIOUS_VETO.test(txt)) return false;
  return !NON_PARTY_VETO.test(txt);
}

// ---------- raio por tipo de evento ----------
function eventRadius(name, desc) {
  const t = `${name} ${desc || ''}`.toLowerCase();
  if (/festival|feira|parque|praia|camping|fundo de vale|rave|open.?air/.test(t)) return 1500;
  if (/turn[eê]|show|arena|est[aá]dio|casa de show|teatro|audit[oó]rio|espa[cç]o /.test(t)) return 500;
  if (/festa|balada|clube|boate|after|madrugada|festa junina/.test(t)) return 300;
  return 400;
}

// ---------- fetch helpers ----------
async function fetchText(url, timeoutMs = 8000, headers = UA) {
  const r = await fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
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
// cache de geocode PERSISTENTE (geo_cache): sem ele cada coleta de 30min
// re-geocodificava centenas de venues — Nominatim rate-limit + coleta que
// nunca terminava (o mapa ficava vazio horas). Resultado de geocode é
// estável: venue não muda de lugar.
const geoCacheReady = (async () => {
  try {
    await db.prepare(`CREATE TABLE IF NOT EXISTS geo_cache
      (key TEXT PRIMARY KEY, lat REAL, lng REAL, fallback INTEGER, ts INTEGER)`).run();
  } catch {}
})();
// centroide aproximado das regiões administrativas do DF — fallback
// quando Nominatim (429 em IP de datacenter) e Photon (timeout) falham.
// Erro de ~1-3km é coberto pelo raio do evento (300-1500m+).
const AREA_COORDS = [
  [/asa sul/i, -15.797, -47.883], [/asa norte/i, -15.826, -47.887],
  [/sudoeste|sw\b/i, -15.839, -47.922], [/noroeste|nw\b/i, -15.765, -47.855],
  [/cruzeiro/i, -15.79, -47.925], [/lago sul/i, -15.845, -47.9],
  [/lago norte/i, -15.75, -47.85], [/taguatinga/i, -15.83, -48.05],
  [/Ceil[aâ]ndia/i, -15.81, -48.15], [/samambaia/i, -15.87, -48.05],
  [/guas claras|ag[uú]as claras/i, -15.835, -47.94], [/guar[aá]/i, -15.83, -47.95],
  [/parano[aá]/i, -15.73, -47.93], [/gama\b/i, -16.0, -48.27],
  [/santa maria/i, -16.0, -48.0], [/sobradinho/i, -15.62, -47.75],
  [/planaltina/i, -15.62, -47.65], [/brazl[aâ]ndia/i, -15.68, -48.15],
  [/recanto/i, -18.36, -47.98], [/riacho fundo/i, -15.85, -48.0],
  // setores do Plano Piloto que apareciam em endereços reais e não
  // tinham match → caíam no centróide genérico longe do lugar certo.
  // shcs/smhs ANTES de "setor [a-z]" (que casaria "setor médico..." antes)
  [/shcs|smhs|hospitalar sul|m[eé]dico hospitalar/i, -15.80, -47.89],
  [/\bcls\b|\bcln\b|cl[sn]\s?\d|comercial [sn]\b/i, -15.795, -47.885],
  [/\bsia\b|\bsig\b|setor de ind[uú]stria/i, -15.78, -47.86],
  [/conjunto|conj\.?\b|bloco\b|\bblk\b|\bloja\b|\blt\.?\b|quadra sul|\bqs\b|\bqn[cdmj]\b|quadra (norte|lago)|\bql\b|\bsqs\b|\bsqn\b|\bsqsw\b|\bsres\b|\bstag\b|\bsao\b/i, -15.79, -47.88],
  [/park ?way/i, -15.8, -47.9], [/setor [a-z]/i, -15.8, -47.88],
  [/bras[ií]lia/i, -15.79, -47.88],
];
function dfAreaFallback(text) {
  for (const [re, lat, lng] of AREA_COORDS) if (re.test(text)) return { lat, lng };
  return null;
}
// coords de centroide de região NÃO são coordenada boa: linhas gravadas
// antes do geo_fallback existir têm fb=0 com lat/lng de AREA_COORDS —
// sem essa guarda a proteção de "não regridir" congelava o centroide
// como se fosse lugar certo (foi o que derrubou Contexto/Jazz/Modão)
export function isCentroidCoord(lat, lng) {
  if (typeof lat !== 'number' || typeof lng !== 'number') return false;
  return AREA_COORDS.some(([, la, ln]) =>
    Math.abs(lat - la) < 0.001 && Math.abs(lng - ln) < 0.001);
}
const DF_AREAS_RE = /(asa (sul|norte)|\b(sc[snfd]|sb[snfd]|sh[snfd]|sf[snfd]|sp[snfd]|sd[snfd]|sq[snfd]|sa[ens]|si[ao]|shcs|smhs|qs|ql|qn[cdmj]|cls|cln|sqs|sqn|sqsw|sres|stag|sia|sig|sao)\w*\b|comercial [sn]\b|conjunto|conj\.?\b|bloco\b|\bblk\b|\bloja\b|\blt\.?\b|quadra (sul|norte|lago)|noroeste|sudoeste|cruzeiro|lago (sul|norte)|taguatinga|ceil[aâ]ndia|samambaia|[aá]guas claras|guar[aá]|parano[aá]|gama|santa maria|sobradinho|planaltina|brazl[aâ]ndia|recanto|riacho fundo|setor [a-z]\s*(norte|sul)?|cidade [a-z]+)/i;

// fila serial de geocodes: Nominatim exige ~1 req/s e UA identificado —
// a rajada paralela do mapPool derrubava tudo em HTTP 429/629 e o mapa
// inteiro caía no centroide da região (pontos a 1-4km do lugar certo)
let geoChain = Promise.resolve();
let geoLast = 0;
function enqueueGeo(fn) {
  const p = geoChain.then(async () => {
    const wait = 1100 - (Date.now() - geoLast);
    if (wait > 0) await new Promise(r => setTimeout(r, wait));
    geoLast = Date.now();
    return fn();
  });
  geoChain = p.catch(() => {});
  return p;
}

// retorna TODOS os candidatos inBrazil (Nominatim limit=5, Photon limit=5)
// — o caller escolhe o mais próximo da âncora regional. Pegar só o 1º
// resultado aceitava homônimo de outra cidade ("Villa Country" em SP
// ganhava do real no DF).
async function geocodeQuery(q, anchor) {
  const out = [];
  // TomTom fora do geocoding: a key estourou a cota do plano free
  // (HTTP 403 em toda chamada + 429 no routing) — eram centenas de
  // requests mortos por coleta. Nominatim/Photon resolvem de boa e a
  // fila serial já existia por causa deles.
  // Nominatim primeiro (melhor em endereço BR); Photon/komoot como
  // fallback. Retry 1x em 429/5xx — rate-limit de datacenter é
  // transitório e o evento não pode morrer por isso
  try {
    let j = null;
    for (let attempt = 0; attempt < 2 && !j; attempt++) {
      try {
        j = JSON.parse(await fetchText(
          `https://nominatim.openstreetmap.org/search?format=jsonv2&q=${encodeURIComponent(q)}&countrycodes=br&limit=5&addressdetails=0&accept-language=pt-BR`,
          6000));
      } catch (e) {
        if (attempt === 0 && /HTTP (429|5\d\d)/.test(e.message)) {
          await new Promise(r => setTimeout(r, 2500));
          continue;
        }
        console.error('events geocode nominatim:', e.message);
        break;
      }
    }
    for (const r of j || []) {
      const lat = parseFloat(r.lat), lng = parseFloat(r.lon);
      // geocoder às vezes resolve o nome num lugar de outro estado —
      // resultado fora do Brasil é descartado
      if (inBrazil(lat, lng)) out.push({ lat, lng, imp: parseFloat(r.importance) || 0 });
    }
    if (out.length) return out;
  } catch (e) { console.error('events geocode nominatim:', e.message); }
  try {
    // Photon exige bbox — antes era fixa no DF e evento nacional nunca
    // resolvia por ela. Com âncora: caixa de ~km ao redor da cidade;
    // sem âncora (anchor=null): Brasil inteiro.
    const pb = anchor === null ? '-74,-34,-34,6'
      : anchor ? (() => { const d = ((anchor.km || 80) / 111) + 0.3;
          return `${anchor.lng - d},${anchor.lat - d},${anchor.lng + d},${anchor.lat + d}`; })()
      : '-48.35,-16.55,-47.15,-15.35';
    const j = JSON.parse(await fetchText(
      `https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=5&lang=default&bbox=${pb}`, 6000));
    for (const f of j?.features || []) {
      const c = f?.geometry?.coordinates;
      if (c && inBrazil(c[1], c[0])) out.push({ lat: c[1], lng: c[0], imp: 0 });
    }
  } catch (e) { console.error('events geocode photon:', e.message); }
  return out;
}

// venues recorrentes do DF com coordenada verificada no OSM — match por
// regex no texto (nome+localidade). Geocoder erra venue com nome próprio
// ("Varanda do Contexto" caía no centroide a 3km); aqui é exato e grátis.
// Beer House tem várias unidades — só mapeia a de Ceilândia/QNM quando o
// texto confirma a região.
const VENUE_COORDS = [
  [/contexto|varanda do contexto/i, -15.8182521, -47.8669701],
  [/beer house[\s\S]*(?:ceil|qnm|setor m)|(?:ceil|qnm|setor m)[\s\S]*beer house/i, -15.8195768, -48.1080233],
  [/clube do choro/i, -15.7893120, -47.8991414],
  [/pra[cç]a das av[oó]s|crs ?506/i, -15.8091775, -47.9014972],
  [/man[eé] mercado/i, -15.8419143, -48.0247833],
  // New Mercadito (SHCS/CLS 201, Asa Sul) — verificado via Photon/OSM
  [/new mercadito/i, -15.8041131, -47.8860329],
  // CLS 412/413 Bloco B, Asa Sul (eventos "Pop da Cidade" etc.) —
  // Nominatim resolve exato com "CLS 413, Asa Sul"
  [/cls ?41[23]\b/i, -15.8317, -47.9111],
  // SBS Quadra 01, Setor Bancário Sul (eventos da Q.1)
  [/sbs[^,]{0,15}q\.?\s*1\b|q\.?\s*1\b[^,]{0,15}sbs/i, -15.7992, -47.8836],
  // SAAN (Setor de Armazenagem e Abastecimento Norte) — Quadra 2
  [/saan\b/i, -15.7636, -47.9359],
  // Estádio Mané Garrincha / Arena BRB (SBN, Brasília) — palco de
  // vários shows grandes que chegam sem coords do geocoder
  [/man[eé]\s*(garrincha|guarrincha)|arena brb|est[aá]dio man[eé]/i, -15.7869, -47.9058],
  // Parque da Cidade (ex-"Parque Municipal") — eventos ao ar livre
  [/parque da cidade/i, -15.8267, -47.9207],
  // venues verificados via web/OSM (eram geocodificados a km de distância)
  // CC Amazonas = SCS QD 5 Bl B Lt 74, Asa Sul (o geocoder jogava no SCES)
  [/centro comercial amazonas|cc amazonas/i, -15.795127, -47.893461],
  // Centro de Convenções Ulysses Guimarães, SBN
  [/ulysses|centro de conven[cç][oõ]es/i, -15.79763, -47.88276],
  // Clube de Engenharia de Brasília (CENB), SCES tr.2 conj.35
  [/clube de engenharia|\bcenb\b/i, -15.819239, -47.834541],
  // Iate Clube de Brasília, SCEN trech.2
  [/iate clube/i, -15.7779107, -47.8599606],
  // Mancha Verde (bar da torcida), Vicente Pires
  [/mancha verde/i, -15.810313, -48.01376],
  // Teatro Carmen Salles, SGAN 604 Asa Norte
  [/carmen salles/i, -15.77472, -47.87413],
  // Modesto = casa de show dentro do complexo do Mané Garrincha
  // (after oficial do Vintage Culture rola lá)
  [/\bmodesto\b/i, -15.7869, -47.9058],
];
function venueCoords(text) {
  for (const [re, lat, lng] of VENUE_COORDS) if (re.test(text)) return { lat, lng, fallback: false, trusted: true };
  return null;
}

// ---------- validação do pin ----------
// Geocoder erra homônimo e "endereço quase certo": depois de geocodificar,
// confere no reverse do Nominatim se o ponto corresponde ao que foi
// perguntado. Query com nome próprio ("Villa Country", "Casa da Praia")
// tem que aparecer no endereço reverso; endereço puro ("CLS 413, Asa
// Sul") não tem nome pra conferir — aceita pela distância mesmo.
const GEO_STOP = new Set((
  'de da do das dos e em no na nos nas um uma o a os as para com sem ' +
  'rua r av avenida alameda travessa trav rodovia br brs df brasil ' +
  'brasilia setor quadra lote loteamento trecho conjunto bloco apto ' +
  'apto sala loja andar cobertura fundos entrada portao cidade estado cep'
).split(' '));
function geoTokens(text) {
  const norm = (text || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  return [...new Set(norm.split(/[^a-z0-9]+/)
    .filter(w => w.length >= 4 && !GEO_STOP.has(w)))];
}
// reverse do ponto → texto normalizado do endereço (nome do lugar +
// logradouro + bairro). null = reverse falhou → não dá pra validar.
async function reverseGeoCheck(lat, lng) {
  try {
    const j = JSON.parse(await enqueueGeo(() => fetchText(
      `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lng}&zoom=18&addressdetails=1&accept-language=pt-BR`, 6000)));
    const a = j?.address || {};
    const txt = normTxt([j?.name, j?.display_name, a.venue, a.building,
      a.road, a.house_number, a.postcode, a.suburb, a.neighbourhood,
      a.quarter, a.city_district, a.residential].filter(Boolean).join(' '));
    return txt || null;
  } catch { return null; }
}

async function geocodeAddress(loc, locality, anchor) {
  // anchor: {lat,lng,km} explícito | null = sem âncora (aceita qualquer
  // resultado no Brasil) | undefined = comportamento DF de sempre
  const raw = (loc || '').trim();
  if (!raw && !locality) return null;
  // v2: pins cacheados antes da validação por reverse podem estar
  // errados (homônimo) — chave nova força re-resolver com a checagem
  const key = `v2|${raw}|${locality || ''}|${anchor === null ? 'BR' : anchor ? `${anchor.lat},${anchor.lng}` : 'DF'}`.toLowerCase();
  if (geoCache.has(key)) return geoCache.get(key);
  await geoCacheReady;
  // TTL de 30 dias: geocoder melhorou (queries novas) — cache velho
  // com pin errado tem que expirar pra re-tentar com a precisão nova
  const cached = await db.prepare('SELECT lat, lng, fallback, ts FROM geo_cache WHERE key = ?').get(key).catch(() => null);
  if (cached && Date.now() - (cached.ts || 0) < 30 * 86400e3) {
    const r = cached.lat == null ? null : { lat: cached.lat, lng: cached.lng, fallback: !!cached.fallback };
    geoCache.set(key, r);
    return r;
  }

  // venue conhecido → exato, sem geocoder
  const venueHit = venueCoords(`${raw} ${locality || ''}`);
  if (venueHit) { geoCache.set(key, venueHit); return venueHit; }

  const candidates = [];
  const cep = raw.match(/\b\d{5}-?\d{3}\b/);
  if (cep) candidates.push(`${cep[0]}, Brasil`);
  const area = raw.match(DF_AREAS_RE);
  // endereço de setor do Plano Piloto ("Cls 413 Bloco B ... Asa Sul"):
  // a string inteira confunde o geocoder — "CLS 413, Asa Sul, Brasil"
  // resolve o quarteirão certo. Tokens de setor + região, até 2 tenta-
  // tivas, ANTES das queries genéricas.
  const sectorToks = [...new Set(
    (raw.match(/\b(?:cls|cln|sbs|sqs|sqn|sqm|sqsw|qn[cdmj]|qs|ql|shcs?|smhs?|saan|sia|sig|stag|sres|eqs|crs|sces?|sc[snfd])(?:\s*(?:q\.?\s*)?[\w][\w-]*)*/gi) || [])
  )].slice(0, 2);
  for (const s of sectorToks) {
    candidates.push(`${s}, ${area ? area[0] : (locality || 'Brasília')}, Brasil`);
  }
  if (area) candidates.push(`${area[0]}, ${locality || 'Brasília'}, Brasil`);
  // venue INTEIRO + cidade — a query mais precisa que existe: nome do
  // lugar com a cidade âncora resolve o endereço exato (rua, número,
  // bairro) em vez do centróide. Vem antes do raw+Brasil genérico.
  if (raw && locality) candidates.push(`${raw}, ${locality}, Brasil`);
  if (raw) candidates.push(`${raw}, Brasil`);
  // 1º segmento costuma ser o nome do lugar ("SCES Trecho 2, Contexto
  // Bar..." → "SCES Trecho 2") — nome de venue resolve melhor que a
  // string inteira bagunçada
  const firstSeg = raw.split(',')[0].trim();
  if (firstSeg && firstSeg !== raw) candidates.push(`${firstSeg}, ${locality || 'Brasília'}, Brasil`);
  if (locality && raw) candidates.push(`${raw.split(',').pop().trim()}, ${locality}, Brasil`);

  // âncora: região do DF citada no endereço → resultado tem que cair
  // perto dela (geocoder errando de cidade punha o marcador a centenas
  // de km). Sem região citada, âncora = centro do DF — fonte é agenda
  // do DF, resultado a >150km é errado com certeza.
  // anchor explícito (eventos nacionais) substitui a lógica DF;
  // anchor=null aceita o 1º resultado válido no Brasil.
  const areaHit = anchor === undefined ? dfAreaFallback(`${raw} ${locality || ''}`) : null;
  const anchorPt = anchor === null ? null : (anchor || areaHit || { lat: DF_CENTER.lat, lng: DF_CENTER.lng });
  // raio: ~60km cobre DF + Entorno mesmo ancorado num bairro; 150km só
  // pro centróide (aceita Luziânia/Formosa, rejeita outro estado)
  const anchorKm = anchor ? (anchor.km || 80) : (areaHit ? 60 : 150);
  const nearAnchor = anchorPt === null ? () => true
    : (r) => haversineM(r.lat, r.lng, anchorPt.lat, anchorPt.lng) <= anchorKm * 1000;

  let result = null;
  let firstPick = null;
  for (const q of candidates) {
    const rs = await enqueueGeo(() => geocodeQuery(q, anchorPt));
    const ok = (rs || []).filter(nearAnchor);
    if (!ok.length) continue;
    // entre os candidatos válidos, o mais perto da âncora vence —
    // homônimo na cidade certa ganha do primeiro da lista
    if (anchorPt) {
      ok.sort((a, b) => haversineM(a.lat, a.lng, anchorPt.lat, anchorPt.lng)
                     - haversineM(b.lat, b.lng, anchorPt.lat, anchorPt.lng));
    }
    if (!firstPick) firstPick = ok[0];
    // validação por reverse: a query tem nome próprio → o endereço
    // reverso do ponto tem que conter um token dela ("villa", "country").
    // Nenhum candidato valida → tenta a próxima query (mais vaga) em
    // vez de cravar no primeiro chute; se nada validar em query
    // nenhuma, fica o firstPick (melhor chute por distância).
    const toks = geoTokens(q);
    if (!toks.length) { result = ok[0]; break; }
    for (const c of ok.slice(0, 3)) {
      const rt = await reverseGeoCheck(c.lat, c.lng);
      if (rt == null) { result = ok[0]; break; }
      if (toks.some(t => rt.includes(t))) { result = c; break; }
    }
    if (result) break;
  }
  result = result || firstPick;
  // REGRA DURA: sem coordenada verificada devolve NULL — pin de
  // centróide é localização ERRADA e localização errada é pior que
  // evento escondido. O evento só não aparece no mapa; a próxima
  // coleta tenta resolver de novo (nada de fallback é cacheado).
  geoCache.set(key, result);
  // persiste resultado não-nulo (inclusive fallback de centróide — é
  // determinístico); null = geocoder fora do ar, não vale cachear
  if (result) {
    db.prepare('INSERT OR REPLACE INTO geo_cache (key, lat, lng, fallback, ts) VALUES (?,?,?,?,?)')
      .run(key, result.lat, result.lng, result.fallback ? 1 : 0, Date.now()).catch(() => {});
  }
  return result;
}

// coordenada vinda de fonte do DF (Bilheteria/Ingresse/Sympla): só é
// confiável se cair na região de Brasília — ticketeiras mandam o pin da
// sede/"a definir" quando o local não está confirmado (evento do DF já
// apareceu com marcador na Bahia). Fora do raio → tenta geocodificar
// nome+local; sem resultado → centróide do DF marcado como fallback
// (melhor um ponto aproximado que um lugar errado).
// "Local a definir"/"Cidade, UF" não são lugar — geocodificar isso
// devolve o centro da cidade e vira pin errado. Venue útil = texto que
// nomeia um lugar de verdade.
function venueUsable(v) {
  const t = (v || '').trim();
  if (t.length < 4) return false;
  if (/a definir|a confirmar|a anunciar|a informar|local a\s/i.test(t)) return false;
  if (/^[^,]{2,40},\s*[A-Z]{2}\s*$/.test(t)) return false; // só "Cidade, UF"
  return true;
}

// tenta venue primeiro (é o lugar); nome do evento polui a query.
// Sem venue útil, vai nome+venue junto. Devolve o 1º geo não-nulo.
async function geoByText(name, venue, locality, anchor) {
  const combined = `${name || ''} ${venue || ''}`.trim();
  const first = venueUsable(venue) ? (venue || '').trim() : combined;
  let g = await geocodeAddress(first, locality, anchor);
  if (!g && first !== combined) g = await geocodeAddress(combined, locality, anchor);
  return g;
}

async function catalogGeo(name, venue, lat, lng) {
  // venue curado (VENUE_COORDS) vence qualquer pin de fonte — coordenada
  // verificada no OSM nunca é errada; pin de ticketeira pode ser o
  // default da sede quando o local é "A definir"
  const v = venueCoords(`${name || ''} ${venue || ''}`);
  if (v) return { lat: v.lat, lng: v.lng, trusted: true, fallback: false };
  if (nearDF(lat, lng)) {
    // pin dentro do DF mas contradiz a região citada no texto ("Asa Sul"
    // com marcador a 25km+ — ticketeira mandou pin da sede/loja errada):
    // tenta geocodificar; sem resultado confiável, mantém o pin da fonte
    const anchor = dfAreaFallback(`${name || ''} ${venue || ''}`);
    if (anchor && haversineM(lat, lng, anchor.lat, anchor.lng) > 25000) {
      const g = await geoByText(name, venue, 'Brasília');
      if (g) return { lat: g.lat, lng: g.lng, trusted: !!g.trusted, fallback: false };
    }
    return { lat, lng, trusted: true, fallback: false };
  }
  const g = await geoByText(name, venue, 'Brasília');
  if (g) return { lat: g.lat, lng: g.lng, trusted: !!g.trusted, fallback: !!g.fallback };
  // sem geo verificado → null: evento some do mapa em vez de errar o pin
  return null;
}

// ---------- geo pra fontes NACIONAIS ----------
// Diferente do catalogGeo (ancorado no DF), aqui a fonte já diz a cidade
// do evento (Sympla "Cidade, UF", Rolebom slug, Ingresse place.city) —
// pin de fonte só é confiável se cair no Brasil; se contradizer a cidade
// (>150km do centro dela), geocodifica; sem geo → centro da cidade com
// fallback (melhor um pin aproximado que um lugar errado).
async function catalogGeoNat(name, venue, lat, lng, cityLabel) {
  const v = venueCoords(`${name || ''} ${venue || ''}`);
  if (v) return { lat: v.lat, lng: v.lng, trusted: true, fallback: false };
  const cg = cityLabel ? await cityGeo(cityLabel) : null;
  const anchor = cg ? { lat: cg.lat, lng: cg.lng, km: 80 } : null;
  // fonte que diz "local a definir" manda o pin do CENTRO da cidade —
  // aceitar isso é errar a localização. Pin a <3km do centróide é
  // palpite da ticketeira, não coordenada. Com venue útil, tenta
  // geocodificar o venue primeiro (resolve o endereço exato); se o
  // geocoder falhar, mantém o pin da fonte — palpite de cidade é
  // melhor que evento sumido. Sem venue útil, pin de centróide não
  // vale nada → segue pro geocoder de nome+local (ou some).
  const centroidish = !!(cg && typeof lat === 'number' && Number.isFinite(lat)
    && haversineM(lat, lng, cg.lat, cg.lng) < 3000);
  const srcOk = typeof lat === 'number' && Number.isFinite(lat)
    && inBrazil(lat, lng)
    && (!cg || haversineM(lat, lng, cg.lat, cg.lng) <= 150000);
  if (srcOk && !centroidish) return { lat, lng, trusted: true, fallback: false };
  if (srcOk && centroidish && venueUsable(venue)) {
    const g = await geoByText(name, venue, cityLabel || '', anchor);
    if (g && !g.fallback) return { lat: g.lat, lng: g.lng, trusted: !!g.trusted, fallback: false };
    return { lat, lng, trusted: true, fallback: false };
  }
  const g = await geoByText(name, venue, cityLabel || '', anchor);
  if (g && !g.fallback) return { lat: g.lat, lng: g.lng, trusted: !!g.trusted, fallback: false };
  // sem geo verificado → null: some do mapa em vez de pinar no centro
  // da cidade (localização errada é pior que nenhuma)
  return null;
}

// evento cujo LOCAL declarado é outro estado não entra no mapa do DF.
// Fonte já filtra por estado, mas venue mal-formada passa — caso real:
// "My Chemical Romance Cover" em Dourados-MS aparecia pinado no centro
// de Brasília (a rua homônima existe no DF e o geocoder "resolveu").
// Goiás fica de fora de propósito: Entorno (Luziânia, Valparaíso,
// Águas Lindas, Formosa) é DF metro e nearDF já cobre.
const OTHER_STATE_RE = new RegExp(
  '(?<![\\p{L}\\p{N}])(?:acre|alagoas|amap[aá]|amazonas|bahia|cear[aá]|esp[ií]rito santo|maranh[aã]o|mato grosso|minas gerais|par[aá]|para[ií]ba|paran[aá]|pernambuco|piau[ií]|rio de janeiro|rio grande do (?:norte|sul)|rond[oô]nia|roraima|santa catarina|s[aã]o paulo|sergipe|tocantins|AC|AL|AP|AM|BA|CE|ES|MA|MT|MS|MG|PA|PB|PR|PE|PI|RJ|RN|RS|RO|RR|SC|SP|SE|TO)(?![\\p{L}\\p{N}])',
  'iu');
// marca de "isso é DF mesmo" — salva falsos positivos tipo
// "Centro Comercial Amazonas" (nome de venue, não o estado)
const DF_MARKER_RE = /(brasil[ií]a|distrito federal|\bdf\b|asa (?:sul|norte)|taguatinga|ceil[aâ]ndia|guar[aá](?![a-zA-ZÀ-ÖØ-öø-ÿ])|[aá]guas claras|gama\b|sobradinho|planaltina|brazl[aâ]ndia|santa maria|cruzeiro|lago (?:sul|norte)|sudoeste|noroeste|park ?way|n[uú]cleo bandeirante|riacho fundo|recanto das emas|s[aã]o sebasti[aã]o|itapo[aã]|varj[aã]o|parano[aá]|jardim bot[aâ]nico|vicente pires|luzi[aâ]nia|valpara[ií]so|[aá]guas lindas|setor|quadra|conjunto|comercial (?:sul|norte)|\b(?:sbs|sbn|scs|scn|shcs?|smhs?|sqs|sqn|sqsw|cls|cln|saan|sia|sig|stag|sres|crs|sas)\b)/i;
// NB: "guará" tem fronteira (?!letra) — sem ela "Guarajuba" (BA) casava
// como se fosse o bairro Guará-DF e o evento baiano passava no filtro
function foreignVenue(venue) {
  const v = venue || '';
  return OTHER_STATE_RE.test(v) && !DF_MARKER_RE.test(v);
}

// nomes de CIDADES fora do DF — o filtro de estados não pega "em
// Florianópolis"/"em Salvador" (são cidades, não estados). Usado só
// pelo coletor Funwave, que agrega eventos de várias cidades.
const OTHER_CITY_RE = /(salvador|florian[oó]polis|s[aã]o paulo|curitiba|campinas|porto alegre|fortaleza|recife|natal|macei[oó]|s[aã]o lu[ií]s|bel[eé]m|manaus|rio de janeiro|belo horizonte|joinville|itaja[ií]|jurere|guarajuba|porto seguro|cuiab[aá]|campo grande|dourados|aracaju|teresina|juiz de fora|uberlandia|guarulhos|osasco|ribeir[aã]o preto|sorocaba|santos|ilhabela|ubatuba|caraguatatuba|paraty|arraial|b[uú]zios|balne[aá]rio cambori[uú]|navegantes|itapema|praia do rosa|ilha grande|angra dos reis|cabo frio|trancoso|penha|piçarras|imbituba|torres|gramado|canela|florianópolis)/i;

function eventDates(ev) {
  const start = ev.startDate ? new Date(ev.startDate) : null;
  const end = ev.endDate ? new Date(ev.endDate) : start;
  return { start, end };
}

// "o rolê ainda existe?" — acabou = some do mapa NA HORA, sem esperar
// meia-noite. A coleta de 10 em 10min revalida os horários; uma vez que
// ends_at passa, o evento morre na próxima publicação/leitura.
// Fonte sem end_at: assume start+6h (festa típica); sem start também,
// trata como vivo (a coleta já filtrou "hoje").
function eventStillOn(e, now = Date.now()) {
  const s = e.start_at ? new Date(e.start_at).getTime() : NaN;
  const en = e.end_at ? new Date(e.end_at).getTime() : (isFinite(s) ? s + 6 * 3600e3 : NaN);
  return !isFinite(en) || en >= now;
}

// "hoje" no fuso de Brasília (SP não tem mais horário de verão → -03:00 fixo)
export function todaySP() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(new Date());
  const get = t => parts.find(p => p.type === t).value;
  return { y: get('year'), m: get('month'), d: get('day') };
}

// ---------- data declarada no TÍTULO ----------
// As fontes erram starts_at o tempo todo (Rolebom startDate = data de
// publicação, Sympla pega sessão errada, spans podres de semanas).
// Quando o NOME declara UMA data explícita — "18/12", "22 dez",
// "15 diciembre" — ela é a verdade e o starts_at é corrigido.
// Múltiplas datas no nome ("2, 9, 16 e 30 dez", "20-22/12") = evento
// recorrente/festival → não mexe (a data coletada já é uma sessão válida).
const MON_NAME = {
  janeiro: 1, jan: 1, fevereiro: 2, fev: 2, marco: 3, mar: 3, abril: 4, abr: 4,
  maio: 5, junho: 6, jun: 6, junio: 6, julho: 7, jul: 7, julio: 7,
  agosto: 8, ago: 8, setembro: 9, set: 9, outubro: 10, out: 10,
  novembro: 11, nov: 11, dezembro: 12, dez: 12, dic: 12, diciembre: 12,
};
const pad2 = n => String(n).padStart(2, '0');

export function titleEventDate(name) {
  const text = ' ' + (name || '') + ' ';
  const found = new Set();
  // "20-22/12", "20 a 22 dez", "1 e 15 dez" = range/lista, não data
  // única — o número antes do match entrega isso
  const inRangeOrList = i => /\d\s*(?:[-–]|a|e)\s*$/.test(text.slice(Math.max(0, i - 5), i));
  // dd/mm ou dd.mm (hífen fica de fora: "20-22/12" é range, não data)
  for (const m of text.matchAll(/(?<!\d)(\d{1,2})\s*[/.]\s*(\d{1,2})(?!\d)/g)) {
    if (inRangeOrList(m.index)) continue;
    let d = +m[1], mo = +m[2];
    if (mo > 12 && d <= 12) [d, mo] = [mo, d]; // proteção mm/dd
    if (d >= 1 && d <= 31 && mo >= 1 && mo <= 12) found.add(`${d}-${mo}`);
  }
  // dd de mês / dd/mês / dd mês — pt e es ("15 diciembre")
  for (const m of text.matchAll(/(?<!\d)(\d{1,2})\s*[/.]?\s*(?:de\s+|do\s+|da\s+)?(janeiro|fevereiro|mar[çc]o|abril|maio|junho|junio|julho|julio|agosto|setembro|outubro|novembro|dezembro|diciembre|jan|fev|mar|abr|jun|jul|ago|set|out|nov|dez|dic)\b/gi)) {
    if (inRangeOrList(m.index)) continue;
    const mo = MON_NAME[m[2].toLowerCase()];
    const d = +m[1];
    if (mo && d >= 1 && d <= 31) found.add(`${d}-${mo}`);
  }
  if (found.size !== 1) return null; // 0 ou várias datas = ambíguo
  const [d, mo] = [...found][0].split('-').map(Number);
  const t = todaySP();
  let y = +t.y;
  if (mo < +t.m || (mo === +t.m && d < +t.d)) y++; // já passou → ano que vem
  // data "mais de 10 meses no futuro" = na prática é do ano passado
  // ("15 diciembre" raspado em dezembro cairia daqui a 364 dias)
  if (Date.UTC(y, mo - 1, d) - Date.now() > 320 * 86400e3) y--;
  return { y, m: mo, d };
}

// 'YYYY-MM-DD' e 'HH:MM' de um ISO no fuso de Brasília
export function spDayKeyOf(iso) {
  const d = new Date(iso);
  if (isNaN(d)) return null;
  const p = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(d);
  const g = t => p.find(x => x.type === t)?.value;
  return `${g('year')}-${g('month')}-${g('day')}`;
}
function spHMOf(iso) {
  const d = new Date(iso);
  const p = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit', hour12: false
  }).formatToParts(d);
  const g = t => p.find(x => x.type === t)?.value;
  return `${g('hour')}:${g('minute')}`;
}

// Repara start_at/ends_at quando o título declara a data real.
// Mutação in-place no objeto do evento (upsert). Sem data no título
// ou data já batendo → intocado. Retorna o próprio evento.
export function sanitizeEventDates(e) {
  const td = titleEventDate(e.name);
  if (!td || !e.start_at) return e;
  if (isNaN(new Date(e.start_at).getTime())) return e;
  const tdKey = `${td.y}-${pad2(td.m)}-${pad2(td.d)}`;
  const sKey = spDayKeyOf(e.start_at);
  if (!sKey || sKey === tdKey) return e;
  const [hh, mm] = spHMOf(e.start_at).split(':');
  const ns = `${tdKey}T${hh}:${mm}:00-03:00`;
  const deltaDays = Math.round(
    (new Date(tdKey + 'T12:00:00-03:00') - new Date(sKey + 'T12:00:00-03:00')) / 86400e3);
  let ne = e.end_at;
  if (ne && !isNaN(new Date(ne).getTime())) {
    if (spDayKeyOf(ne) !== tdKey) {
      // fim em outro dia errado → desliza junto com o start
      ne = new Date(new Date(ne).getTime() + deltaDays * 86400e3).toISOString();
      // span absurda após realocação (>30h) = lixo da fonte → clamp 6h
      if (new Date(ne) - new Date(ns) > 30 * 3600e3)
        ne = new Date(new Date(ns).getTime() + 6 * 3600e3).toISOString();
    }
    // fim JÁ no dia do título (span podre tipo 15→18 com fim 18): mantém
  }
  e.start_at = ns;
  e.end_at = ne;
  return e;
}

// Evento de uma noite não dura 26h — span longa sem data no título é
// quase sempre lixo da fonte ("Casa del Burlesque" 15→16 = 26h).
// A exceção legítima é multi-dia de verdade: festival, turnê, feira,
// mês inteiro ("Partiu Mototour - Dezembro").
const MULTI_DAY_RE = /festival|feira|mostra|exposi|temporada|turn[eê]|tour|semana|carnaval|karnaval|janeiro|fevereiro|mar[çc]o|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro/i;

export function clampCrazySpan(e) {
  if (!e?.start_at || !e.end_at) return e;
  const sMs = new Date(e.start_at).getTime();
  const eMs = new Date(e.end_at).getTime();
  if (!isFinite(sMs) || !isFinite(eMs)) return e;
  if (eMs - sMs > 16 * 3600e3 && !MULTI_DAY_RE.test(e.name || ''))
    e.end_at = new Date(sMs + 10 * 3600e3).toISOString();
  return e;
}

// Rolebom: o startDate do JSON-LD é a data de PUBLICAÇÃO do anúncio
// (todos os eventos coletados no mesmo dia saem com o mesmo start),
// não a data do evento. O dia real está no nome ("SÁBADO 19/12",
// "20.12 BENZADEUS") ou, sem data no nome, no endDate.
function rolebomDates(ev, start, end) {
  const md = (ev.name || '').match(/(?<!\d)(\d{1,2})\s*[/.]\s*(\d{1,2})(?!\d)/);
  if (md) {
    let day = +md[1], mo = +md[2];
    if (mo > 12 && day <= 12) [day, mo] = [mo, day]; // segurança dd/mm
    if (day >= 1 && day <= 31 && mo >= 1 && mo <= 12) {
      const t = todaySP();
      let yr = +t.y;
      if (mo < +t.m || (mo === +t.m && day < +t.d)) yr++; // já passou → ano que vem
      const real = new Date(Date.UTC(yr, mo - 1, day, 15)); // ~meio-dia SP
      if (start) { // preserva o horário original, corrige só o dia
        const st = new Date(start);
        real.setUTCHours(st.getUTCHours(), st.getUTCMinutes(), 0, 0);
      }
      return { start: real, end };
    }
  }
  if (end && start && start.getTime() !== end.getTime()) {
    // sem data no nome: o dia do evento é o do endDate
    return { start: end, end };
  }
  return { start, end };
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

// COMEÇA hoje em America/Sao_Paulo (e ainda não acabou)?
// Mesma régua da leitura do /api/events: a data de início em SP é a que
// manda — festa que começou ontem e "vaza" pro hoje pelo ends_at é
// evento de ontem e não entra na coleta.
function startsTodaySP(startISO, endISO) {
  const { y, m, d } = todaySP();
  const todayKey = `${y}-${m}-${d}`;
  const s = startISO ? new Date(startISO) : null;
  if (!s || isNaN(s) || spDayKeyOf(startISO) !== todayKey) return false;
  const e = endISO ? new Date(endISO) : s;
  return !e || isNaN(e) || e >= new Date();
}

// ---------- Sympla nacional ----------
// A Sympla migrou pra React Router: /eventos.data?city=all&page=N devolve
// a base inteira (~15k eventos) com {id,title,path,location:"Cidade, UF",
// startsAt,endsAt}. Pagina até passar de hoje; detalhe de cada evento de
// hoje vem do hydration da página (venue + coords exatas), com cache
// eterno em event_detail — sem cache seriam ~200 fetches a cada 30min.
async function collectSympla(cityParam = 'all') {
  const { y, m, d } = todaySP();
  const dayStart = new Date(`${y}-${m}-${d}T00:00:00-03:00`);
  const dayEnd = dayStart.getTime() + 86400e3;
  const items = [];
  for (let page = 1; page <= 15; page++) {
    const json = await fetchText(`https://www.sympla.com.br/eventos.data?city=${cityParam}&page=${page}`, 15000, BROWSER_UA);
    const ev = symplaEventsData(symplaDecode(JSON.parse(json)));
    if (!ev?.items?.length) break;
    items.push(...ev.items);
    // ordenado por data: o startsAt mais antigo da página já passou de
    // hoje → não tem mais evento de hoje adiante
    const oldest = Math.min(...ev.items.map(i => (i.startsAt || Infinity) * 1000));
    if (oldest > dayEnd || !ev.hasMore) break;
  }
  // só os que COMEÇAM hoje (data SP do startsAt — mesma régua da
  // leitura do /api/events) + veto barato no título ANTES do fetch de
  // detalhe (museu/circo/congresso morre aqui sem gastar request)
  const todayKey = `${y}-${m}-${d}`;
  const today = items.filter(i => {
    const s = i.startsAt ? i.startsAt * 1000 : null;
    const e = i.endsAt ? i.endsAt * 1000 : s;
    if (!s || spDayKeyOf(new Date(s).toISOString()) !== todayKey) return false;
    if (e < Date.now()) return false;
    const t = `${i.title || ''} ${i.location || ''}`;
    return !RELIGIOUS_VETO.test(t) && !NON_PARTY_VETO.test(t);
  });
  console.log(`📅 sympla: ${items.length} listados, ${today.length} de hoje candidatos`);
  const rows = await mapPool(today, CONCURRENCY, async (i) => {
    try {
      const det = await symplaDetail(i.id, i.path);
      const name = (det?.name || i.title || '').slice(0, 140);
      if (!name) return null;
      const desc = det?.description || '';
      const venueTxt = det?.venue || i.location || '';
      const cityLabel = det?.city ? `${det.city}${det.state ? ', ' + det.state : ''}` : (i.location || '');
      const text = `${name} ${desc} ${venueTxt} ${i.location || ''}`;
      const geo = await catalogGeoNat(name, venueTxt, det?.lat, det?.lng, cityLabel);
      if (!geo) return null;
      let sIso = det?.start_at || (i.startsAt ? new Date(i.startsAt * 1000).toISOString() : null);
      let eIso = det?.end_at || (i.endsAt ? new Date(i.endsAt * 1000).toISOString() : null);
      // Sympla às vezes manda "2026-12-07 11:46:00" (espaço, hora local)
      // — new Date() parseia como UTC e escorrega 3h. Normaliza pra ISO.
      const normISO = v => {
        if (typeof v !== 'string') return v;
        const m = v.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2})?)$/);
        return m ? `${m[1]}T${m[2]}-03:00` : v;
      };
      sIso = normISO(sIso); eIso = normISO(eIso);
      const sT = sIso ? new Date(sIso).getTime() : NaN;
      const eT = eIso ? new Date(eIso).getTime() : sT;
      if (isFinite(sT) && isFinite(eT)) {
        const span = eT - sT;
        // fonte às vezes manda data podre ("Brasil + pagode" com fim em
        // 2036, aniversário de 1 mês) — evento que "dura" >30 dias não é
        // agenda de hoje, é sujeira que polui o mapa todo dia. Clampa.
        if (span > 30 * 86400e3) {
          eIso = new Date(sT + 2 * 86400e3).toISOString();
        } else if (span > 4 * 86400e3 && !/festival|rock in rio|tomorrowland|lollapalooza|uni[aã]o|bienal|expo|feira livre/i.test(text)) {
          // span de 4+ dias em evento de festa = data podre (start de
          // vendas/sessão errada) — o dia REAL é o FIM. Vira evento de
          // ~6h terminando no ends_at; sem isso ele polui o mapa por
          // semanas ("Virada de 2027" aparecia desde 07/dez).
          sIso = new Date(eT - 6 * 3600e3).toISOString();
          eIso = new Date(eT).toISOString();
        }
      }
      return {
        id: `sympla-${i.id}`, name, description: desc, source: 'sympla',
        category: eventCategory(text),
        start_at: sIso, end_at: eIso && eIso !== sIso ? eIso : null,
        lat: geo.lat, lng: geo.lng, radius_m: eventRadius(name, desc),
        geo_fallback: geo.fallback ? 1 : 0,
        url: i.path || `https://www.sympla.com.br/evento/x/${i.id}`,
        venue: venueTxt.slice(0, 200), trusted: geo.trusted
      };
    } catch { return null; }
  });
  const ok = rows.filter(Boolean);
  console.log(`📅 sympla: ${ok.length} eventos de hoje coletados`);
  return ok;
}

// ---------- Ingresse (API pública de busca — todos os dias) ----------
// event-search.ingresse.com/{companyId} — companyId=1 é a Ingresse.
// Cloudflare exige UA de browser; Node fetch com headers passa.
// state= aceita qualquer UF — loop nos 27 estados cobre o país todo.
const BR_UFS = ['ac','al','am','ap','ba','ce','df','es','go','ma','mt','ms','mg','pa','pb','pr','pe','pi','rj','rn','rs','ro','rr','sc','sp','se','to'];
const UF_NAMES = { ac:'AC',al:'AL',am:'AM',ap:'AP',ba:'BA',ce:'CE',df:'DF',es:'ES',go:'GO',ma:'MA',mt:'MT',ms:'MS',mg:'MG',pa:'PA',pb:'PB',pr:'PR',pe:'PE',pi:'PI',rj:'RJ',rn:'RN',rs:'RS',ro:'RO',rr:'RR',sc:'SC',sp:'SP',se:'SE',to:'TO' };

const normCity = s => (s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

async function collectIngresseState(state, cityName = null) {
  const want = cityName ? normCity(cityName) : null;
  const rows = [];
  for (let offset = 0; offset < 400; offset += 100) {
    const url = `https://event-search.ingresse.com/1?state=${state}&size=100&from=now-2d&to=now+120d&offset=${offset}`;
    const r = await fetch(url, {
      headers: { ...BROWSER_UA, Accept: 'application/json' },
      signal: AbortSignal.timeout(15000)
    });
    if (!r.ok) throw new Error(`ingresse ${state} HTTP ${r.status}`);
    const d = await r.json();
    const hits = d?.data?.hits || [];
    for (const h of hits) {
      const s = h._source || {};
      const place = s.place || {};
      if ((place.state || '').toUpperCase() !== state.toUpperCase()) continue;
      // coleta por cidade: place.city tem que bater com a cidade do usuário
      if (want) {
        const got = normCity(place.city || '');
        if (got !== want && !(want.length > 3 && got.includes(want))) continue;
      }
      const lat = parseFloat(place.latitude), lng = parseFloat(place.longitude);
      const sessions = (s.sessions || []).filter(x => x?.dateTime);
      if (!sessions.length) continue;
      const start = sessions[0].dateTime;
      const end = sessions[sessions.length - 1].dateTime;
      const desc = (s.description || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 500);
      const cats = (s.categories || []).map(c => c?.name || c || '').join(' ');
      const text = `${s.title || ''} ${desc} ${cats}`;
      const venueTxt = place.name || `${place.city || ''} - ${place.state || ''}`;
      const cityLabel = place.city ? `${place.city}, ${UF_NAMES[state] || state.toUpperCase()}` : null;
      const geo = await catalogGeoNat(s.title, venueTxt, lat, lng, cityLabel);
      if (!geo) continue;
      rows.push({
        id: `ingresse-${s.id}`, name: (s.title || '').slice(0, 140), description: desc,
        category: eventCategory(text),
        start_at: start, end_at: end !== start ? end : null,
        lat: geo.lat, lng: geo.lng, radius_m: eventRadius(s.title, desc),
        geo_fallback: geo.fallback ? 1 : 0,
        url: s.slug ? `https://www.ingresse.com/${s.slug}` : 'https://www.ingresse.com',
        venue: venueTxt.slice(0, 200),
        source: 'ingresse', trusted: geo.trusted
      });
    }
    if (hits.length < 100) break;
  }
  return rows;
}

async function collectIngresse() {
  const rows = [];
  for (const st of BR_UFS) {
    try { rows.push(...await collectIngresseState(st)); }
    catch (e) { console.error(`events ingresse ${st}:`, e.message); }
  }
  console.log(`📅 ingresse: ${rows.length} eventos (todos os dias, ${BR_UFS.length} estados)`);
  return rows;
}

// ---------- Bilheteria Digital (todos os dias) ----------
// /DF lista os eventos do estado server-side; cada página tem coords
// exatas (input hidden "coordenadas"), data, horário e local.
const BD_STATIC = new Set([
  'assessoria-imprensa', 'atendimento', 'login', 'busca', 'carrinho',
  'conta', 'politica-privacidade', 'termos-uso', 'quem-somos',
  'nossas-lojas', 'produtor', 'midia-kit', 'app', 'esqueci-senha'
]);
const MES_PT = { jan: 1, fev: 2, mar: 3, abr: 4, mai: 5, jun: 6, jul: 7, ago: 8, set: 9, out: 10, nov: 11, dez: 12 };

async function collectBilheteria() {
  // a listagem é o gargalo único — 1 retry cobre falha transitória do CF
  let html = null;
  for (let i = 0; i < 2 && !html; i++) {
    try { html = await fetchText('https://www.bilheteriadigital.com/DF', 15000, BROWSER_UA); }
    catch (e) { if (i === 1) throw e; await new Promise(r => setTimeout(r, 3000)); }
  }
  const slugs = [...new Set(
    [...html.matchAll(/box-li-evento">\s*<a href="(\/[^"]+)"/g)].map(m => m[1].slice(1))
  )].filter(s => s && !BD_STATIC.has(s) && !s.includes('/'));
  const rows = await mapPool(slugs, CONCURRENCY, async (slug) => {
    const page = await fetchText(`https://www.bilheteriadigital.com/${slug}`, 8000, BROWSER_UA);
    const name = (page.match(/<h1 class="title">([^<]+)<\/h1>/) || [])[1]?.trim();
    if (!name) return null;
    // campo "coordenadas" da página: quando o local é "A definir" a
    // ticketeira manda o pin da sede (já apareceu na Bahia/Fortaleza)
    // — catalogGeo valida contra o DF e re-geocodifica se preciso
    const coords = page.match(/name='coordenadas'[^>]*value='(-?[\d.]+),(-?[\d.]+)'/);
    const lat = coords ? parseFloat(coords[1]) : NaN;
    const lng = coords ? parseFloat(coords[2]) : NaN;
    // data: <span class="data">09</span><span class="mes">Dez</span>
    const dia = parseInt((page.match(/<span class="data">(\d+)<\/span>/) || [])[1]);
    const mesAb = ((page.match(/<span class="mes">(\w+)<\/span>/) || [])[1] || '').slice(0, 3).toLowerCase();
    const mes = MES_PT[mesAb];
    if (!dia || !mes) return null;
    // horário: "Quarta às 19:00" (ou "19h")
    const horaTxt = (page.match(/topo-dia-hora[^>]*>([^<]+)</) || [])[1] || '';
    const hm = horaTxt.match(/(\d{1,2})\s*(?::|h\s*)?(\d{2})?/);
    const hh = hm ? parseInt(hm[1]) : 20, mm = hm && hm[2] ? parseInt(hm[2]) : 0;
    // ano: se a data já passou em SP, é ano que vem ("Fevereiro" listado
    // em dezembro é do ano seguinte)
    const now = new Date();
    const spYear = parseInt(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric' }).format(now));
    let year = spYear;
    const guess = new Date(Date.UTC(year, mes - 1, dia));
    if (guess.getTime() < now.getTime() - 2 * 86400e3) year++;
    const pad = n => String(n).padStart(2, '0');
    const start_at = `${year}-${pad(mes)}-${pad(dia)}T${pad(hh)}:${pad(mm)}:00-03:00`;
    // local: primeiro <span class="small"> dentro do h3.textinfo
    const venue = ((page.match(/<h3 class="textinfo">[\s\S]*?<span class="small"[^>]*>([^<]+)<\/span>/) || [])[1] || '').trim();
    // descrição: bloco "informacoes-adicionais-evento" (traz line-up etc.)
    const descBlock = (page.match(/bloco-informacoes-evento[^>]*>([\s\S]*?)<\/div>\s*<\/div>/) || [])[1] || '';
    const description = descBlock.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ' ')
      .replace(/[ \t]+/g, ' ').replace(/\n\s+/g, '\n').trim().slice(0, 500);
    const text = `${name} ${description} ${venue}`;
    const geo = await catalogGeo(name, venue, lat, lng);
    if (!geo) return null;
    return {
      id: `bd-${slug}`, name: name.slice(0, 140), description,
      category: eventCategory(text),
      start_at, end_at: null, // bilheteria não informa fim: leitor assume +6h (regra padrão)
      lat: geo.lat, lng: geo.lng, radius_m: eventRadius(name, description),
      geo_fallback: geo.fallback ? 1 : 0,
      url: `https://www.bilheteriadigital.com/${slug}`,
      venue: (venue || 'Brasília - DF').slice(0, 200), source: 'bilheteria', trusted: geo.trusted
    };
  });
  const ok = rows.filter(Boolean);
  console.log(`📅 bilheteria: ${slugs.length} eventos no DF, ${ok.length} coletados`);
  return ok;
}

// ---------- Meu Bilhete (API pública do Acesso Fácil) ----------
// api.acessofacil.com/v2 é o backend white-label do meubilhete — os
// tokens de acesso ficam públicos no /api/config do site (é o que o
// próprio front usa). /event/public lista todos os eventos do país;
// /event/public/{id} traz a descrição completa. Sem lat/lng — vai por
// catalogGeo como Bilheteria.
const MB_SITE = 'https://www.meubilhete.com.br';

async function mbHeaders() {
  const cfg = await (await fetch(`${MB_SITE}/api/config`, {
    headers: BROWSER_UA, signal: AbortSignal.timeout(10000)
  })).json();
  return {
    ...BROWSER_UA, Accept: 'application/json',
    'x-company-id': cfg.apiCompanyId,
    'x-access-token': cfg.apiAccessToken,
    'x-access-pdv': cfg.apiAccessPdv
  };
}

async function collectMeuBilhete() {
  const headers = await mbHeaders();
  const r = await fetch('https://api.acessofacil.com/v2/event/public', {
    headers, signal: AbortSignal.timeout(15000)
  });
  if (!r.ok) throw new Error(`meubilhete HTTP ${r.status}`);
  const list = ((await r.json()).result || [])
    .filter(e => (e.uf || '').toUpperCase() === 'DF' && e.status === 'Scheduled');
  const rows = await mapPool(list, CONCURRENCY, async (e) => {
    let description = '', ev = e;
    try {
      const dr = await fetch(`https://api.acessofacil.com/v2/event/public/${e.id}`, {
        headers, signal: AbortSignal.timeout(8000)
      });
      ev = ((await dr.json()).result || [])[0] || e;
      description = (ev.description || '').replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 500);
    } catch { /* sem detalhe */ }
    const text = `${e.name} ${description} ${e.address || ''} ${(e.tags || []).map(t => t.tag || '').join(' ')}`;
    const venueTxt = [ev.address, ev.city].filter(Boolean).join(', ');
    const geo = await catalogGeo(e.name, venueTxt, NaN, NaN);
    if (!geo) return null;
    const slug = (e.slugs || []).find(s => typeof s === 'string' && !s.startsWith('http'));
    return {
      id: `mb-${e.id}`, name: (e.name || '').slice(0, 140), description,
      category: eventCategory(text),
      start_at: e.startDate || ev.startDate || null, end_at: e.endDate || ev.endDate || null,
      lat: geo.lat, lng: geo.lng, radius_m: eventRadius(e.name, description),
      geo_fallback: geo.fallback ? 1 : 0,
      url: e.redirectToExternalLink || (slug ? `${MB_SITE}/${slug}` : MB_SITE),
      venue: venueTxt.slice(0, 200), source: 'meubilhete', trusted: geo.trusted
    };
  });
  console.log(`📅 meubilhete: ${list.length} eventos no DF`);
  return rows.filter(Boolean);
}

// ---------- Funwave (funwave.com.br — WP/JetEngine, schema.org Event) ----------
// A home lista ~40 eventos de várias cidades do Brasil; cada página tem
// JSON-LD Event com nome/descrição/data/local (sem lat/lng). Coletamos
// todos — o funil padrão (foreignVenue + geocoder ancorado no DF) filtra.
function funwaveEvent(html) {
  for (const m of html.matchAll(/<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)) {
    try {
      const data = JSON.parse(m[1]);
      const graph = Array.isArray(data?.['@graph']) ? data['@graph'] : [data];
      for (const node of graph) {
        if (node?.['@type'] !== 'Event') continue;
        // location vem malformado: [[], {Place}] — pega o objeto Place
        // de verdade (o [] vazio também é typeof 'object', por isso
        // filtra por @type/name em vez de só typeof)
        const loc = node.location;
        const place = Array.isArray(loc)
          ? loc.find(x => x && typeof x === 'object' && !Array.isArray(x) && (x['@type'] || x.name))
          : loc;
        const venue = place?.name || (typeof loc === 'string' ? loc : '');
        return {
          name: node.name || '',
          description: node.description || '',
          start_at: node.startDate || null,
          end_at: node.endDate || null,
          venue: String(venue || ''),
          url: node.url || null,
        };
      }
    } catch {}
  }
  return null;
}

async function collectFunwave() {
  const html = await fetchText('https://funwave.com.br', 15000);
  const slugs = [...new Set(
    [...html.matchAll(/href="https:\/\/funwave\.com\.br\/eventos\/([a-z0-9\-]+)\/"/g)].map(m => m[1])
  )];
  const rows = await mapPool(slugs, CONCURRENCY, async (slug) => {
    try {
      const page = await fetchText(`https://funwave.com.br/eventos/${slug}/`, 10000);
      const ev = funwaveEvent(page);
      if (!ev?.name || !ev.start_at) return null;
      const desc = (ev.description || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 500);
      const venueTxt = ev.venue || '';
      // Funwave é nacional: sem filtro de estado/cidade — a coordenada
      // (ou o centro da cidade detectada) decide onde o evento aparece.
      // Quem está no DF não vê evento de SC; quem está em SC vê.
      const geo = await catalogGeoNat(ev.name, venueTxt, null, null, null);
      if (!geo) return null;
      return {
        id: `funwave-${slug}`, name: ev.name.slice(0, 140), description: desc,
        source: 'funwave', category: eventCategory(`${ev.name} ${desc} ${venueTxt}`),
        start_at: ev.start_at, end_at: ev.end_at,
        lat: geo.lat, lng: geo.lng, radius_m: eventRadius(ev.name, desc),
        geo_fallback: geo.fallback ? 1 : 0,
        url: ev.url || `https://funwave.com.br/eventos/${slug}/`,
        venue: venueTxt.slice(0, 200), trusted: geo.trusted
      };
    } catch { return null; }
  });
  const ok = rows.filter(Boolean);
  console.log(`📅 funwave: ${slugs.length} eventos na home, ${ok.length} coletados`);
  return ok;
}

// ---------- Uhuu (uhuu.com — ticketeira nacional) ----------
// A home lista ~280 cards de eventos de todo o Brasil com dados inline
// no gtag: sku, nome, data DD/MM/YYYY, hora, venue, cidade e UF. Só os
// que COMEÇAM hoje (SP) viram candidatos; pra esses a página de detalhe
// entrega coordenada EXATA (link do Google Maps) + descrição + categoria.
const uhuuEntity = s => String(s || '')
  .replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'")
  .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/\\u0026/g, '&').replace(/\\\//g, '/').trim();

function uhuuCards(html) {
  // url por sku: <a id="portal-card-event-16798-link" href="...">
  const urls = {};
  for (const m of html.matchAll(/id="portal-card-event-(\d+)-link"\s+href="([^"]+)"/g))
    urls[m[1]] = m[2];
  const out = [];
  // dados completos no gtag de cada card
  const seen = new Set();
  for (const m of html.matchAll(/items:\s*\[\{\s*sku:\s*'(\d+)'[^}]*?item_name:\s*'((?:[^'\\]|\\.)*)'[^}]*?event_date:\s*'(\d{2}\/\d{2}\/\d{4})'[^}]*?event_hour:\s*'(\d{2}:\d{2})'[^}]*?local_nome:\s*'((?:[^'\\]|\\.)*)'[^}]*?local_cidade:\s*'((?:[^'\\]|\\.)*)'[^}]*?local_uf:\s*'([A-Z]{2})'/g)) {
    const [, sku, name, date, hour, venue, city, uf] = m;
    if (seen.has(sku)) continue; // mesmo evento em 2 cards (mobile+desktop)
    seen.add(sku);
    out.push({ sku, name: uhuuEntity(name), venue: uhuuEntity(venue),
      city: uhuuEntity(city), uf, date, hour,
      url: urls[sku] || `https://uhuu.com/evento/${uf.toLowerCase()}/${city.toLowerCase().replace(/\s+/g, '-')}/x-${sku}` });
  }
  return out;
}

function uhuuDetail(html) {
  const title = html.match(/<h1[^>]*class="[^"]*event-title[^"]*"[^>]*>([\s\S]*?)<\/h1>/)?.[1];
  const cat = html.match(/<span class="event-category">([^<]+)<\/span>/)?.[1];
  // coordenada exata no link "Ver localização" do Google Maps
  const coord = html.match(/google\.com\/maps\/place\/( -?\d+\.\d+),(-?\d+\.\d+)/)
    || html.match(/google\.com\/maps\/place\/(-?\d+\.\d+),(-?\d+\.\d+)/);
  const sobre = html.match(/tabs-content-item sobre[^>]*>([\s\S]*?)(?:<div class="tabs-content-item|<\/section>)/);
  const desc = sobre ? sobre[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 500) : '';
  return {
    name: title ? uhuuEntity(title.replace(/<[^>]+>/g, '')) : null,
    category: cat ? uhuuEntity(cat) : null,
    lat: coord ? parseFloat(coord[1].trim()) : null,
    lng: coord ? parseFloat(coord[2]) : null,
    desc,
  };
}

async function collectUhuu() {
  const html = await fetchText('https://uhuu.com.br/', 20000, BROWSER_UA);
  const cards = uhuuCards(html);
  // card → ISO SP: "DD/MM/YYYY" + "HH:MM" (-03:00 fixo, SP sem horário de verão)
  const rows = cards.map(c => {
    const [dd, mm, yy] = c.date.split('/');
    const start_at = `${yy}-${mm}-${dd}T${c.hour}:00-03:00`;
    return { ...c, start_at };
  }).filter(c => startsTodaySP(c.start_at, null));
  if (!rows.length) { console.log(`📅 uhuu: ${cards.length} cards, 0 de hoje`); return []; }
  const out = await mapPool(rows, CONCURRENCY, async (c) => {
    try {
      const page = await detailText('uhuu-' + c.sku, c.url);
      const d = page ? uhuuDetail(page) : null;
      if (!d?.name) return null;
      const name = d.name.slice(0, 140);
      const desc = d.desc || '';
      const venueTxt = c.venue || '';
      const text = `${name} ${desc} ${venueTxt} ${c.city}`;
      // sem coordenada na página → geocoda pelo texto (venue+cidade)
      let lat = d.lat, lng = d.lng, fallback = 0, trusted = false;
      if (!(typeof lat === 'number' && typeof lng === 'number' && Number.isFinite(lat))) {
        const g = await catalogGeoNat(name, `${venueTxt} ${c.city}/${c.uf}`, null, null, `${c.city}, ${c.uf}`);
        if (!g) return null;
        lat = g.lat; lng = g.lng; fallback = g.fallback ? 1 : 0; trusted = !!g.trusted;
      } else trusted = true;
      return {
        id: `uhuu-${c.sku}`, name, description: desc,
        source: 'uhuu', category: eventCategory(text),
        start_at: c.start_at, end_at: null,
        lat, lng, radius_m: eventRadius(name, desc),
        geo_fallback: fallback,
        url: c.url, venue: venueTxt.slice(0, 200), trusted
      };
    } catch { return null; }
  });
  const ok = out.filter(Boolean);
  console.log(`📅 uhuu: ${cards.length} cards, ${ok.length} eventos de hoje`);
  return ok;
}

// ---------- Sympla nacional (React Router single-fetch) ----------
// /eventos.data?city=all&page=N devolve TODA a base da Sympla (~15k
// eventos) num JSON "flattened": array denso onde objetos usam chaves
// "_N" (índice da chave no array) e valores inteiros (índice do valor).
// Decodifica pra estrutura normal {items:[{id,title,path,location,
// startsAt,...}]}.
function symplaDecode(flat) {
  const val = (v) => {
    if (typeof v === 'number') {
      if (v < 0) return undefined; // sentinela do formato (undefined/hole)
      return elem(flat[v]);
    }
    if (typeof v === 'string' && v[0] === '_' && /^\d+$/.test(v.slice(1))) {
      return elem(flat[+v.slice(1)]);
    }
    return v;
  };
  const elem = (x) => {
    if (Array.isArray(x)) return x.map(val);
    if (x && typeof x === 'object') {
      const o = {};
      for (const [k, vv] of Object.entries(x)) {
        const key = (typeof k === 'string' && k[0] === '_' && /^\d+$/.test(k.slice(1)))
          ? flat[+k.slice(1)] : k;
        const value = val(vv);
        if (value !== undefined) o[key] = value;
      }
      return o;
    }
    return x;
  };
  return elem(flat[0]);
}

// acha o objeto {items,total,page,...} dentro do payload decodificado
function symplaEventsData(decoded) {
  let found = null;
  const walk = (x, depth) => {
    if (found || depth > 8 || !x || typeof x !== 'object') return;
    if (Array.isArray(x)) { for (const i of x) walk(i, depth + 1); return; }
    if (Array.isArray(x.items) && typeof x.total === 'number') { found = x; return; }
    for (const v of Object.values(x)) walk(v, depth + 1);
  };
  walk(decoded, 0);
  return found;
}

// centro da cidade/município — fallback de pin quando a fonte não traz
// coords de venue. Cache em city_geo (label normalizado → lat/lng) com
// Nominatim como geocoder de cidade (1x por cidade, pra sempre).
async function cityGeo(label) {
  const key = (label || '').toLowerCase().replace(/\s+/g, ' ').trim();
  if (!key) return null;
  if (geoCache.has('city:' + key)) return geoCache.get('city:' + key);
  try {
    const row = await db.prepare('SELECT lat,lng FROM city_geo WHERE label=?').get(key);
    if (row) { const r = { lat: row.lat, lng: row.lng }; geoCache.set('city:' + key, r); return r; }
  } catch { /* tabela pode não existir ainda */ }
  try {
    const rs = await enqueueGeo(() => geocodeQuery(`${label}, Brasil`));
    const ok = (rs || []).find(r => inBrazil(r.lat, r.lng));
    if (ok) {
      const r = { lat: ok.lat, lng: ok.lng };
      geoCache.set('city:' + key, r);
      try {
        await db.prepare(`CREATE TABLE IF NOT EXISTS city_geo (label TEXT PRIMARY KEY, lat REAL, lng REAL)`).run();
        await db.prepare('INSERT OR REPLACE INTO city_geo (label,lat,lng) VALUES (?,?,?)').run(key, ok.lat, ok.lng);
      } catch {}
      return r;
    }
  } catch {}
  geoCache.set('city:' + key, null);
  return null;
}

// detail pages da Sympla ficam em cache eterno — o venue/geo de um
// evento não muda; sem isso cada refresh de 30min re-baixaria ~200
// páginas e a Sympla derrubaria a gente por rate-limit
async function symplaDetail(id, path) {
  const ck = 'sympla:' + id;
  if (detailCache.has(ck)) return detailCache.get(ck);
  let out = null;
  try {
    const row = await db.prepare('SELECT payload FROM event_detail WHERE id=?').get(ck);
    if (row) out = JSON.parse(row.payload);
  } catch {}
  if (!out) {
    try {
      // o atalho /evento/x/{id} dá 404 pra ids "d-..." — a URL real é o
      // path do listing (/evento/slug/3673484) e é ela que traz o
      // hydration com eventsAddress.geolocation (coords EXATAS do venue)
      const url = path
        ? (path.startsWith('http') ? path : `https://www.sympla.com.br${path}`)
        : `https://www.sympla.com.br/evento/x/${id}`;
      const html = await fetchText(url, 10000, BROWSER_UA);
      out = parseSymplaDetail(html);
      try {
        await db.prepare(`CREATE TABLE IF NOT EXISTS event_detail (id TEXT PRIMARY KEY, payload TEXT, fetched_at TEXT)`).run();
        await db.prepare('INSERT OR REPLACE INTO event_detail (id,payload,fetched_at) VALUES (?,?,datetime(\'now\'))').run(ck, JSON.stringify(out));
      } catch {}
    } catch { out = null; }
  }
  detailCache.set(ck, out);
  return out;
}
const detailCache = new Map();

function parseSymplaDetail(html) {
  const i = html.indexOf('"eventHydration"');
  if (i < 0) return null;
  const j = html.indexOf('{', i);
  let depth = 0, end = -1;
  for (let k = j; k < html.length; k++) {
    const c = html[k];
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) { end = k + 1; break; } }
  }
  if (end < 0) return null;
  try {
    const d = JSON.parse(html.slice(j, end));
    const ev = d?.event || {};
    const a = ev.eventsAddress || {};
    const g = a.geolocation || {};
    const lat = parseFloat(g.latitude), lng = parseFloat(g.longitude);
    const desc = (ev.detail || ev.strippedDetail || ev.details || '')
      .replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 500);
    const venueParts = [a.name, a.address, a.addressNum, a.neighborhood, a.city, a.state]
      .map(x => (x || '').trim()).filter(Boolean);
    return {
      name: ev.name || '', description: desc,
      venue: venueParts.join(', ').slice(0, 200),
      city: a.city || '', state: a.state || '',
      lat: Number.isFinite(lat) ? lat : null,
      lng: Number.isFinite(lng) ? lng : null,
      start_at: ev.startDate || null, end_at: ev.endDate || null,
    };
  } catch { return null; }
}

// ---------- cidades locais (coleta sob demanda por localização) ----------
// Em vez de varrer o país inteiro, o app registra a cidade do usuário
// (reverse geocode do GPS ao abrir) e a coleta passa a mirar SÓ as
// cidades com gente usando o app:
//   • Sympla  → /eventos.data?city={slug}-{uf} (API filtra por cidade)
//   • Rolebom → /pt-br/{slug}/calendar — agrega os sites de festa da
//     cidade (é o "descobridor" de fontes locais)
//   • Ingresse→ API de busca por estado + filtro place.city
// O catálogo multi-dia (Ingresse/Bilheteria/MeuBilhete/Funwave) continua
// nacional — é o que cobre eventos que esses sites não têm.
const slugify = s => (s || '').normalize('NFD').replace(/[̀-ͯ]/g, '')
  .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

let localTablesReady = null;
async function ensureLocalTables() {
  if (!localTablesReady) localTablesReady = (async () => {
    await db.exec(`
      CREATE TABLE IF NOT EXISTS local_cities (
        city_key TEXT PRIMARY KEY, name TEXT, uf TEXT,
        sympla_slug TEXT, rolebom_slug TEXT,
        lat REAL, lng REAL, last_collect TEXT
      );
      CREATE TABLE IF NOT EXISTS geo_reverse (
        key TEXT PRIMARY KEY, name TEXT, uf TEXT, lat REAL, lng REAL
      )`);
    const cols = await db.prepare('PRAGMA table_info(scheduled_events)').all();
    if (!cols.some(c => c.name === 'city')) {
      await db.exec(`ALTER TABLE scheduled_events ADD COLUMN city TEXT DEFAULT ''`);
    }
    const lc = await db.prepare('PRAGMA table_info(local_cities)').all();
    if (!lc.some(c => c.name === 'last_seen')) {
      // last_seen = ÚLTIMA ATIVIDADE real (alguém abriu o app nessa
      // cidade). last_collect é renovado pela própria coleta agendada
      // — filtrar por ele nunca expirava cidade nenhuma
      await db.exec(`ALTER TABLE local_cities ADD COLUMN last_seen TEXT`);
      await db.exec(`UPDATE local_cities SET last_seen=last_collect`);
    }
    // cidade sem atividade há 7 dias sai de vez — a próxima visita
    // registra de novo pelo /api/local-events
    await db.exec(`DELETE FROM local_cities WHERE COALESCE(last_seen,last_collect) < datetime('now','-7 days')`);
    await mergeNearbyCities();
  })().catch(e => { localTablesReady = null; throw e; });
  return localTablesReady;
}

// Cidades a menos de 60km são o MESMO mercado de eventos (Grande
// Goiânia, Grande SP, região metropolitana). Sem o merge, cada distrito
// que o GPS visita virava uma "cidade" e o job rodava pra todas ao
// mesmo tempo. Funde o par mais próximo: vence quem tem mais eventos
// na agenda; os eventos do perdedor passam pro vencedor.
async function mergeNearbyCities() {
  for (let round = 0; round < 12; round++) {
    const rows = await db.prepare('SELECT city_key,name,lat,lng FROM local_cities').all();
    let pair = null;
    for (let i = 0; i < rows.length && !pair; i++) {
      for (let j = i + 1; j < rows.length; j++) {
        if (haversineM(rows[i].lat, rows[i].lng, rows[j].lat, rows[j].lng) <= 60000) {
          pair = [rows[i], rows[j]]; break;
        }
      }
    }
    if (!pair) return;
    const [a, b] = pair;
    const ca = (await db.prepare('SELECT COUNT(*) c FROM scheduled_events WHERE city=?').get(a.city_key))?.c || 0;
    const cb = (await db.prepare('SELECT COUNT(*) c FROM scheduled_events WHERE city=?').get(b.city_key))?.c || 0;
    const win = cb > ca ? b : a, lose = win === a ? b : a;
    await db.prepare('UPDATE scheduled_events SET city=? WHERE city=?').run(win.city_key, lose.city_key);
    await db.prepare('DELETE FROM local_cities WHERE city_key=?').run(lose.city_key);
    console.log(`📍 cidades fundidas: ${lose.city_key} → ${win.city_key} (mesma região)`);
  }
}

// GPS → cidade/UF via Nominatim reverse (zoom 10 = nível municipal).
// nome do estado (OSM/Photon) → sigla — para o fallback sem ISO3166
const normState = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim();
const STATE_NAME_TO_UF = Object.fromEntries(
  Object.entries({
    'acre':'ac','alagoas':'al','amapá':'ap','amazonas':'am','bahia':'ba',
    'ceará':'ce','distrito federal':'df','espírito santo':'es','goiás':'go',
    'maranhão':'ma','mato grosso':'mt','mato grosso do sul':'ms',
    'minas gerais':'mg','pará':'pa','paraíba':'pb','paraná':'pr',
    'pernambuco':'pe','piauí':'pi','rio de janeiro':'rj',
    'rio grande do norte':'rn','rio grande do sul':'rs','rondônia':'ro',
    'roraima':'rr','santa catarina':'sc','são paulo':'sp','sergipe':'se',
    'tocantins':'to',
  }).map(([n, uf]) => [normState(n), uf])
);

// Cache por ~1km em geo_reverse — app abre o tempo todo.
// Nominatim dá timeout seguido em datacenter (já vimos no log) —
// 2 tentativas + fallback Photon. Sem cidade resolvida o app ficava
// sem job/barra/eventos locais ("não carrega nada").
async function reverseCity(lat, lng) {
  const key = `${lat.toFixed(2)},${lng.toFixed(2)}`;
  const cacheOut = async (name, uf, la, lo) => {
    const out = cityFrom(name, uf, la, lo);
    try {
      await db.prepare('INSERT OR REPLACE INTO geo_reverse (key,name,uf,lat,lng) VALUES (?,?,?,?,?)')
        .run(key, name, uf, la, lo);
    } catch {}
    return out;
  };
  try {
    const row = await db.prepare('SELECT name,uf,lat,lng FROM geo_reverse WHERE key=?').get(key);
    if (row?.name && row?.uf) return cityFrom(row.name, row.uf, row.lat, row.lng);
  } catch {}
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const j = await fetchText(
        `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lng}&zoom=10&accept-language=pt-BR`,
        8000);
      const a = JSON.parse(j)?.address || {};
      // municipality é o nível certo (SP/RJ/BH retornam nele); city/town
      // podem ser bairro ("Plano Piloto" no DF) — só entram de fallback
      let name = a.municipality || a.city || a.town || a.village || '';
      const iso = a['ISO3166-2-lvl4'] || '';
      const uf = iso.includes('-') ? iso.split('-')[1].toLowerCase() : '';
      // DF não tem municípios: as fontes indexam tudo como "Brasília"
      // (rolebom.com/pt-br/brasilia, sympla brasilia-df) — "Plano Piloto"
      // e cia. são regiões administrativas, não cidades de evento
      if (uf === 'df') name = 'Brasília';
      if (name && UF_NAMES[uf]) return cacheOut(name, uf, lat, lng);
      break; // respondeu mas sem cidade — Photon pode ter
    } catch (e) {
      console.error('reverseCity nominatim:', e.message);
      if (attempt === 0) await new Promise(r => setTimeout(r, 1500));
    }
  }
  try {
    const j = await fetchText(`https://photon.komoot.io/reverse?lat=${lat}&lon=${lng}`, 8000);
    const p = JSON.parse(j)?.features?.[0]?.properties || {};
    if ((p.countrycode || '').toUpperCase() !== 'BR') return null;
    const uf = STATE_NAME_TO_UF[normState(p.state)];
    let name = p.city || p.town || p.village || p.district || p.county || '';
    if (uf === 'df') name = 'Brasília';
    if (!name || !UF_NAMES[uf]) return null;
    return cacheOut(name, uf, lat, lng);
  } catch (e) { console.error('reverseCity photon:', e.message); return null; }
}

// monta o descritor da cidade com os slugs das fontes:
// Sympla usa "slug-da-cidade-uf" (testado: sao-paulo-sp, brasilia-df)
// Rolebom usa só o slug da cidade (sao-paulo, campinas...)
function cityFrom(name, uf, lat, lng) {
  const s = slugify(name);
  return {
    name, uf, lat, lng,
    city_key: `${s}-${uf}`,
    sympla_slug: `${s}-${uf}`,
    rolebom_slug: s,
  };
}

// ---------- coleta ----------
let lastCatalogRun = 0;
// Sympla nacional (city='all'): eventos de HOJE no Brasil inteiro.
// Pesado (dezenas de detalhes+geocode), então roda no cadence do
// catálogo (3h) e fica em cache — publishScheduled reusa a cada 10min.
let symplaAllRows = [];
let symplaAllAt = 0;

// catálogo multi-dia: Ingresse + Bilheteria Digital + Meu Bilhete → event_catalog.
// Roda ~2x ao dia (11h de intervalo); scheduled_events só mostra hoje.
export async function refreshCatalog() {
  const all = [];
  try { all.push(...await collectIngresse()); } catch (e) { console.error('events ingresse:', e.message); }
  try { all.push(...await collectBilheteria()); } catch (e) { console.error('events bilheteria:', e.message); }
  try { all.push(...await collectMeuBilhete()); } catch (e) { console.error('events meubilhete:', e.message); }
  try { all.push(...await collectFunwave()); } catch (e) { console.error('events funwave:', e.message); }
  let skippedForeign = 0;
  for (const e of all) {
    // venue declarando outro estado só é veto quando o pin cai no DF —
    // evento nacional de SP/RJ/etc. tem "SP"/"RJ" no venue legitimamente
    if (nearDF(e.lat, e.lng) && foreignVenue(e.venue)) { skippedForeign++; continue; }
    await db.prepare(`
      INSERT OR REPLACE INTO event_catalog (slug, name, description, start_at, end_at, lat, lng, radius_m, url, venue, electronic, category, source, geo_fallback, trusted, fetched_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,datetime('now'))
    `).run(e.id, e.name, e.description || '', e.start_at, e.end_at, e.lat, e.lng, e.radius_m, e.url, e.venue,
      // flag electronic = "é rolê de música eletrônica" (categoria já é
      // 'festa' pra todo mundo — a flag só marca o sub-gênero)
      isElectronicText(`${e.name || ''} ${e.description || ''} ${e.venue || ''}`) ? 1 : 0,
      e.category || 'outros', e.source,
      e.geo_fallback || 0, e.trusted ? 1 : 0);
  }
  // limpa eventos passados do catálogo (mantém os que ainda não começaram
  // ou que estão acontecendo agora). Critério pelo FIM: festival
  // multi-dia que começou há 3 dias mas segue hoje NÃO pode morrer —
  // start_at <-2d apagava ele no meio do evento.
  await db.prepare(`DELETE FROM event_catalog WHERE COALESCE(end_at, start_at) < datetime('now','-2 days')`).run();
  console.log(`📅 catálogo: ${all.length} eventos multi-dia atualizados${skippedForeign ? ` (${skippedForeign} fora do DF ignorados)` : ''}`);
}

// eventos do catálogo que acontecem HOJE (America/Sao_Paulo) — entram
// no mapa junto com os do Rolebom/Sympla
async function catalogToday() {
  const { y, m, d } = todaySP();
  const todayKey = `${y}-${m}-${d}`;
  // eventos do catálogo que COMEÇAM HOJE (America/Sao_Paulo) — mesma
  // régua da leitura do /api/events: a data de início em SP é a que
  // manda, multi-dia que começou ontem não entra. O mapa em si filtra
  // por MAP_CATEGORIES + vetos em mapEventVisible (na coleta e na
  // leitura).
  const rows = await db.prepare(`SELECT * FROM event_catalog`).all();
  return rows.filter(e => {
    const s = e.start_at ? new Date(e.start_at) : null;
    const en = e.end_at ? new Date(e.end_at) : s;
    return s && en && spDayKeyOf(e.start_at) === todayKey && en > new Date();
  }).map(e => ({
    id: e.slug, name: e.name, description: e.description, source: e.source || 'catalogo',
    // fallback sem categoria: eletrônico também é 'festa' agora
    category: e.category || (e.electronic ? 'festa' : 'outros'),
    start_at: e.start_at, end_at: e.end_at, lat: e.lat, lng: e.lng,
    radius_m: e.radius_m, url: e.url, venue: e.venue,
    geo_fallback: e.geo_fallback || 0, trusted: !!e.trusted
  }));
}

// texto de página com cache eterno em event_detail — evento é one-off,
// os dados não mudam; sem isso cada refresh re-baixaria centenas de
// páginas das mesmas fontes e tomaríamos rate-limit/ban
async function detailText(key, url) {
  const ck = 'page:' + key;
  if (detailCache.has(ck)) return detailCache.get(ck);
  let out = null;
  try {
    const row = await db.prepare('SELECT payload FROM event_detail WHERE id=?').get(ck);
    if (row) out = row.payload;
  } catch {}
  if (out == null) {
    try {
      out = await fetchText(url, 10000, BROWSER_UA);
      try {
        await db.prepare(`CREATE TABLE IF NOT EXISTS event_detail (id TEXT PRIMARY KEY, payload TEXT, fetched_at TEXT)`).run();
        await db.prepare('INSERT OR REPLACE INTO event_detail (id,payload,fetched_at) VALUES (?,?,datetime(\'now\'))').run(ck, out.slice(0, 200000));
      } catch {}
    } catch { out = null; }
  }
  detailCache.set(ck, out);
  return out;
}

// slug do Rolebom → nome de exibição pro geocoder/fallback de cidade
const rolebomCityName = slug => slug.split('-').map(w => w[0].toUpperCase() + w.slice(1)).join(' ');

async function collectRolebomCity(citySlug, y, m, d, uf = null) {
  const calUrl = `https://rolebom.com/pt-br/${citySlug}/calendar/${y}/${parseInt(m)}/${parseInt(d)}`;
  const html = await fetchText(calUrl, 15000);
  const slugs = calendarSlugs(html);
  if (!slugs.length) return [];
  const cityName = rolebomCityName(citySlug);
  // "Cidade, UF" ancora o geocoder — sem UF, "Boa Vista"/"Santana" etc.
  // resolvem pro lugar errado
  const locality = uf ? `${cityName}, ${UF_NAMES[uf] || uf.toUpperCase()}` : cityName;
  const rows = await mapPool(slugs, CONCURRENCY, async (slug) => {
    try {
      const url = `https://rolebom.com/pt-br/${citySlug}/events/${slug}`;
      const page = await detailText(`rolebom-${citySlug}-${slug}`, url);
      if (!page) return null;
      const ev = extractEvent(page);
      if (!ev) return null;
      const org = ev.organizer?.name || '';
      const perf = [].concat(ev.performer || []).map(p => p?.name || '').join(' ');
      const text = `${ev.name} ${ev.description || ''} ${extractTags(page).join(' ')} ${org} ${perf}`;
      const ed = eventDates(ev);
      const { start, end } = rolebomDates(ev, ed.start, ed.end);
      if (!start && !end) return null;
      const loc = ev.location?.name || ev.location?.address?.streetAddress || '';
      const evLocality = ev.location?.address?.addressLocality || locality;
      // pin de fonte (JSON-LD às vezes traz geo) → valida contra a cidade
      const gl = ev.location?.geo || {};
      const lat = parseFloat(gl.latitude ?? ev.location?.latitude);
      const lng = parseFloat(gl.longitude ?? ev.location?.longitude);
      const geo = await catalogGeoNat(ev.name, loc, lat, lng, evLocality);
      if (!geo) return null;
      return {
        id: `rolebom-${citySlug}-${slug}`, name: ev.name.slice(0, 140),
        description: (ev.description || '').slice(0, 500),
        category: eventCategory(text),
        start_at: start?.toISOString() || null, end_at: end?.toISOString() || null,
        lat: geo.lat, lng: geo.lng, radius_m: eventRadius(ev.name, ev.description),
        geo_fallback: geo.fallback ? 1 : 0, trusted: !!geo.trusted,
        url: ev.url || url, venue: (loc || '').slice(0, 200), source: 'rolebom'
      };
    } catch { return null; }
  });
  return rows.filter(Boolean);
}

// ---------- descoberta de fontes locais (pesquisa por cidade) ----------
// Antes de raspar as fontes definidas, o coletor PESQUISA quais sites de
// evento/balada existem na cidade: sites locais (portais, casas de show,
// produtores) + sites nacionais que cubram a região. A lista é gerada
// uma vez por cidade (IA → Google News RSS como complemento) e
// cacheada em city_sources (~60 dias) — a coleta seguinte raspa os
// sites descobertos ANTES das fontes fixas.
const DISCOVER_TTL_MS = 60 * 86400e3;
const DISCOVER_MAX = 8;         // sites raspados por cidade/ciclo

// domínios já cobertos pelas fontes definidas — a pesquisa não pode
// redescobrir o que o coletor já raspa direto
const KNOWN_SOURCE_RE = /sympla|rolebom|ingresse|bilheteria|meubilhete|acessofacil|funwave|ticketmaster|eventim|ingresso\.com|movile|tickets?forfun/i;

const UF_FULL = Object.fromEntries(
  Object.entries(STATE_NAME_TO_UF).map(([n, uf]) => [uf, n])
);

// ÚNICA IA do app: Pollinations (LLM gratuito, API OpenAI-compatible,
// sem key). Gemini foi removido — cota free estourava toda hora.
// O tier anônimo é MUITO limitado (~algumas req por IP antes do 402
// FREE_LIMIT) — por isso as chamadas passam por uma fila serial com
// intervalo mínimo: rajada de extração queimava a cota em segundos.
// Se um dia configurar AI_API_KEY + AI_BASE_URL (Groq/OpenRouter/etc,
// qualquer endpoint OpenAI-compatible), usa ele no lugar do Pollinations.
let aiChain = Promise.resolve();
let aiLast = 0;
function enqueueAi(fn) {
  const p = aiChain.then(async () => {
    const wait = 8000 - (Date.now() - aiLast);
    if (wait > 0) await new Promise(r => setTimeout(r, wait));
    aiLast = Date.now();
    return fn();
  });
  aiChain = p.catch(() => {});
  return p;
}
async function aiOnce(url, model, sys, usr, maxTokens, temp, timeoutMs, headers = {}) {
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({
      model,
      messages: [
        { role: 'system', content: sys },
        { role: 'user', content: usr },
      ],
      temperature: temp,
      max_tokens: maxTokens,
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!r.ok) return { status: r.status };
  const j = await r.json();
  return { txt: j?.choices?.[0]?.message?.content || '' };
}
export async function aiJson(sys, usr, maxTokens = 900, timeoutMs = 25000, temp = 0.3) {
  const call = () => enqueueAi(async () => {
    // provedor configurado (ex.: Groq free) tem prioridade — sem ele,
    // Pollinations. 'openai-fast' primeiro: o alias 'openai' já resolveu
    // pra modelo inválido em algumas edges (HTTP 400).
    if (process.env.AI_API_KEY && process.env.AI_BASE_URL) {
      const res = await aiOnce(
        `${process.env.AI_BASE_URL.replace(/\/$/, '')}/chat/completions`,
        process.env.AI_MODEL || 'openai', sys, usr, maxTokens, temp, timeoutMs,
        { Authorization: `Bearer ${process.env.AI_API_KEY}` });
      return res;
    }
    for (const model of ['openai-fast', 'openai']) {
      const res = await aiOnce('https://text.pollinations.ai/openai',
        model, sys, usr, maxTokens, temp, timeoutMs);
      if (res.txt !== undefined) return res;
      if (res.status === 402 || res.status === 429) return res; // rate-limit: 2º modelo também falha
      console.error(`ai [${model}]:`, res.status);
    }
    return { status: 0 };
  });
  let res = await call();
  // FREE_LIMIT é por janela curta — 1 retry espaçado aproveita quando a
  // janela virou entre uma chamada e outra do ciclo de coleta
  if ((res.status === 402 || res.status === 429) && !process.env.AI_API_KEY) {
    await new Promise(r => setTimeout(r, 30000));
    res = await call();
  }
  if (res.txt && res.txt.trim()) { console.log('ai: respondeu'); return res.txt; }
  if (res.status) console.error('ai:', res.status);
  return null;
}

// redes sociais nunca são fonte de eventos — filtradas na descoberta
const SOCIAL_NEWS_RE = /facebook|instagram|youtube|youtu\.be|tiktok|twitter|x\.com|whatsapp|t\.co|telegram|pinterest|linkedin|kwai|threads/i;

// Google News RSS — gratuito, sem chave, server-side. Devolve os
// domínios de veículos que cobrem a noite da cidade (imprensa local
// e nacional). Complementa a descoberta: quando a IA está sem cota
// ainda sai uma lista real; quando responde, o RSS só completa.
async function rssDiscoverSources(city) {
  const queries = [
    `baladas ${city.name}`,
    `boates ${city.name}`,
    `festa ${city.name}`,
    `shows ${city.name}`,
  ];
  const slug = String(city.name || '').toLowerCase().normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, '[\\s\\-]*');
  const cityRe = slug ? new RegExp(slug, 'i') : null;
  const seen = new Set();
  const out = [];
  for (const q of queries) {
    try {
      const r = await fetch(`https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=pt-BR&gl=BR&ceid=BR:pt-419`, {
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
        signal: AbortSignal.timeout(10000),
      });
      if (!r.ok) continue;
      const xml = await r.text();
      for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
        const it = m[1];
        const src = it.match(/<source[^>]*url="([^"]+)"[^>]*>([\s\S]*?)<\/source>/);
        if (!src) continue;
        let dom = '';
        try { dom = new URL(src[1]).hostname.replace(/^www\./, ''); } catch { continue; }
        if (!dom || KNOWN_SOURCE_RE.test(dom) || SOCIAL_NEWS_RE.test(dom) || seen.has(dom)) continue;
        const title = (it.match(/<title>([\s\S]*?)<\/title>/) || [, ''])[1];
        const name = String(src[2] || '').replace(/<!\[CDATA\[|\]\]>/g, '')
          .replace(/<[^>]+>/g, '').trim().slice(0, 60) || dom;
        seen.add(dom);
        const hay = `${title} ${name}`.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
        out.push({
          name,
          url: `https://${dom}`,
          kind: cityRe && cityRe.test(hay) ? 'local' : 'nacional',
        });
        if (out.length >= 8) break;
      }
    } catch {}
    if (out.length >= 8) break;
  }
  return out;
}

// pede à IA a lista de sites de evento da cidade. Retorna
// [{name,url,kind:'local'|'nacional'}] já validado — sem IA ou sem
// resposta útil devolve [] e a coleta segue só com as fontes fixas.
export async function aiDiscoverSources(city) {
  const ufName = UF_FULL[city.uf] || city.uf;
  const sys = 'Você é um pesquisador de vida noturna e agenda de festas do Brasil. Responda APENAS JSON válido, sem markdown.';
  const usr = `Liste sites da web cujo FOCO é a agenda de BALADAS, boates, casas de show, festivais, festas e vida noturna em ${city.name}/${ufName} (Brasil).\n` +
    `Inclua: (1) sites LOCAIS dedicados à noite da cidade (guias de balada, casas de show, produtores/promoters, apps de rolê, blogs de vida noturna) e (2) sites NACIONAIS de shows/festas que cubram especificamente essa região.\n` +
    `EXCLUA portais de notícia, turismo, cultura geral, guias de cidade genéricos, sites de teatro/clássico e qualquer site que não seja sobre festa/noite.\n` +
    `NÃO inclua: Sympla, Rolebom, Ingresse, Bilheteria Digital, MeuBilhete, Funwave, Ticketmaster, Eventim, ingresso.com, Movile — já são coletados.\n` +
    `Máximo 8 sites, apenas domínios reais e ativos (nada de sites genéricos como Google/Facebook).\n` +
    `Formato: {"sites":[{"name":"Nome do site","url":"https://dominio","kind":"local" ou "nacional"}]}`;
  const out = [];
  const seen = new Set();
  const push = (name, url, kind) => {
    let u = String(url || '').trim();
    if (!u) return;
    if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
    try { u = new URL(u).origin; } catch { return; }
    const dom = u.replace(/^https?:\/\/(www\.)?/, '');
    if (KNOWN_SOURCE_RE.test(dom) || SOCIAL_NEWS_RE.test(dom) || seen.has(dom)) return;
    seen.add(dom);
    out.push({
      name: String(name || dom).replace(/\s+/g, ' ').trim().slice(0, 60) || dom,
      url: u, kind: kind === 'local' ? 'local' : 'nacional',
    });
  };
  // IA primeiro — sites dedicados de festa valem mais que imprensa.
  // aiJson já cai pro Pollinations quando o Gemini está sem cota.
  const txt = await aiJson(sys, usr);
  if (txt) {
    try {
      const j = JSON.parse(txt.replace(/```json|```/g, '').trim());
      const arr = Array.isArray(j) ? j : (j.sites || j.fontes || []);
      for (const s of arr) {
        push(s?.name, s?.url, s?.kind);
        if (out.length >= 8) break;
      }
    } catch {}
  }
  // RSS completa a lista mesmo com a IA fora do ar — sites dedicados
  // ficam na frente, a imprensa entra nas vagas que sobrarem
  for (const s of await rssDiscoverSources(city)) {
    if (out.length >= 8) break;
    push(s.name, s.url, s.kind);
  }
  return out;
}

// portais com subdomínio por cidade ({cidade}.dominio — ex:
// brasilia.deboa.com): quando a pesquisa devolve o apex, prova o
// subdomínio da cidade — se responder e citar a cidade no título/
// texto, a fonte certa é o subdomínio, não o portal genérico.
async function preferCitySubdomain(city, url) {
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^www\./, '');
    const parts = host.split('.');
    const tldBr = /\.(com|net|org|app|dev|io)\.br$/i.test(host);
    // apex = domínio registrável pelado; quem já tem subdomínio próprio
    // (noticias.uol.com.br, revistamarieclaire.globo.com) não é apex
    if (parts.length > (tldBr ? 3 : 2)) return url;
    const cityTxt = String(city.name || '').toLowerCase().normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');
    const flat = cityTxt.replace(/[^a-z0-9]+/g, '');
    const spaced = cityTxt.replace(/[^a-z0-9]+/g, ' ').trim();
    if (!flat) return url;
    const needles = [...new Set([flat, spaced])];
    const cands = [...new Set([
      cityTxt.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, ''), flat,
    ])].filter(Boolean);
    for (const c of cands) {
      const cand = `https://${c}.${host}`;
      try {
        const r = await fetch(cand, {
          headers: { 'User-Agent': BROWSER_UA },
          signal: AbortSignal.timeout(8000), redirect: 'follow',
        });
        const ct = r.headers.get('content-type') || '';
        if (!r.ok || !ct.includes('html')) continue;
        const h = (await r.text()).slice(0, 80000);
        const title = ((h.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [, ''])[1])
          .replace(/<[^>]+>/g, ' ');
        const hay = `${title} ${h.replace(/<[^>]+>/g, ' ')}`
          .slice(0, 30000).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
        if (needles.some(n => hay.includes(n))) return cand;
      } catch {}
    }
  } catch {}
  return url;
}

// fontes descobertas da cidade: cache em city_sources. Refresh a cada
// ~60 dias OU quando a lista estiver vazia (primeira vez / IA voltou
// a responder). Falha da IA nunca derruba a coleta — retorna o cache.
export async function citySources(city) {
  try {
    await db.prepare(`CREATE TABLE IF NOT EXISTS city_sources (
      city_key TEXT NOT NULL, name TEXT, url TEXT NOT NULL, kind TEXT,
      found_at TEXT, last_ok TEXT,
      PRIMARY KEY (city_key, url))`).run();
  } catch {}
  // ordem de raspagem: manuais primeiro (cadastradas à mão = prioridade),
  // depois as descobertas por last_ok asc (última tentativa) — quem
  // nunca foi tentado ou tentou há mais tempo vem antes, então TODAS
  // as fontes entram no rodízio em vez das mesmas 8 de sempre
  const orderBy = `ORDER BY CASE kind WHEN 'manual' THEN 0 ELSE 1 END,
    COALESCE(last_ok,'') ASC, url`;
  const rows = await db.prepare(`SELECT * FROM city_sources WHERE city_key=? ${orderBy}`)
    .all(city.city_key).catch(() => []);
  // fontes manuais não contam pro freshness: cidade com SÓ sites
  // cadastrados à mão continua devendo a pesquisa da IA
  const fresh = rows.some(r => r.kind !== 'manual' && (() => {
    const t = Date.parse(String(r.found_at || '').replace(' ', 'T') + 'Z');
    return isFinite(t) && Date.now() - t < DISCOVER_TTL_MS;
  })());
  if (fresh) return rows;
  const found = await aiDiscoverSources(city);
  if (found.length) {
    // portais com subdomínio por cidade: prova {cidade}.dominio e troca
    // o apex quando o subdomínio existe de verdade (ex: deboa.com →
    // brasilia.deboa.com). Roda só na re-descoberta (~60d), não pesa.
    const probed = [];
    const seenUrl = new Set();
    for (const s of found) {
      const url = await preferCitySubdomain(city, s.url);
      if (seenUrl.has(url)) continue;
      seenUrl.add(url);
      probed.push({ ...s, url });
    }
    for (const s of probed) {
      // upsert preserva kind='manual' (fonte cadastrada à mão não pode
      // virar 'local'/'nacional' se a IA a redescobrir) e mantém last_ok
      await db.prepare(`INSERT INTO city_sources (city_key,name,url,kind,found_at,last_ok)
        VALUES (?,?,?,?,datetime('now'),NULL)
        ON CONFLICT(city_key,url) DO UPDATE SET
          name=excluded.name,
          kind=CASE WHEN city_sources.kind='manual' THEN 'manual' ELSE excluded.kind END,
          found_at=datetime('now')`)
        .run(city.city_key, s.name, s.url, s.kind).catch(() => {});
    }
    console.log(`🔎 descoberta ${city.city_key}: ${probed.map(s => s.url).join(', ')}`);
    // fontes que a IA não repetiu saem da lista — site morto/fora do
    // ar não pode ficar sendo raspado pra sempre. kind='manual' são
    // fontes cadastradas à mão e nunca saem na re-descoberta
    const keep = probed.map(s => s.url);
    await db.prepare(`DELETE FROM city_sources WHERE city_key=? AND kind != 'manual' AND url NOT IN (${keep.map(() => '?').join(',')})`)
      .run(city.city_key, ...keep).catch(() => {});
    return db.prepare(`SELECT * FROM city_sources WHERE city_key=? ${orderBy}`)
      .all(city.city_key).catch(() => rows);
  }
  return rows;
}

// todos os nós JSON-LD da página (Event, Place, ItemList etc.)
function jsonLdNodes(html) {
  const out = [];
  const re = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html))) {
    try {
      const d = JSON.parse(m[1]);
      for (const it of Array.isArray(d) ? d : [d]) {
        out.push(...(it?.['@graph'] ? [it, ...it['@graph']] : [it]));
      }
    } catch { /* próximo bloco */ }
  }
  return out;
}

// nós Event do JSON-LD (name + startDate obrigatórios — mesmo critério
// do extractEvent, mas devolve TODOS em vez do primeiro)
function jsonLdEvents(html) {
  return jsonLdNodes(html).filter(n => {
    const t = [].concat(n?.['@type'] || []);
    return t.includes('Event') && n.name && n.startDate;
  });
}

// location do JSON-LD vira texto de venue (name + endereço)
function ldVenueText(loc) {
  const arr = Array.isArray(loc) ? loc : (loc ? [loc] : []);
  const parts = [];
  for (const l of arr) {
    if (!l) continue;
    if (typeof l === 'string') { parts.push(l); continue; }
    if (l.name) parts.push(String(l.name));
    const a = l.address;
    if (a) {
      if (typeof a === 'string') parts.push(a);
      else parts.push([a.streetAddress, a.addressLocality, a.addressRegion, a.addressCountry].filter(Boolean).join(', '));
    }
  }
  return parts.filter(Boolean).join(' · ').slice(0, 300);
}

const normTxt = s => (s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// HTML → texto corrido pra mandar pra IA (tira script/style/tags)
function htmlToText(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ').trim();
}

// fallback de extração: a página não tem JSON-LD, então a IA lê o
// texto renderizado e devolve os eventos de HOJE em JSON. Retorna
// null quando a IA não responde — a fonte simplesmente não rende.
async function aiExtractEvents(pageText, city, srcUrl) {
  if (!pageText || pageText.length < 200) return null;
  const ufName = UF_FULL[city.uf] || city.uf;
  const sys = 'Você extrai agenda de eventos de páginas web. Responda APENAS JSON válido, sem markdown.';
  const usr = `Abaixo está o texto de páginas do site ${srcUrl}, que cobre eventos de ${city.name}/${ufName} (Brasil).\n` +
    `Extraia SOMENTE eventos que acontecem HOJE (horário de Brasília) e que sejam farra/festa/show/balada — ignore museu, igreja, política, esporte, infantil, notícia de agenda futura.\n` +
    `Para cada um: nome, data/hora de início em ISO 8601 (se a página não der horário exato, use a data de hoje com o horário que aparecer ou null), local/venue, link do evento se aparecer, descrição curta se houver.\n` +
    `Se não houver nenhum evento de hoje, responda {"events":[]}. Máximo 20 eventos.\n` +
    `Formato: {"events":[{"name":"...","startDate":"...","endDate":"...","venue":"...","url":"...","description":"..."}]}\n\nTEXTO:\n${pageText.slice(0, 14000)}`;
  const txt = await aiJson(sys, usr, 1600, 30000);
  if (!txt) return null;
  try {
    const j = JSON.parse(txt.replace(/```json|```/g, '').trim());
    const arr = Array.isArray(j) ? j : (j.events || []);
    return arr.filter(e => e && e.name).slice(0, 20).map(e => ({
      name: String(e.name).slice(0, 200),
      startDate: e.startDate || null,
      endDate: e.endDate || null,
      venue: String(e.venue || '').slice(0, 300),
      url: String(e.url || '').slice(0, 400) || null,
      description: String(e.description || '').slice(0, 300),
    }));
  } catch { return null; }
}

// raspa os sites descobertos da cidade: JSON-LD Event (schema.org) é o
// formato que portais/guias de evento usam — cobre a maioria sem
// parser por site. Só fica evento de HOJE e que cite a cidade/UF no
// texto OU geocodifique perto do centro da cidade (site nacional que
// lista o Brasil inteiro não pode poluir a agenda local).
export async function collectDiscovered(city) {
  const sources = await citySources(city);
  if (!sources.length) return [];
  const cityNorm = normTxt(city.name).replace(/\s+/g, ' ').trim();
  const ufName = normTxt(UF_FULL[city.uf] || '');
  const ufSig = (city.uf || '').toLowerCase();
  const mentions = txt => {
    const n = normTxt(txt);
    return n.includes(cityNorm)
      || (!!ufName && n.includes(ufName))
      || new RegExp(`(?:^|[^a-z])${escapeRe(ufSig)}(?:[^a-z]|$)`).test(n);
  };
  const anchor = (typeof city.lat === 'number' && typeof city.lng === 'number')
    ? { lat: city.lat, lng: city.lng, km: 120 } : null;
  const cityLabel = `${city.name}${UF_FULL[city.uf] ? ', ' + UF_FULL[city.uf] : ''}`;
  const todo = sources.slice(0, DISCOVER_MAX);
  const perSource = await mapPool(todo, 3, async (src) => {
    try {
      const origin = new URL(src.url).origin;
      const html = await fetchText(src.url, 10000, BROWSER_UA);
      // homepage raramente traz os eventos em si — os JSON-LD Event
      // moram nas páginas de agenda (/eventos, /shows...). Caça os
      // links internos com cara de lista e raspa os 2 primeiros.
      const links = [];
      const seen = new Set();
      for (const m of html.matchAll(/href=["'](\/[^"'#?]*(?:evento|agenda|show|festa|programa|balada|teatro|ingresso)[^"'#?]*)["']/gi)) {
        const path = m[1].split('?')[0];
        if (seen.has(path)) continue;
        seen.add(path);
        links.push(origin + path);
        if (links.length >= 2) break;
      }
      const pages = [src.url, ...links];
      // JSON-LD primeiro (grátis). Sites de agenda locais quase nunca
      // expõem Event markup — sobra texto renderizado. Aí entra a IA:
      // lê o texto das páginas e extrai os eventos de hoje em JSON,
      // cacheado por fonte/dia em event_detail (coleta roda a cada
      // ~10min — sem cache seriam dezenas de chamadas Gemini/dia).
      let evs = [];
      for (const u of pages) {
        try {
          const h = u === src.url ? html : await fetchText(u, 8000, BROWSER_UA);
          evs.push(...jsonLdEvents(h));
          if (evs.length >= 30) break;
        } catch { /* página fora do ar não derruba o site */ }
      }
      let rawEvents = null; // [{name,startDate,endDate,venue,url,description}]
      if (!evs.length) {
        const dayKey = `${todaySP().y}-${String(todaySP().m).padStart(2, '0')}-${String(todaySP().d).padStart(2, '0')}`;
        const ck = `disc:${src.url}:${dayKey}`;
        try {
          const row = await db.prepare('SELECT payload FROM event_detail WHERE id=?').get(ck);
          if (row) rawEvents = JSON.parse(row.payload);
        } catch {}
        if (!rawEvents) {
          const texts = [];
          for (const u of pages.slice(0, 3)) {
            try {
              const h = u === src.url ? html : await fetchText(u, 8000, BROWSER_UA);
              texts.push(htmlToText(h).slice(0, 6000));
            } catch {}
          }
          rawEvents = await aiExtractEvents(texts.join('\n---\n'), city, src.url);
          if (rawEvents) {
            try {
              await db.prepare('INSERT OR REPLACE INTO event_detail (id,payload,fetched_at) VALUES (?,?,datetime(\'now\'))')
                .run(ck, JSON.stringify(rawEvents));
            } catch {}
          }
        }
        if (rawEvents) {
          // IA já filtrou "hoje" — data ausente vira hoje 20h como
          // nominal (evento some se insistirmos em exigir startDate)
          const { y, m, d } = todaySP();
          const fallbackStart = `${y}-${m}-${d}T20:00:00-03:00`;
          evs = rawEvents.map(e => ({
            name: e.name, description: e.description,
            startDate: e.startDate || fallbackStart, endDate: e.endDate || null,
            location: e.venue, url: e.url,
          }));
        }
      }
      const rows = [];
      for (const n of evs.slice(0, 30)) {
        const name = cleanPartyName(String(n.name || '').slice(0, 140), 140);
        if (!name) continue;
        const desc = String(n.description || '').slice(0, 500);
        const venueTxt = ldVenueText(n.location);
        const evUrl = String(n.url || n['@id'] || src.url).slice(0, 400);
        const text = `${name} ${desc} ${venueTxt} ${evUrl} ${src.url}`;
        if (RELIGIOUS_VETO.test(text) || NON_PARTY_VETO.test(text)) continue;
        if (!startsTodaySP(n.startDate, n.endDate)) continue;
        if (!mentions(`${name} ${desc} ${venueTxt} ${evUrl}`)) continue;
        const geo = await geoByText(name, venueTxt, cityLabel, anchor);
        if (!geo) continue;
        if (typeof city.lat === 'number' && haversineM(geo.lat, geo.lng, city.lat, city.lng) > 120000) continue;
        const sIso = new Date(n.startDate).toISOString();
        const eIso = n.endDate ? new Date(n.endDate).toISOString() : null;
        rows.push({
          id: `site-${slugify(src.url.replace(/^https?:\/\/(www\.)?/, '').split('/')[0])}-${slugify(name).slice(0, 50)}-${sIso.slice(0, 10)}`,
          name, description: desc, source: src.name.slice(0, 40),
          category: eventCategory(text),
          start_at: sIso, end_at: eIso && eIso !== sIso ? eIso : null,
          lat: geo.lat, lng: geo.lng, radius_m: eventRadius(name, desc),
          geo_fallback: geo.fallback ? 1 : 0,
          url: evUrl, venue: venueTxt.slice(0, 200), trusted: geo.trusted
        });
      }
      return rows;
    } catch { return []; }
    finally {
      // last_ok marca a ÚLTIMA TENTATIVA (sucesso ou falha): a ordenação
      // por last_ok asc garante rodízio justo — site morto não pode
      // ficar na frente do fila pra sempre
      db.prepare(`UPDATE city_sources SET last_ok=datetime('now') WHERE city_key=? AND url=?`)
        .run(city.city_key, src.url).catch(() => {});
    }
  });
  const out = perSource.flat().filter(Boolean);
  if (out.length) console.log(`🔎 ${city.city_key}: ${out.length} eventos de ${todo.length} sites descobertos`);
  return out;
}

// coleta de UMA cidade registrada: pesquisa de fontes locais primeiro,
// depois Sympla (API por cidade) + Rolebom (página da cidade — agrega
// os sites de festa locais) + Ingresse (estado + filtro place.city).
// Cada fonte falha isolada.
// progresso da coleta por cidade — o client mostra barra real na tela
// Encontrar. pct sobe por estágio: descoberta → sympla → rolebom → ingresse → publish
const collectProgress = new Map(); // city_key -> {pct, at}
function syncSet(cityKey, pct) {
  collectProgress.set(cityKey, { pct, at: Date.now() });
  // limpeza oportunista: entradas >20min são de coletas mortas
  for (const [k, v] of collectProgress) if (Date.now() - v.at > 20 * 60e3) collectProgress.delete(k);
}

async function collectCityRows(city, y, m, d) {
  const rows = [];
  syncSet(city.city_key, 6);
  const jobs = [
    // pesquisa geral PRIMEIRO: sites locais + nacionais descobertos
    // pra cidade (Gemini → city_sources, cache ~60d), raspados via
    // JSON-LD antes das fontes fixas
    ['descoberta', () => collectDiscovered(city), 30],
    ['sympla', () => collectSympla(city.sympla_slug), 55],
    ['rolebom', () => collectRolebomCity(city.rolebom_slug, y, m, d, city.uf), 80],
    ['ingresse', () => collectIngresseState(city.uf, city.name), 100],
  ];
  for (const [tag, job, pct] of jobs) {
    try { rows.push(...await job()); }
    catch (e) { console.error(`events ${city.city_key} ${tag}:`, e.message); }
    syncSet(city.city_key, pct);
  }
  return rows.map(r => ({ ...r, city: city.city_key }));
}

// /api/events chama isso com a posição do usuário: devolve o progresso
// da cidade mais próxima que esteja coletando agora (ou null).
export async function collectProgressFor(lat, lng) {
  try {
    const cities = await db.prepare('SELECT city_key,name,lat,lng FROM local_cities').all();
    let best = null, bd = 1e9;
    for (const c of cities) {
      const d = haversineM(lat, lng, c.lat, c.lng);
      if (d < bd) { bd = d; best = c; }
    }
    if (!best || bd > 60000) return null;
    const p = collectProgress.get(best.city_key);
    return p ? { city: best.name, pct: p.pct } : null;
  } catch { return null; }
}

// Cidades pré-aquecidas: as maiores do Brasil ficam com agenda fresca
// ANTES do primeiro usuário chegar — quem abre o app em SP/RJ/etc. já
// encontra os eventos no banco em vez de esperar a coleta local.
// Round-robin: PREWARM_PER_CYCLE por ciclo de 10min → as 35 cobertas
// a cada ~3h, sem rajada nas fontes.
const PREWARM = [
  ['São Paulo', 'sp', -23.55, -46.63], ['Rio de Janeiro', 'rj', -22.91, -43.17],
  ['Belo Horizonte', 'mg', -19.92, -43.94], ['Curitiba', 'pr', -25.43, -49.27],
  ['Porto Alegre', 'rs', -30.03, -51.23], ['Salvador', 'ba', -12.97, -38.50],
  ['Recife', 'pe', -8.05, -34.90], ['Fortaleza', 'ce', -3.73, -38.53],
  ['Campinas', 'sp', -22.91, -47.06], ['Goiânia', 'go', -16.69, -49.26],
  ['Florianópolis', 'sc', -27.60, -48.55], ['Santos', 'sp', -23.96, -46.33],
  ['Natal', 'rn', -5.79, -35.21], ['Manaus', 'am', -3.12, -60.02],
  ['Belém', 'pa', -1.46, -48.50], ['São Luís', 'ma', -2.53, -44.30],
  ['Brasília', 'df', -15.79, -47.88], ['Vitória', 'es', -20.32, -40.34],
  ['Cuiabá', 'mt', -15.60, -56.10], ['Campo Grande', 'ms', -20.44, -54.65],
  ['João Pessoa', 'pb', -7.12, -34.86], ['Maceió', 'al', -9.67, -35.73],
  ['Aracaju', 'se', -10.91, -37.05], ['Teresina', 'pi', -5.09, -42.80],
  ['São José dos Campos', 'sp', -23.18, -45.89], ['Uberlândia', 'mg', -18.92, -48.28],
  ['Sorocaba', 'sp', -23.50, -47.46], ['Ribeirão Preto', 'sp', -21.18, -47.81],
  ['Joinville', 'sc', -26.30, -48.85], ['Londrina', 'pr', -23.31, -51.17],
  ['Blumenau', 'sc', -26.92, -49.07], ['Niterói', 'rj', -22.88, -43.11],
  ['Santo André', 'sp', -23.66, -46.53], ['Duque de Caxias', 'rj', -22.79, -43.31],
  ['Jaboatão dos Guaranis', 'pe', -8.11, -34.93],
];
const PREWARM_PER_CYCLE = 2;
let prewarmIdx = 0;

// datetime('now') do SQLite → ms epoch ("YYYY-MM-DD HH:MM:SS" UTC)
const dbTs = v => {
  if (!v) return NaN;
  const t = Date.parse(String(v).replace(' ', 'T') + 'Z');
  return isFinite(t) ? t : NaN;
};

let collectingEvents = false;
export async function collectEvents() {
  // setInterval não espera a promessa — sem o guard, uma coleta longa
  // (Rolebom + Symplaall + catálogo) sobrepunha a próxima e dobrava
  // a carga nas fontes
  if (collectingEvents) return { skipped: 'busy' };
  collectingEvents = true;
  try { return await collectEventsInner(); }
  finally { collectingEvents = false; }
}

async function collectEventsInner() {
  const { y, m, d } = todaySP();
  await ensureLocalTables();
  const nowMs = Date.now();
  // cidades com atividade nos últimos 7 dias, em cadência por recência:
  //   <24h  → todo ciclo (10min) — comportamento original
  //   24-72h → a cada ~1h — usuário que volta em 2-3 dias acha agenda fresca
  //   3-7d  → a cada ~6h — rastro frio, quase de graça
  // Antes era 24h seco: cidade "esquecida" pelo app perdia a agenda e o
  // usuário que voltava esperava a coleta do zero.
  const CITY_TTL_MS = [24 * 3600e3, 72 * 3600e3, 7 * 86400e3];
  const CITY_EVERY_MS = [0, 3600e3, 6 * 3600e3];
  const cities = await db.prepare(`
    SELECT * FROM local_cities
    WHERE COALESCE(last_seen, last_collect) > datetime('now','-7 days')
  `).all();
  const cityRows = [];
  const collectedCities = new Set();
  for (const c of cities) {
    try {
      const seenMs = dbTs(c.last_seen || c.last_collect);
      const tier = seenMs > nowMs - CITY_TTL_MS[0] ? 0
        : seenMs > nowMs - CITY_TTL_MS[1] ? 1 : 2;
      const lastC = dbTs(c.last_collect);
      if (CITY_EVERY_MS[tier] && isFinite(lastC) && nowMs - lastC < CITY_EVERY_MS[tier]) continue;
      const rows = await collectCityRows(c, y, m, d);
      cityRows.push(...rows);
      collectedCities.add(c.city_key);
      await db.prepare(`UPDATE local_cities SET last_collect=datetime('now') WHERE city_key=?`).run(c.city_key);
      // coleta agendada TAMBÉM publica — sem o 100 aqui o sync ficava
      // zumbi em 93 por 20min e a barra de progresso travava pra sempre
      syncSet(c.city_key, 100);
    } catch (e) {
      console.error(`events city ${c.city_key}:`, e.message);
      // coleta morreu no meio: limpa o progresso pra não deixar a
      // barra do client presa num estágio que nunca vai terminar
      collectProgress.delete(c.city_key);
    }
  }
  // pré-aquecimento round-robin: 2 cidades grandes por ciclo. Pula a
  // que uma cidade de usuário ativa acabou de coletar (mesma
  // city_key = mesmo mercado, não duplicar fonte).
  const hotKeys = new Set(cities.map(c => c.city_key));
  for (let i = 0; i < PREWARM_PER_CYCLE && PREWARM.length; i++) {
    const [name, uf, lat, lng] = PREWARM[prewarmIdx++ % PREWARM.length];
    const city = cityFrom(name, uf, lat, lng);
    if (hotKeys.has(city.city_key)) continue;
    try {
      const rows = await collectCityRows(city, y, m, d);
      cityRows.push(...rows);
      collectedCities.add(city.city_key);
      syncSet(city.city_key, 100);
    } catch (e) { console.error(`events prewarm ${city.city_key}:`, e.message); }
  }
  // catálogo multi-dia (Ingresse + Bilheteria Digital): renova a cada
  // CATALOG_EVERY_MS; os eventos de HOJE entram no mapa em toda coleta.
  // Linhas do catálogo têm city='' — cobrem o Brasil todo e a leitura
  // (/api/events) já filtra por raio de 200km do usuário.
  const catalogDue = Date.now() - lastCatalogRun > CATALOG_EVERY_MS;
  const symplaDue = Date.now() - symplaAllAt > CATALOG_EVERY_MS;
  // Uhuu nacional: 1 fetch da home (~280 cards) + detalhe só dos que
  // começam hoje — detalhe fica em cache eterno (evento é one-off)
  const uhuuRows = await collectUhuu().catch(e => { console.error('uhuu:', e.message); return []; });
  const buildAll = async () => [
    // cidades primeiro: em empate de nome+data o dedupe fica com a
    // fonte local (mais precisa pro pin) e o catálogo só preenche lacuna
    ...cityRows,
    // Sympla nacional — cidade já coletada ganha do 'all' no dedupe
    // (cityRows vêm primeiro), o 'all' cobre o resto do país
    ...symplaAllRows.map(e => ({ ...e, city: '' })),
    ...uhuuRows.map(e => ({ ...e, city: '' })),
    ...(await catalogToday()).map(e => ({ ...e, city: '' })),
  ];
  let today = (await publishScheduled(await buildAll(), true, collectedCities)).length;
  if (catalogDue || symplaDue) {
    lastCatalogRun = Date.now();
    if (symplaDue) {
      symplaAllAt = Date.now();
      try {
        symplaAllRows = await collectSympla('all');
        console.log(`📅 sympla all: ${symplaAllRows.length} eventos de hoje no Brasil`);
      } catch (e) { console.error('events sympla all:', e.message); }
    }
    if (catalogDue) await refreshCatalog();
    today = (await publishScheduled(await buildAll(), true, collectedCities)).length;
  }
  return { scanned: cityRows.length, today, cities: collectedCities.size };
}

// endpoint /api/local-events: app abre → registra a cidade do usuário e
// dispara a coleta dela se estiver velha (>20min). Retorna na hora —
// a coleta roda em background e o client re-busca /api/events depois.
const cityCollectAt = new Map();
export async function localEventsFor(lat, lng) {
  await ensureLocalTables();
  let city = await reverseCity(lat, lng);
  if (!city) {
    console.log(`📍 local-events ${lat.toFixed(3)},${lng.toFixed(3)} → SEM CIDADE (geocoder falhou)`);
    return { ok: false, reason: 'no-city' };
  }
  // snap pra cidade já registrada num raio de 60km: distrito novo na
  // mesma região metropolitana NÃO vira uma "cidade" nova — o job
  // continua sendo um só por mercado (ver mergeNearbyCities)
  const known = (await db.prepare('SELECT * FROM local_cities').all())
    .map(r => ({ ...r, _d: haversineM(lat, lng, r.lat, r.lng) }))
    .filter(r => r._d <= 60000)
    .sort((a, b) => a._d - b._d)[0];
  if (known && known.city_key !== city.city_key) {
    city = { ...city, city_key: known.city_key, name: known.name, uf: known.uf,
      sympla_slug: known.sympla_slug || city.sympla_slug,
      rolebom_slug: known.rolebom_slug || city.rolebom_slug,
      lat: known.lat, lng: known.lng };
  }
  await db.prepare(`
    INSERT INTO local_cities (city_key, name, uf, sympla_slug, rolebom_slug, lat, lng, last_collect, last_seen)
    VALUES (?,?,?,?,?,?,?,?,datetime('now'))
    ON CONFLICT(city_key) DO UPDATE SET
      name=excluded.name, uf=excluded.uf,
      sympla_slug=excluded.sympla_slug, rolebom_slug=excluded.rolebom_slug,
      lat=excluded.lat, lng=excluded.lng,
      last_seen=datetime('now')
  `).run(city.city_key, city.name, city.uf, city.sympla_slug, city.rolebom_slug, city.lat, city.lng);
  console.log(`📍 local-events ${lat.toFixed(3)},${lng.toFixed(3)} → ${city.name}/${city.uf}`);
  const row = await db.prepare('SELECT last_collect FROM local_cities WHERE city_key=?').get(city.city_key);
  const last = row?.last_collect ? new Date(String(row.last_collect).replace(' ', 'T') + 'Z').getTime() : 0;
  // a cada abertura do app dispara a coleta da cidade — só não repete
  // se uma coleta terminou há menos de 3min (evita martelar as fontes
  // quando o usuário abre/fecha o app em sequência)
  const stale = !last || Date.now() - last > 3 * 60e3;
  const running = cityCollectAt.has(city.city_key);
  if (stale && !running) {
    cityCollectAt.set(city.city_key, Date.now());
    const { y, m, d } = todaySP();
    collectCityRows({ ...city }, y, m, d)
      .then(rows => publishCityRows(city.city_key, rows))
      .then(() => { syncSet(city.city_key, 100); return db.prepare(`UPDATE local_cities SET last_collect=datetime('now') WHERE city_key=?`).run(city.city_key); })
      .catch(e => { console.error('local-events collect:', e.message); collectProgress.delete(city.city_key); })
      .finally(() => cityCollectAt.delete(city.city_key));
  }
  // collecting = vai coletar agora OU já está coletando — o client
  // mostra a barra nos dois casos e espera o sync.pct chegar a 100
  return { ok: true, city: city.name, uf: city.uf.toUpperCase(), collecting: stale || running };
}

// upsert de UM evento em scheduled_events — compartilhado entre o
// publish global (todas as cidades) e o publish por cidade (coleta
// sob demanda). Coordenada boa nunca regride: se a linha já tem
// geo_fallback=0, coords novas só entram se forem precise E não
// pularem >1.5km (geocode é instável; o upsert sobrescrevia o lugar
// certo pelo centroide).
async function upsertScheduled(e) {
  const ex = await db.prepare('SELECT id, lat, lng, geo_fallback FROM scheduled_events WHERE id=?').get(e.id);
  if (ex && !e.trusted && !ex.geo_fallback && !isCentroidCoord(ex.lat, ex.lng) && typeof ex.lat === 'number') {
    const jumped = haversineM(ex.lat, ex.lng, e.lat, e.lng) > 1500;
    if (e.geo_fallback || jumped) {
      e.lat = ex.lat; e.lng = ex.lng; e.geo_fallback = 0;
    }
  }
  await db.prepare(`
    INSERT OR REPLACE INTO scheduled_events (id, name, description, category, lat, lng, radius_m, starts_at, ends_at, url, venue, source, geo_fallback, city)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `).run(e.id, e.name, e.description || '', e.category || 'outros', e.lat, e.lng, e.radius_m, e.start_at, e.end_at, e.url, e.venue, e.source || 'rolebom', e.geo_fallback || 0, e.city || '');
  // TODO evento do mapa já nasce com o bate-papo — a pessoa só entra.
  // created_by NULL = rolê do sistema (evento oficial), sem push de
  // "novo rolê" (não é criação de usuário, é infra do evento).
  const exParty = await db.prepare(`SELECT id FROM parties WHERE event_id=? AND status NOT IN ('ENDED','ARCHIVED')`).get(e.id);
  if (!exParty) {
    const ptype = e.category === 'eletronica'
      ? ((e.radius_m || 0) >= 1200 ? 'rave' : 'eletronica')
      : (e.radius_m || 0) >= 1200 ? 'rave' : (e.radius_m || 0) >= 600 ? 'openair' : 'festinha';
    await db.prepare(`INSERT INTO parties (id, name, lat, lng, created_by, is_private, party_type, radius_m, event_id)
      VALUES (?,?,?,?,NULL,0,?,?,?)`)
      .run(uuid(), cleanPartyName(e.name, 80) || 'Rolê agora', e.lat, e.lng, ptype, e.radius_m, e.id);
  }
}

// publish de UMA cidade (chamado pela coleta sob demanda): upsert dos
// eventos dela + delete dos que saíram. Não toca em outras cidades nem
// no catálogo.
async function publishCityRows(cityKey, rows) {
  const seen = new Set();
  // mesma ordem do publishScheduled: visibilidade antes do dedupe —
  // duplicata mal-classificada não pode derrubar a versão válida
  const uniq = rows
    .map(e => clampCrazySpan(sanitizeEventDates(e))) // data do título + span real
    .filter(e => !(nearDF(e.lat, e.lng) && foreignVenue(e.venue))).filter(mapEventVisible)
    .filter(e => eventStillOn(e))
    .filter(e => {
      const key = `${(e.name || '').toLowerCase().replace(/[^a-z0-9]+/g, '')}|${(e.start_at || '').slice(0, 10)}`;
      if (!e.name || seen.has(key)) return false;
      seen.add(key); return true;
    });
  for (const e of uniq) await upsertScheduled(e);
  if (uniq.length) {
    const ph = uniq.map(() => '?').join(',');
    await db.prepare(`DELETE FROM scheduled_events WHERE city=? AND id NOT IN (${ph})`).run(cityKey, ...uniq.map(e => e.id));
  } else {
    await db.prepare(`DELETE FROM scheduled_events WHERE city=?`).run(cityKey);
  }
  // revincula party_id dos rolês auto-criados (mesmo UPDATE do publish global)
  await db.exec(`
    UPDATE scheduled_events SET party_id = (
      SELECT p.id FROM parties p
      WHERE p.event_id = scheduled_events.id
        AND p.status NOT IN ('ENDED','ARCHIVED')
      LIMIT 1
    )
  `);
  console.log(`📍 ${cityKey}: ${uniq.length} eventos de hoje`);
  return uniq.length;
}

// ordem de precedência no dedupe: fontes locais (city=key) > catálogo
// (city=''). scheduled_events = só os de HOJE. Upsert + delete dos que
// saíram: nunca fica vazia no meio da reconstrução.
//
// prune é POR CIDADE: collectedCities = cidades coletadas nesta rodada
// com sucesso — apaga só as linhas delas que não voltaram. Cidades que
// falharam e o catálogo de outras regiões ficam intactos.
async function publishScheduled(all, prune, collectedCities = new Set()) {
  const seen = new Set();
  const tp = todaySP();
  const todayKey = `${tp.y}-${tp.m}-${tp.d}`;
  // visibilidade ANTES do dedupe: se a versão Rolebom de um evento vem
  // mal-classificada ('outros') e a do catálogo vem certa ('shows'),
  // deduplicar primeiro mataria as duas — o dedupe tem que escolher
  // entre os que SOBREVIVEM aos filtros, não antes deles.
  const uniq = all
    .map(e => clampCrazySpan(sanitizeEventDates(e))) // data do título + span real
    .filter(e => !(nearDF(e.lat, e.lng) && foreignVenue(e.venue)))
    .filter(mapEventVisible)
    .filter(eventStillOn)
    // agenda é SÓ de hoje: quem não começa hoje (SP) nem entra na
    // tabela — mesma régua da leitura do /api/events
    .filter(e => spDayKeyOf(e.start_at) === todayKey)
    .filter(e => {
      const key = `${(e.name || '').toLowerCase().replace(/[^a-z0-9]+/g, '')}|${(e.start_at || '').slice(0, 10)}`;
      if (!e.name || seen.has(key)) return false;
      seen.add(key); return true;
    });

  for (const e of uniq) await upsertScheduled(e);
  if (prune) {
    // catálogo nacional (city='') — republicado inteiro a cada run
    const catIds = uniq.filter(e => !e.city).map(e => e.id);
    if (catIds.length) {
      await db.prepare(`DELETE FROM scheduled_events WHERE COALESCE(city,'')='' AND id NOT IN (${catIds.map(() => '?').join(',')}) AND COALESCE(source,'') != 'fake'`).run(...catIds);
    } else {
      await db.prepare(`DELETE FROM scheduled_events WHERE COALESCE(city,'')='' AND COALESCE(source,'') != 'fake'`).run();
    }
    // cidades coletadas nesta rodada — apaga o que não voltou
    for (const ck of collectedCities) {
      const ids = uniq.filter(e => e.city === ck).map(e => e.id);
      if (ids.length) {
        await db.prepare(`DELETE FROM scheduled_events WHERE city=? AND id NOT IN (${ids.map(() => '?').join(',')})`).run(ck, ...ids);
      } else {
        await db.prepare(`DELETE FROM scheduled_events WHERE city=?`).run(ck);
      }
    }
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
  console.log(`📅 events: ${uniq.length} eventos de HOJE na agenda (${collectedCities.size} cidades)`);
  return uniq;
}

// ms até a próxima 0h em America/Sao_Paulo — a rotina diária roda no
// início do dia local, quando a agenda "de hoje" vira.
function msToMidnightSP() {
  const { y, m, d } = todaySP();
  const next = new Date(`${y}-${m}-${d}T00:00:00-03:00`);
  next.setDate(next.getDate() + 1);
  return next.getTime() - Date.now();
}

// ---------- limpeza diária (roda na rotina das 0h) ----------
// caches e sistema: apaga sem dó. conteúdo de usuário: só o que já
// está morto há tempo suficiente pra ninguém sentir falta.
async function dailyCleanup() {
  const t0 = Date.now();
  let total = 0;
  const run = async (label, sql, args = []) => {
    try {
      const r = await db.prepare(sql).run(...args);
      const n = r.changes || 0;
      if (n) console.log(`🧹 cleanup ${label}: ${n} linhas`);
      total += n;
    } catch (e) { console.error(`cleanup ${label}:`, e.message); }
  };
  // sessões mortas (token expirado não serve pra nada)
  await run('sessions', `DELETE FROM sessions WHERE expires_at < datetime('now','-1 day')`);
  // cache de páginas de evento >30d — evento é one-off, a página nunca
  // é relida; sem isso event_detail cresce ~100KB por evento pra sempre
  await run('event_detail', `DELETE FROM event_detail WHERE fetched_at < datetime('now','-30 days')`);
  // geocode cache >180d (ts = epoch ms)
  await run('geo_cache', `DELETE FROM geo_cache WHERE ts < ?`, [Date.now() - 180 * 86400e3]);
  // eventos que já acabaram (scheduled_events e catálogo) — sem ends_at
  // da fonte, o starts_at manda. retained 2d pra transição suave.
  await run('scheduled_events', `DELETE FROM scheduled_events WHERE COALESCE(ends_at, starts_at) < datetime('now','-2 days')`);
  // agenda é SÓ de hoje: linha com início em outra data (SP) é sujeira
  // de coleta velha — some aqui (a leitura já esconderia, mas a tabela
  // não pode virar aterro de evento futuro)
  {
    const t = todaySP(); const tk = `${t.y}-${t.m}-${t.d}`;
    const stale = (await db.prepare(`SELECT id, starts_at FROM scheduled_events`).all())
      .filter(r => !r.starts_at || spDayKeyOf(r.starts_at) !== tk).map(r => r.id);
    for (let i = 0; i < stale.length; i += 400) {
      const chunk = stale.slice(i, i + 400);
      await run('scheduled_events stale', `DELETE FROM scheduled_events WHERE id IN (${chunk.map(() => '?').join(',')})`, chunk);
    }
  }
  await run('event_catalog', `DELETE FROM event_catalog WHERE COALESCE(end_at, start_at) < datetime('now','-2 days')`);
  // check-ins parados há 7d — heartbeat morto não é presença
  await run('checkins', `DELETE FROM checkins WHERE last_seen < datetime('now','-7 days')`);
  // pedidos de confirmação e claims velhos — são transitórios por natureza
  await run('confirm_requests', `DELETE FROM confirm_requests WHERE created_at < datetime('now','-30 days')`);
  await run('claim_tokens', `DELETE FROM claim_tokens WHERE created_at < datetime('now','-30 days')`);
  // rolês mortos há 14d+ (ENDED/ARCHIVED) — cascade limpa messages,
  // checkins, snapshots, rides, party_access... Graca de 2 semanas
  // cobre "rolê de sábado" revisitado na semana seguinte.
  await run('parties', `DELETE FROM parties WHERE status IN ('ENDED','ARCHIVED') AND COALESCE(ended_at, created_at) < datetime('now','-14 days')`);
  // VACUUM só quando a freelist é grande — reclaim de espaço sem
  // travar o banco todo dia por migalha
  try {
    const fl = (await db.prepare('PRAGMA freelist_count').get())?.freelist_count || 0;
    if (fl > 50000) { // ~200MB em páginas liberadas
      await db.exec('VACUUM');
      console.log(`🧹 cleanup vacuum: ${fl} páginas liberadas`);
    }
  } catch (e) { console.error('cleanup vacuum:', e.message); }
  console.log(`🧹 cleanup diário: ${total} linhas removidas em ${((Date.now() - t0) / 1000).toFixed(1)}s`);
}

export function startEventCollector() {
  const run = async () => {
    try { await collectEvents(); }
    catch (e) { console.error('events collector:', e.message); }
  };
  run(); // primeira coleta no boot
  setInterval(run, REFRESH_MS);
  // abastecimento garantido 5x ao dia em horários fixos (SP):
  // 06h, 10h, 14h, 18h, 22h — o app nunca fica defasado mesmo que o
  // loop de 10min esteja degradado. Cada carga re-coleta as cidades
  // registradas; catálogo multi-dia renova no seu próprio cadence.
  const FEED_HOURS = [6, 10, 14, 18, 22];
  const spDateKey = () => new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit'
  }).format(new Date());
  const spHour = () => parseInt(new Intl.DateTimeFormat('en-GB', {
    timeZone: 'America/Sao_Paulo', hour: '2-digit', hour12: false
  }).format(new Date()), 10);
  const fedSlots = new Set();
  setInterval(async () => {
    const h = spHour();
    if (!FEED_HOURS.includes(h)) return;
    const slot = `${spDateKey()}-${h}`;
    if (fedSlots.has(slot)) return;
    fedSlots.add(slot);
    console.log(`📅 abastecimento ${slot}: coleta programada do dia`);
    try { await collectEvents(); }
    catch (e) { console.error('events feed:', e.message); }
    // limpa slots de dias anteriores
    for (const s of fedSlots) if (!s.startsWith(spDateKey())) fedSlots.delete(s);
  }, 60 * 1000);
  // rotina das 0h: refresh COMPLETO — catálogo multi-dia (forçado via
  // lastCatalogRun=0) + Rolebom/Sympla/ Ingresse/Bilheteria do dia novo.
  // Passa por toda a blindagem de sempre: categorias do mapa
  // (mapEventVisible), vetos religioso/cultural, nearDF/catalogGeo e a
  // regra "coordenada boa nunca regride".
  const scheduleMidnight = () => {
    setTimeout(async () => {
      console.log('🌙 rotina das 0h: refresh completo dos eventos do mapa');
      lastCatalogRun = 0;
      try { await collectEvents(); }
      catch (e) { console.error('events midnight:', e.message); }
      try { await dailyCleanup(); }
      catch (e) { console.error('daily cleanup:', e.message); }
      scheduleMidnight();
    }, Math.max(msToMidnightSP(), 60000));
  };
  scheduleMidnight();
}
