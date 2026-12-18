import React from 'react';
import { useNavigate } from 'react-router-dom';
import Icon from '../components/Icons.jsx';
import { DEMO_PARTIES } from '../demoTour.js';

// Página de bate-papo FALSA só pro tour guiado: o tour entra aqui no
// momento certo pra mostrar as funcionalidades do chat (abas, live,
// reações, input) sem precisar de um rolê real no servidor. Todo o
// conteúdo é estático e some quando o tour termina/navega pra fora.

const PARTY = DEMO_PARTIES[1]; // "Eletrônica no Setor H" — tem live

const MSGS = [
  { name: 'Rafa', color: '#f472b6', time: '21:02', body: 'bora galera, o set do Nexus começa já já 🔥' },
  { name: 'Duda', color: '#60a5fa', time: '21:03', body: 'to na entrada leste, quem mais?' },
  { name: 'Igor', color: '#34d399', time: '21:04', body: 'aqui também, mandem o pin exato', reply: { name: 'Duda', body: 'to na entrada leste, quem mais?' } },
  { name: 'Camila', color: '#fbbf24', time: '21:05', body: 'alguém sabe se vai ter gogó na caixa d\'água?' },
  { name: 'Rafa', color: '#f472b6', time: '21:06', body: 'tem sim, e o drop das 23h é o melhor do lineup' },
  { name: 'Beto', color: '#a78bfa', time: '21:08', body: 'mandei a localização no grupo, é do lado do palco B' },
  { name: 'Duda', color: '#60a5fa', time: '21:09', body: 'cheguei! a vibe já tá absurda 🎧', reactions: '🔥🔥' },
  { name: 'Igor', color: '#34d399', time: '21:11', body: 'live do palco A rolando, entra lá no app pra assistir' },
];

export default function DemoParty() {
  const navigate = useNavigate();
  return (
    <div className="party-page">
      <div className="party-header">
        <button className="back" onClick={() => navigate('/')}>‹</button>
        <div className="party-header-info">
          <h1>{PARTY.name}</h1>
          <p className="party-styles-line">📍 você tá a ~1,2 km desse rolê</p>
        </div>
        <div className="party-actions">
          <button className="btn-mini ghost hdr-icon" title="Opções"><Icon name="gear" size={16} /></button>
          <button className="btn-mini ghost hdr-icon" title="Compartilhar rolê"><Icon name="share" size={15} /></button>
          <button className="btn-mini ghost hdr-icon" title="Tela cheia"><Icon name="fullscreen" size={15} /></button>
          <button className="btn-mini ghost hdr-icon" title="Sair do bate-papo"><Icon name="logout" size={14} /></button>
        </div>
      </div>

      {/* selo discreto: deixa claro que é exemplo do tour */}
      <div style={{
        margin: '6px 12px 0', padding: '6px 10px', borderRadius: 10,
        background: 'rgba(129,140,248,.12)', border: '1px solid rgba(129,140,248,.35)',
        fontSize: 12, color: 'var(--muted, #a5b4fc)', textAlign: 'center',
      }}>🎬 exemplo do tour — conteúdo fake, some quando o tour acaba</div>

      <button className="live-bar" type="button">
        <span className="live-dot" /> AO VIVO · 🎧 Rafa tá transmitindo do palco B
        <span className="live-bar-hint">⚡ toque pra assistir</span>
      </button>

      <div className="chat-tabs">
        <button className="active" type="button">💬 Bate-papo</button>
        <button type="button">📸 Mídia (12)</button>
        <button className="flirt-tab" type="button">😘 3</button>
        <button className="flirt-tab" type="button">🛻 2</button>
      </div>

      <div className="chat">
        {MSGS.map((m, i) => (
          <div key={i} className="msg-wrap">
            <div className="msg">
              <span className="msg-name person-name" style={{ color: m.color }}>{m.name}</span>
              {m.reply && (
                <div className="reply-quote"><b>{m.reply.name}:</b> {m.reply.body}</div>
              )}
              <span className="msg-body">{m.body}</span>
              <span className="msg-time">{m.time}</span>
            </div>
            {m.reactions && (
              <div className="reactions">
                {[...m.reactions].map((e, j) => (
                  <span key={j} className="reaction-chip">{e}</span>
                ))}
              </div>
            )}
          </div>
        ))}
        <div />
      </div>

      <form className="chat-input" data-tour="chat-input" onSubmit={e => e.preventDefault()}>
        <div className="attach-row">
          <button type="button" className="btn-attach" title="Foto da galeria"><Icon name="photo" /></button>
          <button type="button" className="btn-attach" title="Selfie"><Icon name="camera" /></button>
          <button type="button" className="btn-attach live-btn" title="Transmitir ao vivo (só 1 por vez)"><Icon name="video" /></button>
          <button type="button" className="btn-attach" title="Mensagem de voz"><Icon name="mic" /></button>
          <button type="button" className="btn-attach" title="Criar enquete"><Icon name="poll" /></button>
          <button type="button" className="btn-attach" title="Marcar ponto de encontro aqui"><Icon name="pin" /></button>
          <button type="button" className="btn-attach" title="Tô a caminho, avisa quando chega">🚗</button>
        </div>
        <div className="input-row">
          <input className="text-input" placeholder="Joga a energia no bate-papo..." maxLength={500} />
          <button type="submit" className="btn-send">➤</button>
        </div>
      </form>
    </div>
  );
}
