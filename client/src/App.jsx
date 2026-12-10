import React, { useEffect, useState, useRef, createContext, useContext } from 'react';
import { Routes, Route, NavLink, useNavigate, useLocation } from 'react-router-dom';
import { ensureAuth, setToken, getToken, api, claimDevice, claimPending, appOnlyMode, setAppOnlyMode, closeLoginPopup, getDeviceId } from './api.js';
import Home from './pages/Home.jsx';
import Party from './pages/Party.jsx';
import Archive from './pages/Archive.jsx';
import Premium from './pages/Premium.jsx';
import AuthModal from './components/AuthModal.jsx';
import IntroGate from './components/IntroGate.jsx';

const AuthCtx = createContext(null);
export const useAuth = () => useContext(AuthCtx);

// Premium abre como modal por cima do app — ✕ ou clique fora volta pra onde estava
function PremiumRoute() {
  const navigate = useNavigate();
  const close = () => {
    // volta pra tela que abriu o Premium (chat, mapa...) — nunca pra página do Stripe.
    // localStorage: sessionStorage morre quando o WebView é recriado no pagamento
    let from = null;
    try {
      from = localStorage.getItem('agita_premium_from') || localStorage.getItem('agita_last_path');
      localStorage.removeItem('agita_premium_from');
    } catch {}
    navigate(from || '/', { replace: true });
  };
  return (
    <div className="modal-backdrop premium-backdrop" onClick={close}>
      <div className="modal premium-modal" onClick={e => e.stopPropagation()}>
        <button type="button" className="modal-close" onClick={(e) => { e.stopPropagation(); close(); }} aria-label="Fechar">✕</button>
        <div className="premium-scroll">
          <Premium />
        </div>
      </div>
    </div>
  );
}

