import React, { useEffect, useState, useRef, useMemo, useCallback } from 'react';
import { MapContainer, TileLayer, CircleMarker, Circle, Popup, useMap, Marker, Tooltip } from 'react-leaflet';
import { divIcon } from 'leaflet';
import { useNavigate } from 'react-router-dom';
import { api, ensurePushSubscription, getInstallId, requestNativeGeoPermission, syncGeofences } from '../api.js';
import { App as CapApp } from '@capacitor/app';
import { useAuth } from '../App.jsx';
import { io } from 'socket.io-client';
import { getToken } from '../api.js';
import { getGeo, saveGeo } from '../geo.js';
import { demoOn, DEMO_PARTIES, DEMO_EVENTS } from '../demoTour.js';
import 'leaflet/dist/leaflet.css';

// link externo (ingresso do evento): no APK abre no navegador do sistema,
// na web abre aba nova
function openExternal(url) {
  if (!url) return;
  if (window.Capacitor?.isNativePlatform?.()) {
    CapApp.openUrl({ url }).catch(() => window.open(url, '_blank'));
  } else {
    window.open(url, '_blank');
  }
}

// corpo rolável do popup com scrollbar PRÓPRIA em DOM - a nativa do
// WebView do Android é overlay e some sozinha; aqui a barra é um
// elemento do app: sempre visível, na cor do tema, proporcional
function ScrollBody({ children }) {
  const ref = useRef(null);
  const thumbRef = useRef(null);
  useEffect(() => {
    const el = ref.current;
    const th = thumbRef.current;
    if (!el || !th) return;
    // polegar posicionado DIRETO no DOM - zero React no caminho do
    // scroll. Com setState por evento o React agrupa e o polegar
    // atrasa em relação ao conteúdo ("não chega no fim", "some")
    const paint = () => {
      const { scrollHeight, clientHeight, scrollTop } = el;
      const trackH = th.parentElement.clientHeight || clientHeight;
      const scrollable = scrollHeight > clientHeight + 2;
      const h = scrollable
        ? Math.max(24, Math.min(1, clientHeight / scrollHeight) * trackH)
        : trackH;
      const travel = Math.max(0, trackH - h);
      const y = scrollable && travel > 0
        ? (scrollTop / (scrollHeight - clientHeight)) * travel
        : 0;
      th.style.height = h + 'px';
      th.style.transform = `translateY(${y}px)`;
      // sem overflow: polegar clarinho - lê-se "nada pra rolar",
      // não "barra quebrada"
      th.style.opacity = scrollable ? '1' : '0.35';
    };
    paint();
    el.addEventListener('scroll', paint, { passive: true });
    // RO na caixa não pega conteúdo async crescendo (rota do EtaBit etc);
    // MutationObserver cobre inserts sem depender de resize do pai
    const ro = new ResizeObserver(paint);
    ro.observe(el);
    const mo = new MutationObserver(paint);
    mo.observe(el, { childList: true, subtree: true, characterData: true });
    return () => {
      el.removeEventListener('scroll', paint);
      ro.disconnect();
      mo.disconnect();
    };
  }, []);
  // arrastar o polegar rola o conteúdo - curso útil = trilha - polegar,
  // com offset de onde o dedo pegou (vai de ponta a ponta)
  const onThumbDown = e => {
    e.preventDefault();
    const el = ref.current;
    const th = thumbRef.current;
    const track = th && th.parentElement;
    if (!el || !th || !track) return;
    const trackRect = track.getBoundingClientRect();
    const thumbRect = th.getBoundingClientRect();
    const grab = e.clientY - thumbRect.top;
    const move = ev => {
      const travel = Math.max(1, trackRect.height - thumbRect.height);
      const pos = ev.clientY - trackRect.top - grab;
      const maxScroll = el.scrollHeight - el.clientHeight;
      el.scrollTop = Math.max(0, Math.min(1, pos / travel)) * maxScroll;
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };
  // toque na trilha (fora do polegar) pula pra posição proporcional -
  // comportamento de scrollbar nativa, ajuda em tela pequena
  const onTrackDown = e => {
    if (e.target !== e.currentTarget) return;
    const el = ref.current;
    if (!el) return;
    const trackRect = e.currentTarget.getBoundingClientRect();
    const thumbRect = thumbRef.current?.getBoundingClientRect();
    const travel = Math.max(1, trackRect.height - (thumbRect?.height || 0));
    const pos = e.clientY - trackRect.top - (thumbRect?.height || 0) / 2;
    const maxScroll = el.scrollHeight - el.clientHeight;
    el.scrollTop = Math.max(0, Math.min(1, pos / travel)) * maxScroll;
  };
  return (
    <div className="ev-popup-clip">
      <div className="ev-popup-body" ref={ref}>
        {children}
      </div>
      <div className="ev-scroll" aria-hidden="true" onPointerDown={onTrackDown}>
        <div className="ev-scroll-thumb" ref={thumbRef}
          style={{ height: 0 }}
          onPointerDown={onThumbDown} />
      </div>
    </div>
  );
}

function haversineKm(lat1, lng1, lat2, lng2) {
  const R = 6371, t = d => d * Math.PI / 180;
  const a = Math.sin(t(lat2 - lat1) / 2) ** 2 +
    Math.cos(t(lat1)) * Math.cos(t(lat2)) * Math.sin(t(lng2 - lng1) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

// tempo de chegada no popup do mapa - SEMPRE mostra algo quando tem GPS:
// evento já traz eta_min do /api/events; os que faltam (TomTom fora/cota)
// e os rolê orgânicos buscam /api/route ao abrir o popup; se a rota
// falhar, estimativa por distância (a pé ~5km/h, carro ~30km/h).
function EtaBit({ pos, to, preset }) {
  const [eta, setEta] = useState(preset ? { min: preset.min, km: preset.km, walk: preset.walk } : null);
  const toKey = to ? `${to[0].toFixed(4)},${to[1].toFixed(4)}` : null;
  const fromKey = pos ? `${pos[0].toFixed(4)},${pos[1].toFixed(4)}` : null;
  useEffect(() => {
    if (preset || !pos || !to) return;
    let dead = false;
    (async () => {
      try {
        const r = await api(`/route?from=${pos[0]},${pos[1]}&to=${to[0]},${to[1]}`);
        if (dead) return;
        if (r.ok && r.data?.minutes) {
          setEta({ min: r.data.minutes, km: r.data.km });
        } else {
          const d = haversineKm(pos[0], pos[1], to[0], to[1]);
          setEta(d < 1.2
            ? { min: Math.max(1, Math.round(d * 12)), km: Math.round(d * 10) / 10, walk: true }
            : { min: Math.max(1, Math.round(d * 2)), km: Math.round(d * 10) / 10 });
        }
      } catch { /* sem ETA, estimativa já cobre; não mostra erro no popup */ }
    })();
    return () => { dead = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fromKey, toKey, preset]);
  if (!eta) return <><br />🚗 calculando trajeto…</>;
  return <><br />{eta.walk ? '🚶' : '🚗'} ~{eta.min} min{eta.walk ? ' a pé' : ''}{eta.km ? ` · ${eta.km} km` : ''}</>;
}

// distância/tempo exibido nas listas: reta NÃO é estrada (quarteirão,
// mão dupla, parque). Quando o evento já traz ETA real do TomTom
// (ev.eta_min) usa ele; sem ETA, estima com fator de contorno urbano
// (~1,3x) — sempre com "~" pra não fingir precisão que não tem.
function legInfo(pos, lat, lng, ev) {
  if (!pos || lat == null) return null;
  const crow = haversineKm(pos[0], pos[1], lat, lng);
  if (ev?.eta_min) {
    const km = ev.eta_km ?? Math.round(crow * 1.3 * 10) / 10;
    return ev.eta_walk
      ? `🚶 ~${ev.eta_min} min a pé · ${km} km`
      : `🚗 ~${ev.eta_min} min · ${km} km`;
  }
  const road = crow * 1.3;
  if (crow < 1.5) return `🚶 ~${Math.max(1, Math.round(crow * 12))} min · ~${road.toFixed(1)} km`;
  return `🚗 ~${Math.max(1, Math.round(road / 30 * 60))} min · ~${road.toFixed(1)} km`;
}

const STATUS_STYLE = {
  LIVE: { color: '#22c55e', label: 'AO VIVO', emoji: '🎉' },
  COOLING: { color: '#f59e0b', label: 'ESFRIANDO', emoji: '🌙' },
  CANDIDATE: { color: '#a78bfa', label: 'AQUECENDO', emoji: '✨' },
};
// cor por TIPO de rolê, marcador do mapa e borda do chip seletor
const TYPE_COLORS = {
  festinha: '#22c55e',
  after: '#a78bfa',
  openair: '#06b6d4',
  rave: '#ec4899',
  eletrônica: '#f97316',
  estudio: '#3b82f6',
};
const typeColor = (t) => TYPE_COLORS[t] || '#94a3b8';
// eventos externos = ponto LARANJA sempre, categoria aparece só por
// ícone/label (chips, popup, legenda). Cores por categoria se misturavam
// com as cores dos tipos de rolê no mapa (eletrônica rosa = rave rosa…).
const EVENT_COLOR = '#f59e0b';
const EVENT_CAT_COLORS = {
  eletronica: EVENT_COLOR, shows: EVENT_COLOR, festa: EVENT_COLOR, comedia: EVENT_COLOR,
  teatro: EVENT_COLOR, esportes: EVENT_COLOR, infantil: EVENT_COLOR, religioso: EVENT_COLOR,
  bares: EVENT_COLOR, outros: EVENT_COLOR,
};
const eventColor = (cat) => EVENT_CAT_COLORS[cat || 'outros'] || EVENT_COLOR;
// metadados de fallback caso /api/config não carregue (offline etc.)
const EVENT_CAT_META = {
  eletronica: { icon: '🎧', label: 'Eletrônica', color: EVENT_COLOR }, shows: { icon: '🎤', label: 'Shows', color: EVENT_COLOR },
  festa: { icon: '🎊', label: 'Festas', color: EVENT_COLOR },
  comedia: { icon: '😂', label: 'Stand-up', color: EVENT_COLOR }, teatro: { icon: '🎭', label: 'Teatro', color: EVENT_COLOR },
  esportes: { icon: '⚽', label: 'Esportes' }, infantil: { icon: '🧸', label: 'Infantil' },
  religioso: { icon: '⛪', label: 'Religioso' }, bares: { icon: '🍻', label: 'Bares', color: EVENT_COLOR }, outros: { icon: '🎪', label: 'Outros' },
};
// nome de exibição da fonte do evento agendado (scheduled_events.source)
const EV_SOURCE_NAMES = {
  sympla: 'Sympla', ingresse: 'Ingresse', bilheteria: 'Bilheteria Digital',
  meubilhete: 'MeuBilhete', funwave: 'Funwave', rolebom: 'Rolebom',
};
const evSource = (s) => EV_SOURCE_NAMES[s] || (s ? s[0].toUpperCase() + s.slice(1) : null);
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

// enquadra rolê E eventos no mapa; sem nada, centraliza na posição do usuário
// zoom inteligente: quanto mais pontos no mapa, mais longe a câmera
// fica, sempre enquadrando rolê + eventos + o próprio usuário.
function smartMaxZoom(n) {
  if (n <= 1) return 16;
  if (n <= 4) return 15;
  if (n <= 10) return 13.5;
  if (n <= 25) return 12;
  if (n <= 60) return 10.5;
  return 9;
}

// "começa em 2h" / "acontecendo agora", urgência no popup do evento
function startsIn(ts) {
  if (!ts) return null;
  const d = new Date(ts).getTime() - Date.now();
  if (d <= 0) return 'acontecendo agora';
  if (d < 3600e3) return `começa em ${Math.max(1, Math.round(d / 60000))}min`;
  if (d < 86400e3) return `começa em ${Math.round(d / 3600e3)}h`;
  return null; // multi-dia: a data absoluta já aparece na linha de cima
}

// faixa de horário do evento na lista/popup: "Começa HH:MM" sempre,
// fim só quando é confiável — esconde fim zerado/ausente, span >14h
// cai pra "a partir das" (ends_at podre da fonte) e virada de dia vira
// "termina amanhã às HH:MM" em vez de um críptico (+1)
function evHours(ev) {
  if (!ev?.starts_at) return '';
  const s = new Date(ev.starts_at);
  if (isNaN(s)) return '';
  const fmt = d => d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', hour12: false });
  const e = ev.ends_at ? new Date(ev.ends_at) : null;
  if (!e || isNaN(e) || e <= s) return `Começa ${fmt(s)}`;
  if ((e - s) / 36e5 > 14) return `Começa a partir das ${fmt(s)}`;
  if (s.toDateString() === e.toDateString()) return `Começa ${fmt(s)} · até ${fmt(e)}`;
  return `Começa ${fmt(s)} · termina amanhã às ${fmt(e)}`;
}

// descrição de evento: colapsa whitespace (fontes mandam texto com
// quebras/markdown) e corta no limite de PALAVRA, slice(0,160) cortava
// "INFORMAÇÕES:" no meio e poluía o popup
function clipDesc(d, max = 400) {
  const t = (d || '').replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  return t.slice(0, max).replace(/\s+\S*$/, '') + '…';
}

// esconde os overlays do mapa (chips/legenda) enquanto um popup está
// aberto, o popup do Leaflet não consegue ficar acima deles por causa
// do stacking context do map-pane
function PopupSync({ onPopup }) {
  const map = useMap();
  useEffect(() => {
    const open = () => onPopup(true);
    const close = () => onPopup(false);
    map.on('popupopen', open);
    map.on('popupclose', close);
    return () => { map.off('popupopen', open); map.off('popupclose', close); };
  }, [map, onPopup]);
  return null;
}

// a cada movimento do mapa (debounce) avisa o centro da vista, o Home
// re-busca /api/events com clat/clon e o raio de 80km acompanha o mapa
function MapMoveSync({ onMove, autoCamUntil }) {
  const map = useMap();
  const timer = useRef(null);
  const last = useRef(null); // {pt, zoom}, pinch/zoom muda zoom sem mover o centro
  useEffect(() => {
    const h = () => {
      clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        const c = map.getCenter();
        const pt = [c.lat, c.lng];
        const z = map.getZoom();
        // qualquer moveend do usuário (arraste, pinça, zoom) marca que a
        // câmera é dele, o auto-enquadrar para até ele apertar 📍.
        // Voo automático (FitAll/📍) é ignorado pela janela autoCamUntil
        if (autoCamUntil && Date.now() < autoCamUntil.current) {
          last.current = { pt, zoom: z };
          return;
        }
        const prev = last.current;
        const moved = !prev ||
          haversineKm(prev.pt[0], prev.pt[1], pt[0], pt[1]) > 0.05 ||
          Math.abs(prev.zoom - z) > 0.3;
        if (!moved) return;
        last.current = { pt, zoom: z };
        onMove(pt);
      }, 900);
    };
    map.on('moveend', h);
    return () => { map.off('moveend', h); clearTimeout(timer.current); };
  }, [map, onMove]);
  return null;
}

// esconde os pontos de rolê/evento durante QUALQUER movimento da câmera
// (arraste, pinça, zoom, flyTo): os markers somem no movestart e só
// voltam ~200ms depois do moveend, quando a câmera já parou de vez
function CamBusyWatcher({ onBusy }) {
  const map = useMap();
  const pending = useRef(null);
  useEffect(() => {
    // sem contador: flyTo interrompido por arraste dispara movestart 2x
    // mas moveend 1x — contador travava e os dots nunca voltavam.
    // boolean + timer: qualquer start cancela a liberação pendente
    const start = () => { clearTimeout(pending.current); onBusy(true); };
    const end = () => {
      clearTimeout(pending.current);
      pending.current = setTimeout(() => onBusy(false), 200);
    };
    map.on('movestart zoomstart', start);
    map.on('moveend zoomend', end);
    return () => {
      map.off('movestart zoomstart', start);
      map.off('moveend zoomend', end);
      clearTimeout(pending.current);
    };
  }, [map, onBusy]);
  return null;
}

// ao fechar o popup (X), o mapa voa até o ponto do evento/rolê -
// o usuário fica olhando exatamente onde clicou, não no meio do nada
function PopupRecenter() {
  const map = useMap();
  const zoomRef = useRef(null); // zoom do momento em que o popup abriu
  useEffect(() => {
    const onOpen = () => { zoomRef.current = map.getZoom(); };
    const onClose = (e) => {
      const ll = e?.popup?.getLatLng?.() || map._popup?._latlng;
      if (ll) map.flyTo([ll.lat, ll.lng], zoomRef.current ?? 14, { duration: 0.6 });
    };
    map.on('popupopen', onOpen);
    map.on('popupclose', onClose);
    return () => { map.off('popupopen', onOpen); map.off('popupclose', onClose); };
  }, [map]);
  return null;
}

function FitAll({ parties, events, pos, booted, gpsDone, navLock, camHold, autoCamUntil, paused, onReady, onFlight }) {
  const map = useMap();
  const lastKey = useRef(null); // null ≠ '', primeiro enquadramento sempre voa
  const readyRef = useRef(onReady);
  readyRef.current = onReady;
  useEffect(() => {
    if (!booted || !gpsDone) return; // espera dados + GPS resolver (com folga)
    // câmera CONGELADA durante a atualização de eventos, sem isso o
    // mapa ficava voando entre cidades a cada lote de pontos novo
    if (paused) { readyRef.current?.(); return; }
    const worldPts = [
      ...parties.map(p => [p.lat, p.lng]),
      ...(events || []).map(e => [e.lat, e.lng]),
    ];
    // pos arredondado (~11km) - GPS refina a posição várias vezes na
    // abertura e não pode disparar flyToBounds toda hora
    const posPt = pos ? pos.map(c => Math.round(c * 10) / 10) : null;
    const pts = posPt ? [...worldPts, posPt] : worldPts;
    if (!pts.length) { readyRef.current?.(); return; }
    // moveend + timeout de segurança: se a câmera já estiver no lugar
    // o evento pode não disparar e o preload ficaria preso.
    // reporta o zoom final, o botão "voltar pra mim" usa esse zoom
    // pra voltar à visão geral de todos os pontos. Só reporta quando
    // um fly real aconteceu nesta execução, re-runs por GPS não
    // podem sobrescrever o zoom da abertura com o zoom do pinch
    let finished = false;
    let flew = false;
    const done = () => {
      if (finished) return; finished = true;
      // só limpa o "em voo" se ESTE run voou, re-runs por GPS/dados
      // com os mesmos pontos caiam aqui no meio da animação e faziam
      // os dots pipocarem antes do zoom terminar
      if (flew) onFlight?.(false);
      readyRef.current?.(flew ? map.getZoom() : undefined);
    };
    map.once('moveend', done);
    setTimeout(done, 2000);
    // re-voa SÓ quando os pontos do MUNDO mudam (rolê/evento novo).
    // GPS andando ou usuário dando pinça/arrasto NUNCA reenquadram -
    // antes o pos saindo dos bounds (ou o caso de 1 ponto só) disparava
    // flyTo/flyToBounds e o mapa "voltava pro zoom anterior" após o gesto
    const wKey = worldPts.map(p => p.join(',')).sort().join('|');
    if (wKey === lastKey.current) { done(); return; }
    lastKey.current = wKey;
    // RE-ENQUADRA SEMPRE que o conjunto de pontos muda, a regra do
    // usuário é "nenhum evento escondido": chegou evento/role novo ou
    // saiu (filtro de categoria), o flyToBounds recalcula o zoom pra
    // todos caberem. As travas abaixo garantem que isso NUNCA briga
    // com o usuário:
    //  - paused: coleta rodando → câmera congela
    //  - camHold: usuário comandou a câmera → automático morto até 📍
    //  - navLock 8s: gesto muito recente não é sequestrado
    //  - wKey igual: nada mudou de verdade → nem tenta
    // usuário comandou a câmera (arrastou, pinçou ou apertou 📍), a
    // atualização de eventos NUNCA pode sequestrar a vista de volta;
    // camHold só sai quando ele aperta 📍 de novo
    if (camHold && camHold.current) { done(); return; }
    // usuário acabou de comandar a câmera (botão 📍), um refly automático
    // por ponto novo não pode sequestrar o retorno pra posição dele
    if (navLock && Date.now() - navLock.current < 8000) { done(); return; }
    const markAuto = () => { if (autoCamUntil) autoCamUntil.current = Date.now() + 2500; };
    const mark = () => { if (autoCamUntil) { map.once('moveend', markAuto); setTimeout(markAuto, 2500); } };
    flew = true;
    onFlight?.(true);
    if (pts.length === 1) {
      // um ponto só (você sem eventos/rolê por perto): zoom de cidade
      map.flyTo(pts[0], 12, { duration: 0.9 });
    } else {
      // enquadra TUDO que está no mapa: sua posição + todos os eventos
      // e rolê do raio, o flyToBounds calcula o zoom que faz todos
      // os marcadores caberem; maxZoom limita a aproximação quando os
      // pontos estão colados (não pode virar pin de quarteirão)
      map.flyToBounds(pts, {
        padding: [50, 50],
        maxZoom: Math.min(smartMaxZoom(pts.length), 13),
        duration: 0.9,
      });
    }
    mark();
  }, [parties, events, pos, booted, gpsDone, paused]);
  return null;
}

export default function Home() {
  const [pos, setPos] = useState(null);
  const [posLive, setPosLive] = useState(false); // pos veio de fix de GPS real, cache sozinho NÃO registra cidade
  const homeZoomRef = useRef(null); // zoom da abertura (todos os pontos), usado no botão 📍
  const [posAcc, setPosAcc] = useState(null); // precisão do último fix (m), vai pro servidor na tolerância
  const [geoErr, setGeoErr] = useState('');
  const [parties, setParties] = useState([]);
  const [checking, setChecking] = useState(false);
  const [tab, setTab] = useState('explore'); // 'mine' = Faça seu rolê · 'explore' = Encontre seu rolê (abre primeiro)
  // mapa sempre aberto na aba Encontrar rolê (sem recolher)
  const [secretInfo, setSecretInfo] = useState(false);
  const [typeWarn, setTypeWarn] = useState(false);
  const [events, setEvents] = useState([]);
  const [copiedLink, setCopiedLink] = useState(null); // id do evento cujo link foi copiado
  const [toast, setToast] = useState(null);
  const [partyTypes, setPartyTypes] = useState({});
  const [ptype, setPtype] = useState('');
  const [eventCats, setEventCats] = useState({});
  // filtro de categoria dos eventos do mapa - NÃO persiste: reabrir o
  // app sempre mostra TODOS os eventos (um 'festa' salvo escondia os outros)
  const [evCat, setEvCat] = useState('all');
  // camada de trânsito TomTom - DESLIGADA por padrão a cada abertura do
  // mapa (visual polui); usuário liga no botão 🚦 e a escolha persiste
  const [traffic, setTraffic] = useState(() => {
    try { return sessionStorage.getItem('agita:traffic') === '1'; } catch { return false; }
  });
  const toggleTraffic = () => setTraffic(t => {
    const v = !t;
    try { sessionStorage.setItem('agita:traffic', v ? '1' : '0'); } catch {}
    return v;
  });
  const { user } = useAuth();
  const navigate = useNavigate();
  const mapRef = useRef(null);
  const evMarkers = useRef({}); // id do evento → marker do Leaflet (abre popup ao tocar na lista)
  const partyMarkers = useRef({}); // idem pros rolês de usuário
  const navLockRef = useRef(0); // ts do último comando manual de câmera - FitAll não re-voa em cima
  const camHoldRef = useRef(false); // usuário arrastou o mapa - FitAll nunca mais re-enquadra até apertar 📍
  const autoCamUntilRef = useRef(0); // ts até quando moveends são de voo automático (ignorar no MapMoveSync)
  const socketRef = useRef(null);

  // tour guiado: enquanto ele roda, dados fake (demoTour.js) aparecem nas
  // seções pra cada passo ter o que mostrar; ao terminar tudo some
  const [demoV, setDemoV] = useState(0);
  useEffect(() => {
    const f = () => setDemoV(v => v + 1);
    window.addEventListener('agita-demo', f);
    return () => window.removeEventListener('agita-demo', f);
  }, []);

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
    rave: { label: 'Festival', icon: '🎆' },
    eletrônica: { label: 'Festa', icon: '🪩' },
    estudio: { label: 'Estúdio / Sessão', icon: '🎛️' },
  };
  const typeInfo = (t) => partyTypes[t] || TYPE_FALLBACK[t] || { label: 'Rolêzinho', icon: '🎉' };

  // ---------- filtro de eventos por categoria ----------
  // cor SEMPRE laranja (evento ≠ rolê no mapa); o config só empresta
  // ícone/label/descrição, a cor por categoria dele é ignorada de propósito
  const evCatInfo = (c) => {
    const cfg = eventCats[c];
    const fb = EVENT_CAT_META[c] || { icon: '🎪', label: c || 'Evento' };
    return { ...(cfg || fb), icon: (cfg || fb).icon, label: (cfg || fb).label,
             desc: (cfg || fb).desc || '', color: EVENT_COLOR };
  };
  const pickEvCat = (c) => setEvCat(c);
  // eventos que sobrepõem HOJE (America/Sao_Paulo) E estão no raio de
  // 80km da LOCALIZAÇÃO ATUAL, base do mapa E dos chips: chip só
  // aparece se tiver evento visível no mapa (defesa em profundidade: o
  // server já manda só hoje+raio, mas filtra de novo, "evento de hoje"
  // = o período SOBREPÕE o dia, então festival multi-dia que começou
  // ontem e segue hoje continua aparecendo). Raio de 80km da posição
  // do GPS, o mapa pode ser arrastado à vontade, os dados não mudam.
  const todayEvents = useMemo(() => {
    if (tab !== 'explore') return [];
    const anchor = pos;
    // durante o tour as seções mostram SÓ os exemplos fake (nunca dados
    // reais misturados): o roteiro é sempre o mesmo, pra qualquer usuário
    const src = demoOn() ? DEMO_EVENTS : events;
    // en-CA devolve "2026-12-14,  21:00", vírgula + espaço duplo. Sem
    // normalizar, a comparação de string com dayStart/dayEnd (1 espaço)
    // quebrava e TODO evento do dia era descartado (só multi-dia passava)
    const fmt = t => new Date(t).toLocaleString('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).replace(/[,\s]+/g, ' ').trim();
    const nowSP = fmt(Date.now());
    const dayStart = nowSP.slice(0, 10) + ' 00:00';
    const dayEnd = nowSP.slice(0, 10) + ' 23:59';
    return src.filter(e => {
      const s = e.starts_at ? fmt(e.starts_at) : null;
      const en = e.ends_at ? fmt(e.ends_at) : s;
      if (s && !(s <= dayEnd && (en || s) >= dayStart)) return false;
      // JÁ ACABOU = some na hora: ends_at mandou, sem esperar a coleta.
      // Sem ends_at da fonte, assume início +6h (mesma regra do server)
      const enMs = e.ends_at ? new Date(e.ends_at).getTime() : NaN;
      const sMs = e.starts_at ? new Date(e.starts_at).getTime() : NaN;
      const effEnd = isFinite(enMs) ? enMs : (isFinite(sMs) ? sMs + 6 * 3600e3 : NaN);
      if (isFinite(effEnd) && effEnd < Date.now()) return false;
      // raio da vista: sem posição não dá pra provar que tá no raio →
      // some (melhor ausente que pin de outra cidade parecendo local)
      if (anchor && e.lat != null && haversineKm(anchor[0], anchor[1], e.lat, e.lng) > 80) return false;
      return true;
    });
  }, [tab, events, pos, demoV]);
  // contagem por categoria só das que TEM evento hoje no mapa, chip
  // some quando não tem evento daquele tipo (sem filtro morto)
  // 'eletronica' é sinônimo de 'festa', categoria velha/stale nunca
  // ganha chip próprio, conta junto com Festas
  const normEvCat = (c) => (c === 'eletronica' ? 'festa' : (c || 'outros'));
  const evCatCounts = {};
  todayEvents.forEach(e => { const c = normEvCat(e.category); evCatCounts[c] = (evCatCounts[c] || 0) + 1; });
  // união das chaves do config + categorias presentes, se o /config
  // falhar, os chips ainda aparecem com label/ícone de fallback
  const evCatKeys = [...new Set([...Object.keys(eventCats), ...Object.keys(evCatCounts)])]
    .filter(k => evCatCounts[k]);
  // categoria salva no localStorage pode ter morrido (ex.: 'eletronica'
  // virou 'festa'), sem eventos dela hoje, volta pro "Todas"
  const evCatActive = (evCat === 'all' || evCatCounts[evCat]) ? evCat : 'all';

  // posição instantânea do cache (Home/chat salvam a cada fix), a tela
  // "localiza" na hora e o GPS real refina em seguida
  useEffect(() => {
    // cache de qualquer idade: pinta o mapa na hora; o watch corrige em segundos
    const c = getGeo(86400000);
    if (c) { setPos([c.lat, c.lng]); setPosAcc(typeof c.acc === 'number' ? c.acc : null); saveGeo(c.lat, c.lng, c.acc); }
  }, []);

  // geolocalização, watch contínuo mantém o ponto atualizado
  const [geoRetry, setGeoRetry] = useState(0);
  const [showNotifPrompt, setShowNotifPrompt] = useState(false);
  const [geoStale, setGeoStale] = useState(false); // GPS sem fix novo há >45s
  const posAtRef = useRef(0);       // ts do último fix, sobrevive a restarts
  const posAccRef = useRef(null);   // precisão (m) do fix atual, trava fix grosseiro
  const lastGeoRestart = useRef(0); // throttle do auto-restart (máx 1x/30s)
  useEffect(() => {
    // limpa override de teste antigo (?mock= / agita_debug_pos), a
    // posição é SEMPRE o GPS real do usuário
    try { localStorage.removeItem('agita_debug_pos'); } catch {}
    if (!navigator.geolocation) { setGeoErr('Seu navegador não suporta localização'); return; }
    let alive = true;
    let retryTimer = null;
    const watchIds = [];
    const effectStart = Date.now();
    // accRef espelha a precisão do fix atual, fix de baixa precisão
    // (rede/Wi-Fi, erro de centenas de metros) NÃO pode sobrescrever
    // um fix de GPS melhor; só entra se não há fix ou se for mais preciso
    const accRef = posAccRef;
    // SALTO DE CIDADE: dois sensores podem divergir, app de fake
    // GPS injeta a cidade no sensor de GPS, mas a REDE/Wi-Fi continua
    // reportando o lugar real. Os dois watchers brigavam e o app
    // oscilava de cidade sem parar (job de uma, depois da outra,
    // pontos sumindo). Regras:
    //  - fix de REDE nunca contradiz GPS fresco (<10min), rede não
    //    pode dar salto de cidade nem marcar posLive enquanto o GPS vive
    //  - salto >80km via GPS exige MAIORIA dos fixes recentes na
    //    mesma área + cooldown pós-salto, oscilação nunca troca
    //    a cidade, mudança real confirma em ~6 fixes
    const jumpRef = { pending: null, at: 0, cooldownUntil: 0 };
    const gpsFreshAt = { t: 0 };
    const recentGps = []; // últimos fixes GPS [lat,lng,ts], salto exige maioria
    // telemetria: cada fix/rejeição vai pro /api/geo-log do servidor -
    // sem isso o app era uma caixa-preta (cidade errada sem rastro)
    const geoLog = (event, extra = {}) => {
      api('/geo-log', { method: 'POST', body: JSON.stringify({ event, ...extra }) }).catch(() => {});
    };
    let lastFixLog = 0;
    const setFix = (p, lowQuality) => {
      const lat = p.coords.latitude, lng = p.coords.longitude;
      const acc = typeof p.coords.accuracy === 'number' ? p.coords.accuracy : null;
      const cur = posRef.current;
      // histórico dos fixes GPS (não-rede), base da regra de maioria
      // pro salto de cidade; fixes de rede não entram (já são vetados)
      if (!lowQuality) {
        const now = Date.now();
        gpsFreshAt.t = now;
        recentGps.push([lat, lng, now]);
        while (recentGps.length && now - recentGps[0][2] > 45000) recentGps.shift();
      }
      const logFix = (res, extra = {}) => {
        const now = Date.now();
        if (res === 'accept' && now - lastFixLog < 5000) return; // fix aceito: 1 log/5s basta
        lastFixLog = now;
        geoLog('home-fix', { res, lat: +lat.toFixed(4), lng: +lng.toFixed(4),
          acc: acc == null ? null : Math.round(acc), lowq: !!lowQuality, ...extra });
      };
      if (cur && haversineKm(cur[0], cur[1], lat, lng) > 80) {
        // SALTO DE CIDADE, regra única e simples:
        //  - fix de REDE nunca salta enquanto o GPS está fresco (<30s)
        //  - qualquer salto >80km precisa de um 2º fix confirmando na
        //    mesma área (~1-2s de watch), bloqueia fix de GPS ruim
        //    ( indoor/cell tower erra centenas de km às vezes) sem
        //    travar mudança real de cidade
        //  - um fix de GPS na cidade atual cancela o salto pendente
        //    (os fixes não se revezam confirmando um ao outro)
        // rede nunca dá salto de cidade enquanto o GPS está vivo -
        // janela de 10min (fake GPS manda fix esparso; com 30s a rede
        // reportando a cidade REAL roubava a cidade de volta depois de
        // meio minuto = oscilação de job Brasília↔cidade do mock)
        if (lowQuality) {
          // rede só salta se o GPS está morto há 10min+ (ver acima)
          if (Date.now() - gpsFreshAt.t < 600000) { logFix('rej-netfresh'); return; }
          const pend = jumpRef.pending;
          const confirmed = pend && Date.now() - jumpRef.at < 15000 &&
            haversineKm(pend[0], pend[1], lat, lng) < 20;
          if (!confirmed) { jumpRef.pending = [lat, lng]; jumpRef.at = Date.now(); logFix('jump-pending'); return; }
          jumpRef.pending = null;
          logFix('jump-ok');
        } else {
          // GPS: salto exige MAIORIA dos fixes dos últimos 45s na mesma
          // área, mock de uma cidade + GPS real de outra chegam JUNTOS
          // em rajadas de ~2 fixes e a regra antiga (2 fixes) deixava
          // cada rajada virar a cidade = oscilação de job entre cidades.
          // Com maioria, streams empatados (50/50) nunca saltam; mudança
          // real (todos os fixes na cidade nova) confirma em ~6 fixes.
          const now = Date.now();
          const near = recentGps.reduce((n, f) =>
            n + (haversineKm(f[0], f[1], lat, lng) < 20 ? 1 : 0), 0);
          const cooled = now < jumpRef.cooldownUntil;
          const need = cooled ? 8 : 6;
          if (near < need || near * 5 < recentGps.length * 3) {
            logFix('jump-wait', { near, total: recentGps.length });
            return;
          }
          jumpRef.cooldownUntil = now + 60000; // trava ping-pong pós-salto
          recentGps.length = 0;
          jumpRef.pending = null;
          logFix('jump-ok');
        }
      } else if (!lowQuality) {
        jumpRef.pending = null;
      }
      const curAcc = accRef.current;
      if (lowQuality && curAcc != null && (acc == null || acc >= curAcc)) { logFix('rej-acc'); return; }
      accRef.current = acc;
      posAtRef.current = Date.now();
      // setPos a CADA fix (~1Hz) re-renderizava a Home inteira e o
      // partyFar/nearMine reavaliava o raio a cada jitter de GPS -
      // rolê na borda do raio ficava entrando e saindo das listas.
      // Só atualiza o estado se moveu >20m; acc/live continuam na hora.
      const prev = posRef.current;
      if (!prev || haversineKm(prev[0], prev[1], lat, lng) > 0.02) {
        setPos([lat, lng]);
        saveGeo(lat, lng, acc);
      }
      // posLive = posição CONFIRMADA por GPS real. Fix de rede sozinho
      // NÃO marca live enquanto o GPS está vivo (janela de 10min) -
      // senão o Wi-Fi/cell da cidade real registrava a cidade errada
      // quando o usuário estava com a posição mudada (mock/GPS novo)
      if (!lowQuality || Date.now() - gpsFreshAt.t > 600000) setPosLive(true);
      setPosAcc(acc);
      setGeoErr(''); setGeoStale(false);
      logFix('accept');
    };
    const ok = p => setFix(p, false);      // watch de alta precisão
    const okLow = p => setFix(p, true);    // watch/getCurrent de baixa precisão
    const startWatch = () => {
      geoLog('home-watch-start');
      // DOIS watches: alta precisão (GPS) + baixa (rede/Wi-Fi). Indoor o GPS
      // demora ou não fixa nunca, a rede responde em ~1s. Antes era só alta.
      const mk = opts => {
        try { watchIds.push(navigator.geolocation.watchPosition(ok, onWatchErr, opts)); } catch {}
      };
      mk({ enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 });
      // baixa precisão: maximumAge baixo, posição de rede com até 60s
      // de atraso jogava o ponto no lugar errado por quase 1min
      mk({ enableHighAccuracy: false, maximumAge: 10000, timeout: 15000 });
      // fix rápido em paralelo: baixa precisão via rede/Wi-Fi (~1s), a lista
      // e o mapa já reagem; o watch de alta precisão refina depois
      navigator.geolocation.getCurrentPosition(okLow, () => {},
        { enableHighAccuracy: false, maximumAge: 10000, timeout: 8000 });
    };
    const onWatchErr = (e) => {
      geoLog('home-watch-err', { code: e?.code ?? null, msg: e?.message || null });
      setGeoErr('📍 Liga a localização pra entrar no rolê');
      // permissão pode ter sido concedida DEPOIS do pedido, retenta sozinho
      if (alive && !retryTimer) retryTimer = setTimeout(() => {
        retryTimer = null;
        if (!alive) return;
        watchIds.forEach(w => { try { navigator.geolocation.clearWatch(w); } catch {} });
        watchIds.length = 0;
        startWatch();
      }, 5000);
    };
    // no APK: sequência rígida, 1) diálogo de localização, 2) diálogo de
    // notificação, 3) liga o GPS. Pedidos simultâneos = Android mostra só um.
    if (window.Capacitor?.isNativePlatform?.()) {
      (async () => {
        try {
          const { Geolocation } = await import('@capacitor/geolocation');
          requestNativeGeoPermission(); // dispara o diálogo (compartilhado c/ App)
          // espera a permissão RESOLVER de verdade, a promessa do plugin pode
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
          // pode falhar no 1º boot, o que vier primeiro destrava o botão)
          Geolocation.getCurrentPosition({ enableHighAccuracy: false, maximumAge: 10000, timeout: 8000 }).then(p => {
            if (alive && p?.coords) setFix(p, true);
          }).catch(() => {});
        } catch { if (alive) startWatch(); }
      })();
    } else startWatch();
    // stale-check: watch pode morrer em silêncio (background, economia de
    // bateria) sem disparar erro, sem isso o pos ficava congelado PRA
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
  // pontos do mapa só aparecem quando o zoom de abertura termina, antes
  // eles pipocavam no meio do voo (GPS resolvia antes das festas chegarem
  // e o 2º flyToBounds via os dots já renderizados)
  const [mapFlying, setMapFlying] = useState(false);
  const [camBusy, setCamBusy] = useState(false); // câmera se movendo → esconde dots
  // tiles do mapa carregando (qualquer gesto que traz área nova: arraste,
  // pinça, zoom, flyTo) → chip "Carregando…" mesmo que dure milissegundos
  const [tilesLoading, setTilesLoading] = useState(false);
  const tileTimer = useRef(null);
  const tileShowAt = useRef(0);
  const onTilesLoading = useCallback(() => {
    clearTimeout(tileTimer.current);
    tileShowAt.current = Date.now();
    setTilesLoading(true);
  }, []);
  const onTilesLoaded = useCallback(() => {
    // mínimo ~350ms visível: carga instantânea também tem que aparecer
    const wait = Math.max(0, 350 - (Date.now() - tileShowAt.current));
    clearTimeout(tileTimer.current);
    tileTimer.current = setTimeout(() => setTilesLoading(false), wait);
  }, []);
  // toque na lista: esconde os dots ANTES do flyTo e segura escondidos
  // até o popup abrir de verdade (ou timeout se o marcador não existir)
  const [holdDots, setHoldDots] = useState(false);
  const holdTimer = useRef(null);
  function holdDotsForPopup() {
    setHoldDots(true);
    clearTimeout(holdTimer.current);
    holdTimer.current = setTimeout(() => setHoldDots(false), 5000);
  }
  function releaseDots() {
    clearTimeout(holdTimer.current);
    setHoldDots(false);
  }
  const [popupOpen, setPopupOpen] = useState(false);
  const overlayStyle = popupOpen
    ? { opacity: 0, pointerEvents: 'none', transition: 'opacity .15s' }
    : { opacity: 1, transition: 'opacity .15s' };
  // folga pro GPS: no APK a permissão pode demorar ~60s, sem isso o
  // preload ficava preso esperando pos/geoErr. Passados 5s a câmera
  // enquadra sem o ponto do usuário e o GPS entra depois sem re-voar
  // (FitAll só re-voa se ele estiver fora dos bounds).
  const [gpsGrace, setGpsGrace] = useState(false);
  useEffect(() => { const t = setTimeout(() => setGpsGrace(true), 5000); return () => clearTimeout(t); }, []);
  // socket + polling de festas
  // throttling: geoErr/posKey/os sockets disparam load() em rajada na
  // abertura (GPS erra→conserta→confirma) e cada chamada refazia os 2
  // fetches, era o "carrega 3x". Mínimo de 4s entre cargas + ignora
  // se já tem uma voando.
  const lastLoadAt = useRef(0);
  const stateVRef = useRef(null); // state_v do servidor, reset admin dispara reload
  const loadInFlight = useRef(false);
  const pendingLoad = useRef(false);
  // load() é registrada UMA vez nos sockets com a closure do mount -
  // sem ref, todo evento de socket rebuscava '/events' com pos=null e
  // APAGAVA o eta_min que o load do intervalo tinha trazido
  const posRef = useRef(null);
  posRef.current = pos;
  // ---- barra de progresso "atualizando eventos" (aba Encontrar) ----
  // evSync = {city, pct} enquanto a coleta da cidade roda; collected_at
  // do /api/events avisa quando ela publicou → completa a barra.
  const [evSync, setEvSync] = useState(null);
  const evSyncStart = useRef(0);
  const evSyncCityRef = useRef(''); // cidade que a barra está seguindo, sync só completa se bater
  const evSyncDone = () => {
    evSyncStart.current = 0;
    evSyncCityRef.current = '';
    setEvSync(s => s ? { ...s, pct: 100 } : s);
    setTimeout(() => setEvSync(null), 900);
  };
  const applyEvents = (r) => {
    if (!r?.ok) return;
    setEvents(r.data.events || []);
    // sync = coleta RODANDO AGORA na cidade da posição (manual ou a
    // agendada de fundo, tanto faz: a barra aparece SEMPRE). pct=100
    // é a entrada "recém-terminada" que fica 20min no server, serve
    // pra fechar a barra, mas NÃO pode reabri-la.
    const sy = r.data.sync;
    if (sy && (sy.pct || 0) < 100) {
      if (!evSyncStart.current) {
        // job detectado do nada (coletor agendado), abre a barra já
        // no estágio real reportado pelo server
        evSyncStart.current = Date.now();
        evSyncCityRef.current = sy.city || '';
        setEvSync({ city: sy.city || 'sua cidade', pct: Math.max(4, Math.min(96, sy.pct || 0)) });
      } else if (!evSyncCityRef.current) {
        evSyncCityRef.current = sy.city || '';
      }
      if (!sy.city || sy.city === evSyncCityRef.current) {
        setEvSync(s => s ? { ...s, city: sy.city || s.city, pct: Math.max(s.pct, Math.min(96, sy.pct || 0)) } : s);
      }
    } else if (sy && (sy.pct || 0) >= 100 && evSyncStart.current &&
               sy.city === evSyncCityRef.current) {
      // a cidade DA BARRA publicou, fim
      evSyncDone();
      return;
    }
    // fallback sem sync: collected_at global só encerra se for DEPOIS
    // do pedido (cobre o caso da cidade ficar >60km do centro)
    const ca = r.data.collected_at;
    if (evSyncStart.current && !sy && ca &&
        new Date(String(ca).replace(' ', 'T') + 'Z').getTime() > evSyncStart.current) {
      evSyncDone();
    }
  };
  useEffect(() => {
    if (!evSync) return;
    const iv = setInterval(() => {
      // trava de fuga: coleta morta no server (fonte pendurada, sync
      // zumbi) não pode deixar a barra presa pra sempre, desiste em
      // 12min (Rolebom ~10min é o pior caso saudável)
      if (evSyncStart.current && Date.now() - evSyncStart.current > 12 * 60e3) {
        evSyncDone();
        return;
      }
      setEvSync(s => s && s.pct < 100
        ? { ...s, pct: Math.min(92, s.pct + (s.pct < 55 ? 2.2 : s.pct < 82 ? 1 : 0.4)) }
        : s);
    }, 600);
    return () => clearInterval(iv);
  }, [evSync?.city]);

  // ---- movimento do mapa: SÓ câmera ----
  // arrastar o mapa não dispara job nem troca dados, eventos e rolê
  // são sempre os do raio da localização atual (GPS). O ciclo
  // job→barra→pontos acontece só quando a posição muda de cidade
  // (abrir o app / GPS trocar), ver o efeito cityPing.
  const handleMapMove = useCallback(() => {
    navLockRef.current = Date.now();
    camHoldRef.current = true; // a partir daqui a câmera é do usuário
  }, []);

  const load = (force = false) => {
    const now = Date.now();
    if (loadInFlight.current || (!force && now - lastLoadAt.current < 4000)) {
      pendingLoad.current = true;
      return;
    }
    lastLoadAt.current = now;
    loadInFlight.current = true;
    const p = posRef.current;
    // NUNCA esperar o GPS pra buscar: sem posição o servidor devolve o
    // fallback global + os rolê onde a pessoa já fez check-in, a lista
    // pinta na hora e o posKey refaz a busca com raio quando o GPS chega.
    // Antes o fetch ficava bloqueado até pos/geoErr (permissão nativa
    // podia levar ~60s) = "rolê não carregam / demora muito".
    const qs = p ? `?lat=${p[0]}&lng=${p[1]}&radius_km=150` : '';
    const p1 = api('/parties' + qs).then(r => {
      if (r.ok) {
        // reset admin zerou chats/pagamentos/logins → state_v mudou →
        // recarrega a tela pra sumir tudo que ficou fantasma
        if (typeof r.data.state_v === 'number') {
          if (stateVRef.current !== null && r.data.state_v !== stateVRef.current) { location.reload(); return; }
          stateVRef.current = r.data.state_v;
        }
        setParties(r.data.parties); checkNewLive(r.data.parties); checkNearParty(r.data.parties);
        syncGeofences(r.data.parties); // APK: cercas de proximidade com app fechado
      }
    });
    // eventos de hoje de TODAS as fontes (Sympla, Rolebom, Ingresse,
    // Bilheteria) - SEMPRE da localização atual (GPS), nunca do centro
    // do mapa: arrastar o mapa não pode trocar a agenda da tela.
    // Manda a posição: o server devolve eta_min/eta_km por evento.
    const evQ = p ? `/events?lat=${p[0]}&lon=${p[1]}` : '/events';
    const p2 = api(evQ).then(r => { applyEvents(r); }).catch(() => {});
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
  // Arredonda pra ~11km: só refaz quando o usuário anda de verdade -
  // com raio de 150km, 11km de defasagem não muda nada.
  const posKey = pos ? pos.map(c => Math.round(c * 10) / 10).join(',') : '';
  useEffect(() => { load(); const t = setInterval(load, 15000); return () => clearInterval(t); }, [posKey, geoErr]);

  // ---- "quente hoje à noite" (BestTime): venues com movimento previsto
  // na janela 20-23h. Cache de 45min por célula no server, então o
  // refetch de 30min aqui quase nunca gasta crédito novo.
  const [busyVenues, setBusyVenues] = useState([]);
  useEffect(() => {
    if (!pos) { setBusyVenues([]); return; }
    let dead = false;
    const fetchBusy = () => {
      api(`/busy-tonight?lat=${pos[0]}&lng=${pos[1]}`).then(r => {
        if (!dead && r.ok) setBusyVenues(r.data.venues || []);
      }).catch(() => {});
    };
    fetchBusy();
    const t = setInterval(fetchBusy, 30 * 60e3);
    return () => { dead = true; clearInterval(t); };
  }, [posKey]);

  // abre (ou entra no) o bate-papo ancorado no venue — o server reusa
  // rolê ativo num raio de 350m ou cria um fixed_anchor no ponto
  const openVenueChat = async (v) => {
    if (v.demo) { notify('🎬 Isso é um exemplo do tour'); return; }
    const res = await api('/party-at', {
      method: 'POST',
      body: JSON.stringify({ lat: v.lat, lng: v.lng, name: v.name })
    });
    if (res.ok && res.data.party?.id) { navigate('/festa/' + res.data.party.id); return; }
    notify(res.data?.error || 'Não rolou abrir o bate-papo');
  };
  // app abriu com GPS → server registra a cidade e coleta os eventos
  // dela nos sites de festa locais (Sympla/Rolebom/Ingresse por cidade).
  // Se a coleta disparou, re-busca /api/events quando ela publicar -
  // Sympla sai em ~1min, a varredura da cidade do Rolebom em ~5-10min.
  const cityPingRef = useRef('');
  const [cityRetry, setCityRetry] = useState(0); // re-ping se o geocoder falhou
  useEffect(() => {
    // SÓ registra cidade com posição CONFIRMADA por GPS real (posLive).
    // O cache pinta a tela na hora mas NUNCA registra cidade, nem com
    // geoErr: se o GPS falhou de vez, o cache pode ser de OUTRA cidade
    // (Goiânia dos testes de mock registrava Brasília/Goiânia errada).
    // Sem GPS não há job local, o catálogo nacional continua valendo.
    if (!pos || !posKey || !posLive || cityPingRef.current === posKey) return;
    cityPingRef.current = posKey;
    api('/geo-log', { method: 'POST', body: JSON.stringify({ event: 'home-cityping', posKey, posLive, geoErr: !!geoErr }) }).catch(() => {});
    api(`/local-events?lat=${pos[0]}&lon=${pos[1]}`).then(r => {
      // geocoder do server pode falhar (timeout), sem isso o app
      // desistia da cidade local até a posição mudar: retenta em 1min
      if (!r.data?.ok) {
        setTimeout(() => { cityPingRef.current = ''; setCityRetry(c => c + 1); }, 60000);
        return;
      }
      if (!r.data?.collecting) return;
      // coleta disparada no server, mostra a barra e re-busca os
      // eventos até a publicação (Sympla ~1min, varredura da cidade
      // do Rolebom ~5-10min); sync.pct=100 da cidade encerra a barra
      evSyncStart.current = Date.now();
      evSyncCityRef.current = r.data.city || '';
      setEvSync({ city: r.data.city || 'sua cidade', pct: 4 });
      [45000, 120000, 300000, 600000].forEach(ms => setTimeout(() => {
        api(`/events?lat=${pos[0]}&lon=${pos[1]}`).then(applyEvents).catch(() => {});
      }, ms));
    }).catch(() => {});
  }, [posKey, posLive, geoErr, cityRetry]);
  // o mapa muda de altura entre as abas (Seu rolê = compacto), o Leaflet
  // não percebe sozinho e os tiles ficam desalinhados sem invalidateSize
  useEffect(() => {
    const t = setTimeout(() => mapRef.current?.invalidateSize?.(), 80);
    return () => clearTimeout(t);
  }, [tab]);
  // FCM é registrado pela sequência de permissões abaixo (depois do GPS) -
  // chamar aqui no mount disparava o pedido de notificação JUNTO com o de
  // localização e o Android auto-negava um dos dois

  useEffect(() => {
    const socket = io({ auth: { token: getToken() } });
    socketRef.current = socket;
    socket.on('party:new', load);
    socket.on('party:live', ({ id, name, people }) => { load(true);
      // APK: notificação do sistema. Navegador: mensagem dentro do app.
      if (isNative) nativeNotify('🎧 Rolê agora!', `Dá uma olhada: ${name}, ${people} pessoas no rolê`);
      else setToast(`🎧 ${name} tá rolando agora, ${people} pessoas`);
      load();
    });
    socket.on('party:state', load);
    socket.on('party:update', load);
    return () => socket.disconnect();
  }, []);

  // voltou de um link de bate-papo que não existe mais → mostra o aviso
  useEffect(() => {
    try {
      if (sessionStorage.getItem('agita_party_gone')) {
        sessionStorage.removeItem('agita_party_gone');
        setToast('💬 Esse bate-papo já foi encerrado.');
      }
    } catch {}
  }, []);

  // permissão de notificação: o pedido acontece na sequência de permissões
  // (depois do GPS). Se terminar negada, oferece atalho pros ajustes do app -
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
  // ruim (>120m, indoor/ GPS drift), tenta um getCurrentPosition dedicado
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

  // regra do usuário: 1 rolê ativo por vez, só cria outro quando o
  // atual acabar (dura até 24h) ou for encerrado. Rolê de EVENTO não
  // conta (esse é o bate-papo do evento, não um rolê criado por você)
  async function checkin(privateParty = false) {
    if (!pos) return;
    if (hasActiveRola) {
      setToast('🎉 Você já tem um rolê rolando, ele dura até 24h ou até alguém encerrar. Quando acabar, cria o próximo!');
      return;
    }
    if (!privateParty && !ptype) { setTypeWarn(true); return; }
    setChecking(true);
    const fp = await freshCheckinPos();
    const body = { lat: fp.lat, lng: fp.lng, acc: fp.acc ?? undefined, install_id: getInstallId() };
    if (!privateParty) body.type = ptype;
    if (privateParty) body.private = true; // nome vem do app (pool secreto), sem digitar nada
    try {
      const res = await api('/checkin', {
        method: 'POST',
        body: JSON.stringify(body)
      });
      if (res.ok) { navigate('/festa/' + res.data.party.id); return; }
      if (res.data?.premium) {
        notify('🔒 Rolê secreto com bate-papo é premium');
        try { localStorage.setItem('agita_premium_from', '/'); } catch {}
        navigate('/premium');
      }
      else notify(res.data.error || 'Erro ao fazer check-in');
    } catch (e) {
      notify('Sem conexão com o servidor, tenta de novo');
    } finally {
      setChecking(false);
    }
  }

  // sobe a tela até o mapa antes do voo - o item da lista fica embaixo,
  // sem isso o popup abria fora da área visível
  function scrollToMap() {
    try { document.querySelector('.map-wrap')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch {}
  }

  // tenta abrir o popup do marcador algumas vezes - o Marker pode ainda
  // não ter montado (mapFlying/frames) quando o flyTo termina
  const focusSeq = useRef(0); // toque novo invalida retries de popup antigos
  function openMarkerPopup(getMarker, fallback, delays = [750, 1600, 2600]) {
    const seq = ++focusSeq.current;
    delays.forEach((d, i) => setTimeout(() => {
      if (seq !== focusSeq.current) return; // usuário já tocou em outro item
      try {
        const m = getMarker();
        if (m?.openPopup) { m.openPopup(); return; }
        if (i === delays.length - 1 && fallback) fallback();
      } catch { if (i === delays.length - 1 && fallback) fallback(); }
    }, d));
  }

  // locais quentes: a seção de previsão não aparece durante o tour
  const busyList = demoOn() ? [] : busyVenues;
  // toque num item da lista = usuário comandou a câmera: trava o FitAll
  // (navLock 8s + camHold até apertar 📍) senão a próxima atualização de
  // eventos/rolês sequestrava o mapa de volta e ele "passeava"
  function lockCamToUser() {
    navLockRef.current = Date.now();
    camHoldRef.current = true;
    autoCamUntilRef.current = Date.now() + 3000;
  }

  // toque no card da lista: voa o mapa até o ponto do evento e abre o
  // popup do marcador (que tem o "Entrar no bate-papo") — a lista vira
  // índice do mapa em vez de navegar direto pro chat/página
  function focusEvent(ev) {
    const ll = [ev._mlat ?? ev.lat, ev._mlng ?? ev.lng];
    if (ll[0] == null || ll[1] == null) { openEvent(ev); return; }
    scrollToMap();
    lockCamToUser();
    holdDotsForPopup();
    const map = mapRef.current;
    if (map) map.flyTo(ll, Math.max(map.getZoom(), 15), { duration: 0.7 });
    openMarkerPopup(() => evMarkers.current[ev.id]);
  }

  // mesmo gesto pros rolês de usuário da lista: voa até o ponto e abre o
  // popup do marcador; sem marcador no mapa (fora do viewport/filtro),
  // cai direto na página do rolê como antes
  function focusParty(p) {
    if (p.lat == null || p.lng == null) { openParty(p); return; }
    scrollToMap();
    lockCamToUser();
    holdDotsForPopup();
    const map = mapRef.current;
    if (map) map.flyTo([p.lat, p.lng], Math.max(map.getZoom(), 15), { duration: 0.7 });
    openMarkerPopup(() => partyMarkers.current[p.id], () => openParty(p));
  }

  // evento agendado: se já tem rolê criado, entra direto; senão abre a
  // página do evento, o bate-papo SÓ nasce quando a pessoa toca em
  // "Entrar" lá (antes o toque na lista já criava o rolê + push pra
  // todo mundo, e os chats pareciam nascer "do nada")
  function openEvent(ev) {
    if (ev.demo) { notify('🎬 Isso é um exemplo do tour'); return; }
    if (!ev.linked_party_id) { navigate('/evento/' + ev.id); return; }
    (async () => {
      // sempre garante o check-in: sem ele o usuário via o chat mas não
      // virava participante (só o heartbeat de 60s criava, quando rodava)
      const res = await api('/checkin', {
        method: 'POST',
        body: JSON.stringify({
          party_id: ev.linked_party_id,
          install_id: getInstallId(),
          // GPS disponível → presença real (live liberada se estiver no raio);
          // sem GPS → check-in "de longe" (chat normal, sem live)
          ...(pos ? { lat: pos[0], lng: pos[1], acc: typeof posAcc === 'number' ? posAcc : undefined } : {})
        })
      });
      const pid = ev.linked_party_id || res.data?.party?.id;
      if (pid) navigate('/festa/' + pid);
      else notify(res.data?.error || 'Não rolou entrar no bate-papo');
    })();
  }

  // drag-to-scroll do seletor de tipos, no desktop (mouse) o overflow-x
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

  // regra: 1 rolê ativo por vez, usado no check-in e no gate do segredo.
  // Declarado depois de myParties (precisa do partyFar), ver abaixo.

  // lista ordenada por proximidade, sem GPS ainda, mantém a ordem do servidor.
  // Rolê secreto só chega aqui pra quem criou/entrou (party_access no server)
  // e aparece com cadeado 🔒.
  const partyDist = p => pos ? haversineKm(pos[0], pos[1], p.lat, p.lng) : null;
  const STATUS_RANK = { LIVE: 0, COOLING: 1, CANDIDATE: 2 };
  // rolês fake do tour SUBSTITUEM os reais enquanto ele roda: roteiro
  // idêntico pra todo mundo e nenhuma lista depende de ter conteúdo.
  // demo:true → nunca é "seu rolê" e os toques viram toast, sem navegar
  const partySrc = demoOn() ? DEMO_PARTIES : parties;
  const sortedParties = pos
    ? [...partySrc].sort((a, b) =>
        (STATUS_RANK[a.status] ?? 3) - (STATUS_RANK[b.status] ?? 3) || partyDist(a) - partyDist(b))
    : [...partySrc].sort((a, b) => (STATUS_RANK[a.status] ?? 3) - (STATUS_RANK[b.status] ?? 3));
  // "longe do rolê" = fora do raio dele (mesma tolerância do tooFar do
  // chat: radius_m + 200m). Sem GPS não dá pra provar que tá longe.
  // HISTERESE de ±80m: o GPS erra dezenas de metros o tempo todo, sem
  // isso um rolê na borda do raio virava "perto" e "longe" a cada fix
  // ("aparecendo e sumindo" das listas). Só cruza a fronteira depois
  // de passar 80m pra dentro/fora da zona morta.
  const farMemRef = useRef({}); // partyId -> {far}
  const partyFar = p => {
    if (!pos) return false;
    const d = haversineKm(pos[0], pos[1], p.lat, p.lng) * 1000;
    const lim = (p.radius_m || 300) + 200;
    const m = farMemRef.current[p.id];
    if (m) {
      if (m.far && d <= lim - 80) { m.far = false; return false; }
      if (!m.far && d >= lim + 80) { m.far = true; return true; }
      return m.far;
    }
    const far = d > lim;
    farMemRef.current[p.id] = { far };
    return far;
  };
  // aba "Seu rolê": SÓ os rolê do usuário, sem mapa
  // aba "Encontrar rolê": mapa com eventos + todos os rolê rolando
  // (inclusive os seus, "seu rolê no mapa") + listas de eventos e de
  // rolê criados por outras pessoas
  const isMine = p => p.created_by === user?.id || !!p.you_in;
  // REGRA DO USUÁRIO: "seu rolê" = rolê orgânico onde você está DENTRO
  // do raio (criador ou participante). Quem criou e SAIU do raio perde
  // o rolê, ele aparece no Encontrar junto com os das outras pessoas.
  // Sem GPS não dá pra provar que tá longe → continua seu.
  const nearMine = p => isMine(p) && !p.event_id && !partyFar(p);
  const myParties = sortedParties.filter(nearMine);
  // aba Encontrar: TODOS os rolê orgânicos de usuário, os de outras
  // pessoas E os seus (rolê de usuário é evento de usuário: aparece
  // nas duas abas; o seu continua destacado na aba Seu rolê)
  const othersParties = sortedParties.filter(p => !p.event_id);
  const eventParties = sortedParties.filter(p => p.event_id);
  // 1 rolê ativo por vez conta só os que ainda são seus (perto)
  const hasActiveRola = myParties.some(p => p.status !== 'ENDED' && p.status !== 'ARCHIVED');
  // mapa da aba Encontrar = eventos de hoje + rolê orgânicos rolando
  // (criadas por usuários, evento agendado já aparece como marcador de
  // evento; privada nunca vai pro mapa público)
  const mapParties = useMemo(() =>
    sortedParties.filter(p => !p.event_id && !p.is_private),
  [sortedParties]);
  // marcadores do mapa = eventos de hoje ∩ categoria ativa no filtro.
  // Durante a atualização (evSync) os eventos SEGUEM na tela, a barra
  // de progresso roda por cima e os pontos novos só entram quando a
  // coleta publica (o usuário nunca fica olhando mapa vazio)
  const syncing = !!evSync;
  // durante a coleta o mapa fica TRAVADO visualmente (map-sync-lock por
  // cima bloqueia todo gesto) mas continua aberto - os pontos novos só
  // entram quando a coleta publica
  const mapEvents = useMemo(() => {
    const list = todayEvents.filter(e => evCatActive === 'all' || normEvCat(e.category) === evCatActive);
    // fonte sem endereço do venue pin o evento no CENTROIDE da cidade -
    // vários eventos caem no mesmo ponto e os marcadores se empilham
    // ("faltam pontos no mapa"). Agrupa os a <400m e espalha num círculo
    // de ~450m ao redor do ponto real (_mlat/_mlng só pro desenho).
    const out = [];
    for (const e of list) {
      const cluster = out.filter(o => haversineKm(o.lat, o.lng, e.lat, e.lng) < 0.4);
      if (!cluster.length) { out.push({ ...e, _mlat: e.lat, _mlng: e.lng }); continue; }
      const i = cluster.length;
      const ang = i * 2.39996;                              // ângulo áureo
      const rad = 0.004 * (1 + Math.floor(i / 8));          // ~450m por volta
      out.push({ ...e,
        _mlat: e.lat + Math.cos(ang) * rad,
        _mlng: e.lng + Math.sin(ang) * rad / Math.max(Math.cos(e.lat * Math.PI / 180), 0.2) });
    }
    return out;
  }, [todayEvents, evCatActive]);
  // chip de tipo clicado = vista filtrada: SÓ eventos daquele tipo -
  // rolê de usuário e eventos de outras categorias somem do mapa/lista
  const catFiltered = evCatActive !== 'all';
  const visibleParties = catFiltered ? [] : mapParties;
  const partyRow = (p, mine, tap) => {
    const st = STATUS_STYLE[p.status] || STATUS_STYLE.CANDIDATE;
    return (
      <button key={p.id} className={`chat-row info-lines${mine ? ' mine' : ''}${pos ? '' : ' locked'}`} onClick={tap || (() => openParty(p))}>
        <span className="chat-avatar" style={{ background: typeColor(p.party_type) }}>{p.is_private ? '🔒' : ''}</span>
        <span className="chat-main">
          <span className="chat-top">
            <b>{p.name}</b>
            <span className="chat-time">{msgTime(p.last_msg?.created_at)}</span>
          </span>
          <span className="chat-preview">
            {p.creator_name ? `por ${p.creator_name}` : typeInfo(p.party_type).label}
          </span>
          <span className="chat-meta">
            <span style={{ color: st.color }}>● {partyLabel(p, st)}</span>
            {' '}· {p.people || 0} no rolê{p.live_by ? ' · 📡 live' : ''}
            {partyFar(p) ? ' · longe' : ''}
          </span>
          {pos && p.lat != null && (
            <span className="chat-meta">{legInfo(pos, p.lat, p.lng)}</span>
          )}
        </span>
      </button>
    );
  };
  const openParty = (p) => {
    // exemplo fake do tour: mostra toast em vez de abrir página quebrada
    if (p.demo) { notify('🎬 Isso é um exemplo do tour'); return; }
    // sem guard de GPS: a página do rolê pede a localização sozinha e o
    // chat abre direto (modo longe se precisar), antes o toque no popup
    // morria num toast quando o fix do GPS ainda não tinha chegado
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
        nativeNotify('🎧 Rolê agora!', `Dá uma olhada: ${p.name}, toca pra entrar no rolê`);
      }
    });
  }

  // chegando perto de uma festa (dentro de radius+200m) → notifica 1x a
  // cada 6h por festa. SÓ se tem gente no bate-papo (people>0 ou LIVE) e
  // não é um rolê seu (you_in), passar perto de rolê vazio não avisa.
  function checkNearParty(list) {
    if (!pos) return;
    const pings = JSON.parse(storeGet('agita_party_ping') || '{}');
    const now = Date.now();
    let dirty = false;
    list.forEach(p => {
      const d = haversineKm(pos[0], pos[1], p.lat, p.lng) * 1000;
      if (d > (p.radius_m || 300) + 200) return;
      if (p.you_in) return;
      const chatting = (p.people || 0) > 0 || p.status === 'LIVE';
      if (!chatting) return;
      if (now - (pings[p.id] || 0) <= 6 * 3600e3) return;
      pings[p.id] = now; dirty = true;
      const dist = d < 1000 ? `${Math.round(d)}m` : `${(d / 1000).toFixed(1)}km`;
      const title = '🎧 Rolê perto de você!';
      const body = `${p.name}, a ${dist}. Tem gente no bate-papo.`;
      if (isNative) nativeNotify(title, body);
      else setToast(`${title}, ${p.name} a ${dist}`);
    });
    if (dirty) { try { localStorage.setItem('agita_party_ping', JSON.stringify(pings)); } catch {} }
  }

  // seções nascem recolhidas na aba Encontrar rolê; a cada troca de aba
  // reseta o estado. Nada de localStorage.
  const [secClosed, setSecClosed] = useState({ busy: true, live: true, events: true, mine: true });
  const toggleSec = (k) => setSecClosed(s => ({ ...s, [k]: !s[k] }));
  const openTab = (t) => {
    setTab(t);
    setSecClosed({ busy: true, live: true, events: true, mine: true });
  };
  // cabeçalho de seção clicável: título + contagem + badge semântico
  // ("agora"/"previsão"/"programado") + chevron de recolher
  const SecHead = ({ k, title, count, hint, acc, hintCls, dt }) => (
    <button type="button" className={`sec-head${secClosed[k] ? '' : ' open'}`}
      data-tour={dt}
      style={acc ? { borderLeftColor: acc } : undefined} onClick={() => toggleSec(k)}>
      <span className="sec-row">
        <span className="sec-title">{title}
          {count != null && <b className="sec-count">{count}</b>}
        </span>
        <i className={`sec-chev${secClosed[k] ? ' closed' : ''}`}>▾</i>
      </span>
      {hint && <small className={`sec-hint${hintCls ? ' ' + hintCls : ''}`}>{hint}</small>}
    </button>
  );

  // "voltar pra mim": botão 📍. navLock impede o FitAll de re-enquadrar
  // tudo por cima do gesto.
  function flyHome() {
    const m = mapRef.current;
    if (!m || !pos) return;
    m.closePopup?.(); // 📍 fecha o popup aberto antes de voar
    navLockRef.current = Date.now();
    camHoldRef.current = false; // 📍 devolve o controle da câmera pro automático
    autoCamUntilRef.current = Date.now() + 2200; // flyTo ~0.8s + margem p/ moveend
    // zoom da abertura (todos os pontos); fallback pro zoom atual
    const go = p => m.flyTo(p, homeZoomRef.current ?? m.getZoom(), { duration: 0.8 });
    go(pos);
    // re-voa no fix mais fresco que chegar em ~4s, o pos do state
    // pode ser o cache antigo (localização de ontem) e o primeiro
    // toque "não fazia nada" porque a câmera já estava nele
    navigator.geolocation?.getCurrentPosition(
      p => { if (Date.now() - navLockRef.current < 6000) go([p.coords.latitude, p.coords.longitude]); },
      () => {}, { enableHighAccuracy: false, maximumAge: 3000, timeout: 4000 });
  }

  return (
    <div className="home">
      {toast && <div className="toast" onClick={() => {
        const liveId = parties.find(p => p.status === 'LIVE')?.id;
        if (liveId) navigate('/festa/' + liveId); else setToast(null);
      }}><span>{toast}</span><button className="toast-x" onClick={e => { e.stopPropagation(); setToast(null); }}>✕</button></div>}

      <div className="home-tabs">
        <button type="button" className={`home-tab${tab === 'explore' ? ' sel' : ''}`}
          data-tour="explore"
          onClick={() => openTab('explore')}>
          Encontrar rolê
        </button>
        <button type="button" className={`home-tab${tab === 'mine' ? ' sel' : ''}`}
          data-tour="mine"
          onClick={() => openTab('mine')}>
          Criar meu rolê
        </button>
      </div>
      {tab === 'mine' ? (
      <div className="hero">
        <div className="hero-top">
          <h1>Sem rolê?</h1>
          <p className="hero-sub">Faça seu rolê com bate-papo e chame seus amigos. Pode ser de última hora ou já programado, o bate-papo nasce na hora.</p>
        </div>
        <div className="hero-actions">
          <button className="btn-primary big" data-tour="create-btn" onClick={() => checkin(false)} disabled={!pos || checking}>
            {!pos || checking ? '📍 Localizando...' : '📍 Crie seu rolê com bate-papo'}
          </button>
          <button className="btn-secondary big" data-tour="secret-btn" disabled={!pos || checking || hasActiveRola}
            title={hasActiveRola ? 'Você já tem um rolê rolando, quando acabar, cria o próximo' : 'Rolê invisível no mapa, só entra quem tiver o link'}
            onClick={() => {
              if (hasActiveRola) {
                setToast('🎉 Você já tem um rolê rolando, ele dura até 24h ou até alguém encerrar. Quando acabar, cria o próximo!');
                return;
              }
              setSecretInfo(true);
            }}>🔒 Rolê secreto com bate-papo</button>
        </div>
        {myParties.length === 0 && (<>
        <h2 className="picker-title">Que tipo de rolê?</h2>
        <div className={`type-picker ${pickerEdges.left ? 'fade-l' : ''} ${pickerEdges.right ? 'fade-r' : ''}`} data-tour="type-picker" ref={pickerRef}
          onScroll={updatePickerEdges}
          onPointerDown={onPickerDown}
          onClickCapture={onPickerClickCapture}>
          {Object.entries(partyTypes).map(([key, t]) => {
            // conta só rolê orgânicos, bate-papo auto-criado de evento
            // (event_id) não é "rolê aberto", é a conversa do evento
            const cnt = parties.filter(p => p.party_type === key && !p.event_id).length;
            return (
            <button key={key}
              className={`type-chip ${ptype === key ? 'sel' : ''}`}
              style={{ '--chip-c': typeColor(key) }}
              onClick={() => setPtype(key)}
              title={t.desc}>
              <span className="type-chip-icon" />
              <span className="type-chip-main">{t.label}</span>
              {cnt > 0 && <b className="type-chip-count">{cnt}</b>}
              <small className="type-chip-desc">{t.desc}</small>
            </button>
            );
          })}
        </div>
        </>)}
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
      ) : (
      <div className="hero">
        <div className="hero-top">
          <h1>Encontre seu rolê.</h1>
          <p>Toque nos eventos exibidos no mapa para ver mais informações e também acessar o bate-papo.</p>
        </div>
      </div>
      )}

      {tab === 'explore' && (
      <>
      {/* durante o tour a barra de progresso não aparece: o roteiro
          usa dados fake e uma barra de "atualizando" no meio quebra o
          fluxo (e o lock do mapa junto) */}
      {evSync && !demoOn() && (
        <div className="ev-sync">
          <div className="ev-sync-label">
            📡 Atualizando eventos de <b>{evSync.city}</b> · raio de 80 km…
          </div>
          <div className="ev-sync-bar"><i style={{ width: `${evSync.pct}%` }} /></div>
        </div>
      )}
      <>
      <div className={`map-wrap${camBusy || holdDots ? ' dots-hidden' : ''}`} data-tour="mapbox">
        <MapContainer ref={mapRef} center={[-15.83, -47.88]} zoom={10} className="map"
          dragging={true} scrollWheelZoom={true} touchZoom={true} doubleClickZoom={true} boxZoom={false}
          zoomControl={false} attributionControl={false}>
          <TileLayer url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
            eventHandlers={{ loading: onTilesLoading, load: onTilesLoaded }}
            attribution='&copy; OpenStreetMap' />
          {/* trânsito TomTom via proxy /api/traffic, key fica no server;
              toggle no botão 🚦 do mapa (preferência persiste) */}
          {traffic && <TileLayer url="/api/traffic/{z}/{x}/{y}.png" opacity={0.85} />}
          {/* seu ponto também só aparece no FIM do voo, antes ele
              pipocava no meio da animação de zoom junto com os eventos */}
          {framed && !mapFlying && pos && <CircleMarker center={pos} radius={8} pathOptions={{ color: '#fff', fillColor: '#7c3aed', fillOpacity: 1, weight: 3 }} />}
          {framed && !mapFlying && visibleParties.map(p => {
            const st = STATUS_STYLE[p.status] || STATUS_STYLE.CANDIDATE;
            const tc = typeColor(p.party_type);
            return (
              <React.Fragment key={p.id}>
                <Circle center={[p.lat, p.lng]} radius={p.radius_m || 300}
                  pathOptions={{ color: tc, weight: 1, dashArray: '4 6', fillOpacity: 0.06 }} />
                <Marker position={[p.lat, p.lng]}
                  ref={(m) => { if (m) partyMarkers.current[p.id] = m; else delete partyMarkers.current[p.id]; }}
                  icon={divIcon({
                    className: 'map-dot-wrap',
                    html: `<span class="map-dot${p.status === 'LIVE' ? ' live' : ''}" style="background:${tc}"></span>`,
                    iconSize: [18, 18], iconAnchor: [9, 9],
                  })}>
                  {p.status === 'LIVE' && p.people > 0 && (
                    <Tooltip direction="top" offset={[0, -8]}>{p.people} no rolê</Tooltip>
                  )}
                  <Popup className="ev-popup">
                    <ScrollBody>
                    <b>{p.is_private ? '🔒 ' : ''}{st.emoji} {p.name}</b><br />
                    {typeInfo(p.party_type).label} · {partyLabel(p, st)} · {p.people || 0} no rolê
                    {p.creator_name ? <><br /><small className="ev-creator">{p.creator_photo
                      ? <img src={p.creator_photo} alt="" referrerPolicy="no-referrer" />
                      : '👤'} criado por {p.creator_name}</small></> : null}
                    {p.present_names ? <><br /><small>👥 {p.present_names}</small></> : null}
                    {p.live_by ? <><br /><small>📡 live rolando agora</small></> : null}
                    <><br /><small>🏠 rolê criado por usuário</small></>
                    {p.top_styles?.length ? <><br />{p.top_styles.join(' · ')}</> : null}
                    {pos ? <><br />{legInfo(pos, p.lat, p.lng)}</> : null}
                    <EtaBit pos={pos} to={[p.lat, p.lng]} />
                    <br />
                    <button className="btn-primary"
                      onClick={() => openParty(p)}>
                      {partyFar(p) ? '💬 Entrar no bate-papo' : '⚡ Entrar no rolê'}
                    </button>
                    <button className="btn-secondary"
                      onClick={() => openExternal(`https://www.google.com/maps/dir/?api=1&destination=${p.lat},${p.lng}`)}>
                      🗺️ Ir no Maps
                    </button>
                    </ScrollBody>
                  </Popup>
                </Marker>
              </React.Fragment>
            );
          })}
          {framed && !mapFlying && mapEvents.map(ev => {
            const ec = eventColor(ev.category);
            const ci = evCatInfo(normEvCat(ev.category));
            return (
            <React.Fragment key={ev.id}>
              <Circle center={[ev._mlat ?? ev.lat, ev._mlng ?? ev.lng]} radius={ev.radius_m || 400}
                pathOptions={{ color: ec, weight: 1, dashArray: '2 6', fillOpacity: 0.05 }} />
              <Marker position={[ev._mlat ?? ev.lat, ev._mlng ?? ev.lng]}
                ref={(m) => { if (m) evMarkers.current[ev.id] = m; else delete evMarkers.current[ev.id]; }}
                icon={divIcon({ className: 'map-dot-wrap', html: `<span class="map-emoji">${ci.icon}</span>`, iconSize: [22, 22], iconAnchor: [11, 11] })}>
                {ev.party_status === 'LIVE' && ev.people > 0 && (
                  <Tooltip direction="top" offset={[0, -8]}>{ev.people} no rolê</Tooltip>
                )}
                <Popup className="ev-popup">
                  <ScrollBody>
                  <b>🎫 {ev.name}</b><br />
                  <small>{ci.icon} {ci.label}{evSource(ev.source) ? <> · <span className="ev-src">via {evSource(ev.source)}</span></> : null}</small>
                  {ev.party_status === 'LIVE' ? <><br /><small>🔴 AO VIVO{ev.people ? ` · ${ev.people} no rolê` : ''}</small></> : null}
                  <br /><small>📅 {ev.starts_at ? new Date(ev.starts_at).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' }) : 'hoje'} · {evHours(ev)}
                  {startsIn(ev.starts_at) ? ` · 🕐 ${startsIn(ev.starts_at)}` : ''}</small>
                  {ev.venue ? <><br /><small>📍 {ev.venue}</small></> : null}
                  <EtaBit pos={pos} to={[ev.lat, ev.lng]}
                    preset={ev.eta_min ? { min: ev.eta_min, km: ev.eta_km, walk: ev.eta_walk } : null} />
                  {ev.geo_fallback ? <><br /><small>⚠️ localização aproximada</small></> : null}
                  {ev.description ? (
                    <details className="ev-desc">
                      <summary>📄 ver descrição</summary>
                      <small>{clipDesc(ev.description, 800)}</small>
                    </details>
                  ) : null}
                  <br />
                  <div className="ev-popup-actions">
                    <button className="btn-primary"
                      onClick={() => openEvent(ev)}>
                      Bate-Papo
                    </button>
                    {ev.url && (
                      <button className="btn-secondary ev-ticket-btn"
                        onClick={e => {
                          e.stopPropagation();
                          openExternal(ev.url);
                        }}>
                        🎟️ Ingresso
                      </button>
                    )}
                    {/* 🗺️ abre o Google Maps com o pin do evento -
                        destino direto nas coords, sem depender do
                        nome do local (que nem sempre o Maps acha) */}
                    <button className="btn-secondary ev-maps-btn"
                      onClick={e => {
                        e.stopPropagation();
                        openExternal(`https://www.google.com/maps/dir/?api=1&destination=${ev._mlat ?? ev.lat},${ev._mlng ?? ev.lng}`);
                      }}>
                      🗺️ Maps
                    </button>
                    {/* link do rolê só quando NÃO tem ingresso - evento com
                        url mostra só "Ir para o ingresso" (menos botões) */}
                    {ev.linked_party_id && !ev.url && (
                      <button className="btn-secondary ev-link-btn"
                        onClick={e => {
                          e.stopPropagation();
                          const url = window.location.origin + '/app/festa/' + ev.linked_party_id;
                          navigator.clipboard?.writeText(url).then(() => {
                            setCopiedLink(ev.id);
                            setTimeout(() => setCopiedLink(c => c === ev.id ? null : c), 2000);
                          }).catch(() => {});
                        }}>
                        {copiedLink === ev.id ? '✅ copiado' : '🔗 link'}
                      </button>
                    )}
                  </div>
                  </ScrollBody>
                </Popup>
              </Marker>
            </React.Fragment>
            );
          })}
          <PopupSync onPopup={(v) => { setPopupOpen(v); if (v) releaseDots(); }} />
          <CamBusyWatcher onBusy={setCamBusy} />
          <PopupRecenter />
          <MapMoveSync onMove={handleMapMove} autoCamUntil={autoCamUntilRef} />
          {/* raio de cobertura dos eventos: 80km ao redor de você -
              o que está dentro aparece, fora não */}
          {pos && (
            <Circle center={pos} radius={80000}
              pathOptions={{ color: '#818cf8', weight: 1, dashArray: '6 10', opacity: 0.4, fillOpacity: 0.03 }}
              interactive={false} />
          )}
          <FitAll parties={visibleParties} events={mapEvents} pos={pos} booted={booted} gpsDone={!!pos || !!geoErr || gpsGrace}
            navLock={navLockRef} camHold={camHoldRef} autoCamUntil={autoCamUntilRef} paused={syncing}
            onFlight={setMapFlying}
            onReady={(z) => { setFramed(true); if (typeof z === 'number') homeZoomRef.current = z; }} />
        </MapContainer>
        {framed && (
          <button className={`map-traffic${traffic ? ' on' : ''}`}
            title={traffic ? 'Trânsito ligado, tocar pra desligar' : 'Trânsito desligado, tocar pra ligar'}
            onClick={toggleTraffic}>
            🚦
          </button>
        )}
        {framed && pos && (
          <button className="map-recenter" title="Voltar pra sua localização"
            onClick={flyHome}>
            📍
          </button>
        )}
        {!framed && (
          <div className="map-loading"><div className="map-loading-card">📍 Carregando mapa…</div></div>
        )}
        {framed && tilesLoading && (
          <div className="map-tiles-chip">🗺️ Carregando…</div>
        )}
        {framed && tab === 'explore' && todayEvents.length > 0 && (
          <div className="evcat-bar" style={overlayStyle}>
            <button className={`evcat-chip${evCatActive === 'all' ? ' sel' : ''}`}
              style={{ '--chip-c': EVENT_COLOR }}
              onClick={() => pickEvCat('all')}>
              Todos <b>{todayEvents.length}</b>
            </button>
            {evCatKeys.map(k => {
              const ci = evCatInfo(k);
              return (
                <button key={k} className={`evcat-chip${evCatActive === k ? ' sel' : ''}`}
                  style={{ '--chip-c': ci.color }}
                  onClick={() => pickEvCat(k)}
                  title={ci.desc || ci.label}>
                  {ci.label} <b>{evCatCounts[k]}</b>
                </button>
              );
            })}
          </div>
        )}
        {framed && (() => {
          const items = [];
          [...new Set(visibleParties.map(p => p.party_type))].forEach(t =>
            items.push({ label: typeInfo(t).label, dot: typeColor(t) }));
          // eventos = UMA entrada por categoria REALMENTE no mapa -
          // legenda: só a descrição (sem contagem), igual à pin
          const evCatsOnMap = new Set();
          mapEvents.forEach(e => evCatsOnMap.add(normEvCat(e.category)));
          [...evCatsOnMap].forEach(c => {
            const ci = evCatInfo(c);
            items.push({ icon: ci.icon, label: ci.label, badge: true });
          });
          if (pos) items.push({ icon: '📍', label: 'Você' });
          // 1 entrada por ícone+rótulo presente no mapa
          const seenLg = new Set();
          const uniqItems = items.filter(it => {
            const k = (it.dot || it.icon || '') + '|' + it.label;
            if (seenLg.has(k)) return false;
            seenLg.add(k); return true;
          });
          if (!uniqItems.length) return null;
          return (
            <div className="map-legend" style={overlayStyle}>
              {uniqItems.map((it, i) => (
                <span key={i} className="map-legend-item" title={it.label}>
                  {it.dot
                    ? <i style={{ background: it.dot }} />
                    : it.badge
                      ? <span className="map-legend-badge">{it.icon}</span>
                      : it.icon} {it.label}
                </span>
              ))}
            </div>
          );
        })()}
        {/* coleta rodando (barra de progresso): mapa fica visualmente
            normal mas TODO gesto é bloqueado, nada de arrastar, pinçar,
            clicar em marcador ou botão do mapa até a atualização acabar */}
        {syncing && !demoOn() && <div className="map-sync-lock" />}
      </div>
      </>
      </>
      )}

      <section className="chat-list">
        {!pos && <p className="empty geo-lock">📍 Ativa a localização pra liberar os rolê</p>}
        {tab === 'mine' && pos && myParties.length === 0 && (
          <p className="empty">Seus rolês aparecem aqui. Cria o primeiro com bate-papo e chama a galera.</p>
        )}
        {tab === 'explore' && pos && (catFiltered ? mapEvents.length === 0 : othersParties.length === 0 && mapEvents.length === 0 && busyList.length === 0) && (
          <p className="empty">Nada rolando por aqui agora, crie o seu na aba <b>Criar meu rolê</b>.</p>
        )}
        {/* seção sempre visível na aba Encontrar, mesmo vazia: é o
            lembrete de que rolês de usuário podem nascer a qualquer
            momento (e âncora do tour de primeira vez) */}
        {tab === 'explore' && !catFiltered && (
          <>
            <SecHead k="live" dt="sec-live" title="Bate-papos rolando agora" count={othersParties.length} acc="#f87171"
              hint="Abertos por usuários do app. Toque para entrar."
              hintCls="sec-hint-warn" />
            {!secClosed.live && <div className="sec-body">
              {othersParties.length === 0 && (
                <p className="empty">Nenhum rolê rolando agora, o próximo pode ser o seu.</p>
              )}
              {[...othersParties]
              .sort((a, b) => (pos && a.lat != null ? haversineKm(pos[0], pos[1], a.lat, a.lng) : 0) - (pos && b.lat != null ? haversineKm(pos[0], pos[1], b.lat, b.lng) : 0))
              .map(p => partyRow(p, isMine(p), () => focusParty(p)))}</div>}
          </>
        )}
        {tab === 'explore' && mapEvents.length > 0 && (
          <>
            <SecHead k="events" dt="sec-events" title="Bate-papos de sites de evento" count={mapEvents.length} acc="#818cf8"
              hint="Eventos anunciados em sites externos, não criados no app. Toque para entrar."
              hintCls="sec-hint-warn" />
            {!secClosed.events && <div className="sec-body">{[...mapEvents]
              .sort((a, b) => (pos && a.lat != null ? haversineKm(pos[0], pos[1], a.lat, a.lng) : 0) - (pos && b.lat != null ? haversineKm(pos[0], pos[1], b.lat, b.lng) : 0))
              .map(ev => {
                const ci = evCatInfo(normEvCat(ev.category));
                const hrs = evHours(ev);
                return (
                  <button key={ev.id} className="chat-row info-lines" onClick={() => focusEvent(ev)}>
                    <span className="chat-avatar" style={{ background: ci.color }}>{ci.icon}</span>
                    <span className="chat-main">
                      <span className="chat-top">
                        <b>{ev.name}</b>
                      </span>
                      {hrs && <span className="chat-preview">{hrs}</span>}
                      {ci.label && <span className="chat-preview">{ci.label}</span>}
                      {evSource(ev.source) && <span className="chat-preview"><span className="ev-src">via {evSource(ev.source)}</span></span>}
                      {ev.venue && <span className="chat-preview">{ev.venue}</span>}
                      <span className="chat-meta">
                        {[
                          legInfo(pos, ev.lat, ev.lng, ev),
                          ev.people ? `👥 ${ev.people} no bate-papo` : null,
                          ev.party_status === 'LIVE' ? '🔴 AO VIVO' : null,
                        ].filter(Boolean).join(' · ')}
                      </span>
                    </span>
                  </button>
                );
              })}
              </div>}
          </>
        )}
        {tab === 'explore' && pos && !catFiltered && busyList.length > 0 && (
          <>
            <SecHead k="busy" dt="sec-busy" title="Bate-papos de previsão pra hoje" count={busyList.length} acc="#fb923c"
              hint="Locais que devem lotar hoje à noite. Toque para entrar." />
            {!secClosed.busy && <div className="sec-body">{busyList.map(v => (
              <div key={v.id} className="chat-row info-lines busy-venue">
                <span className="chat-avatar" style={{ background: '#f97316' }}>{v.icon || '📍'}</span>
                <span className="chat-main">
                  <span className="chat-top">
                    <b>{v.name}</b>
                    <span className="chat-time">{v.busy != null ? `${v.busy}%` : ''}</span>
                  </span>
                  <span className="chat-preview">
                    {v.label || 'local'}{v.rating ? ` · ★ ${v.rating}` : ''}
                  </span>
                  <span className="chat-preview">previsto lotado hoje à noite</span>
                  <span className="busy-bar"><i style={{ width: `${Math.min(100, v.busy ?? 0)}%` }} /></span>
                  {pos && <span className="chat-meta">{legInfo(pos, v.lat, v.lng)}</span>}
                </span>
                <button className="btn-primary btn-sm busy-chat-btn"
                  onClick={() => openVenueChat(v)}>
                  💬
                </button>
              </div>
            ))}</div>}
          </>
        )}
        {tab === 'mine' && pos && myParties.map(p => partyRow(p, true))}
        {tab === 'explore' && pos && (
          /* CTA depois de todas as seções: não achou nada que preste →
             cria o próprio rolê em vez de sair de mãos vazias */
          <div className="sec-cta" data-tour="sec-cta">
            <span className="sec-cta-text">Não se interessou?</span>
            <button type="button" className="btn-primary btn-sm"
              onClick={() => openTab('mine')}>
              Criar meu rolê
            </button>
          </div>
        )}
      </section>

      {secretInfo && (
        <div className="modal-backdrop" onClick={() => setSecretInfo(false)}>
          <div className="modal confirm-modal" onClick={e => e.stopPropagation()}>
            <button className="modal-close" onClick={() => setSecretInfo(false)}>✕</button>
            <h2>🔒 Rolê secreto com bate-papo</h2>
            <p>O rolê secreto é <b>invisível</b>: não aparece no mapa, nas listas nem pras pessoas que passam perto. Só entra quem tiver o <b>link direto</b>, perfeito pra chamar só os amigos certos.</p>
            <p className="hint">Depois de criado, o link fica no topo do bate-papo pra você copiar e mandar no WhatsApp. Recurso premium 🔒</p>
            <div className="confirm-actions">
              <button className="btn-secondary" onClick={() => setSecretInfo(false)}>Agora não</button>
              <button className="btn-primary" onClick={() => { setSecretInfo(false); checkin(true); }}>🔒 Criar rolê secreto com bate-papo</button>
            </div>
          </div>
        </div>
      )}

      {typeWarn && (
        <div className="modal-backdrop" onClick={() => setTypeWarn(false)}>
          <div className="modal confirm-modal" onClick={e => e.stopPropagation()}>
            <button className="modal-close" onClick={() => setTypeWarn(false)}>✕</button>
            <h2>🎉 Qual o tipo do rolê?</h2>
            <p>Escolhe um tipo acima pra criar o rolê, cada um tem raio, clima e dicas próprias.</p>
            <div className="confirm-actions">
              <button className="btn-primary" onClick={() => setTypeWarn(false)}>Escolher tipo</button>
            </div>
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
