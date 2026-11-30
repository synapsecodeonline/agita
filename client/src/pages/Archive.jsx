import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api.js';
import { useAuth } from '../App.jsx';

const STYLE_LABELS = {
  techno: 'Techno', bass: 'Bass', house: 'House', trance: 'Trance',
  psytrance: 'Psytrance', drumandbass: 'Drum & Bass', hiphop: 'Hip-hop',
  funk: 'Funk', pop: 'Pop', mpb: 'MPB', sertanejo: 'Sertanejo', pagode: 'Pagode',
  rock: 'Rock', reggae: 'Reggae', forro: 'Forró', gospel: 'Gospel', other: 'Outros',
};

function fmtDur(min) {
  if (!min) return '';
  const h = Math.floor(min / 60), m = min % 60;
  return h ? `${h}h${m ? m + 'min' : ''}` : `${m}min`;
}

export default function Archive() {
  const [parties, setParties] = useState([]);
  const [premium, setPremium] = useState(false);
  const { user } = useAuth();
  const navigate = useNavigate();
  const isPremium = premium || !!user?.is_premium;

  useEffect(() => {
    api('/archive').then(r => {
      if (r.ok) { setParties(r.data.parties); setPremium(!!r.data.premium); }
    });
  }, []);

  const statsLine = (s) => {
    if (!s) return null;
    const bits = [];
    if (s.peak) bits.push(`pico de ${s.peak} pessoas`);
    if (s.duration_min) bits.push(fmtDur(s.duration_min));
    if (s.messages) bits.push(`${s.messages} msgs`);
    if (s.photos) bits.push(`${s.photos} fotos`);
    if (s.people) bits.push(`${s.people} participantes`);
    if (s.peak_hour != null) bits.push(`bombou às ${String(s.peak_hour).padStart(2, '0')}h`);
    return bits.join(' · ');
  };

  const card = (p) => (
    <div key={p.id} className="party-card archived-wrap">
      <button className="party-card archived" onClick={() => navigate('/festa/' + p.id)}>
        <span className="party-emoji" style={{ background: '#3f3a52' }}>◷</span>
        <span className="party-info">
          <b>{p.is_private ? '🔒 ' : ''}{p.name}</b>
          <small>{[
            p.ended_at ? new Date(p.ended_at + 'Z').toLocaleDateString('pt-BR') : '',
            p.duration_min ? ` · ${fmtDur(p.duration_min)}` : '',
            p.snap_peak ? ` · pico de ${p.snap_peak} pessoas` : '',
          ].join('')}</small>
        </span>
        <span className="chevron">›</span>
      </button>
      {isPremium && p.stats ? (
        <div className="night-stats">
          <div className="night-stats-line">{statsLine(p.stats)}</div>
          {p.stats.top_styles?.length > 0 && (
            <div className="night-stats-styles">
              {p.stats.top_styles.map(s => <span key={s} className="style-chip mini">{STYLE_LABELS[s] || s}</span>)}
            </div>
          )}
        </div>
      ) : !isPremium ? (
        <button className="night-stats-lock" onClick={() => navigate('/premium')}>
          📊 Estatísticas da noite <b>🔒 Premium</b>
        </button>
      ) : null}
    </div>
  );

  return (
    <div className="archive">
      <h1>Encerradas</h1>
      <p className="hint">Os rolês que você viveu ficam guardados aqui — quem foi, quanto durou, como terminou.</p>

      {parties.length === 0 && <p className="empty">Nenhum rolê encerrado ainda. A primeira história tá por vir ✨</p>}
      {parties.map(card)}
    </div>
  );
}
