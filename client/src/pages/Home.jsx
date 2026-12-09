import React, { useEffect, useState, useRef } from 'react';
import { MapContainer, TileLayer, CircleMarker, Circle, Popup, useMap, Marker, Tooltip } from 'react-leaflet';
import { divIcon } from 'leaflet';
import { useNavigate } from 'react-router-dom';
import { api, ensurePushSubscription, getInstallId, requestNativeGeoPermission } from '../api.js';
import { useAuth } from '../App.jsx';
import { io } from 'socket.io-client';
import { getToken } from '../api.js';
import { getGeo, saveGeo } from '../geo.js';
import 'leaflet/dist/leaflet.css';

function haversineKm(lat1, lng1, lat2, lng2) {
  const R = 6371, t = d => d * Math.PI / 180;
  const a = Math.sin(t(lat2 - lat1) / 2) ** 2 +
    Math.cos(t(lat1)) * Math.cos(t(lat2)) * Math.sin(t(lng2 - lng1) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

const STATUS_STYLE = {
  LIVE: { color: '#22c55e', label: 'AO VIVO', emoji: '🎉' },
  COOLING: { color: '#f59e0b', label: 'ESFRIANDO', emoji: '🌙' },
  CANDIDATE: { color: '#a78bfa', label: 'AQUECENDO', emoji: '✨' },
};
// cor por TIPO de rolê — marcador do mapa e borda do chip seletor
const TYPE_COLORS = {
  festinha: '#22c55e',
  after: '#a78bfa',
  openair: '#06b6d4',
  rave: '#ec4899',
  estudio: '#3b82f6',
  aniversario: '#f97316',
  churrasco: '#84cc16',
  namorados: '#f472b6',
  recepcao: '#eab308',
};
const typeColor = (t) => TYPE_COLORS[t] || '#94a3b8';
// eventos externos = ponto colorido POR CATEGORIA (mesma paleta do
// /api/config → eventCategories). O filtro de chips no Home decide quais
// aparecem; a cor identifica o gênero no mapa e na legenda.
const EVENT_COLOR = '#f59e0b'; // fallback se a categoria não tiver cor
const EVENT_CAT_COLORS = {
  eletronica: '#ec4899', shows: '#f97316', comedia: '#eab308', teatro: '#a78bfa',
  esportes: '#22c55e', infantil: '#38bdf8', religioso: '#f59e0b', outros: '#94a3b8',
};
const eventColor = (cat) => EVENT_CAT_COLORS[cat || 'outros'] || EVENT_COLOR;
// metadados de fallback caso /api/config não carregue (offline etc.)
const EVENT_CAT_META = {
  eletronica: { icon: '🎧', label: 'Eletrônica' }, shows: { icon: '🎤', label: 'Shows' },
  comedia: { icon: '🎭', label: 'Stand-up' }, teatro: { icon: '🎭', label: 'Teatro' },
  esportes: { icon: '⚽', label: 'Esportes' }, infantil: { icon: '🧸', label: 'Infantil' },
  religioso: { icon: '⛪', label: 'Religioso' }, outros: { icon: '🎪', label: 'Outros' },
};
// festa LIVE com gente suficiente vira "NO TALO" no termômetro
const BOMBANDO_MIN = 10;
const partyLabel = (p, st) =>
  p.status === 'LIVE' && (p.people || 0) >= BOMBANDO_MIN ? 'NO TALO' : st.label;

function liveAge(liveSince) {
  if (!liveSince) return '';
  const min = Math.max(0, (Date.now() - new Date(liveSince + 'Z').getTime()) / 60000);
  if (min < 60) return `há ${Math.floor(min)}min`;
  const h = Math.floor(min / 60);
  return `há ${h}h${min % 60 >= 30 ? '30' : ''}`;
}

function msgTime(s) {
  if (!s) return '';
  const d = new Date(s + 'Z');
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  if (sameDay) return `${hh}:${mm}`;
  return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function lastMsgPreview(m) {
  if (!m) return 'Ninguém agitou ainda — a primeira batida é sua';
  const prefix = m.kind === 'system' ? '' : `${m.name}: `;
  const body = m.kind === 'photo' ? '📷 Foto' : m.body;
  return prefix + (body.length > 60 ? body.slice(0, 60) + '…' : body);
}

// enquadra rolês E eventos no mapa; sem nada, centraliza na posição do usuário
// zoom inteligente: quanto mais pontos no mapa, mais longe a câmera
// fica — sempre enquadrando rolês + eventos + o próprio usuário.
function smartMaxZoom(n) {
  if (n <= 1) return 16;
  if (n <= 4) return 15;
  if (n <= 10) return 13.5;
  if (n <= 25) return 12;
  if (n <= 60) return 10.5;
  return 9;
}

function FitAll({ parties, events, pos, booted, gpsDone, onReady }) {
  const map = useMap();
  const lastKey = useRef('');
  const readyRef = useRef(onReady);
  readyRef.current = onReady;
  useEffect(() => {
    if (!booted || !gpsDone) return; // espera dados + GPS resolver (com folga)
    const worldPts = [
      ...parties.map(p => [p.lat, p.lng]),
      ...(events || []).map(e => [e.lat, e.lng]),
    ];
    // pos arredondado (~11km) — GPS refina a posição várias vezes na
    // abertura e não pode disparar flyToBounds toda hora
    const posPt = pos ? pos.map(c => Math.round(c * 10) / 10) : null;
    const pts = posPt ? [...worldPts, posPt] : worldPts;
    if (!pts.length) { readyRef.current?.(); return; }
    // moveend + timeout de segurança: se a câmera já estiver no lugar
    // o evento pode não disparar e o preload ficaria preso
    let finished = false;
    const done = () => { if (finished) return; finished = true; readyRef.current?.(); };
    map.once('moveend', done);
    setTimeout(done, 2000);
    if (pts.length === 1) {
      map.flyTo(pts[0], 10, { duration: 0.9 });
      return;
    }
    // re-voa só quando os pontos do MUNDO mudam (rolê/evento novo) ou
    // quando o usuário saiu do enquadramento atual. Se a única novidade
    // é o fix do GPS chegando e ele já está dentro dos bounds (com
    // folga de 20%), a câmera não pula — era o "zoom in→afasta" na abertura
    const wKey = worldPts.map(p => p.join(',')).sort().join('|');
    const posInside = !posPt || map.getBounds().pad(0.2).contains(posPt);
    if (wKey === lastKey.current && posInside) { done(); return; }
    lastKey.current = wKey;
    map.flyToBounds(pts, {
      padding: [40, 40],
      maxZoom: smartMaxZoom(pts.length - (posPt ? 1 : 0)),
      duration: 0.9,
    });
  }, [parties, events, pos, booted, gpsDone]);
  return null;
}

export default function Home() {
  const [pos, setPos] = useState(null);
  const [posAcc, setPosAcc] = useState(null); // precisão do último fix (m) — vai pro servidor na tolerância
  const [geoErr, setGeoErr] = useState('');
  const [parties, setParties] = useState([]);
  const [checking, setChecking] = useState(false);
  const [events, setEvents] = useState([]);
  const [toast, setToast] = useState(null);
  const [partyTypes, setPartyTypes] = useState({});
  const [ptype, setPtype] = useState('festinha');
  const [eventCats, setEventCats] = useState({});
  // filtro de categoria dos eventos do mapa — preferência salva no aparelho
  const [evCat, setEvCat] = useState(() => {
    try { return localStorage.getItem('agita:evcat') || 'all'; } catch { return 'all'; }
  });
  const [refOpen, setRefOpen] = useState(false);
  const [refStats, setRefStats] = useState(null);
  const [refCopied, setRefCopied] = useState(false);
  const { user } = useAuth();
  const navigate = useNavigate();
  const socketRef = useRef(null);

  useEffect(() => {
    api('/config').then(r => {
      if (!r.ok) return;
      if (r.data.partyTypes) setPartyTypes(r.data.partyTypes);
      if (r.data.eventCategories) setEventCats(r.data.eventCategories);
    });
  }, []);
  const TYPE_FALLBACK = {
    festinha: { label: 'Rolêzinho', icon: '🎉' },
    after: { label: 'After / Madrugada', icon: '🌙' },
    openair: { label: 'Open Air', icon: '🌳' },
    rave: { label: 'Rave / Festival', icon: '🎆' },
    estudio: { label: 'Estúdio / Sessão', icon: '🎛️' },
    aniversario: { label: 'Aniversário', icon: '🎂' },
    churrasco: { label: 'Churrasco', icon: '🍖' },
    namorados: { label: 'Dia dos Namorados', icon: '💑' },
    recepcao: { label: 'Recepção / Casamento', icon: '🥂' },
  };
  const typeInfo = (t) => partyTypes[t] || TYPE_FALLBACK[t] || { label: 'Rolêzinho', icon: '🎉' };

  // ---------- filtro de eventos por categoria ----------
  const evCatInfo = (c) => eventCats[c]
    || { ...(EVENT_CAT_META[c] || { icon: '🎪', label: c || 'Evento' }), color: eventColor(c), desc: '' };
  const pickEvCat = (c) => {
    setEvCat(c);
    try { localStorage.setItem('agita:evcat', c); } catch {}
  };
  // contagem por categoria só das categorias presentes hoje — chip some
  // quando não tem evento daquele tipo (mapa limpo, sem filtro morto)
  const evCatCounts = {};
  events.forEach(e => { const c = e.category || 'outros'; evCatCounts[c] = (evCatCounts[c] || 0) + 1; });
  // união das chaves do config + categorias presentes — se o /config
  // falhar, os chips ainda aparecem com label/ícone de fallback
  const evCatKeys = [...new Set([...Object.keys(eventCats), ...Object.keys(evCatCounts)])]
    .filter(k => evCatCounts[k]);
  const visibleEvents = events.filter(e => evCat === 'all' || (e.category || 'outros') === evCat);

  // posição instantânea do cache (Home/chat salvam a cada fix) — a tela
  // "localiza" na hora e o GPS real refina em seguida
  useEffect(() => {
    // cache de qualquer idade: pinta o mapa na hora; o watch corrige em segundos
    const c = getGeo(86400000);
    if (c) { setPos([c.lat, c.lng]); setPosAcc(typeof c.acc === 'number' ? c.acc : null); saveGeo(c.lat, c.lng, c.acc); }
  }, []);

  // geolocalização — watch contínuo mantém o ponto atualizado
  const [geoRetry, setGeoRetry] = useState(0);
  const [showNotifPrompt, setShowNotifPrompt] = useState(false);
  const [geoStale, setGeoStale] = useState(false); // GPS sem fix novo há >45s
  const posAtRef = useRef(0);       // ts do último fix — sobrevive a restarts
  const lastGeoRestart = useRef(0); // throttle do auto-restart (máx 1x/30s)
  useEffect(() => {
    if (!navigator.geolocation) { setGeoErr('Seu navegador não suporta localização'); return; }
    let alive = true;
    let retryTimer = null;
    const watchIds = [];
    const effectStart = Date.now();
    const ok = p => {
      posAtRef.current = Date.now();
      setPos([p.coords.latitude, p.coords.longitude]);
      setPosAcc(typeof p.coords.accuracy === 'number' ? p.coords.accuracy : null);
      saveGeo(p.coords.latitude, p.coords.longitude, p.coords.accuracy);
      setGeoErr(''); setGeoStale(false);
    };
    const startWatch = () => {
      // DOIS watches: alta precisão (GPS) + baixa (rede/Wi-Fi). Indoor o GPS
      // demora ou não fixa nunca — a rede responde em ~1s. Antes era só alta.
      const mk = opts => {
        try { watchIds.push(navigator.geolocation.watchPosition(ok, onWatchErr, opts)); } catch {}
      };
      mk({ enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 });
      mk({ enableHighAccuracy: false, maximumAge: 60000, timeout: 15000 });
      // fix rápido em paralelo: baixa precisão via rede/Wi-Fi (~1s) — a lista
      // e o mapa já reagem; o watch de alta precisão refina depois
      navigator.geolocation.getCurrentPosition(ok, () => {},
        { enableHighAccuracy: false, maximumAge: 60000, timeout: 8000 });
    };
    const onWatchErr = () => {
      setGeoErr('📍 Liga a localização pra entrar no rolê');
      // permissão pode ter sido concedida DEPOIS do pedido — retenta sozinho
      if (alive && !retryTimer) retryTimer = setTimeout(() => {
        retryTimer = null;
        if (!alive) return;
        watchIds.forEach(w => { try { navigator.geolocation.clearWatch(w); } catch {} });
        watchIds.length = 0;
        startWatch();
      }, 5000);
    };
    // no APK: sequência rígida — 1) diálogo de localização, 2) diálogo de
    // notificação, 3) liga o GPS. Pedidos simultâneos = Android mostra só um.
    if (window.Capacitor?.isNativePlatform?.()) {
      (async () => {
        try {
          const { Geolocation } = await import('@capacitor/geolocation');
          requestNativeGeoPermission(); // dispara o diálogo (compartilhado c/ App)
          // espera a permissão RESOLVER de verdade — a promessa do plugin pode
          // travar, então confirma por polling do checkPermissions (até ~60s)
          let perm = 'prompt';
          for (let i = 0; i < 30 && (perm === 'prompt' || perm === 'prompt-with-rationale'); i++) {
            await new Promise(r => setTimeout(r, 2000));
            perm = (await Geolocation.checkPermissions().catch(() => ({}))).location || 'prompt';
          }
          if (!alive) return;
          ensurePushSubscription(); // 2º: notificação, um diálogo de cada vez
          startWatch();              // 3º: GPS
          // reforço: posição via plugin nativo também (o watch do WebView
          // pode falhar no 1º boot — o que vier primeiro destrava o botão)
          Geolocation.getCurrentPosition({ enableHighAccuracy: false, maximumAge: 60000, timeout: 8000 }).then(p => {
            if (alive && p?.coords) { posAtRef.current = Date.now(); setPos([p.coords.latitude, p.coords.longitude]); setPosAcc(typeof p.coords.accuracy === 'number' ? p.coords.accuracy : null); saveGeo(p.coords.latitude, p.coords.longitude, p.coords.accuracy); setGeoErr(''); setGeoStale(false); }
          }).catch(() => {});
        } catch { if (alive) startWatch(); }
      })();
    } else startWatch();
    // stale-check: watch pode morrer em silêncio (background, economia de
    // bateria) sem disparar erro — sem isso o pos ficava congelado PRA
    // SEMPRE e o check-in mandava coordenada velha ("longe demais"/rolê errado)
    const staleT = setInterval(() => {
      if (!alive) return;
      const last = posAtRef.current || effectStart;
      if (Date.now() - last <= 45000) return;
      setGeoStale(true);
      if (Date.now() - lastGeoRestart.current > 30000) {
        lastGeoRestart.current = Date.now();
        setGeoRetry(r => r + 1); // re-executa o efeito inteiro = restart limpo
      }
    }, 15000);
    return () => {
      alive = false;
      clearInterval(staleT);
      if (retryTimer) clearTimeout(retryTimer);
      watchIds.forEach(w => { try { navigator.geolocation.clearWatch(w); } catch {} });
    };
  }, [geoRetry]);

  const [booted, setBooted] = useState(false);
  const [framed, setFramed] = useState(false);
  // folga pro GPS: no APK a permissão pode demorar ~60s — sem isso o
  // preload ficava preso esperando pos/geoErr. Passados 5s a câmera
  // enquadra sem o ponto do usuário e o GPS entra depois sem re-voar
  // (FitAll só re-voa se ele estiver fora dos bounds).
  const [gpsGrace, setGpsGrace] = useState(false);
  useEffect(() => { const t = setTimeout(() => setGpsGrace(true), 5000); return () => clearTimeout(t); }, []);
  // socket + polling de festas
  // throttling: geoErr/posKey/os sockets disparam load() em rajada na
  // abertura (GPS erra→conserta→confirma) e cada chamada refazia os 2
  // fetches — era o "carrega 3x". Mínimo de 4s entre cargas + ignora
  // se já tem uma voando.
  const lastLoadAt = useRef(0);
  const loadInFlight = useRef(false);
  const pendingLoad = useRef(false);
  const load = (force = false) => {
    const now = Date.now();
    if (loadInFlight.current || (!force && now - lastLoadAt.current < 4000)) {
      pendingLoad.current = true;
      return;
    }
    lastLoadAt.current = now;
    loadInFlight.current = true;
    // NUNCA esperar o GPS pra buscar: sem posição o servidor devolve o
    // fallback global + os rolês onde a pessoa já fez check-in — a lista
    // pinta na hora e o posKey refaz a busca com raio quando o GPS chega.
    // Antes o fetch ficava bloqueado até pos/geoErr (permissão nativa
    // podia levar ~60s) = "rolês não carregam / demora muito".
    const qs = pos ? `?lat=${pos[0]}&lng=${pos[1]}&radius_km=150` : '';
    const p1 = api('/parties' + qs).then(r => {
      if (r.ok) { setParties(r.data.parties); checkNewLive(r.data.parties); checkNearParty(r.data.parties); }
    });
    // eventos de hoje de TODAS as fontes (Sympla, Rolebom, Ingresse,
    // Bilheteria) — marcadores por categoria no mapa
    const p2 = api('/events').then(r => { if (r.ok) setEvents(r.data.events || []); }).catch(() => {});
    Promise.allSettled([p1, p2]).then(() => {
      loadInFlight.current = false;
      setBooted(true);
      // carga pedida enquanto outra voava (GPS chegou, socket, etc.) →
      // executa UMA em seguida com os dados mais novos, sem perder o pedido
      if (pendingLoad.current) { pendingLoad.current = false; setTimeout(() => load(true), 0); }
    });
  };
  // posKey: GPS refina a posição 2-3x na abertura (cache → fix → alta
  // precisão) e cada mudança disparava load()+refetch+refly da câmera.
  // Arredonda pra ~11km: só refaz quando o usuário anda de verdade —
  // com raio de 150km, 11km de defasagem não muda nada.
  const posKey = pos ? pos.map(c => Math.round(c * 10) / 10).join(',') : '';
  useEffect(() => { load(); const t = setInterval(load, 15000); return () => clearInterval(t); }, [posKey, geoErr]);
  // FCM é registrado pela sequência de permissões abaixo (depois do GPS) —
  // chamar aqui no mount disparava o pedido de notificação JUNTO com o de
  // localização e o Android auto-negava um dos dois

  useEffect(() => {
    const socket = io({ auth: { token: getToken() } });
    socketRef.current = socket;
    socket.on('party:new', load);
    socket.on('party:live', ({ id, name, people }) => { load(true);
      // APK: notificação do sistema. Navegador: mensagem dentro do app.
      if (isNative) nativeNotify('🎧 Rolê agora!', `Dá uma olhada: ${name} — ${people} pessoas no rolê`);
      else setToast(`🎧 ${name} tá rolando agora — ${people} pessoas`);
      load();
    });
    socket.on('party:state', load);
    socket.on('party:update', load);
    return () => socket.disconnect();
  }, []);

  // permissão de notificação: o pedido acontece na sequência de permissões
  // (depois do GPS). Se terminar negada, oferece atalho pros ajustes do app —
  // checa a cada 10s por até ~1min pra cobrir a espera do diálogo de localização
  useEffect(() => {
    if (!window.Capacitor?.isNativePlatform?.()) return;
    let tries = 0;
    const t = setInterval(async () => {
      tries++;
      try {
        const { LocalNotifications } = await import('@capacitor/local-notifications');
        const p = (await LocalNotifications.checkPermissions()).display;
        if (p === 'granted') { clearInterval(t); return; }
        if (p === 'denied') { clearInterval(t); setShowNotifPrompt(true); return; }
        if (tries >= 6) clearInterval(t);
      } catch { clearInterval(t); }
    }, 10000);
    return () => clearInterval(t);
  }, []);

  // posição fresca de alta precisão pro check-in: se o fix atual tem acc
  // ruim (>120m — indoor/ GPS drift), tenta um getCurrentPosition dedicado
  // antes de criar o rolê. Sem isso, coordenada imprecisa fazia o servidor
  // criar um SEGUNDO rolê pro mesmo lugar (raio de auto-join estourava).
  function freshCheckinPos() {
    const cur = { lat: pos[0], lng: pos[1], acc: typeof posAcc === 'number' ? posAcc : null };
    if (cur.acc !== null && cur.acc <= 120) return Promise.resolve(cur);
    return new Promise(resolve => {
      const fallback = () => resolve(cur);
      const timer = setTimeout(fallback, 9000);
      const ok = p => {
        clearTimeout(timer);
        resolve({ lat: p.coords.latitude, lng: p.coords.longitude, acc: typeof p.coords.accuracy === 'number' ? p.coords.accuracy : cur.acc });
      };
      try { navigator.geolocation.getCurrentPosition(ok, fallback, { enableHighAccuracy: true, maximumAge: 0, timeout: 8000 }); }
      catch { fallback(); }
    });
  }

  async function checkin(privateParty = false) {
    if (!pos) return;
    setChecking(true);
    const fp = await freshCheckinPos();
    const body = { lat: fp.lat, lng: fp.lng, acc: fp.acc ?? undefined, install_id: getInstallId() };
    if (!privateParty) body.type = ptype;
    if (privateParty) body.private = true; // nome vem do app (pool secreto) — sem digitar nada
    try {
      const res = await api('/checkin', {
        method: 'POST',
        body: JSON.stringify(body)
      });
      if (res.ok) { navigate('/festa/' + res.data.party.id); return; }
      if (res.data?.premium) {
        notify('🔒 Rolê secreto é premium');
        try { localStorage.setItem('agita_premium_from', '/'); } catch {}
        navigate('/premium');
      }
      else notify(res.data.error || 'Erro ao fazer check-in');
    } catch (e) {
      notify('Sem conexão com o servidor — tenta de novo');
    } finally {
      setChecking(false);
    }
  }

  // evento agendado: se já tem rolê criado, entra direto; senão cria um
  // (check-in por event_id não exige GPS — quem tá longe entra no modo
  // "longe" do chat e vai conversando)
  async function openEvent(ev) {
    if (ev.linked_party_id) { navigate('/festa/' + ev.linked_party_id); return; }
    const res = await api('/checkin', {
      method: 'POST',
      body: JSON.stringify({ event_id: ev.id, install_id: getInstallId() })
    });
    if (res.ok) navigate('/festa/' + res.data.party.id);
    else notify(res.data?.error || 'Não rolou criar o rolê');
  }

  async function quickJoin(p) {
    if (!pos) { setToast('📍 Ativa a localização pra entrar no rolê'); return; }
    const body = { party_id: p.id, install_id: getInstallId() };
    if (pos) { body.lat = pos[0]; body.lng = pos[1]; if (typeof posAcc === 'number') body.acc = posAcc; }
    const res = await api('/checkin', { method: 'POST', body: JSON.stringify(body) });
    if (res.ok) navigate('/festa/' + p.id);
    else notify(res.data.error || 'Erro ao confirmar presença');
  }

  // drag-to-scroll do seletor de tipos — no desktop (mouse) o overflow-x
  // não responde a swipe; com pointer events o usuário arrasta a file.
  // Touch fica de fora: scroll nativo já funciona.
  const pickerRef = useRef(null);
  const pickerDrag = useRef(null);
  const pickerSuppressClick = useRef(false);
  const [pickerEdges, setPickerEdges] = useState({ left: false, right: false });
  function updatePickerEdges() {
    const el = pickerRef.current;
    if (!el) return;
    setPickerEdges({
      left: el.scrollLeft > 4,
      right: el.scrollLeft + el.clientWidth < el.scrollWidth - 4,
    });
  }
  useEffect(() => {
    updatePickerEdges();
    window.addEventListener('resize', updatePickerEdges);
    return () => window.removeEventListener('resize', updatePickerEdges);
  }, [partyTypes]);

  // rodinha do mouse → scroll horizontal do seletor (precisa non-passive
  // pra impedir que a roda também role a página)
  useEffect(() => {
    const el = pickerRef.current;
    if (!el) return;
    function onWheel(e) {
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      e.preventDefault();
      const d = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      el.scrollLeft += d;
    }
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [partyTypes]);
  function onPickerDown(e) {
    if (e.pointerType === 'touch') return;
    pickerSuppressClick.current = false;
    pickerDrag.current = { x: e.clientX, left: e.currentTarget.scrollLeft, moved: false };
    // sem setPointerCapture: ele sequestra o click e o chip nunca recebe.
    // move/up na window cobrem o arrasto mesmo fora do elemento.
    window.addEventListener('pointermove', onPickerWinMove);
    window.addEventListener('pointerup', onPickerWinUp, { once: true });
    window.addEventListener('pointercancel', onPickerWinUp, { once: true });
  }
  function onPickerWinMove(e) {
    const d = pickerDrag.current;
    if (!d || !pickerRef.current) return;
    const dx = e.clientX - d.x;
    if (Math.abs(dx) > 4) d.moved = true;
    if (d.moved) pickerRef.current.scrollLeft = d.left - dx;
  }
  function onPickerWinUp() {
    const d = pickerDrag.current;
    if (d?.moved) pickerSuppressClick.current = true;
    pickerDrag.current = null;
    window.removeEventListener('pointermove', onPickerWinMove);
  }
  function onPickerClickCapture(e) {
    if (!pickerSuppressClick.current) return;
    pickerSuppressClick.current = false;
    e.preventDefault();
    e.stopPropagation();
  }

  // 🎁 indicações: modal com progresso + link compartilhável
  function openRef() {
    setRefOpen(true);
    api('/referral').then(r => { if (r.ok) setRefStats(r.data); });
  }
  async function shareRef() {
    const url = `${window.location.origin}/app?ref=${user?.id || ''}`;
    const text = 'Bora pro rolê? Baixa o Agita e entra pelo meu link 🎉';
    if (navigator.share) {
      try { await navigator.share({ title: 'Agita', text, url }); return; } catch {}
    }
    try {
      await navigator.clipboard.writeText(url);
      setRefCopied(true);
      setTimeout(() => setRefCopied(false), 2000);
    } catch {}
  }

  const liveCount = parties.filter(p => p.status === 'LIVE').length;

  // lista ordenada por proximidade — sem GPS ainda, mantém a ordem do servidor.
  // Rolê secreto só chega aqui pra quem criou/entrou (party_access no server)
  // e aparece com cadeado 🔒.
  const partyDist = p => pos ? haversineKm(pos[0], pos[1], p.lat, p.lng) : null;
  const STATUS_RANK = { LIVE: 0, COOLING: 1, CANDIDATE: 2 };
  const sortedParties = pos
    ? [...parties].sort((a, b) =>
        (STATUS_RANK[a.status] ?? 3) - (STATUS_RANK[b.status] ?? 3) || partyDist(a) - partyDist(b))
    : [...parties].sort((a, b) => (STATUS_RANK[a.status] ?? 3) - (STATUS_RANK[b.status] ?? 3));
  const openParty = (p) => {
    if (!pos) { setToast('📍 Ativa a localização pra entrar no rolê'); return; }
    navigate('/festa/' + p.id);
  };

  const storeGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };

  // notificação nativa (app): avisa quando festa vira AO VIVO
  const isNative = !!window.Capacitor?.isNativePlatform?.();
  const seenLive = useRef(new Set(JSON.parse(storeGet('agita_seen_live') || '[]')));
  async function nativeNotify(title, body) {
    try {
      const { LocalNotifications } = await import('@capacitor/local-notifications');
      await LocalNotifications.schedule({
        notifications: [{ id: Date.now() % 2147483647, title, body, channelId: 'agita', smallIcon: 'ic_notification' }]
      });
    } catch {}
  }
  // APK: avisos vão pra barra de notificações; navegador: toast dentro do app
  const notify = (m) => { if (isNative) nativeNotify('Agita', m); else setToast(m); };

  function checkNewLive(list) {
    if (!isNative) return;
    list.filter(p => p.status === 'LIVE').forEach(p => {
      if (!seenLive.current.has(p.id)) {
        seenLive.current.add(p.id);
        try { localStorage.setItem('agita_seen_live', JSON.stringify([...seenLive.current].slice(-300))); } catch {}
        nativeNotify('🎧 Rolê agora!', `Dá uma olhada: ${p.name} — toca pra entrar no rolê`);
      }
    });
  }

  // chegando perto de uma festa (dentro de radius+200m) → notifica 1x a cada 6h por festa
  function checkNearParty(list) {
    if (!pos) return;
    const pings = JSON.parse(storeGet('agita_party_ping') || '{}');
    const now = Date.now();
    let dirty = false;
    list.forEach(p => {
      const d = haversineKm(pos[0], pos[1], p.lat, p.lng) * 1000;
      if (d <= (p.radius_m || 300) + 200 && now - (pings[p.id] || 0) > 6 * 3600e3) {
        pings[p.id] = now; dirty = true;
        const dist = d < 1000 ? `${Math.round(d)}m` : `${(d / 1000).toFixed(1)}km`;
        const title = '🎧 Rolê perto de você!';
        const body = `${p.name} — a ${dist}. Vem sentir o grave.`;
        if (isNative) nativeNotify(title, body);
        else setToast(`${title} — ${p.name} a ${dist}`);
      }
    });
    if (dirty) { try { localStorage.setItem('agita_party_ping', JSON.stringify(pings)); } catch {} }
  }

  return (
    <div className="home">
      {toast && <div className="toast" onClick={() => navigate('/festa/' + (parties.find(p => p.status === 'LIVE')?.id || ''))}><span>{toast}</span><button className="toast-x" onClick={e => { e.stopPropagation(); setToast(null); }}>✕</button></div>}

      <div className="hero">
        <div className="hero-top">
          <h1>O rolê é agora.</h1>
          {(liveCount > 0 || parties.length > 0) && <p>{liveCount > 0
            ? `🔥 ${liveCount} rolê${liveCount > 1 ? 's' : ''} no ar agora`
            : `🎉 ${parties.length} rolê${parties.length > 1 ? 's' : ''} rolando — dá uma olhada`}</p>}
        </div>
        <div className="hero-actions">
          <button className="btn-primary big" onClick={() => checkin(false)} disabled={!pos || checking}>
            {!pos || checking ? '📍 Localizando...' : '📍 Toque para começar'}
          </button>
          <button className="btn-secondary" onClick={() => checkin(true)} disabled={!pos || checking}
            title="Rolê invisível no mapa — só entra quem tiver o link (premium)">🔒 Rolê Secreto</button>
          {pos && user && !user.is_anon && (
            <button className="btn-secondary ref-btn" onClick={openRef}
              title="Indica o Agita — a cada 3 amigos que entram, tu ganha Premium">🎁 Indique e ganhe</button>
          )}
        </div>
        <div className={`type-picker ${pickerEdges.left ? 'fade-l' : ''} ${pickerEdges.right ? 'fade-r' : ''}`} ref={pickerRef}
          onScroll={updatePickerEdges}
          onPointerDown={onPickerDown}
          onClickCapture={onPickerClickCapture}>
          {Object.entries(partyTypes).map(([key, t]) => (
            <button key={key}
              className={`type-chip ${ptype === key ? 'sel' : ''}`}
              style={{ '--chip-c': typeColor(key) }}
              onClick={() => setPtype(key)}
              title={t.desc}>
              <span className="type-chip-icon">{t.icon}</span>
              <span className="type-chip-main">{t.label}</span>
              <small className="type-chip-desc">{t.desc}</small>
            </button>
          ))}
        </div>
        {geoErr && (
          <p className="hint">
            {geoErr}{' '}
            <button className="linklike" onClick={() => setGeoRetry(r => r + 1)}>tentar de novo</button>
          </p>
        )}
        {geoStale && !geoErr && (
          <p className="hint">📍 Atualizando localização… já já volta</p>
        )}
      </div>

      <div className="map-wrap">
        <MapContainer center={[-15.83, -47.88]} zoom={10} className="map"
          dragging={false} scrollWheelZoom={false} touchZoom={false} doubleClickZoom={false} boxZoom={false}
          attributionControl={false}>
          <TileLayer url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
            attribution='&copy; OpenStreetMap' />
          {pos && <CircleMarker center={pos} radius={8} pathOptions={{ color: '#fff', fillColor: '#7c3aed', fillOpacity: 1, weight: 3 }} />}
          {framed && parties.map(p => {
            const st = STATUS_STYLE[p.status] || STATUS_STYLE.CANDIDATE;
            const tc = typeColor(p.party_type);
            return (
              <React.Fragment key={p.id}>
                <Circle center={[p.lat, p.lng]} radius={p.radius_m || 300}
                  pathOptions={{ color: tc, weight: 1, dashArray: '4 6', fillOpacity: 0.06 }} />
                <Marker position={[p.lat, p.lng]}
                  icon={divIcon({
                    className: 'map-dot-wrap',
                    html: `<span class="map-dot${p.status === 'LIVE' ? ' live' : ''}" style="background:${tc}"></span>`,
                    iconSize: [18, 18], iconAnchor: [9, 9],
                  })}>
                  {p.status === 'LIVE' && p.people > 0 && (
                    <Tooltip direction="top" offset={[0, -8]}>{p.people} no rolê</Tooltip>
                  )}
                  <Popup>
                    <b>{p.is_private ? '🔒 ' : ''}{st.emoji} {p.name}</b><br />
                    {typeInfo(p.party_type).icon} {typeInfo(p.party_type).label} · {partyLabel(p, st)} · {p.people || 0} no rolê
                    {p.top_styles?.length ? <><br />{p.top_styles.join(' · ')}</> : null}
                    {pos ? <><br />a {haversineKm(pos[0], pos[1], p.lat, p.lng).toFixed(1)} km</> : null}
                    <br />
                    <button className="btn-primary" style={{ marginTop: 6, padding: '4px 10px', fontSize: 13 }}
                      onClick={() => openParty(p)}>
                      ⚡ Entrar no rolê
                    </button>
                  </Popup>
                </Marker>
              </React.Fragment>
            );
          })}
          {framed && visibleEvents.map(ev => {
            const ec = eventColor(ev.category);
            const ci = evCatInfo(ev.category);
            return (
            <React.Fragment key={ev.id}>
              <Circle center={[ev.lat, ev.lng]} radius={ev.radius_m || 400}
                pathOptions={{ color: ec, weight: 1, dashArray: '2 6', fillOpacity: 0.05 }} />
              <Marker position={[ev.lat, ev.lng]}
                icon={divIcon({ className: 'map-dot-wrap', html: `<span class="map-dot" style="background:${ec}"></span>`, iconSize: [18, 18], iconAnchor: [9, 9] })}>
                <Popup>
                  <b>🎫 {ev.name}</b><br />
                  {ci.icon} {ci.label}
                  {' · '}📅 {ev.starts_at ? new Date(ev.starts_at).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : 'hoje'}
                  {ev.venue ? <><br />📍 {ev.venue}</> : null}
                  {ev.description ? <><br /><small>{ev.description.length > 160 ? ev.description.slice(0, 160) + '…' : ev.description}</small></> : null}
                  {pos ? <><br />a {haversineKm(pos[0], pos[1], ev.lat, ev.lng).toFixed(1)} km</> : null}
                  <br />
                  <button className="btn-primary" style={{ marginTop: 6, padding: '4px 10px', fontSize: 13 }}
                    onClick={() => openEvent(ev)}>
                    {ev.linked_party_id ? '⚡ Entrar no rolê' : '🎉 Criar rolê do evento'}
                  </button>
                </Popup>
              </Marker>
            </React.Fragment>
            );
          })}
          <FitAll parties={parties} events={visibleEvents} pos={pos} booted={booted} gpsDone={!!pos || !!geoErr || gpsGrace} onReady={() => setFramed(true)} />
        </MapContainer>
        {!framed && (
          <div className="map-loading"><div className="map-loading-card">📍 Carregando mapa…</div></div>
        )}
        {framed && events.length > 0 && (
          <div className="evcat-bar">
            <button className={`evcat-chip${evCat === 'all' ? ' sel' : ''}`}
              onClick={() => pickEvCat('all')}>
              🎪 Todos <b>{events.length}</b>
            </button>
            {evCatKeys.map(k => {
              const ci = evCatInfo(k);
              return (
                <button key={k} className={`evcat-chip${evCat === k ? ' sel' : ''}`}
                  style={{ '--chip-c': ci.color }}
                  onClick={() => pickEvCat(k)}
                  title={ci.desc || ci.label}>
                  {ci.icon} {ci.label} <b>{evCatCounts[k]}</b>
                </button>
              );
            })}
          </div>
        )}
        {framed && (() => {
          const items = [];
          [...new Set(parties.map(p => p.party_type))].forEach(t =>
            items.push({ c: typeColor(t), label: `${typeInfo(t).icon} ${typeInfo(t).label}` }));
          [...new Set(visibleEvents.map(e => e.category || 'outros'))].forEach(c => {
            const ci = evCatInfo(c);
            items.push({ c: ci.color || eventColor(c), label: `${ci.icon} ${ci.label}` });
          });
          if (pos) items.push({ c: '#7c3aed', label: '📍 Você' });
          // 1 entrada por tipo/cor presente no mapa — fontes diferentes
          // com a mesma cor+rótulo não duplicam a legenda
          const seenLg = new Set();
          const uniqItems = items.filter(it => {
            const k = it.c + '|' + it.label;
            if (seenLg.has(k)) return false;
            seenLg.add(k); return true;
          });
          if (!uniqItems.length) return null;
          return (
            <div className="map-legend">
              {uniqItems.map((it, i) => (
                <span key={i} className="map-legend-item">
                  <i style={{ background: it.c }} />{it.label}
                </span>
              ))}
            </div>
          );
        })()}
      </div>

      <section className="chat-list">
        <h2>🎧 Rolando Agora</h2>
        {!pos && <p className="empty geo-lock">📍 Ativa a localização pra liberar os rolês</p>}
        {parties.length === 0 && pos && <p className="empty">Nenhum rolê por perto ainda. Abra o primeiro!</p>}
        {sortedParties.map(p => {
          const st = STATUS_STYLE[p.status] || STATUS_STYLE.CANDIDATE;
          return (
            <button key={p.id} className={`chat-row${pos ? '' : ' locked'}`} onClick={() => openParty(p)}>
              <span className="chat-avatar" style={{ background: typeColor(p.party_type) }}>{p.is_private ? '🔒' : typeInfo(p.party_type).icon}</span>
              <span className="chat-main">
                <span className="chat-top">
                  <b>{p.name}</b>
                  <span className="chat-time">{msgTime(p.last_msg?.created_at)}</span>
                </span>
                <span className="chat-preview">
                  {lastMsgPreview(p.last_msg)}
                </span>
                <span className="chat-meta">
                  <span style={{ color: st.color }}>● {partyLabel(p, st)}</span>
                  {' '}· {p.people || 0} no rolê
                  {pos ? ` · a ${haversineKm(pos[0], pos[1], p.lat, p.lng).toFixed(1)} km` : ''}
                </span>
              </span>
              {p.status === 'LIVE' && (
                <span className="quick-join" role="button" tabIndex={0}
                  onClick={e => { e.stopPropagation(); quickJoin(p); }}
                  onKeyDown={e => { if (e.key === 'Enter') { e.stopPropagation(); quickJoin(p); } }}
                  title="Confirmar presença agora">⚡</span>
              )}
            </button>
          );
        })}
      </section>

      {refOpen && (
        <div className="modal-backdrop" onClick={() => setRefOpen(false)}>
          <div className="modal ref-modal" onClick={e => e.stopPropagation()}>
            <button className="modal-close" onClick={() => setRefOpen(false)}>✕</button>
            <h2>🎁 Indique e ganhe Premium</h2>
            <p className="ref-sub">Cada <b>3 amigos</b> que entrarem pelo teu link, <b>logarem e começarem a usar</b> o Agita, tu ganha <b>Premium</b> — sem pagar nada.</p>
            {refStats && (
              <div className="ref-progress">
                <div className="ref-bar"><div className="ref-fill" style={{ width: `${Math.min(100, (refStats.progress || 0) / 3 * 100)}%` }} /></div>
                <span className="ref-count">
                  {(refStats.progress || 0)}/3 nesta rodada · {refStats.qualified || 0} usando o app{(refStats.qualified || 0) === 1 ? '' : 's'}
                  {refStats.pending > 0 ? ` (+${refStats.pending} aguardando 1º uso)` : ''}
                  {refStats.rewards > 0 ? ` · 🏆 ${refStats.rewards} prêmio${refStats.rewards > 1 ? 's' : ''}` : ''}
                </span>
              </div>
            )}
            {refStats?.premium && <p className="ref-premium">💎 Tu já é Premium — continua indicando que o prêmio se repete!</p>}
            <button className="btn-primary ref-share" onClick={shareRef}>📤 Compartilhar meu link</button>
            {refCopied && <p className="hint">✅ Link copiado!</p>}
            <p className="ref-hint">Conta quando o amigo <b>entra com Google</b> (ou conta) <b>e faz o primeiro check-in</b> — só login não vale, e cada aparelho conta uma vez só.</p>
          </div>
        </div>
      )}

      {showNotifPrompt && (
        <div className="modal-backdrop" onClick={() => setShowNotifPrompt(false)}>
          <div className="modal confirm-modal" onClick={e => e.stopPropagation()}>
            <button className="modal-close" onClick={() => setShowNotifPrompt(false)}>✕</button>
            <h2>🔔 Ativar notificações</h2>
            <p>Pra você saber na hora quando o rolê virar ao vivo e quando alguém te chamar, ativa as notificações do Agita.</p>
            <div className="confirm-actions">
              <button className="btn-primary" onClick={() => {
                try { window.AgitaNative?.openNotificationSettings?.(); } catch {}
                setShowNotifPrompt(false);
              }}>⚙️ Abrir ajustes</button>
              <button className="btn-secondary" onClick={() => setShowNotifPrompt(false)}>Agora não</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
