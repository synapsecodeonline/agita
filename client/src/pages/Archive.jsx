import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api';
import { demoOn, DEMO_ARCHIVE } from '../demoTour.js';

const TYPE_EMOJI_FALLBACK = { bar: '🍻', show: '🎤', festa: '🎉', beach: '🏖️', silent: '🤫' };

export default function Archive() {
  const navigate = useNavigate();
  const [parties, setParties] = useState(null);
  const [premium, setPremium] = useState(false);
  const [locked, setLocked] = useState(false);
  const [types, setTypes] = useState({});

  const openPremium = () => {
    try { localStorage.setItem('agita_premium_from', '/arquivo'); } catch {}
    navigate('/premium');
  };

  // tour guiado: dados fake pra lista nunca vir vazia/travada (o passo
  // do tour mira .archive-list); some quando o tour termina
  const [demoV, setDemoV] = useState(0);
  useEffect(() => {
    const f = () => setDemoV(v => v + 1);
    window.addEventListener('agita-demo', f);
    return () => window.removeEventListener('agita-demo', f);
  }, []);

  useEffect(() => {
    if (demoOn()) {
      setLocked(false); setPremium(true); setParties(DEMO_ARCHIVE);
      api('/config').then(r => setTypes(r.data?.partyTypes || {})).catch(() => {});
      return;
    }
    api('/archive').then(r => {
      if (r.status === 403 || (!r.ok && r.data?.premium)) { setLocked(true); setParties([]); return; }
      setLocked(false);
      setParties(r.data?.parties || []);
      setPremium(!!r.data?.premium);
    }).catch(() => setParties([]));
    api('/config').then(r => setTypes(r.data?.partyTypes || {})).catch(() => {});
  }, [demoV]);

  const fmtDate = ts => ts ? new Date(ts).toLocaleDateString('pt-BR', { day: '2-digit', month: 'short' }) : '';
  const fmtDur = min => !min ? '' : min >= 60 ? `${Math.floor(min / 60)}h${min % 60 ? ` ${min % 60}min` : ''}` : `${min}min`;
  const typeIcon = id => types[id]?.icon || TYPE_EMOJI_FALLBACK[id] || '🎉';

  return (
    <div className="archive">
      <h2 className="page-title">Encerradas</h2>
      <p className="muted archive-sub">Rolê que já aconteceram, o histórico da galera.</p>

      {locked ? (
        <div className="empty archive-empty">
          <div className="empty-emoji">🔒</div>
          <div><b>Histórico de rolê é Premium</b><br />Reviva as melhores noites, quem participou, duração, fotos e muito mais.</div>
          <button className="btn-primary" style={{ marginTop: 14 }} onClick={openPremium}>⭐ Conhecer o Premium</button>
        </div>
      ) : parties === null ? <p className="muted center">carregando…</p> :
        parties.length === 0 ? (
          <div className="empty archive-empty">
            <div className="empty-emoji">🕰️</div>
            <div>Nenhum rolê encerrado ainda.<br />Quando uma festa acabar, ela aparece aqui.</div>
          </div>
        ) : (
          <div className="archive-list">
            {parties.map(p => {
              const s = p.stats || {};
              const people = s.people || s.peak || 0;
              return (
                <article key={p.id} className={`archive-card${p.cover ? ' has-cover' : ''}`}
                  onClick={() => { if (!p.demo) navigate('/festa/' + p.id + '?resumo=1'); }}
                  style={{ cursor: p.demo ? 'default' : 'pointer' }}>
                  {p.cover && <div className="archive-cover" style={{ backgroundImage: `url(${p.cover})` }} />}
                  <div className="archive-head">
                    <span className="archive-emoji">{typeIcon(p.party_type)}</span>
                    <div className="archive-head-txt">
                      <div className="archive-name">{p.name}</div>
                      <div className="archive-meta">{fmtDate(p.ended_at || p.created_at)}{s.duration_min ? ` · ${fmtDur(s.duration_min)}` : ''}</div>
                    </div>
                    <span className="archive-chevron">›</span>
                  </div>
                  <div className="archive-stats">
                    {people > 0 && <span className="archive-stat">👥 <b>{people}</b>{s.peak > people ? ` (pico ${s.peak})` : ''}</span>}
                    {s.duration_min > 0 && <span className="archive-stat">⏱ <b>{fmtDur(s.duration_min)}</b></span>}
                    {s.messages > 0 && <span className="archive-stat">💬 <b>{s.messages}</b></span>}
                    {s.photos > 0 && <span className="archive-stat">📸 <b>{s.photos}</b></span>}
                    {s.peak_hour != null && <span className="archive-stat">🔥 pico às <b>{String(s.peak_hour).padStart(2, '0')}h</b></span>}
                  </div>
                  {premium && s.top_styles?.length > 0 && (
                    <div className="archive-styles">
                      <span className="archive-styles-label">🎶 bombou em</span>
                      <div className="archive-styles-row">
                        {s.top_styles.map(st => <span key={st.style} className="archive-style-chip">{st.style}</span>)}
                      </div>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
    </div>
  );
}
