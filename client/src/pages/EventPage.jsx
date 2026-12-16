import React, { useEffect, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { api, getInstallId } from '../api.js';
import { getGeo } from '../geo.js';

// página do evento do mapa: mostra as infos e SÓ cria/entra no bate-papo
// quando a pessoa toca em "Entrar", antes o toque na lista/popup já
// criava o rolê na hora (bate-papo nascia "do nada" sem ninguém pedir)
const EVENT_CAT_META = {
  eletronica: { icon: '🎧', label: 'Eletrônica' },
  shows: { icon: '🎤', label: 'Shows' },
  festa: { icon: '🎉', label: 'Festa' },
  bares: { icon: '🍺', label: 'Bares' },
  outros: { icon: '🎪', label: 'Evento' },
};
const evCatInfo = (c) => EVENT_CAT_META[c] || EVENT_CAT_META.outros;

function haversineKm(a, b, c, d) {
  const R = 6371, t = x => x * Math.PI / 180;
  const h = Math.sin(t(c - a) / 2) ** 2 + Math.cos(t(a)) * Math.cos(t(c)) * Math.sin(t(d - b) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export default function EventPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [ev, setEv] = useState(null);
  const [missing, setMissing] = useState(false);
  const [entering, setEntering] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    let dead = false;
    (async () => {
      const g = getGeo(86400000);
      const q = g ? `?lat=${g.lat}&lon=${g.lng}` : '';
      const r = await api('/events' + q).catch(() => null);
      if (dead) return;
      const found = r?.ok ? (r.data.events || []).find(e => e.id === id) : null;
      if (found) setEv(found); else setMissing(true);
    })();
    return () => { dead = true; };
  }, [id]);

  async function enter() {
    if (!ev || entering) return;
    setEntering(true); setErr('');
    const g = getGeo(86400000);
    const res = await api('/checkin', {
      method: 'POST',
      body: JSON.stringify({
        ...(ev.linked_party_id ? { party_id: ev.linked_party_id } : { event_id: ev.id, create: true }),
        install_id: getInstallId(),
        ...(g ? { lat: g.lat, lng: g.lng, acc: g.acc ?? undefined } : {})
      })
    }).catch(() => null);
    const pid = ev.linked_party_id || res?.data?.party?.id;
    if (pid) navigate('/festa/' + pid);
    else { setErr(res?.data?.error || 'Não rolou entrar no bate-papo'); setEntering(false); }
  }

  if (missing) {
    return (
      <div className="archive">
        <div className="empty">
          <div className="empty-emoji">🎫</div>
          <b>Evento não encontrado</b><br />
          <span className="muted">Ele pode ter saído da agenda de hoje. Volta pro mapa e escolhe outro.</span>
          <br /><button className="btn-primary" style={{ marginTop: 14 }} onClick={() => navigate('/')}>← Voltar</button>
        </div>
      </div>
    );
  }
  if (!ev) return <div className="archive"><p className="muted center">carregando evento…</p></div>;

  const ci = evCatInfo(ev.category);
  const g = getGeo(86400000);
  const dist = g && ev.lat != null ? haversineKm(g.lat, g.lng, ev.lat, ev.lng) : null;
  const live = ev.party_status === 'LIVE';

  return (
    <div className="archive ev-page">
      <button className="modal-close ev-page-close" onClick={() => navigate('/')}>✕</button>
      <div className="chat-avatar ev-page-icon" style={{ background: 'var(--accent)' }}>{ci.icon}</div>
      <h1 className="page-title">{ev.name}</h1>
      <p className="muted" style={{ marginTop: -8 }}>
        {ci.label} · evento oficial, site de ingressos
        {live ? ` · 🔴 AO VIVO${ev.people ? ` · ${ev.people} no rolê` : ''}` : ''}
      </p>
      <div className="ev-page-meta">
        {ev.starts_at ? <div>📅 {new Date(ev.starts_at).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })}</div> : null}
        {ev.venue ? <div>📍 {ev.venue}</div> : null}
        {dist != null ? <div>📏 a {dist.toFixed(1)} km de você</div> : null}
        {ev.eta_min ? <div>🕐 ~{ev.eta_min} min de chegada{ev.eta_walk ? ' a pé' : ''}</div> : null}
        {ev.url ? <div>🔗 <a href={ev.url} target="_blank" rel="noreferrer">site oficial</a></div> : null}
      </div>
      {ev.description ? <p className="ev-page-desc muted">{ev.description}</p> : null}
      {err ? <p className="error">{err}</p> : null}
      <button className="btn-primary big" data-tour="ev-enter" style={{ marginTop: 18 }} onClick={enter} disabled={entering}>
        {entering ? 'Entrando…' : live ? '💬 Entrar no bate-papo' : '💬 Começar o bate-papo'}
      </button>
      <p className="hint">O bate-papo só é criado quando alguém entra, nada nasce sozinho.</p>
    </div>
  );
}
