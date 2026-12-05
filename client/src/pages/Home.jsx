import React, { useEffect, useState, useRef } from 'react';
import { MapContainer, TileLayer, CircleMarker, Circle, Popup, useMap } from 'react-leaflet';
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

// enquadra todas as festas no mapa; sem festas, centraliza na posição do usuário
function FitAll({ parties, pos }) {
  const map = useMap();
  const lastKey = useRef('');
  useEffect(() => {
    if (!parties.length) {
      if (pos) map.setView(pos, 15);
      return;
    }
    const pts = parties.map(p => [p.lat, p.lng]);
    const key = pts.map(p => p.join(',')).sort().join('|');
    if (key === lastKey.current) return;
    lastKey.current = key;
    map.fitBounds(pts, { padding: [30, 30], maxZoom: 15 });
  }, [parties, pos]);
  return null;
}

export default function Home() {
  const [pos, setPos] = useState(null);
  const [geoErr, setGeoErr] = useState('');
  const [parties, setParties] = useState([]);
  const [checking, setChecking] = useState(false);
  const [toast, setToast] = useState(null);
  const [partyTypes, setPartyTypes] = useState({});
  const [ptype, setPtype] = useState('festinha');
  const { user } = useAuth();
  const navigate = useNavigate();
  const socketRef = useRef(null);

  useEffect(() => {
    api('/config').then(r => { if (r.ok && r.data.partyTypes) setPartyTypes(r.data.partyTypes); });
  }, []);
  const typeInfo = (t) => partyTypes[t] || { label: 'Rolêzinho', icon: '🎉' };

  // posição instantânea do cache (Home/chat salvam a cada fix) — a tela
  // "localiza" na hora e o GPS real refina em seguida
  useEffect(() => {
    const c = getGeo();
    if (c) { setPos([c.lat, c.lng]); saveGeo(c.lat, c.lng); }
  }, []);

  // geolocalização — watch contínuo mantém o ponto atualizado
  const [geoRetry, setGeoRetry] = useState(0);
  const [showNotifPrompt, setShowNotifPrompt] = useState(false);
  useEffect(() => {
    if (!navigator.geolocation) { setGeoErr('Seu navegador não suporta localização'); return; }
    let id = null;
    let alive = true;
    let retryTimer = null;
    const startWatch = () => {
      id = navigator.geolocation.watchPosition(
        p => { setPos([p.coords.latitude, p.coords.longitude]); saveGeo(p.coords.latitude, p.coords.longitude); setGeoErr(''); },
        () => {
          setGeoErr('📍 Liga a localização pra entrar no rolê');
          // permissão pode ter sido concedida DEPOIS do pedido — retenta sozinho
          if (alive && !retryTimer) retryTimer = setTimeout(() => {
            retryTimer = null;
            if (!alive) return;
            if (id != null) navigator.geolocation.clearWatch(id);
            startWatch();
          }, 5000);
        },
        { enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 }
      );
      // fix rápido em paralelo: baixa precisão via rede/Wi-Fi (~1s) — a lista
      // e o mapa já reagem; o watch de alta precisão refina depois
      navigator.geolocation.getCurrentPosition(
        p => { setPos([p.coords.latitude, p.coords.longitude]); saveGeo(p.coords.latitude, p.coords.longitude); setGeoErr(''); },
        () => {},
        { enableHighAccuracy: false, maximumAge: 60000, timeout: 8000 }
      );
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
            if (alive && p?.coords) { setPos([p.coords.latitude, p.coords.longitude]); saveGeo(p.coords.latitude, p.coords.longitude); setGeoErr(''); }
          }).catch(() => {});
        } catch { if (alive) startWatch(); }
      })();
    } else startWatch();
    return () => { alive = false; if (retryTimer) clearTimeout(retryTimer); if (id != null) navigator.geolocation.clearWatch(id); };
  }, [geoRetry]);

  // socket + polling de festas
  const load = () => {
    // sem lat/lng → servidor devolve TODAS as festas ativas (mapa global)
    api('/parties').then(r => {
      if (r.ok) { setParties(r.data.parties); checkNewLive(r.data.parties); checkNearParty(r.data.parties); }
    });
  };
  useEffect(() => { load(); const t = setInterval(load, 15000); return () => clearInterval(t); }, [pos]);
  // FCM é registrado pela sequência de permissões abaixo (depois do GPS) —
  // chamar aqui no mount disparava o pedido de notificação JUNTO com o de
  // localização e o Android auto-negava um dos dois

  useEffect(() => {
    const socket = io({ auth: { token: getToken() } });
    socketRef.current = socket;
    socket.on('party:new', load);
    socket.on('party:live', ({ id, name, people }) => {
      // APK: notificação do sistema. Navegador: mensagem dentro do app.
      if (isNative) nativeNotify('🎧 O rolê acendeu!', `${name} — ${people} pessoas no rolê`);
      else setToast(`🎧 ${name} acendeu — ${people} pessoas no rolê`);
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

  async function checkin(privateParty = false) {
    if (!pos) return;
    setChecking(true);
    const body = { lat: pos[0], lng: pos[1], install_id: getInstallId() };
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

  async function quickJoin(p) {
    if (!pos) { setToast('📍 Ativa a localização pra entrar no rolê'); return; }
    const body = { party_id: p.id, install_id: getInstallId() };
    if (pos) { body.lat = pos[0]; body.lng = pos[1]; }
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

  const liveCount = parties.filter(p => p.status === 'LIVE').length;

  // lista ordenada por proximidade — sem GPS ainda, mantém a ordem do servidor.
  // Rolê secreto só chega aqui pra quem criou/entrou (party_access no server)
  // e aparece com cadeado 🔒.
  const partyDist = p => pos ? haversineKm(pos[0], pos[1], p.lat, p.lng) : null;
  const sortedParties = pos
    ? [...parties].sort((a, b) => partyDist(a) - partyDist(b))
    : parties;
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
        nativeNotify('🎧 O rolê acendeu!', `${p.name} — toca pra entrar no rolê`);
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
        </div>
        <div className={`type-picker ${pickerEdges.left ? 'fade-l' : ''} ${pickerEdges.right ? 'fade-r' : ''}`} ref={pickerRef}
          onScroll={updatePickerEdges}
          onPointerDown={onPickerDown}
          onClickCapture={onPickerClickCapture}>
          {Object.entries(partyTypes).map(([key, t]) => (
            <button key={key}
              className={`type-chip ${ptype === key ? 'sel' : ''}`}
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
      </div>

      <div className="map-wrap">
        <MapContainer center={pos || [-15.83, -47.88]} zoom={pos ? 15 : 4} className="map"
          dragging={false} scrollWheelZoom={false} touchZoom={false} doubleClickZoom={false} boxZoom={false}
          attributionControl={false}>
          <TileLayer url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
            attribution='&copy; OpenStreetMap' />
          {pos && <CircleMarker center={pos} radius={8} pathOptions={{ color: '#fff', fillColor: '#7c3aed', fillOpacity: 1, weight: 3 }} />}
          {parties.map(p => {
            const st = STATUS_STYLE[p.status] || STATUS_STYLE.CANDIDATE;
            return (
              <React.Fragment key={p.id}>
                <Circle center={[p.lat, p.lng]} radius={p.radius_m || 300}
                  pathOptions={{ color: st.color, weight: 1, dashArray: '4 6', fillOpacity: 0.04 }} />
                <CircleMarker center={[p.lat, p.lng]} radius={p.status === 'LIVE' ? 14 : 10}
                  pathOptions={{ color: '#fff', fillColor: st.color, fillOpacity: .95, weight: 3 }}
                  eventHandlers={{ click: () => openParty(p) }}>
                  <Popup>
                    <b>{p.is_private ? '🔒 ' : ''}{st.emoji} {p.name}</b><br />
                    {partyLabel(p, st)} · {p.people || 0} no rolê
                    {p.top_styles?.length ? <><br />{p.top_styles.join(' · ')}</> : null}
                  </Popup>
                </CircleMarker>
              </React.Fragment>
            );
          })}
          <FitAll parties={parties} pos={pos} />
        </MapContainer>
      </div>

      <section className="chat-list">
        <h2>🎧 Rolando Agora</h2>
        {!pos && <p className="empty geo-lock">📍 Ativa a localização pra liberar os rolês</p>}
        {parties.length === 0 && pos && <p className="empty">Nenhum rolê por perto ainda. Abra o primeiro!</p>}
        {sortedParties.map(p => {
          const st = STATUS_STYLE[p.status] || STATUS_STYLE.CANDIDATE;
          return (
            <button key={p.id} className={`chat-row${pos ? '' : ' locked'}`} onClick={() => openParty(p)}>
              <span className="chat-avatar" style={{ background: st.color }}>{p.is_private ? '🔒' : st.emoji}</span>
              <span className="chat-main">
                <span className="chat-top">
                  <b>{!p.is_private && typeInfo(p.party_type).icon} {p.name}</b>
                  <span className="chat-time">{msgTime(p.last_msg?.created_at)}</span>
                </span>
                <span className="chat-preview">
                  {lastMsgPreview(p.last_msg)}
                </span>
                <span className="chat-meta">
                  <span style={{ color: st.color }}>● {partyLabel(p, st)}</span>
                  {p.status === 'LIVE' && p.live_since ? ` ${liveAge(p.live_since)}` : ''}
                  {' '}· {p.people || 0} no rolê
                  {p.top_styles?.length ? ` · ${p.top_styles.slice(0, 2).join(' + ')}` : ''}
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
