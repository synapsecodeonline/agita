// BestTime.app — previsão de movimento de venues (foot traffic 0-100).
// NÃO é API de eventos: diz QUÃO CHEIO cada bar/clube vai estar hoje à
// noite, não o que está programado. Usado pra sugerir "abrir bate-papo"
// num local quente antes da galera chegar.
// A chave é PRIVADA (pri_...) — nunca sai do server nem vai pro APK.

const KEY = process.env.BESTTIME_API_KEY || '';
const API = 'https://besttime.app/api/v1';
const TTL_MS = 45 * 60e3;          // previsão muda devagar, cache por célula ~5km
const CELL = 0.05;                 // ~5km de lado

// types broad confirmados no catálogo deles (BAR/BEER/BREWERY são os
// tipos de vida noturna; NIGHTCLUB/CLUB não existem como broad type)
const TYPES = 'BAR,BEER,BREWERY';

const cache = new Map(); // cellKey -> { at, venues }

// dia da semana no horário de Brasília no formato do BestTime:
// day_int 0=segunda … 6=domingo, no fuso local do venue
function spDayInt() {
  const w = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Sao_Paulo', weekday: 'long'
  }).format(new Date());
  return { Monday: 0, Tuesday: 1, Wednesday: 2, Thursday: 3, Friday: 4, Saturday: 5, Sunday: 6 }[w] ?? 2;
}

const VENUE_ICON = {
  BAR: '🍺', BEER: '🍻', BREWERY: '🍺', PUB: '🍺', LOUNGE: '🥂',
  NIGHTCLUB: '🎧', CLUB: '🎧', OTHER: '📍', RESTAURANT: '🍽️',
};
export function venueIcon(t) { return VENUE_ICON[t] || '📍'; }
const VENUE_LABEL = {
  BAR: 'bar', BEER: 'cervejaria', BREWERY: 'cervejaria', PUB: 'pub',
  LOUNGE: 'lounge', NIGHTCLUB: 'balada', CLUB: 'balada', OTHER: 'local',
  RESTAURANT: 'restaurante',
};
export function venueLabel(t) { return VENUE_LABEL[t] || 'local'; }

// janela nobre da noite: 20h-23h (o day do BestTime é 6h→5h, então a
// madrugada de sábado já entra no "day" de sexta — 20-23 pega o pico)
const HOUR_MIN = 20, HOUR_MAX = 23, BUSY_MIN = 40, LIMIT = 12;

export async function busyTonight(lat, lng, radiusM = 15000) {
  if (!KEY || !isFinite(lat) || !isFinite(lng)) return [];
  const ck = `${Math.round(lat / CELL)},${Math.round(lng / CELL)}`;
  const hit = cache.get(ck);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.venues;

  const qs = new URLSearchParams({
    api_key_private: KEY,
    types: TYPES,
    lat: String(lat), lng: String(lng),
    radius: String(Math.min(Math.max(radiusM, 2000), 30000)),
    day_int: String(spDayInt()),
    hour_min: String(HOUR_MIN), hour_max: String(HOUR_MAX),
    busy_min: String(BUSY_MIN), busy_max: '100',
    limit: String(LIMIT), page: '0',
    order_by: 'day_rank_max', order: 'desc',
  });
  const r = await fetch(`${API}/venues/filter?${qs}`, { signal: AbortSignal.timeout(15000) });
  const d = await r.json().catch(() => null);
  if (!r.ok || d?.status !== 'OK') {
    console.warn('[besttime] filter falhou:', r.status, JSON.stringify(d?.message || '').slice(0, 200));
    return hit?.venues || []; // cache velho é melhor que nada numa falha
  }
  const venues = (d.venues || [])
    .map(v => ({
      id: v.venue_id,
      name: (v.venue_name || 'Local').slice(0, 80),
      type: v.venue_type || 'OTHER',
      address: (v.venue_address || '').slice(0, 140),
      lat: v.venue_lat, lng: v.venue_lng,
      rating: v.rating ?? null, reviews: v.reviews ?? null,
      // pico previsto na janela 20-23h = maior valor do day_raw
      busy: Array.isArray(v.day_raw) && v.day_raw.length ? Math.max(...v.day_raw) : null,
      rank: v.day_info?.day_rank_max ?? null,
    }))
    .filter(v => isFinite(v.lat) && isFinite(v.lng) && (v.busy ?? 0) >= 45)
    .sort((a, b) => (b.busy ?? 0) - (a.busy ?? 0))
    .slice(0, 8);
  cache.set(ck, { at: Date.now(), venues });
  if (cache.size > 200) cache.clear();
  return venues;
}
