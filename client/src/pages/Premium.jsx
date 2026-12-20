import React, { useEffect, useState } from 'react';
import { useAuth } from '../App.jsx';
import { api } from '../api.js';
import { registerPlugin } from '@capacitor/core';

const PlayBilling = registerPlugin('PlayBilling');

const FEATURES = [
  ['🔒', 'Rolê secreto com bate-papo', 'Cria rolê invisíveis no mapa, só entra quem tem o link'],
  ['🕰️', 'Encerradas', 'Reviva cada rolê: quem foi, duração, fotos e estatísticas da noite'],
  ['🛻', 'Carona', 'Pede ou oferece carona dentro do rolê e combina a corrida na hora'],
  ['😘', 'Quem flertou com você', 'Descubra quem flertou com você e mande a cantada com nome, free só vê a contagem'],
];

export default function Premium() {
  const { user, setUser, openAuth } = useAuth();
  const isPremium = !!user?.is_premium;
  const isNative = !!window.Capacitor?.isNativePlatform?.();
  const [loading, setLoading] = useState(false);
  const [note, setNote] = useState('');
  // billing: 'checking' → descobre se o app veio da Play Store.
  // Play Store → Play Billing (política do Google). APK sideload/site → Stripe.
  const [billing, setBilling] = useState('checking');
  useEffect(() => {
    if (!isNative) { setBilling('stripe'); return; }
    PlayBilling.isPlayDistribution()
      .then(r => setBilling(r.play ? 'play' : 'stripe'))
      .catch(() => setBilling('stripe'));
  }, [isNative]);

  // espera o /me refletir is_premium depois da compra (webhook/verify)
  async function waitPremium(okMsg) {
    setNote(okMsg);
    let n = 0;
    const t = setInterval(async () => {
      const me = await api('/me');
      if (me.ok && me.data.user?.is_premium) {
        setUser(me.data.user); clearInterval(t);
        setNote('✅ Premium ativo, valeu por agitar!');
        setTimeout(() => window.location.reload(), 1200);
      } else if (++n > 12) {
        clearInterval(t);
        setNote('Pagamento recebido, seu Premium ativa em instantes.');
      }
    }, 2500);
    return () => clearInterval(t);
  }

  // volta do Stripe Checkout: ?sub=ok → o webhook pode levar uns segundos
  const [subParam, setSubParam] = useState(null);
  useEffect(() => {
    const s = new URLSearchParams(location.search).get('sub');
    if (!s) return;
    setSubParam(s);
    history.replaceState(null, '', location.pathname);
    if (s === 'cancel') { setNote('Tudo bem, você pode assinar quando quiser.'); return; }
    setNote('🎉 Pagamento aprovado! Ativando seu Premium…');
    let n = 0;
    const t = setInterval(async () => {
      const me = await api('/me');
      if (me.ok && me.data.user?.is_premium) {
        setUser(me.data.user); clearInterval(t);
        setNote('✅ Premium ativo, valeu por agitar!');
        // volta pra tela de onde veio (chat, mapa…) com reload completo -
        // premium muda o contexto inteiro (features destravam, badges 💎).
        // localStorage: sessionStorage zera quando o Android recria o WebView no checkout
        try {
          const back = localStorage.getItem('agita_premium_from') || localStorage.getItem('agita_last_path');
          if (back) {
            localStorage.removeItem('agita_premium_from');
            // back é path interno do router (sem /app), assign precisa da
            // URL real: '/' puro cairia no redirect pro site institucional
            const dest = back.startsWith('/app') ? back : (back === '/' ? '/app' : '/app' + back);
            setTimeout(() => window.location.assign(dest), 1500);
          } else setTimeout(() => window.location.reload(), 1500);
        } catch {}
      } else if (++n > 12) {
        clearInterval(t);
        setNote('Pagamento recebido, seu Premium ativa em instantes.');
      }
    }, 2500);
    return () => clearInterval(t);
  }, [setUser]);

  async function subscribePlay() {
    setLoading(true); setNote('');
    try {
      const r = await PlayBilling.purchase();
      setLoading(false);
      if (!r?.purchaseToken) { setNote('Pagamento não concluído.'); return; }
      const v = await api('/billing/google/verify', {
        method: 'POST', body: JSON.stringify({ purchaseToken: r.purchaseToken })
      });
      if (v.ok) { waitPremium('🎉 Assinatura confirmada! Ativando…'); return; }
      if (v.data?.need_account) { openAuth(); return; }
      setNote(v.data?.error || 'Pagamento feito, mas não consegui validar, tenta Restaurar');
    } catch (e) {
      setLoading(false);
      if (e === 'user_canceled' || /canceled/i.test(String(e))) return; // fechou a sheet, sem erro
      setNote('Não consegui abrir o pagamento do Google Play, tenta de novo');
    }
  }

  async function restorePlay() {
    setLoading(true); setNote('');
    try {
      const r = await PlayBilling.restore();
      setLoading(false);
      if (!r?.purchaseToken) { setNote('Nenhuma assinatura ativa encontrada na sua conta Google.'); return; }
      const v = await api('/billing/google/verify', {
        method: 'POST', body: JSON.stringify({ purchaseToken: r.purchaseToken })
      });
      if (v.ok) { waitPremium('✅ Assinatura restaurada!'); return; }
      setNote(v.data?.error || 'Não consegui validar a assinatura');
    } catch (e) {
      setLoading(false);
      if (/no_purchase/.test(String(e))) setNote('Nenhuma assinatura ativa encontrada na sua conta Google.');
      else setNote('Não consegui restaurar, tenta de novo');
    }
  }

  async function subscribe() {
    if (billing === 'play') return subscribePlay();
    setLoading(true); setNote('');
    const res = await api('/billing/checkout', { method: 'POST', body: '{}' });
    if (res.ok && res.data.url) {
      // no APK abre no navegador do celular, checkout do Stripe fica mais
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
    setNote(res.data?.error || 'Não consegui abrir o pagamento, tenta de novo');
  }

  async function manage() {
    // na Play Store o default é gerenciar no Google Play - MAS quem assinou
    // pelo Stripe (site/APK) tem que cair no portal do Stripe, senão não
    // acha a assinatura pra cancelar
    const hasPlaySub = !!user?.google_purchase_token;
    const hasStripeSub = !!user?.stripe_subscription_id;
    if (billing === 'play' && hasPlaySub) {
      try { await PlayBilling.manage(); } catch {}
      return;
    }
    if (billing === 'play' && hasStripeSub && !hasPlaySub) {
      // assinatura Stripe dentro do app da Play: portal abre no navegador
      // do sistema (manage/cancel de assinatura existente é permitido -
      // não é induzir compra nova)
      const res = await api('/billing/portal', { method: 'POST', body: '{}' });
      if (res.ok && res.data.url) {
        const { Browser } = await import('@capacitor/browser');
        await Browser.open({ url: res.data.url });
      }
      return;
    }
    if (billing === 'play') {
      try { await PlayBilling.manage(); } catch {}
      return;
    }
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
            <div className="premium-active">✅ Você já é Premium, valeu por agitar!</div>
            <button className="btn-secondary big" onClick={manage} disabled={loading}>
              {loading ? 'Abrindo…' : billing === 'play' ? '🛍️ Gerenciar no Google Play' : '💳 Gerenciar assinatura'}
            </button>
            <p className="hint">
              {billing === 'play'
                ? 'Cancelar, trocar pagamento ou ver faturas, tudo na sua conta do Google Play.'
                : 'Cancelar, trocar cartão ou ver faturas, tudo no portal seguro do Stripe.'}
            </p>
          </>
        ) : user?.is_anon ? (
          <>
            <button className="btn-primary big premium-cta" onClick={openAuth}>
              🔒 Criar conta pra assinar
            </button>
            <p className="hint">O Premium é só pra contas criadas, entra com Google ou cria usuário e senha.</p>
          </>
        ) : (
          <>
            <button className="btn-primary big premium-cta" onClick={subscribe} disabled={loading || billing === 'checking'}>
              {loading ? 'Abrindo pagamento…' : billing === 'play' ? 'Assinar por R$ 9,90/mês' : 'Assinar por R$ 9,90/mês'}
            </button>
            {billing === 'play' && (
              <button className="btn-secondary" style={{ marginTop: 8, width: '100%' }} onClick={restorePlay} disabled={loading}>
                ♻️ Já assinei, restaurar compra
              </button>
            )}
          </>
        )}
        {note && <p className="hint">{note}</p>}
        {subParam && !isNative && /android/i.test(navigator.userAgent) && (
          <p style={{ marginTop: 10 }}>
            <a className="btn-primary" style={{ display: 'inline-block', padding: '10px 18px', borderRadius: 12, textDecoration: 'none' }}
              href={`agita://premium?sub=${subParam}`}
              onClick={(e) => {
                // iframe invisível: abre o app sem navegar a página -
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
        <p className="hint">
          {billing === 'play'
            ? 'Pagamento seguro pelo Google Play.'
            : 'Pagamento seguro via Stripe, cartão, Pix e mais.'}
        </p>
      </div>
    </div>
  );
}
