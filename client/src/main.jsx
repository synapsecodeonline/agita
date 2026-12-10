import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App.jsx';
import './styles.css';

// deploy novo troca os hashes dos chunks — se a página ficou com JS velho em cache,
// o import dinâmico falha: recarrega uma vez pra pegar a versão nova
window.addEventListener('vite:preloadError', () => {
  if (!sessionStorage.getItem('agita_chunk_reload')) {
    sessionStorage.setItem('agita_chunk_reload', '1');
    location.reload();
  }
});
window.addEventListener('unhandledrejection', (e) => {
  const m = String(e?.reason?.message || '');
  if (/dynamically imported module|Loading chunk|Failed to fetch/i.test(m) &&
      !sessionStorage.getItem('agita_chunk_reload')) {
    sessionStorage.setItem('agita_chunk_reload', '1');
    location.reload();
  }
});

// app mora em /app (raiz é o site); paths legados (/festa/x etc.) seguem no root
const routerBase = window.location.pathname === '/app' || window.location.pathname.startsWith('/app/') ? '/app' : '/';

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <BrowserRouter basename={routerBase}>
      <App />
    </BrowserRouter>
  </React.StrictMode>
);

// o ?_rv= do cache-bust já fez o trabalho — tira da barra de endereço
try {
  const u = new URL(location.href);
  if (u.searchParams.has('_rv')) { u.searchParams.delete('_rv'); history.replaceState({}, '', u); }
} catch {}

// SW desatualizado servia o app VELHO do precache (deploys não apareciam).
// Registra sempre e, quando um SW novo assume, recarrega 1x pra pegar a versão certa.
// NO APP NATIVO (APK) não registra SW nenhum: o WebView servia o precache velho
// e o app abria sempre a versão antiga. Push no APK vai por FCM, não por SW.
const isNativeApp = !!window.Capacitor?.isNativePlatform?.();
// versão: compara o hash do bundle carregado com o do servidor; divergiu →
// recarrega 1x. Roda no nativo E no navegador — o SW do navegador pode
// servir index.html/bundle velhos do precache e sem isso o deploy não aparece
const checkVersion = () => {
  fetch('/api/client-version', { cache: 'no-store' }).then(r => r.json()).then(d => {
    const s = [...document.scripts].map(x => x.src).find(x => x.includes('/assets/index-'));
    const m = s && s.match(/index-([A-Za-z0-9_-]+)\.js/);
    if (d.v && m && m[1] !== d.v) {
      // versão nova no ar: reload COM cache-bust (?_rv=) — sem isso o HTTP
      // cache/WebView podia seguir servindo o index.html velho indefinidamente.
      // Uma tentativa por versão: se continuar divergindo, não entra em loop.
      if (sessionStorage.getItem('agita_ver_reload') !== d.v) {
        sessionStorage.setItem('agita_ver_reload', d.v);
        const u = new URL(location.href);
        u.searchParams.set('_rv', d.v);
        location.replace(u.toString());
      }
    }
  }).catch(() => {});
};
if (isNativeApp && 'serviceWorker' in navigator) {
  navigator.serviceWorker.getRegistrations()
    .then((rs) => rs.forEach((r) => r.unregister()))
    .catch(() => {});
  // limpa o CacheStorage também — o precache do SW fica em caches.*, não no HTTP cache
  if ('caches' in window) {
    caches.keys().then((ks) => ks.forEach((k) => caches.delete(k))).catch(() => {});
  }
  checkVersion();
} else if ('serviceWorker' in navigator) {
  const hadController = !!navigator.serviceWorker.controller; // update de SW ≠ primeira instalação
  navigator.serviceWorker.register('/sw.js').catch(() => {});
  let swReloaded = sessionStorage.getItem('agita_sw_reload');
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || swReloaded) return; // primeira instalação não recarrega
    swReloaded = '1';
    sessionStorage.setItem('agita_sw_reload', '1');
    location.reload();
  });
  // rede de segurança: se o SW ainda servir bundle velho, o check de versão
  // recarrega — na próxima carga o SW já deve ter atualizado
  setTimeout(checkVersion, 3000);
}

// app carregou de boa — libera a trava pra próximos deploys poderem recarregar de novo
setTimeout(() => { sessionStorage.removeItem('agita_chunk_reload'); sessionStorage.removeItem('agita_ver_reload'); }, 15000);
