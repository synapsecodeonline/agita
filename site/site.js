// iPhone/iPad no navegador: APK do Android não serve — troca os CTAs de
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
