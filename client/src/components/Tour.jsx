import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';

const STEPS = [
  {
    sel: '[data-tour="mapa"]',
    title: 'Mapa',
    text: 'O mapa mostra em tempo real o que tá rolando perto de você: rolês ao vivo, eventos do dia e lugares que devem lotar.',
  },
  {
    sel: '[data-tour="encerradas"]',
    title: 'Encerradas',
    text: 'O histórico das suas noites: cada rolê encerrado guarda fotos, duração e estatísticas pra você reviver depois.',
  },
  {
    sel: '[data-tour="explore"]',
    title: 'Encontrar rolê',
    text: 'Descubra o que tá rolando por perto e entre no bate-papo de cada rolê ou evento anunciado.',
  },
  {
    sel: '[data-tour="mine"]',
    title: 'Criar meu rolê',
    text: 'Não achou nada do seu estilo? Cria o seu rolê em segundos e chama a galera pro bate-papo.',
  },
];

const FLAG = 'agita_tour_v1';
const CARD_W = 300;
const PAD = 8;
const GAP = 14;
const MARGIN = 12;

// escolhe o lado com mais espaço livre e nunca sobrepõe o alvo
function cardPos(rect, cardW, cardH, vw, vh) {
  const W = Math.min(cardW, vw - MARGIN * 2);
  const clampL = v => Math.min(Math.max(v, MARGIN), vw - W - MARGIN);
  const clampT = v => Math.min(Math.max(v, MARGIN), vh - cardH - MARGIN);
  const t = rect.top - PAD - 4, b = rect.bottom + PAD + 4;
  const l = rect.left - PAD - 4, r = rect.right + PAD + 4;
  const cx = clampL(rect.left + rect.width / 2 - W / 2);
  const cy = clampT(rect.top + rect.height / 2 - cardH / 2);

  const cands = [
    { top: clampT(rect.bottom + GAP), left: cx, space: vh - rect.bottom },                    // abaixo
    { top: clampT(rect.top - GAP - cardH), left: cx, space: rect.top },                       // acima
    { top: cy, left: clampL(rect.right + GAP), space: vw - rect.right },                      // direita
    { top: cy, left: clampL(rect.left - GAP - W), space: rect.left },                         // esquerda
  ].map(c => ({
    ...c,
    ok: c.top >= MARGIN - 0.5 && c.top + cardH <= vh - MARGIN + 0.5 &&
        c.left >= MARGIN - 0.5 && c.left + W <= vw - MARGIN + 0.5 &&
        !(c.left < r && c.left + W > l && c.top < b && c.top + cardH > t),
  }));

  const ok = cands.filter(c => c.ok).sort((a, b2) => b2.space - a.space);
  return ok[0] || cands.sort((a, b2) => b2.space - a.space)[0];
}

export default function Tour() {
  const [idx, setIdx] = useState(-1);
  const [rect, setRect] = useState(null);
  const [pos, setPos] = useState(null);
  const cardRef = useRef(null);

  const finish = () => {
    try { localStorage.setItem(FLAG, '1'); } catch {}
    setIdx(-1);
    setRect(null);
    setPos(null);
  };

  // espera os 4 alvos existirem na home antes de começar
  useEffect(() => {
    if (localStorage.getItem(FLAG)) return;
    let alive = true, tries = 0;
    const t = setInterval(() => {
      if (!alive) return;
      const path = window.location.pathname;
      const onHome = path === '/' || path === '/app' || path === '/app/';
      if (!onHome) return; // tour só na home
      const els = STEPS.map(s => document.querySelector(s.sel));
      const ready = els.every(el => {
        if (!el) return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      });
      tries += 1;
      if (ready && tries > 2) {
        clearInterval(t);
        setIdx(0);
      } else if (tries > 150) {
        clearInterval(t); // desiste após ~60s
      }
    }, 400);
    return () => { alive = false; clearInterval(t); };
  }, []);

  // mede o alvo do passo atual
  useEffect(() => {
    if (idx < 0) return;
    const measure = () => {
      const el = document.querySelector(STEPS[idx].sel);
      if (!el) return finish();
      const r = el.getBoundingClientRect();
      if (r.width === 0) return finish();
      setRect({ top: r.top, left: r.left, width: r.width, height: r.height });
    };
    measure();
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => {
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idx]);

  // posiciona o card depois de medir a altura real dele
  useLayoutEffect(() => {
    if (idx < 0 || !rect || !cardRef.current) return;
    const h = cardRef.current.offsetHeight;
    setPos(cardPos(rect, CARD_W, h, window.innerWidth, window.innerHeight));
  }, [idx, rect]);

  if (idx < 0 || !rect) return null;
  const step = STEPS[idx];
  const last = idx === STEPS.length - 1;

  // spotlight com box-shadow gigante; card nunca cobre o alvo
  const spot = {
    position: 'fixed',
    top: rect.top - PAD,
    left: rect.left - PAD,
    width: rect.width + PAD * 2,
    height: rect.height + PAD * 2,
    borderRadius: 16,
    boxShadow: '0 0 0 9999px rgba(8,5,16,.68)',
    outline: '2px solid var(--accent)',
    zIndex: 3000,
    pointerEvents: 'none',
    transition: 'top .22s ease, left .22s ease, width .22s ease, height .22s ease',
  };

  const cardW = Math.min(CARD_W, window.innerWidth - MARGIN * 2);

  return (
    <>
      {/* bloqueia cliques na página durante o tour — só os botões do card funcionam */}
      <div style={{ position: 'fixed', inset: 0, zIndex: 2999 }} />
      <div style={spot} />
      <div
        className="tour-card"
        ref={cardRef}
        style={{
          left: pos ? pos.left : -9999,
          top: pos ? pos.top : -9999,
          width: cardW,
          visibility: pos ? 'visible' : 'hidden',
        }}>
        <div className="tour-step">{idx + 1} de {STEPS.length}</div>
        <div className="tour-title">{step.title}</div>
        <div className="tour-text">{step.text}</div>
        <div className="tour-btns">
          <button type="button" className="tour-skip" onClick={finish}>Pular</button>
          <button type="button" className="tour-next" onClick={() => (last ? finish() : setIdx(idx + 1))}>
            {last ? 'Entendi' : 'Próximo'}
          </button>
        </div>
      </div>
    </>
  );
}
