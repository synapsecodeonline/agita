import React from 'react';
import { useAuth } from '../App.jsx';

const FEATURES = [
  ['🔒', 'Festa secreta', 'Cria festinhas invisíveis no mapa — só entra quem tiver o link'],
  ['💬', 'Chat sem limites', 'Mais mensagens por minuto e enquetes ilimitadas'],
  ['💎', 'Selo Premium', 'Badge exclusivo do lado do seu nome em qualquer festa'],
  ['🖼️', 'Capa personalizada', 'Coloca a arte da noite na festa que você mediou'],
  ['👑', 'Prioridade de mediação', 'Sua conta logada conta dobrado na disputa pelo 👑'],
];

export default function Premium() {
  const { user } = useAuth();
  const isPremium = !!user?.is_premium;

  return (
    <div className="premium-page">
      <div className="premium-card">
        <div className="premium-gem">💎</div>
        <h1>Agita Premium</h1>
        <p className="premium-tag">Pra quem vive a pista</p>

        <div className="premium-price">
          <span className="price-now">R$ 9,90</span>
          <span className="price-per">/mês</span>
        </div>
        <p className="hint">Cancele quando quiser. Sem fidelidade.</p>

        <ul className="premium-features">
          {FEATURES.map(([icon, title, desc]) => (
            <li key={title}>
              <span className="pf-icon">{icon}</span>
              <div>
                <b>{title}</b>
                <p>{desc}</p>
              </div>
            </li>
          ))}
        </ul>

        {isPremium ? (
          <div className="premium-active">✅ Você já é Premium — valeu por agitar!</div>
        ) : (
          <button className="btn-primary big premium-cta" disabled title="Pagamento via Stripe em breve">
            Assinar por R$ 9,90/mês
          </button>
        )}
        <p className="hint">Pagamento seguro via Stripe — integração em breve.</p>
      </div>
    </div>
  );
}
