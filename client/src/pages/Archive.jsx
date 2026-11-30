import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api.js';

export default function Archive() {
  const [parties, setParties] = useState([]);
  const navigate = useNavigate();

  useEffect(() => {
    api('/archive').then(r => r.ok && setParties(r.data.parties));
  }, []);

  const card = (p, emoji, sub) => (
    <button key={p.id} className="party-card archived" onClick={() => navigate('/festa/' + p.id)}>
      <span className="party-emoji" style={{ background: '#3f3a52' }}>{emoji}</span>
      <span className="party-info">
        <b>{p.is_private ? '🔒 ' : ''}{p.name}</b>
        <small>{sub}</small>
      </span>
      <span className="chevron">›</span>
    </button>
  );

  return (
    <div className="archive">
      <h1>Encerradas</h1>
      <p className="hint">Os rolês que você viveu ficam guardados aqui — quem foi, quanto durou, como terminou.</p>

      {parties.length === 0 && <p className="empty">Nenhum rolê encerrado ainda. A primeira história tá por vir ✨</p>}
      {parties.map(p => card(p, '◷',
        [
          p.ended_at ? new Date(p.ended_at + 'Z').toLocaleDateString('pt-BR') : '',
          p.duration_min ? ` · ${Math.round(p.duration_min / 60)}h${p.duration_min % 60}min` : '',
          p.snap_peak ? ` · pico de ${p.snap_peak} pessoas` : '',
        ].join('')
      ))}
    </div>
  );
}