export default function App() {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [showAuth, setShowAuth] = useState(false);
  const navigate = useNavigate();
  const location = useLocation();
  // lembra a última tela pra voltar depois do pagamento — sessionStorage
  // morre quando o Android recria o WebView durante o checkout no Chrome
  useEffect(() => {
    try {
      if (location.pathname !== '/premium') localStorage.setItem('agita_last_path', location.pathname + location.search);
    } catch {}
  }, [location.pathname, location.search]);
  const isNative = !!window.Capacitor?.isNativePlatform?.();
  const isStandalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isAndroid = /android/i.test(navigator.userAgent);
  const [showAppBanner, setShowAppBanner] = useState(() => {
    try { return !isNative && !isStandalone && (isIOS || isAndroid) && !sessionStorage.getItem('agita_noapk'); }
    catch { return !isNative && !isStandalone && (isIOS || isAndroid); }
  });
  // update do APK: servidor publica a versão mais nova em /api/app-version;
  // se for maior que a instalada, banner "Atualizar" abre o download no Chrome
  const [appUpdate, setAppUpdate] = useState(null);
  useEffect(() => {
    if (!isNative || !isAndroid) return;
    let alive = true;
    Promise.all([
      import('@capacitor/app').then(m => m.App.getInfo()).catch(() => null),
      fetch('/api/app-version', { cache: 'no-store' }).then(r => r.ok ? r.json() : null).catch(() => null),
    ]).then(([info, remote]) => {
      if (!alive || !info || !remote?.versionCode) return;
      const local = parseInt(info.build || info.version || '0', 10) || 0;
      if (remote.versionCode > local) setAppUpdate(remote);
    });
    return () => { alive = false; };
  }, []);
  // aviso único (só APK Android): links do Agita abrirem direto no app
  const [showLinkNudge, setShowLinkNudge] = useState(false);
  // "Acessar o app": depois de baixar o APK o anon do navegador morreu —
  // flag permanente em api.js bloqueia recriar anon; aqui é só o estado do banner
  const [appOnly, setAppOnly] = useState(appOnlyMode);
  // sessão migrou pro app (evento disparado pelo ensureAuth quando o token
  // morreu durante a janela do claim) → avisa sem recriar anon fantasma
  useEffect(() => {
    const h = () => setShowClaimed(true);
    window.addEventListener('agita:claimed', h);
    return () => window.removeEventListener('agita:claimed', h);
  }, []);
  // claim enviado: se o usuário atual mudou (sessão migrou pro app), avisa no navegador
  const [showClaimed, setShowClaimed] = useState(false);
  // baixou o app → participante do navegador morreu → volta pra home
  useEffect(() => {
    if (appOnly && !user) navigate('/', { replace: true });
  }, [appOnly, user?.id]);
  useEffect(() => {
    try {
      const raw = localStorage.getItem('agita_claim_sent');
      if (raw && user?.id) {
        const [uid, ts] = raw.split('|');
        // claim tem a mesma janela de 10min — passou disso sem migrar, limpa a flag
        if (ts && Date.now() - parseInt(ts) > 600000) localStorage.removeItem('agita_claim_sent');
        else if (uid !== user.id) { setShowClaimed(true); localStorage.removeItem('agita_claim_sent'); }
      }
    } catch {}
  }, [user?.id]);
  useEffect(() => {
    if (!isNative || !isAndroid) return;
    try {
      if (!localStorage.getItem('agita_link_nudge')) {
        const t = setTimeout(() => setShowLinkNudge(true), 2500);
        return () => clearTimeout(t);
      }
    } catch {}
  }, []);
  const dismissLinkNudge = () => {
    try { localStorage.setItem('agita_link_nudge', '1'); } catch {}
    setShowLinkNudge(false);
  };
  // depois de um login social, ignora openAuth() por 10s — respostas 403 atrasadas
  // (de requests feitos ainda como anônimo) não podem reabrir o modal sozinho
  const loginGrace = useRef(0);
  // promessa do processamento de ?g_token= — segura o loading até o login terminar,
  // senão a página da festa monta com token morto e chuta pra home
  const socialPending = useRef(null);
  const openAuth = () => {
    if (Date.now() < loginGrace.current) return;
    setShowAuth(true);
  };


  // deep link do APK: notificação tocada injeta window.__agitaDeepLink
  // (MainActivity espera este ready pra não perder o link no cold start)
  useEffect(() => {
    window.__agitaReady = true;
    const go = () => {
      const u = window.__agitaDeepLink;
      if (u) { window.__agitaDeepLink = null; navigate(u); }
    };
    window.addEventListener('agita-deeplink', go);
    go();
    return () => window.removeEventListener('agita-deeplink', go);
  }, []);

  useEffect(() => {
    // app nativo: só dispara o pedido de localização aqui — a sequência
    // completa (localização → notificação → GPS) é feita no Home.jsx,
    // que confirma a permissão antes de pedir a próxima
    if (window.Capacitor?.isNativePlatform?.()) {
      import('./api.js').then(m => m.requestNativeGeoPermission()).catch(() => {});
    }
    const attempt = (first) => {
      ensureAuth().then(u => {
        if (u) setUser(u);
        // appOnly: ensureAuth retorna null de propósito — reflete no estado
        // pra Home/banner reagirem sem precisar de reload
        else if (appOnlyMode()) setUser(null);
        if (first) {
          const p = socialPending.current;
          if (p) p.finally(() => setLoading(false));
          else setLoading(false);
        }
      });
    };
    attempt(true);
    const t = setInterval(() => attempt(false), 5000); // tenta pra sempre até conectar
    return () => clearInterval(t);
  }, []);

  // login social: remove o participante anônimo que era eu antes de logar
  useEffect(() => {
    if (user && !user.is_anon) claimDevice();
  }, [user?.id, user?.is_anon]);

  // processa um token de login social (popup web, deep link do app ou ?g_token=)
  const handleSocialToken = async (token, errMsg) => {
    if (errMsg || token === '__error__') { alert('Login Google: ' + (errMsg || 'erro')); return; }
    if (!token) return;
    setToken(token);
    // /me pode falhar numa falha transitória — tenta de novo antes de desistir
    let me = await api('/me');
    if (!me.ok) {
      await new Promise(r => setTimeout(r, 800));
      me = await api('/me');
    }
    if (!me.ok) {
      // token fica salvo — o ensureAuth de 5s tenta de novo; se era transitório
      // entra sozinho. Loga o motivo pra diagnóstico (login "presa" no IntroGate)
      try {
        api('/client-diag', { method: 'POST', body: JSON.stringify({
          ev: 'me-fail', status: me.status, hasTok: !!getToken(), path: location.pathname
        }) }).catch(() => {});
      } catch {}
      return;
    }
    if (me.ok) {
      setUser(me.data.user);
      setShowAuth(false);
      // volta pra tela onde o login começou (path + query) e RECARREGA a
      // página — token já tá no localStorage, o reload abre logado e
      // re-renderiza tudo (chat, premium, permissões) do zero
      let dest = window.location.pathname + window.location.search;
      try {
        const from = sessionStorage.getItem('agita_login_from');
        sessionStorage.removeItem('agita_login_from');
        if (from && from.startsWith('/') && !from.startsWith('//')) dest = from;
      } catch {}
      loginGrace.current = Date.now() + 10000;
      window.location.assign(dest);
    }
  };

  // login Google no APK: o deep link agita:// nem sempre chega no WebView
  // (Chrome exige gesto do usuário pra scheme customizado). O OAuth deixa o
  // token pendente no server por device_id — o app busca sozinho a cada 2.5s
  // enquanto estiver deslogado. Uso único + expira em 3min no server.
  useEffect(() => {
    if (!isNative || user) return;
    const t = setInterval(async () => {
      try {
        const r = await fetch('/api/auth/pending?device_id=' + encodeURIComponent(getDeviceId()));
        if (r.status === 204) return;
        const d = await r.json().catch(() => ({}));
        if (d.token || d.error) handleSocialToken(d.token || null, d.error || null);
      } catch {}
    }, 2500);
    return () => clearInterval(t);
  }, [isNative, user?.id]);

  // popup de login (navegador): a aba do Google grava o token no localStorage e se fecha —
  // TODAS as abas do app processam uma vez cada (evento 'storage' + checagem a cada 2.5s).
  // O token não é apagado ao ler: ele vale por 2min e cada aba marca o que já viu,
  // assim a aba do chat E a aba que fez login atualizam juntas — sem corrida.
  useEffect(() => {
    const handlePayload = (d) => {
      try {
        const { token, error, ts } = d || {};
        if (!ts || Date.now() - ts >= 120000) return;
        // sessionStorage = por aba: cada aba processa o login uma vez só
        const seen = +sessionStorage.getItem('agita_social_seen') || 0;
        if (ts <= seen) return;
        sessionStorage.setItem('agita_social_seen', String(ts));
        // SÓ fecha o popup num evento de login NOVO — antes das validações
        // o poll de 2.5s reprocessava token velho e fechava o popup que
        // acabava de abrir ("abre e já fecha direto")
        closeLoginPopup();
        if (error) { alert('Login Google: ' + error); return; }
        if (token) {
          try { api('/client-diag', { method: 'POST', body: JSON.stringify({ ev: 'token-seen', path: location.pathname }) }).catch(() => {}); } catch {}
          handleSocialToken(token, null);
        }
      } catch {}
    };
    const consume = () => {
      try {
        const raw = localStorage.getItem('agita_social_token');
        if (raw) handlePayload(JSON.parse(raw));
      } catch {}
    };
    window.addEventListener('storage', consume);
    // BroadcastChannel: aviso instantâneo da aba/janela que fez o login
    let bc = null;
    try {
      bc = new BroadcastChannel('agita-auth');
      bc.onmessage = (e) => handlePayload(e.data);
    } catch {}
    const t = setInterval(consume, 2500);
    consume(); // pega token que chegou antes desta aba abrir
    return () => {
      window.removeEventListener('storage', consume);
      clearInterval(t);
      try { bc?.close(); } catch {}
    };
  }, []);

  // login Google: deep link do app (agita://auth?token=) ou redirect web (?g_token=)
  useEffect(() => {
    const handleToken = handleSocialToken;
    // app nativo: agita://auth?token=...
    if (window.Capacitor?.isNativePlatform?.()) {
      let listener;
      // APKs velhos tinham App Link do domínio INTEIRO — link do site
      // (/, /site, /Agita.apk…) abria o app com tela de login. Como o JS é
      // remoto, este guarda já vale pros APKs antigos: path que não é do
      // app vai pro navegador externo em vez de navegar pra dentro.
      const APP_PATH = /^\/(app|festa|arquivo|premium|billing)(\/|$)/;
      const openExternal = (href) => {
        import('@capacitor/browser').then(({ Browser }) => Browser.open({ url: href })).catch(() => {});
      };
      import('@capacitor/app').then(({ App }) => {
        listener = App.addListener('appUrlOpen', ({ url }) => {
          try {
            const u = new URL(url);
            // App Link https: abre a rota direto no app.
            // /billing/return não é rota React — o Stripe cai nela e o
            // Android abre aqui; traduz pra /premium senão renderiza vazio.
            // agitaweb.tech é o domínio atual; onrender fica pra links velhos.
            if (u.protocol === 'https:' && (u.host === 'agitaweb.tech' || u.host === 'www.agitaweb.tech' || u.host.includes('onrender.com'))) {
              if (!APP_PATH.test(u.pathname)) { openExternal(u.href); return; }
              // pathname vem com /app (URL real) — o router já tem basename,
              // então tira o prefixo senão vira /app/app/...
              let p = u.pathname === '/billing/return' ? '/premium' : u.pathname;
              if (p === '/app') p = '/';
              else if (p.startsWith('/app/')) p = p.slice(4);
              navigate(p + u.search, { replace: true });
              return;
            }
            // "Acessar o app": navegador manda abrir o app na home
            if (u.protocol === 'agita:' && u.host === 'open') {
              navigate('/', { replace: true });
              return;
            }
            // continuar no app: navegador gerou token, app herda a sessão do anon
            if (u.protocol === 'agita:' && u.host === 'claim') {
              const t = u.searchParams.get('token');
              if (t) {
                api('/claim', { method: 'POST', body: JSON.stringify({ token: t }) })
                  .finally(() => ensureAuth().then(u2 => { if (u2) setUser(u2); }));
              }
              navigate('/', { replace: true });
              return;
            }
            // retorno do pagamento: agita://premium?sub=ok
            if (u.protocol === 'agita:' && u.host === 'premium') {
              navigate('/premium' + u.search, { replace: true });
              return;
            }
            // agita://auth?token= — login Google voltando do navegador.
            // beacon confirma no log do server que o deep link chegou no app
            if (u.protocol === 'agita:' && u.host === 'auth') {
              try {
                api('/client-diag', { method: 'POST', body: JSON.stringify({
                  ev: 'deeplink-auth', hasTok: !!u.searchParams.get('token'),
                  isErr: u.searchParams.get('token') === '__error__'
                }) }).catch(() => {});
              } catch {}
            }
            handleToken(u.searchParams.get('token'), u.searchParams.get('msg'));
          } catch {}
        });
        App.getLaunchUrl().then(({ url }) => {
          if (url) {
            try {
              const u = new URL(url);
              if (u.protocol === 'https:' && (u.host === 'agitaweb.tech' || u.host === 'www.agitaweb.tech' || u.host.includes('onrender.com'))) {
                if (!APP_PATH.test(u.pathname)) { openExternal(u.href); return; }
                let p = u.pathname === '/billing/return' ? '/premium' : u.pathname;
                if (p === '/app') p = '/';
                else if (p.startsWith('/app/')) p = p.slice(4);
                navigate(p + u.search, { replace: true });
                return;
              }
              if (u.protocol === 'agita:' && u.host === 'open') {
                navigate('/', { replace: true });
                return;
              }
              if (u.protocol === 'agita:' && u.host === 'claim') {
                const t = u.searchParams.get('token');
                if (t) api('/claim', { method: 'POST', body: JSON.stringify({ token: t }) })
                  .finally(() => ensureAuth().then(u2 => { if (u2) setUser(u2); }));
                navigate('/', { replace: true });
                return;
              }
              if (u.protocol === 'agita:' && u.host === 'premium') {
                navigate('/premium' + u.search, { replace: true });
                return;
              }
              if (url?.startsWith('agita://')) {
                if (u.host === 'auth') {
                  try {
                    api('/client-diag', { method: 'POST', body: JSON.stringify({
                      ev: 'deeplink-auth-cold', hasTok: !!u.searchParams.get('token')
                    }) }).catch(() => {});
                  } catch {}
                }
                handleToken(u.searchParams.get('token'), u.searchParams.get('msg'));
              }
            } catch {}
          }
        });
      });
      return () => { listener?.then(l => l.remove()); };
    }
    // web: ?g_token= ou ?g_error=
    const p = new URLSearchParams(window.location.search);
    const gt = p.get('g_token'), ge = p.get('g_error');
    if (gt || ge) {
      window.history.replaceState({}, '', window.location.pathname);
      socialPending.current = handleToken(gt, ge);
    }
  }, []);

  // cold start do app sempre abre em '/' — se a última tela era um rolê,
  // volta direto pro chat (login/pagamento com WebView morto não perdem a tela)
  const restoredRef = useRef(false);
  useEffect(() => {
    if (restoredRef.current || loading || !isNative) return;
    restoredRef.current = true;
    try {
      const lp = localStorage.getItem('agita_last_path') || '';
      if (/^\/festa\//.test(lp) && location.pathname === '/') navigate(lp, { replace: true });
    } catch {}
  }, [loading]);

  if (loading) return <div className="loading"><div className="logo-bounce">🎉</div><p>Carregando o rolê...</p></div>;

  // login obrigatório: sem conta (ou sessão anônima antiga) só existe a
  // tela de entrada — vídeo + Google. Nada de mapa, check-in ou chat.
  if (!user) return <IntroGate />;

  return (
    <AuthCtx.Provider value={{ user, setUser, openAuth }}>
      <div className="app">
        {!user && !claimPending() && !showClaimed && !appOnlyMode() && (
          <div className="conn-error" onClick={() => window.location.reload()}>
            ⚠️ Sem conexão com o servidor — toca pra tentar de novo
          </div>
        )}
        <header className="topbar">
          <NavLink to="/" className="brand">Agita<span className="brand-dot">.</span></NavLink>
          <nav>
            <NavLink to="/" end>Mapa</NavLink>
            <NavLink to="/arquivo">Encerradas</NavLink>
            <NavLink to="/premium" className="premium-nav" title="Premium" onClick={() => { try { localStorage.setItem('agita_premium_from', location.pathname + location.search); } catch {} }}>💎</NavLink>
          </nav>
          <button className="avatar-btn" onClick={() => setShowAuth(true)} title={user?.display_name}>
            {user?.photo_url
              ? <img src={user.photo_url} alt="" referrerPolicy="no-referrer" />
              : user?.avatar || (user && !user.is_anon ? (user.display_name || 'eu')[0].toUpperCase() : user?.is_anon ? '🎭' : '👤')}
          </button>
        </header>
        {showAppBanner && isIOS && (
          <div className="app-banner">
            <span className="app-banner-icon"><img className="app-banner-logo" src="/icon-180.png" alt="Agita" /></span>
            <span className="app-banner-text">
              <b>Agita na Tela de Início</b>
              <small>No Safari: <b>Compartilhar</b> → <b>"Adicionar à Tela de Início"</b> — vira app com ícone próprio</small>
            </span>
            <button className="app-banner-x" onClick={() => { sessionStorage.setItem('agita_noapk', '1'); setShowAppBanner(false); }}>✕</button>
          </div>
        )}
        {showAppBanner && !isIOS && !appOnly && !user?.is_anon && (
          <div className="app-banner">
            <span className="app-banner-icon">📲</span>
            <span className="app-banner-text">
              <b>Baixar o app Agita</b>
              <small>Notificações e localização funcionam melhor no app</small>
            </span>
            <a className="app-banner-btn" href="/Agita.apk">Baixar</a>
            <button className="app-banner-x" onClick={() => { sessionStorage.setItem('agita_noapk', '1'); setShowAppBanner(false); }}>✕</button>
          </div>
        )}
        {appOnly && !user && !isNative && isAndroid && (
          <div className="app-banner">
            <span className="app-banner-icon">📲</span>
            <span className="app-banner-text">
              <b>Acessar o app</b>
              <small>Seu participante continua no Agita — abra o app por lá</small>
            </span>
            <button className="app-banner-x" title="Voltar a usar no navegador"
              onClick={() => { setAppOnlyMode(false); setAppOnly(false); window.location.reload(); }}>✕</button>
          </div>
        )}
        {!isNative && !appOnly && isAndroid && !!user?.is_anon && !sessionStorage.getItem('agita_noclaim') && (
          <div className="app-banner">
            <span className="app-banner-icon">📲</span>
            <span className="app-banner-text">
              <b>Baixar o app Agita</b>
              <small>Notificações e localização funcionam melhor no app</small>
            </span>
            <button className="app-banner-btn" onClick={() => {
              try {
                // participante do navegador morre na hora — o app cria o dele.
                // flag só se o servidor confirmar: se falhar, anon atual segue vivo
                api('/migrate-intent', { method: 'POST', body: '{}' })
                  .then(r => { if (r.ok) { setAppOnlyMode(true); setAppOnly(true); } })
                  .catch(() => {});
              } catch {}
              window.location.href = '/Agita.apk';
            }}>Baixar APK</button>
            <button className="app-banner-x" onClick={() => { try { sessionStorage.setItem('agita_noclaim', '1'); } catch {} }}>✕</button>
          </div>
        )}

        {appUpdate && (
          <div className="app-banner">
            <span className="app-banner-icon">🔄</span>
            <span className="app-banner-text">
              <b>Nova versão do Agita</b>
              <small>Atualiza pra pegar as melhorias mais recentes</small>
            </span>
            <button className="app-banner-btn" onClick={() => {
              import('@capacitor/browser').then(({ Browser }) =>
                Browser.open({ url: window.location.origin + '/Agita.apk' })
              ).catch(() => { window.location.href = '/Agita.apk'; });
            }}>Atualizar</button>
            <button className="app-banner-x" onClick={() => setAppUpdate(null)}>✕</button>
          </div>
        )}
        {showClaimed && (
          <div className="app-banner">
            <span className="app-banner-icon">🎉</span>
            <span className="app-banner-text">
              <b>Sessão continua no app</b>
              <small>Sua participação migrou pro Agita — pode fechar esta aba</small>
            </span>
            <button className="app-banner-x" onClick={() => setShowClaimed(false)}>✕</button>
          </div>
        )}
        {showLinkNudge && (
          <div className="modal-backdrop" onClick={dismissLinkNudge}>
            <div className="modal confirm-modal" onClick={e => e.stopPropagation()}>
              <h2>🔗 Links direto no app</h2>
              <p>Pra links do Agita abrirem <b>direto no app</b> (rolê, retorno do pagamento), ativa uma opção do Android:</p>
              <p className="hint">Configurações → Apps → Agita → <b>Abrir por padrão</b> → <b>Abrir links compatíveis</b> → <b>Endereços web suportados</b> → ativar o endereço disponível</p>
              <div className="confirm-actions">
                <button className="btn-primary" onClick={() => {
                  try { window.AgitaNative?.openAppLinkSettings?.(); } catch {}
                  dismissLinkNudge();
                }}>⚙️ Abrir configuração</button>
              </div>
            </div>
          </div>
        )}
        <main>
          <Routes>
            <Route path="/" element={<Home />} />
            <Route path="/festa/:id" element={<Party />} />
            <Route path="/arquivo" element={<Archive />} />
          </Routes>
        </main>
        {/* Premium como overlay global (fora do <main>) — cobre topbar/nav e
            não é clipado pelo overflow do main; o scroll fica só no conteúdo */}
        {location.pathname === '/premium' && <PremiumRoute />}
        {showAuth && <AuthModal onClose={() => setShowAuth(false)} />}
      </div>
    </AuthCtx.Provider>
  );
}
