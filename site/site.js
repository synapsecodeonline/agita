// a cada visita ao site, checa se tem SW novo — versões antigas do
// sw.js serviam o app pra agitaweb.tech/ (raiz ia pro app em vez do site)
try {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.getRegistration('/').then(function (r) { r && r.update(); }).catch(function () {});
  }
} catch (e) {}

// celular da seção "app em ação": cada GIF tem 5s, troca quando termina
(function () {
  var img = document.getElementById('actionGif');
  if (!img) return;
  var gifs = ['mapa', 'criar', 'batepapo', 'paquera', 'carona', 'live', 'premium'];
  var i = gifs.indexOf('live'); // começa na live (a mais dinâmica)
  setInterval(function () {
    i = (i + 1) % gifs.length;
    img.src = '/site/assets/gifs/' + gifs[i] + '.gif';
  }, 5200);
})();

// status bar do iPhone flutuante mostra a hora real
(function () {
  var t = document.querySelector('.ios-time');
  if (!t) return;
  var d = new Date();
  t.textContent = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
})();

// iPhone/iPad no navegador: APK do Android não serve, troca os CTAs de
// download por links que abrem o app direto no Safari/PWA
(function () {
  var ios = /iphone|ipad|ipod/i.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (!ios) return;
  document.querySelectorAll('a[href="/Agita.apk"]').forEach(function (a) {
    a.setAttribute('href', '/app');
    a.classList.add('ios-cta');
    var t = (a.textContent || '').trim();
    if (/apk/i.test(t)) a.textContent = 'Abrir app';
    else if (/baixar/i.test(t)) a.textContent = 'Abrir no Safari';
    else a.textContent = 'Abrir no Safari';
  });
})();
