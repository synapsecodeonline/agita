import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api.js';

const TYPE_ICONS = { festinha: '🎉', after: '🌙', openair: '🌳', rave: '🎆', estudio: '🎛️' };

export default function Archive() {
  const [parties, setParties] = useState([]);
  const [saved, setSaved] = useState([]);
  const navigate = useNavigate();

  useEffect(() => {
    api('/archive').then(r => r.ok && setParties(r.data.parties));
    api('/me/saved').then(r => r.ok && setSaved(r.data.parties));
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
      <h1>Arquivo de rolês</h1>
      <p className="hint">Toda noite que passou fica guardada aqui — quem foi, quanto durou, como terminou.</p>

      {saved.length > 0 && (
        <>
          <h2 className="archive-sub">⭐ Meus chats salvos</h2>
          {saved.map(p => card(p,
            TYPE_ICONS[p.party_type] || '💾',
            [
              p.status === 'LIVE' ? 'ao vivo' : p.status === 'CANDIDATE' ? 'acendendo' : p.status === 'COOLING' ? 'esfriando' : 'encerrado',
              p.msg_count ? `${p.msg_count} msgs` : null,
              `salvo ${new Date(p.saved_at + 'Z').toLocaleDateString('pt-BR')}`,
            ].filter(Boolean).join(' · ')
          ))}
        </>
      )}

      <h2 className="archive-sub">Histórico público</h2>
      {parties.length === 0 && saved.length === 0 && <p className="empty">Nenhum rolê arquivado ainda. A primeira história tá por vir ✨</p>}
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
