// Dados FALSOS do tour guiado. Quando o tour da home/Encerradas está
// rodando, o app mostra exemplos pra cada seção ter conteúdo de verdade
// (sem isso os passos opcionais pulavam e o tour parecia quebrado).
// Nada aqui vai pro servidor: é só visual, some quando o tour acaba
// (demoSet(false) → as listas voltam a mostrar só dados reais).

const KEY = 'agita_tour_demo';

export const demoOn = () => {
  try { return sessionStorage.getItem(KEY) === '1'; } catch { return false; }
};

export const demoSet = (on) => {
  try { sessionStorage.setItem(KEY, on ? '1' : '0'); } catch {}
  try { window.dispatchEvent(new Event('agita-demo')); } catch {}
};

// coords em Brasília/DF — perto o suficiente de qualquer GPS local
const ago = (min) => new Date(Date.now() - min * 60000).toISOString().slice(0, 19);
const tonight = (h, m = 0) => {
  const d = new Date();
  d.setHours(h, m, 0, 0);
  return d.toISOString();
};

// rolês orgânicos "rolando agora" → seção "Bate-papos rolando agora"
// e marcadores no mapa. created_by 'demo' garante que nunca é "seu rolê"
// e os cliques são barrados no Home (p.demo → toast, sem navegar).
export const DEMO_PARTIES = [
  {
    id: 'demo-p1', demo: true, name: 'Pagode do Parque — Sábado',
    party_type: 'festinha', status: 'LIVE',
    lat: -15.768, lng: -47.869, radius_m: 300, people: 23,
    creator_name: 'Carol', created_by: 'demo-u1', event_id: null,
    is_private: false, live_by: 'demo-u1',
    last_msg: { created_at: ago(4) },
  },
  {
    id: 'demo-p2', demo: true, name: 'Eletrônica no Setor H',
    party_type: 'rave', status: 'LIVE',
    lat: -15.812, lng: -47.838, radius_m: 300, people: 41,
    creator_name: 'Rafa', created_by: 'demo-u2', event_id: null,
    is_private: false, live_by: 'demo-u2',
    last_msg: { created_at: ago(11) },
  },
  {
    id: 'demo-p3', demo: true, name: 'Sertanejão da Vila',
    party_type: 'after', status: 'COOLING',
    lat: -15.833, lng: -47.885, radius_m: 300, people: 12,
    creator_name: 'Jéssica', created_by: 'demo-u3', event_id: null,
    is_private: false,
    last_msg: { created_at: ago(38) },
  },
];

// eventos "de sites externos" → seção "Bate-papos de sites de evento",
// marcadores laranja no mapa e chips de categoria. starts_at sempre
// hoje à noite pro filtro todayEvents deixar passar.
export const DEMO_EVENTS = [
  {
    id: 'demo-ev1', demo: true, name: 'Festival Madri☆Sounds',
    category: 'festa', source: 'sympla', venue: 'Parque da Cidade',
    lat: -15.800, lng: -47.905, radius_m: 500,
    starts_at: tonight(19), ends_at: tonight(23, 30),
    people: 156, party_status: 'LIVE',
    description: 'Dois palcos, food trucks e a vista do lago. Line-up: Dom Coruja, Teto, Balanga e convidados.',
  },
  {
    id: 'demo-ev2', demo: true, name: 'Samba Roots — Quinteto Nabor',
    category: 'shows', source: 'ingresse', venue: 'Clube do Choro',
    lat: -15.831, lng: -47.872, radius_m: 300,
    starts_at: tonight(21, 30), ends_at: tonight(23, 30),
    people: 64, party_status: null,
    description: 'Samba de raiz com plateia sentada. Ingressos esgotando.',
  },
];

// locais quentes → seção "Bate-papos de previsão pra hoje"
export const DEMO_BUSY = [
  { id: 'demo-b1', demo: true, name: 'Bar do Zé', icon: '🍺', label: 'bar', rating: 4.6, busy: 87, lat: -15.795, lng: -47.883 },
  { id: 'demo-b2', demo: true, name: 'Arena JK', icon: '⚽', label: 'casa de shows', rating: 4.2, busy: 74, lat: -15.825, lng: -47.845 },
];

// rolês encerrados → página Encerradas (o tour dela precisa da lista)
export const DEMO_ARCHIVE = [
  {
    id: 'demo-a1', demo: true, name: 'Samba na Quadra', party_type: 'festinha',
    ended_at: tonight(2) , created_at: tonight(2),
    stats: { people: 34, peak: 41, duration_min: 187, messages: 212, photos: 18, peak_hour: 22, top_styles: ['Samba', 'MPB', 'Pagode'] },
  },
  {
    id: 'demo-a2', demo: true, name: 'Rave do Bloquinho', party_type: 'rave',
    ended_at: tonight(2), created_at: tonight(2),
    stats: { people: 58, peak: 63, duration_min: 243, messages: 389, photos: 42, peak_hour: 23, top_styles: ['Techno', 'House', 'Drum & bass'] },
  },
  {
    id: 'demo-a3', demo: true, name: 'Churrasco de Domingo', party_type: 'after',
    ended_at: tonight(2), created_at: tonight(2),
    stats: { people: 19, peak: 22, duration_min: 132, messages: 96, photos: 11, peak_hour: 20, top_styles: ['Sertanejo', 'Pop'] },
  },
];
