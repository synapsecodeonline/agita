// Cache compartilhado da última posição conhecida entre telas (Home → Party).
// Home atualiza a cada fix do watchPosition; Party usa de cara ao entrar no
// chat em vez de pedir GPS de novo ("buscando localização" a cada entrada).
const KEY = 'agita_geo';

export function saveGeo(lat, lng, acc) {
  try { localStorage.setItem(KEY, JSON.stringify({ lat, lng, acc: typeof acc === 'number' ? acc : null, ts: Date.now() })); } catch {}
}

export function getGeo(maxAgeMs = 300000) {
  try {
    const g = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (g && typeof g.lat === 'number' && typeof g.lng === 'number' &&
        Date.now() - g.ts < maxAgeMs) return g;
  } catch {}
  return null;
}
