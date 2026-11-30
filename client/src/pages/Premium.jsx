import React, { useEffect, useState } from 'react';
import { useAuth } from '../App.jsx';
import { api } from '../api.js';

const FEATURES = [
  ['🔒', 'Rolê secreto', 'Cria rolês invisíveis no mapa — só entra quem tem o link'],
  ['💬', 'Chat sem limites', 'Mais mensagens por minuto e enquetes ilimitadas'],
  ['💎', 'Selo Premium', 'Badge exclusivo do lado do seu nome em qualquer rolê'],
  ['🖼️', 'Capa personalizada', 'Põe a arte da noite nos rolês que você media'],
  ['👑', 'Prioridade de mediação', 'Sua conta logada conta dobrado na disputa pelo 👑'],
  ['😘', 'Quem te paquerou', 'Veja quem te cantou no rolê e devolva a cantada'],
  ['🛻', 'Carona', 'Oferece ou pede carona dentro do rolê'],
  ['📊', 'Estatísticas da noite', 'Pico, hora que bombou, msgs, fotos e estilos de cada rolê'],
  ['👥', 'Co-mediadores', 'Chama a galera pra dividir a mídia do rolê'],
  ['🚫', 'Filtro do chat', 'Bane palavras do chat — controle total do mediador'],
  ['📸', 'Fotos em alta', 'Fotos do rolê em qualidade máxima, sem compressão agressiva'],
];

export default function Premium() {
  const { user, setUser, openAuth } = useAuth();
  const isPremium = !!user?.is_premium;
  const isNative = !!window.Capacitor?.isNativePlatform?.();
  const [loading, setLoading] = useState(false);
  const [note, setNote] = useState('');

  // volta do Stripe Checkout: ?sub=ok → o webhook pode levar uns segundos
  useEffect(() => {
    const s = new URLSearchParams(location.search).get('sub');
    if (!s) return;
    history.replaceState(null, '', location.pathname);
    if (s === 'cancel') { setNote('Tudo bem — você pode assinar quando quiser.'); return; }
    setNote('🎉 Pagamento aprovado! Ativando seu Premium…');
    let n = 0;
    const t = setInterval(async () => {
      const me = await api('/me');
      if (me.ok && me.data.user?.is_premium) {
        setUser(me.data.user); clearInterval(t);
        setNote('✅ Premium ativo — valeu por agitar!');
      } else if (++n > 12) {
        clearInterval(t);
        setNote('Pagamento recebido — seu Premium ativa em instantes.');
      }
    }, 2500);
    return () => clearInterval(t);
  }, [setUser]);

  async function subscribe() {
    setLoading(true); setNote('');
    const res = await api('/billing/checkout', { method: 'POST', body: '{}' });
    if (res.ok && res.data.url) {
      // no APK abre no navegador do celular — checkout do Stripe fica mais
      // confiável fora do WebView e volta pro app pelo deep link
      if (isNative) {
        const { Browser } = await import('@capacitor/browser');
        await Browser.open({ url: res.data.url });
        setLoading(false);
        return;
      }
      location.href = res.data.url; return;
    }
    setLoading(false);
    if (res.data?.need_account) { openAuth(); return; }
    setNote(res.data?.error || 'Não consegui abrir o pagamento — tenta de novo');
  }

  async function manage() {
    setLoading(true); setNote('');
    const res = await api('/billing/portal', { method: 'POST', body: '{}' });
    setLoading(false);
    if (res.ok && res.data.url) {
      if (isNative) {
        const { Browser } = await import('@capacitor/browser');
        await Browser.open({ url: res.data.url });
        return;
      }
      location.href = res.data.url; return;
    }
    setNote(res.data?.error || 'Não consegui abrir o portal de assinatura');
  }

  return (
    <div className="premium-page">
      <div className="premium-card">
        <div className="premium-gem">💎</div>
        <h1>Agita Premium</h1>
        <p className="premium-tag">Pra quem vive o rolê</p>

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
          <>
            <div className="premium-active">✅ Você já é Premium — valeu por agitar!</div>
            <button className="btn-secondary big" onClick={manage} disabled={loading}>
              {loading ? 'Abrindo…' : '💳 Gerenciar assinatura'}
            </button>
            <p className="hint">Cancelar, trocar cartão ou ver faturas — tudo no portal seguro do Stripe.</p>
          </>
        ) : user?.is_anon ? (
          <>
            <button className="btn-primary big premium-cta" onClick={openAuth}>
              🔒 Criar conta pra assinar
            </button>
            <p className="hint">O Premium é só pra contas criadas — entra com Google ou cria usuário e senha.</p>
          </>
        ) : (
          <button className="btn-primary big premium-cta" onClick={subscribe} disabled={loading}>
            {loading ? 'Abrindo pagamento…' : 'Assinar por R$ 9,90/mês'}
          </button>
        )}
        {note && <p className="hint">{note}</p>}
        <p className="hint">Pagamento seguro via Stripe — cartão, Pix e mais.</p>
      </div>
    </div>
  );
}
