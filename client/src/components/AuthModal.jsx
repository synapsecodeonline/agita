import React, { useState, useEffect } from 'react';
import { Browser } from '@capacitor/browser';
import { api, setToken, ensureAuth, rotateDeviceId, getDeviceId, loginPopup, closeLoginPopup, isTouchMobile } from '../api.js';
import { useAuth } from '../App.jsx';

const COLORS = ['#f97316', '#22c55e', '#38bdf8', '#e879f9', '#facc15', '#fb7185', '#a78bfa', '#34d399'];
const AVATARS = ['🎉', '🔥', '⚡', '🎧', '🕺', '🥁', '🎸', '😎', '🤘', '👑', '🦊', '🐺', '🌙', '⭐', '💜', '🧡'];

export default function AuthModal({ onClose }) {
  const { user, setUser } = useAuth();
  // is_anon vem do SQLite como 0/1 — !! evita que {isAnon && ...} renderize um "0" na tela
  const isAnon = !!user?.is_anon;
  const isNative = !!window.Capacitor?.isNativePlatform?.();
  const [mode, setMode] = useState('login'); // login | profile
  const [form, setForm] = useState({
    display_name: user?.display_name || '',
    color: user?.color || '', avatar: user?.avatar || ''
  });
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [googleId, setGoogleId] = useState(null);
  const [appleId, setAppleId] = useState(null);
  const [appleReady, setAppleReady] = useState(false);

  useEffect(() => {
    api('/config').then(r => {
      if (r.ok) {
        if (r.data.googleClientId) setGoogleId(r.data.googleClientId);
        if (r.data.appleClientId) setAppleId(r.data.appleClientId);
      }
    });
  }, []);

  // Google: fluxo único de redirect OAuth.
  // App → navegador do sistema + deep link de volta. Web → redirect na mesma aba.
  async function googleLogin() {
    setError('');
    // guarda a tela atual (path + query) pra voltar exatamente aqui depois do login
    try { sessionStorage.setItem('agita_login_from', window.location.pathname + window.location.search); } catch {}
    const params = new URLSearchParams({ device_id: getDeviceId(), next: window.location.pathname + window.location.search });
    if (isNative) {
      params.set('app', '1');
      const url = window.location.origin + '/api/auth/google/start?' + params.toString();
      try {
        await Browser.open({ url });
        return;
      } catch (e) {
        try { window.open(url, '_blank'); return; }
        catch { setError('Não consegui abrir o navegador: ' + (e?.message || e)); return; }
      }
    }
    // desktop: popup — a telinha de conclusão fecha sozinha e o chat de trás
    // atualiza na hora via BroadcastChannel/localStorage. Mobile: redirect na
    // mesma aba (popup não existe de verdade no Safari/iOS).
    const isMobile = isTouchMobile();
    if (!isMobile) params.set('popup', '1');
    const url = window.location.origin + '/api/auth/google/start?' + params.toString();
    if (!isMobile) {
      const w = window.open(url, 'agita_login', 'popup=yes,width=520,height=700');
      if (w && w !== window) {
        loginPopup.current = w;
        try { sessionStorage.setItem('agita_login_popup', '1'); } catch {}
        return; // popup abriu — a janela principal fecha quando o login terminar
      }
      // popup bloqueado: cai pro redirect na mesma aba (a telinha de conclusão volta pro chat)
    }
    window.location.href = url;
  }

  // Apple: JS SDK da Apple (só aparece se APPLE_CLIENT_ID estiver configurado)
  useEffect(() => {
    if (!appleId || appleReady) return;
    const init = () => {
      if (!window.AppleID?.auth) return;
      window.AppleID.auth.init({
        clientId: appleId,
        scope: 'name email',
        redirectURI: window.location.origin + (window.location.pathname.startsWith('/app') ? '/app/' : '/'),
        usePopup: true,
      });
      setAppleReady(true);
    };
    if (window.AppleID?.auth) { init(); return; }
    const s = document.createElement('script');
    s.src = 'https://appleid.cdn-apple.com/appleauth/static/jsapi/appleid/1/en_US/appleid.auth.js';
    s.onload = init;
    document.head.appendChild(s);
  }, [appleId]);

  async function appleLogin() {
    setError('');
    try {
      const res = await window.AppleID.auth.signIn();
      const r = await api('/auth/apple', {
        method: 'POST',
        body: JSON.stringify({
          identity_token: res?.authorization?.id_token,
          name: res?.user?.name || null,
          device_id: getDeviceId(),
        })
      });
      if (r.ok) { setToken(r.data.token); setUser(r.data.user); onClose(); }
      else setError(r.data.error || 'Erro no login Apple');
    } catch (e) {
      if (e?.error !== 'popup_closed_by_user') setError('Login Apple falhou — tenta de novo');
    }
  }

  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  async function deleteAccount() {
    setDeleting(true); setError('');
    const res = await api('/me/delete', { method: 'POST' });
    if (res.ok) {
      // sessão morre no server — limpa token e vira anônimo novo, igual logout
      setToken(null);
      rotateDeviceId();
      try { sessionStorage.setItem('agita_quiet_join', '1'); } catch {}
      const anon = await ensureAuth();
      if (anon) setUser(anon);
      window.location.reload();
      return;
    }
    setDeleting(false);
    setError(res.data?.error || 'Não consegui excluir — tenta de novo');
  }

  async function logout() {
    await api('/auth/logout', { method: 'POST' });
    setToken(null);
    rotateDeviceId(); // garante um anônimo NOVO, não reutiliza o antigo
    try { sessionStorage.setItem('agita_quiet_join', '1'); } catch {} // o anon novo não anuncia "chegou" — só vale o "saiu da conta"
    const anon = await ensureAuth();
    if (anon) setUser(anon);
    // status mudou (conta → anônimo): recarrega a página pra atualizar o
    // contexto inteiro — nome, permissões, features visíveis
    window.location.reload();
  }

  async function saveProfile(e) {
    e.preventDefault();
    setError(''); setSaved(false);
    const res = await api('/me/profile', {
      method: 'POST',
      body: JSON.stringify({
        display_name: form.display_name,
        color: form.color,
        avatar: form.avatar
      })
    });
    if (res.ok) {
      setUser(res.data.user);
      setSaved(true);
      // perfil mudou (nome/avatar/cor): recarrega pra propagar o novo visual
      // em chat, lista, mapa — igual ao fluxo de login
      setTimeout(() => window.location.reload(), 700);
    } else setError(res.data.error || 'Erro');
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={e => e.stopPropagation()}>
        <button className="modal-close" onClick={onClose}>✕</button>
        <h2>{mode === 'login' ? 'Entrar' : 'Como você aparece no rolê'}</h2>
        <div className="mode-tabs">
          <button className={mode === 'login' ? 'active' : ''} onClick={() => setMode('login')}>Entrar</button>
          <button className={mode === 'profile' ? 'active' : ''} onClick={() => setMode('profile')}>Apelido</button>
        </div>

        {mode === 'profile' ? (
          <form onSubmit={saveProfile}>
            <input placeholder="Como quer ser chamado?" value={form.display_name}
              onChange={e => setForm({ ...form, display_name: e.target.value })} maxLength={30} />

            <p className="hint" style={{ marginTop: 12 }}>Avatar</p>
            <div className="avatar-grid">
              {AVATARS.map(a => (
                <button key={a} type="button"
                  className={`avatar-opt ${form.avatar === a ? 'sel' : ''}`}
                  onClick={() => setForm({ ...form, avatar: form.avatar === a ? '' : a })}>{a}</button>
              ))}
            </div>

            <p className="hint" style={{ marginTop: 12 }}>Cor do seu nome no chat</p>
            <div className="color-grid">
              {COLORS.map(c => (
                <button key={c} type="button"
                  className={`color-opt ${form.color === c ? 'sel' : ''}`}
                  style={{ background: c }}
                  onClick={() => setForm({ ...form, color: form.color === c ? '' : c })} />
              ))}
            </div>

            {error && <p className="error">{error}</p>}
            {saved && <p className="hint" style={{ color: 'var(--green)' }}>Salvo!</p>}
            <button className="btn-primary big" type="submit">Salvar perfil</button>
            {isAnon && (
              <p className="hint">
                Você tá no modo anônimo 🎭 — dá pra conversar e reagir normal.
                {' '}<button type="button" className="link-btn" onClick={() => setMode('login')}>Entra com Google ou Apple</button> pra ter o mesmo nome em qualquer aparelho.
              </p>
            )}
          </form>
        ) : (
          <div className="social-login">
            {user && !isAnon ? (
              <>
                <p className="hint">Você tá logado{user?.display_name ? ` como ${user.display_name}` : ''} ✅{user?.username ? ` — ${user.username}` : ''}</p>
                <button type="button" className="btn-secondary big" onClick={logout}>
                  🚪 Sair da conta
                </button>
                {confirmDelete ? (
                  <div style={{ marginTop: 10 }}>
                    <p className="hint">⚠️ Isso apaga sua conta, perfil e histórico de forma <b>permanente</b>. Tem certeza?</p>
                    <div className="confirm-actions">
                      <button type="button" className="btn-secondary" onClick={() => setConfirmDelete(false)} disabled={deleting}>
                        Cancelar
                      </button>
                      <button type="button" className="btn-primary" onClick={deleteAccount} disabled={deleting}
                        style={{ background: '#dc2626' }}>
                        {deleting ? 'Excluindo…' : 'Sim, excluir tudo'}
                      </button>
                    </div>
                  </div>
                ) : (
                  <button type="button" className="link-btn" style={{ marginTop: 10, color: '#dc2626' }}
                    onClick={() => setConfirmDelete(true)}>
                    🗑️ Excluir minha conta
                  </button>
                )}
              </>
            ) : (<>
            {googleId && (
              <button type="button" className="btn-google big" onClick={googleLogin}>
                <svg className="google-g" viewBox="0 0 48 48" aria-hidden="true">
                  <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.9 1.2 8 3l5.7-5.7C34 6.1 29.3 4 24 4 13 4 4 13 4 24s9 20 20 20 20-9 20-20c0-1.3-.1-2.4-.4-3.5z"/>
                  <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.9 1.2 8 3l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/>
                  <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/>
                  <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C36.9 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/>
                </svg>
                Entrar com Google
              </button>
            )}
            {appleReady && (
              <button type="button" className="btn-apple big" onClick={appleLogin}>
                🍎 Entrar com Apple
              </button>
            )}
            {!googleId && !appleReady && (
              <p className="hint">Login social indisponível no momento — usa o modo anônimo por enquanto 🎭</p>
            )}
            {error && <p className="error">{error}</p>}
            <p className="hint">Sem senha, sem cadastro — toca e entra. Anônimo também curte o rolê inteiro.</p>
            </>)}
          </div>
        )}
      </div>
    </div>
  );
}
