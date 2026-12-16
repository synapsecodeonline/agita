import React, { useEffect, useRef, useState } from 'react';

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

export default function Tour() {
  const [idx, setIdx] = useState(-1);
  const [rect, setRect] = useState(null);
  const cardRef = useRef(null);

  const finish = () => {
    try { localStorage.setItem(FLAG, '1'); } catch {}
    setIdx(-1);
    setRect(null);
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

  if (idx < 0 || !rect) return null;
  const step = STEPS[idx];
  const last = idx === STEPS.length - 1;

  // spotlight com box-shadow gigante; card abaixo do alvo (ou acima se não couber)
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

  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const cardLeft = Math.min(Math.max(rect.left + rect.width / 2 - CARD_W / 2, 12), vw - CARD_W - 12);
  const below = rect.bottom + PAD + 14 + 170 < vh;
  const cardTop = below
    ? rect.bottom + PAD + 14
    : Math.max(12, rect.top - PAD - 14 - (cardRef.current?.offsetHeight || 170));

  return (
    <>
      {/* bloqueia cliques na página durante o tour — só os botões do card funcionam */}
      <div style={{ position: 'fixed', inset: 0, zIndex: 2999 }} />
      <div style={spot} />
      <div className="tour-card" ref={cardRef} style={{ left: cardLeft, top: cardTop, width: CARD_W }}>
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
