import React, { useEffect, useState } from 'react';
import { useAuth } from '../App.jsx';
import { api } from '../api.js';

const FEATURES = [
  ['🔒', 'Rolê secreto', 'Cria rolês invisíveis no mapa — só entra quem tem o link'],
  ['🕰️', 'Encerradas', 'Reviva cada rolê: quem foi, duração, fotos e estatísticas da noite'],
  ['🛻', 'Carona', 'Pede ou oferece carona dentro do rolê e combina a corrida na hora'],
  ['😘', 'Quem te paquerou', 'Descubra quem te cantou e mande a cantada com nome — free só vê a contagem'],
];

export default function Premium() {
  const { user, setUser, openAuth } = useAuth();
  const isPremium = !!user?.is_premium;
  const isNative = !!window.Capacitor?.isNativePlatform?.();
  const [loading, setLoading] = useState(false);
  const [note, setNote] = useState('');

  // volta do Stripe Checkout: ?sub=ok → o webhook pode levar uns segundos
  const [subParam, setSubParam] = useState(null);
  useEffect(() => {
    const s = new URLSearchParams(location.search).get('sub');
    if (!s) return;
    setSubParam(s);
    history.replaceState(null, '', location.pathname);
    if (s === 'cancel') { setNote('Tudo bem — você pode assinar quando quiser.'); return; }
    setNote('🎉 Pagamento aprovado! Ativando seu Premium…');
    let n = 0;
    const t = setInterval(async () => {
      const me = await api('/me');
      if (me.ok && me.data.user?.is_premium) {
        setUser(me.data.user); clearInterval(t);
        setNote('✅ Premium ativo — valeu por agitar!');
        // volta pra tela de onde veio (chat, mapa…) com reload completo —
        // premium muda o contexto inteiro (features destravam, badges 💎).
        // localStorage: sessionStorage zera quando o Android recria o WebView no checkout
        try {
          const back = localStorage.getItem('agita_premium_from') || localStorage.getItem('agita_last_path');
          if (back) {
            localStorage.removeItem('agita_premium_from');
            // back é path interno do router (sem /app) — assign precisa da
            // URL real: '/' puro cairia no redirect pro site institucional
            const dest = back.startsWith('/app') ? back : (back === '/' ? '/app' : '/app' + back);
            setTimeout(() => window.location.assign(dest), 1500);
          } else setTimeout(() => window.location.reload(), 1500);
        } catch {}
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
        {subParam && !isNative && /android/i.test(navigator.userAgent) && (
          <p style={{ marginTop: 10 }}>
            <a className="btn-primary" style={{ display: 'inline-block', padding: '10px 18px', borderRadius: 12, textDecoration: 'none' }}
              href={`agita://premium?sub=${subParam}`}
              onClick={(e) => {
                // iframe invisível: abre o app sem navegar a página —
                // href direto caía na tela de erro do Chrome se o scheme falhasse
                e.preventDefault();
                const f = document.createElement('iframe');
                f.style.display = 'none';
                f.src = `agita://premium?sub=${subParam}`;
                document.body.appendChild(f);
                setTimeout(() => f.remove(), 3000);
              }}>📲 Abrir no app Agita</a>
          </p>
        )}
        <p className="hint">Pagamento seguro via Stripe — cartão, Pix e mais.</p>
      </div>
    </div>
  );
}
