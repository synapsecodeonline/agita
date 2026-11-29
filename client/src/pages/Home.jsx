import React, { useEffect, useState, useRef } from 'react';
import { MapContainer, TileLayer, CircleMarker, Circle, Popup, useMap } from 'react-leaflet';
import { useNavigate } from 'react-router-dom';
import { api, subscribePush, ensurePushSubscription, getInstallId, requestNativeGeoPermission } from '../api.js';
import { useAuth } from '../App.jsx';
import { io } from 'socket.io-client';
import { getToken } from '../api.js';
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
  CANDIDATE: { color: '#a78bfa', label: 'COMEÇANDO', emoji: '✨' },
};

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
  if (!m) return 'Ninguém agitou ainda — entra e puxa o primeiro';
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
  const typeInfo = (t) => partyTypes[t] || { label: 'Festinha', icon: '🎉' };

  // geolocalização — watch contínuo mantém o ponto atualizado
  // nativo usa o plugin Capacitor (permissão nativa de verdade); web usa navigator.geolocation
  const [geoRetry, setGeoRetry] = useState(0);
  useEffect(() => {
    let cancelled = false;
    let cleanup = null;
    const isNative = !!window.Capacitor?.isNativePlatform?.();
    (async () => {
      if (isNative) {
        try {
          const { Geolocation } = await import('@capacitor/geolocation');
          let perm = (await Geolocation.checkPermissions()).location;
          if (perm !== 'granted') {
            // no 1º boot a promessa do pedido pode NUNCA resolver (diálogo cedo demais)
            // — corre com timeout e re-checa: se o usuário já tinha liberado, segue
            const req = await Promise.race([
              requestNativeGeoPermission(),
              new Promise(r => setTimeout(() => r('timeout'), 10000))
            ]);
            perm = req === 'timeout' ? (await Geolocation.checkPermissions()).location : req;
          }
          if (perm !== 'granted') {
            if (!cancelled) setGeoErr('📍 Libera a localização do Agita nas configurações do celular');
            return;
          }
          // fallback: se o plugin não devolver nada em 15s, tenta o GPS do WebView
          const webFallback = setTimeout(() => {
            if (cancelled || got) return;
            if (navigator.geolocation) navigator.geolocation.getCurrentPosition(
              p => { if (!cancelled && !got) { got = true; setPos([p.coords.latitude, p.coords.longitude]); setGeoErr(''); clearInterval(iv); } },
              () => {}, { timeout: 10000 }
            );
          }, 15000);
          // tenta até conseguir: primeiro boot do APK falha de forma transitória
          // (GPS ainda inicializando) — retenta a cada 6s até vir posição
          let got = false;
          const apply = c => {
            if (!cancelled && c) { got = true; setPos([c.latitude, c.longitude]); setGeoErr(''); clearInterval(iv); }
          };
          const tryGet = () => Geolocation.getCurrentPosition({ timeout: 8000, enableHighAccuracy: false })
            .then(p => apply(p?.coords)).catch(() => {});
          setGeoErr('⏳ Buscando sua posição...');
          tryGet();
          const iv = setInterval(() => { if (got || cancelled) { clearInterval(iv); return; } tryGet(); }, 6000);
          const w = await Geolocation.watchPosition(
            { enableHighAccuracy: false },
            (pos, err) => {
              if (cancelled) return;
              if (pos && !err) {
                if (!got) { got = true; clearInterval(iv); setGeoErr(''); }
                setPos([pos.coords.latitude, pos.coords.longitude]);
                return;
              }
              if (got) return; // já tem posição — erros depois são irrelevantes
              const why = err?.message || 'sem detalhe';
              setGeoErr(`📍 ${why} — tentando de novo...`);
              // também avisa na barra de notificações (uma vez por sessão)
              if (isNative && !sessionStorage.getItem('agita_geo_notified')) {
                sessionStorage.setItem('agita_geo_notified', '1');
                import('@capacitor/local-notifications').then(({ LocalNotifications }) =>
                  LocalNotifications.schedule({ notifications: [{
                    id: 999001, title: 'Agita', body: 'Ativa a localização do celular pra usar o Agita',
                    channelId: 'agita', smallIcon: 'ic_launcher', sound: 'default'
                  }] }).catch(() => {})
                ).catch(() => {});
              }
            }
          );
          cleanup = () => { clearInterval(iv); clearTimeout(webFallback); Geolocation.clearWatch({ id: w }).catch(() => {}); };
          return;
        } catch {}
      }
      if (!navigator.geolocation) { setGeoErr('Seu navegador não suporta localização'); return; }
      const id = navigator.geolocation.watchPosition(
        p => { setPos([p.coords.latitude, p.coords.longitude]); setGeoErr(''); },
        () => setGeoErr('📍 Ativa a localização do celular pra usar o Agita'),
        { enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 }
      );
      cleanup = () => navigator.geolocation.clearWatch(id);
    })();
    return () => { cancelled = true; cleanup?.(); };
  }, [geoRetry]);

  // socket + polling de festas
  const load = () => {
    // sem lat/lng → servidor devolve TODAS as festas ativas (mapa global)
    api('/parties').then(r => {
      if (r.ok) { setParties(r.data.parties); checkNewLive(r.data.parties); checkNearParty(r.data.parties); }
    });
  };
  useEffect(() => { load(); const t = setInterval(load, 15000); return () => clearInterval(t); }, [pos]);
  // se a permissão de notificação já foi dada, garante que a inscrição está no servidor
  useEffect(() => { ensurePushSubscription(); }, []);

  useEffect(() => {
    const socket = io({ auth: { token: getToken() } });
    socketRef.current = socket;
    socket.on('party:new', load);
    socket.on('party:live', ({ id, name, people }) => {
      // aviso é só por notificação do sistema (push/nativa) — nada dentro do app
      if (isNative) nativeNotify('🎉 Festa rolando!', `${name} — ${people} pessoas agitando`);
      load();
    });
    socket.on('party:state', load);
    socket.on('party:update', load);
    return () => socket.disconnect();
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
      if (res.data?.premium) setToast('🔒 Festa secreta é premium — entra com sua conta e fala com o suporte');
      else setToast(res.data.error || 'Erro ao fazer check-in');
    } catch (e) {
      setToast('Sem conexão com o servidor — tenta de novo');
    } finally {
      setChecking(false);
    }
  }

  async function quickJoin(p) {
    const body = { party_id: p.id, install_id: getInstallId() };
    if (pos) { body.lat = pos[0]; body.lng = pos[1]; }
    const res = await api('/checkin', { method: 'POST', body: JSON.stringify(body) });
    if (res.ok) navigate('/festa/' + p.id);
    else setToast(res.data.error || 'Erro ao confirmar presença');
  }

  async function enablePush() {
    const r = await subscribePush();
    if (r === 'ok') setToast('🔔 Avisos ativados! Você fica sabendo quando tiver festa rolando');
    else if (r === 'denied') setToast('Notificações bloqueadas — libera nas configurações do navegador');
    else if (r === 'ios-browser') setToast('📱 No iPhone, primeiro adiciona o Agita à Tela de Início (Safari → Compartilhar)');
    else if (r === 'unsupported') setToast('Esse navegador não suporta notificações push');
    else if (r.startsWith?.('error:')) setToast('⚠️ ' + r.slice(6) + ' — me manda esse erro');
    else setToast('Não consegui ativar os avisos — tenta de novo');
  }

  const liveCount = parties.filter(p => p.status === 'LIVE').length;

  // iOS: push só funciona se o app estiver na Tela de Início — avisa uma vez
  const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isStandalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const storeGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
  const [iosHint, setIosHint] = useState(isIOS && !isStandalone && !storeGet('agita_ios_hint'));

  // notificação nativa (app): avisa quando festa vira AO VIVO
  const isNative = !!window.Capacitor?.isNativePlatform?.();
  const seenLive = useRef(new Set(JSON.parse(storeGet('agita_seen_live') || '[]')));
  async function nativeNotify(title, body) {
    try {
      const { LocalNotifications } = await import('@capacitor/local-notifications');
      await LocalNotifications.schedule({
        notifications: [{ id: Date.now() % 2147483647, title, body, channelId: 'agita' }]
      });
    } catch {}
  }
  function checkNewLive(list) {
    if (!isNative) return;
    list.filter(p => p.status === 'LIVE').forEach(p => {
      if (!seenLive.current.has(p.id)) {
        seenLive.current.add(p.id);
        try { localStorage.setItem('agita_seen_live', JSON.stringify([...seenLive.current].slice(-300))); } catch {}
        nativeNotify('🎉 Festa rolando!', `${p.name} — toca pra entrar no chat`);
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
        const title = '🎉 Festa perto de você!';
        const body = `${p.name} — a ${dist}. Chega no chat!`;
        if (isNative) nativeNotify(title, body);
        else if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
          try { new Notification(title, { body }); } catch {}
        }
      }
    });
    if (dirty) { try { localStorage.setItem('agita_party_ping', JSON.stringify(pings)); } catch {} }
  }

  return (
    <div className="home">
      {toast && <div className="toast" onClick={() => navigate('/festa/' + (parties.find(p => p.status === 'LIVE')?.id || ''))}>{toast}</div>}

      <div className="hero">
        <div className="hero-top">
          <h1>O rolê é agora.</h1>
          <p>{liveCount > 0
            ? `🔥 ${liveCount} festa${liveCount > 1 ? 's' : ''} rolando agora`
            : 'Seja o primeiro a agitar!'}</p>
        </div>
        <div className="hero-actions">
          <button className="btn-primary big" onClick={() => checkin(false)} disabled={!pos || checking}>
            {!pos || checking ? '📍 Localizando...' : '📍 Tô agitando aqui'}
          </button>
          <button className="btn-secondary" onClick={() => checkin(true)} disabled={!pos || checking}
            title="Festa invisível no mapa — só entra quem tiver o link (premium)">🔒 Secreta</button>
          <button className="btn-secondary" onClick={enablePush} title="Avisar quando tiver festa">🔔</button>
        </div>
        <div className="type-picker">
          {Object.entries(partyTypes).map(([key, t]) => (
            <button key={key}
              className={`type-chip ${ptype === key ? 'sel' : ''}`}
              onClick={() => setPtype(key)}
              title={t.desc}>
              {t.icon} {t.label}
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

      {iosHint && (
        <div className="ios-hint">
          <span>💡 No iPhone, pra receber avisos de festa: toca em <b>Compartilhar</b> → <b>"Adicionar à Tela de Início"</b> e abre por lá</span>
          <button onClick={() => { localStorage.setItem('agita_ios_hint', '1'); setIosHint(false); }}>✕</button>
        </div>
      )}

      <div className="map-wrap">
        <MapContainer center={pos || [-15.83, -47.88]} zoom={pos ? 15 : 4} className="map"
          dragging={false} scrollWheelZoom={false} touchZoom={false} doubleClickZoom={false} boxZoom={false}
          attributionControl={false}>
          <TileLayer url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
            attribution='&copy; OpenStreetMap' />
          {pos && <CircleMarker center={pos} radius={8} pathOptions={{ color: '#fff', fillColor: '#7c3aed', fillOpacity: 1, weight: 3 }} />}
          {parties.filter(p => !p.is_private).map(p => {
            const st = STATUS_STYLE[p.status] || STATUS_STYLE.CANDIDATE;
            return (
              <React.Fragment key={p.id}>
                <Circle center={[p.lat, p.lng]} radius={p.radius_m || 300}
                  pathOptions={{ color: st.color, weight: 1, dashArray: '4 6', fillOpacity: 0.04 }} />
                <CircleMarker center={[p.lat, p.lng]} radius={p.status === 'LIVE' ? 14 : 10}
                  pathOptions={{ color: '#fff', fillColor: st.color, fillOpacity: .95, weight: 3 }}
                  eventHandlers={{ click: () => navigate('/festa/' + p.id) }}>
                  <Popup>
                    <b>{st.emoji} {p.name}</b><br />
                    {st.label} · {p.people || 0} pessoas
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
        <h2>🎧 Festanças rolando</h2>
        {parties.length === 0 && <p className="empty">Nenhuma festa por perto ainda. Bota o som e clica em "Tô agitando aqui"!</p>}
        {parties.map(p => {
          const st = STATUS_STYLE[p.status] || STATUS_STYLE.CANDIDATE;
          return (
            <button key={p.id} className="chat-row" onClick={() => navigate('/festa/' + p.id)}>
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
                  <span style={{ color: st.color }}>● {st.label}</span>
                  {p.status === 'LIVE' && p.live_since ? ` ${liveAge(p.live_since)}` : ''}
                  {' '}· {p.people || 0} aqui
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
    </div>
  );
}
