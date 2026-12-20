import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { demoSet } from '../demoTour.js';

// passos do bate-papo: o roteiro COMPLETO (rolê real) e o ENCOTADO do
// tour (bate-papo fake) - no tour só as funcionalidades principais
const PARTY_STEPS = [
  { sel: '.party-header-info', title: 'Seu rolê', text: 'Nome, tipo e capa do rolê. Na engrenagem ⚙️ das ações ficam as opções de quem organiza.' },
  { sel: '.party-actions', title: 'Ações do rolê', text: 'Compartilhar, tela cheia e sair do bate-papo ficam aqui em cima.' },
  { sel: '.chat-tabs', title: 'Abas do rolê', text: 'Bate-papo, Mídia com fotos e vídeos, 😘 quem flertou com você e 🛻 carona.' },
  { sel: '.chat', title: 'Mensagens', text: 'A conversa do rolê em tempo real. Mensagens de quem tá longe ou ao vivo vêm marcadas.' },
  { sel: '[data-tour="chat-input"]', opt: true, title: 'Bate-papo', text: 'Escreve e manda mensagem, foto ou figurinha. Reage com emoji nas mensagens.' },
  { sel: '.live-bar', opt: true, title: 'Live', text: 'Quando alguém entra ao vivo, a barra aparece aqui pra assistir e conversar.' },
];
const DEMO_PARTY_STEPS = PARTY_STEPS.filter(s =>
  ['.chat-tabs', '.chat', '[data-tour="chat-input"]', '.live-bar'].includes(s.sel));

// act:'click' clica no alvo ao abrir o passo (troca de aba etc.)
// next aceita string ou lista: o primeiro destino cujo tour ainda não
// rodou ganha; homeFallback volta pra home se nenhum pendente
const TOURS = {
  home: {
    next: ['/festa/demo-p2', '/arquivo'], // entra num bate-papo fake e depois Encerradas
    nextIfPending: true, // só navega se o próximo tour da cadeia ainda não rodou
    steps: [
      { sel: '[data-tour="explore"]', place: 'bottom', act: 'click', title: 'Encontrar rolê', text: 'Tudo que tá rolando perto de você: rolês abertos por usuários e eventos de sites externos.' },
      { sel: '[data-tour="mapbox"]', title: 'Mapa', text: 'Os marcadores mostram cada rolê e evento por perto. Toque num marcador pra ver detalhes e entrar no bate-papo.' },
      { sel: '[data-tour="sec-events"]', opt: true, title: 'Bate-papos de sites de evento', text: 'Eventos anunciados em sites externos, não criados no app. Toque num card pra entrar.' },
      { sel: '[data-tour="mine"]', place: 'bottom', act: 'click', title: 'Criar meu rolê', text: 'Sua área de criação: escolha o tipo de rolê e toque no botão pra começar.' },
      { sel: '[data-tour="create-btn"]', title: 'Crie seu rolê', text: 'Um toque e o rolê nasce com bate-papo pronto. Escolhe o tipo ali embaixo antes de criar.' },
      { sel: '[data-tour="secret-btn"]', title: 'Rolê secreto com bate-papo 🔒', text: 'Rolê invisível no mapa, só entra quem tiver o link. Recurso Premium.' },
      { sel: '[data-tour="type-picker"]', opt: true, title: 'Tipo de rolê', text: 'Do rolêzinho de quintal ao festival de multidão. Cada tipo tem seu clima e define o raio do rolê no mapa.' },
    ],
  },
  party: { steps: PARTY_STEPS },
  // bate-papo FAKE do tour (/festa/demo-*): mesmo roteiro do rolê real,
  // mas encadeia pra Encerradas e, se ela já rodou, volta pra home
  demoParty: {
    next: '/arquivo',
    nextIfPending: true,
    homeFallback: true,
    steps: DEMO_PARTY_STEPS,
  },
  archive: {
    next: '/', // terminou o tour das Encerradas → volta pra Encontrar rolê
    steps: [
      // mira os cards de verdade (dados fake do tour garantem que existem);
      // se mesmo assim não renderizar, pula rápido em vez de travar
      { sel: '.archive-list', opt: true, title: 'Bate-papos encerrados', text: 'Cada card é um rolê que já aconteceu: data, duração, pico de gente, fotos e a conversa inteira. Toque pra reviver.' },
    ],
  },
  event: {
    steps: [
      { sel: '.ev-page-meta', title: 'Sobre o evento', text: 'Horário, local, distância até você, tempo de chegada e link pro site do evento.' },
      { sel: '[data-tour="ev-enter"]', title: 'Entrar no bate-papo', text: 'O bate-papo do evento só é criado quando alguém entra, nada nasce sozinho.' },
    ],
  },
  premium: {
    steps: [
      { sel: '.premium-features', title: 'O que o Premium libera', text: 'Rolê secreto com bate-papo, histórico de encerradas, carona e ver quem flertou com você.' },
      { sel: '.premium-cta', opt: true, title: 'Assinar', text: 'R$ 9,90 por mês, cancele quando quiser, sem fidelidade.' },
    ],
  },
};

const CARD_W = 300;
const PAD = 8;
const GAP = 14;
const MARGIN = 12;

function ctxFor(pathname) {
  if (pathname.includes('/festa/demo-')) return 'demoParty';
  if (pathname.includes('/festa/')) return 'party';
  if (pathname.includes('/arquivo')) return 'archive';
  if (pathname.includes('/evento/')) return 'event';
  if (pathname.includes('/premium')) return 'premium';
  if (pathname === '/' || pathname === '/app' || pathname === '/app/') return 'home';
  return null;
}

// escolhe o lado com mais espaço livre e nunca sobrepõe o alvo;
// prefer='below'|'above'|'right'|'left' força a direção quando couber
function cardPos(rect, cardW, cardH, vw, vh, prefer) {
  const W = Math.min(cardW, vw - MARGIN * 2);
  const clampL = v => Math.min(Math.max(v, MARGIN), vw - W - MARGIN);
  const clampT = v => Math.min(Math.max(v, MARGIN), vh - cardH - MARGIN);
  const t = rect.top - PAD - 4, b = rect.bottom + PAD + 4;
  const l = rect.left - PAD - 4, r = rect.right + PAD + 4;
  const cx = clampL(rect.left + rect.width / 2 - W / 2);
  const cy = clampT(rect.top + rect.height / 2 - cardH / 2);

  const cands = [
    { dir: 'bottom', top: clampT(vh - cardH - MARGIN - 10), left: clampL((vw - W) / 2), space: Math.max(0, vh - rect.bottom) },
    { dir: 'below', top: clampT(rect.bottom + GAP), left: cx, space: vh - rect.bottom },
    { dir: 'above', top: clampT(rect.top - GAP - cardH), left: cx, space: rect.top },
    { dir: 'right', top: cy, left: clampL(rect.right + GAP), space: vw - rect.right },
    { dir: 'left', top: cy, left: clampL(rect.left - GAP - W), space: rect.left },
  ].map(c => ({
    ...c,
    ok: c.top >= MARGIN - 0.5 && c.top + cardH <= vh - MARGIN + 0.5 &&
        c.left >= MARGIN - 0.5 && c.left + W <= vw - MARGIN + 0.5 &&
        !(c.left < r && c.left + W > l && c.top < b && c.top + cardH > t),
  }));

  const overlap = c => {
    const ox = Math.max(0, Math.min(c.left + W, r) - Math.max(c.left, l));
    const oy = Math.max(0, Math.min(c.top + cardH, b) - Math.max(c.top, t));
    return ox * oy;
  };

  const ok = cands.filter(c => c.ok);
  if (ok.length) {
    if (prefer) {
      const p = ok.find(c => c.dir === prefer);
      if (p) return p;
    }
    return ok.sort((a, b2) => b2.space - a.space)[0];
  }
  // nenhum lado coube limpo: escolhe o que menos cobre o alvo explicado
  return cands
    .map(c => ({ ...c, ov: overlap(c) }))
    .sort((a, b2) => a.ov - b2.ov || b2.space - a.space)[0];
}

const rectOf = el => {
  const r = el.getBoundingClientRect();
  // right/bottom são usados no cálculo de "espaço livre" do cardPos;
  // sem eles virava NaN e o card caía SEMPRE na posição fixa de baixo,
  // cobrindo o campo de mensagem do chat
  return { top: r.top, left: r.left, width: r.width, height: r.height, right: r.right, bottom: r.bottom };
};

export default function Tour() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const ctx = ctxFor(pathname);
  const tour = TOURS[ctx];
  const [run, setRun] = useState(null); // { ctx, idx }
  const [rect, setRect] = useState(null);
  const [pos, setPos] = useState(null);
  const [stepNo, setStepNo] = useState(0);
  const cardRef = useRef(null);
  const clickedRef = useRef({});
  const shownRef = useRef(0);
  const histRef = useRef([]); // idx dos passos já exibidos, em ordem
  const liftRef = useRef(null); // elemento com margem temporária do tour

  // Elemento colado na borda da tela (composer do chat fica no pé):
  // sem espaço em volta o spotlight não consegue circundar com folga —
  // e no Android a base pode ficar atrás da barra de navegação.
  // Sobe/desce o elemento alguns px SÓ durante o passo e restaura depois.
  const unlift = () => {
    const l = liftRef.current;
    if (l) {
      l.el.style.marginTop = l.mt;
      l.el.style.marginBottom = l.mb;
      liftRef.current = null;
    }
  };
  const lift = (el) => {
    unlift();
    const r = el.getBoundingClientRect();
    const vh = window.innerHeight;
    const nearBottom = r.bottom > vh - 28;
    const nearTop = r.top < 12;
    if (!nearBottom && !nearTop) return;
    liftRef.current = {
      el,
      mt: el.style.marginTop,
      mb: el.style.marginBottom,
    };
    if (nearBottom) el.style.marginBottom = '18px';
    if (nearTop) el.style.marginTop = '14px';
  };

  // auto=true só quando o usuário chega no fim clicando "Entendi" (ou os
  // passos se esgotam); "Pular" não encadeia pro próximo tour
  const finish = (c, auto) => {
    try { localStorage.setItem(`agita_tour_${c}`, '1'); } catch {}
    unlift();
    setRun(null);
    setRect(null);
    setPos(null);
    setStepNo(0);
    shownRef.current = 0;
    histRef.current = [];
    // next pode ser lista: vai pro primeiro destino cujo tour ainda não
    // rodou (pula etapas da cadeia que o usuário já viu)
    const dests = TOURS[c]?.next ? [].concat(TOURS[c].next) : [];
    let target = null;
    for (const d of dests) {
      let pending = true;
      if (TOURS[c].nextIfPending) {
        const flag = `agita_tour_${ctxFor(d)}`;
        try { pending = !localStorage.getItem(flag); } catch {}
      }
      if (pending) { target = d; break; }
    }
    if (!target && TOURS[c].homeFallback) target = '/';
    // dados fake do tour: só sobrevivem dentro da cadeia (bate-papo
    // fake e Encerradas); qualquer outro fim limpa e o user começa do zero
    const chained = !!(auto && target && target !== '/');
    // tour é experiência ÚNICA pós-login: quando a cadeia termina de
    // verdade (ou o usuário pula em qualquer ponto), marca done e
    // nenhuma tela mostra tour nunca mais. Durante a cadeia NÃO marca —
    // senão o próximo contexto da sequência seria bloqueado.
    if (!chained) { try { localStorage.setItem('agita_tour_done', '1'); } catch {} }
    if (auto && target) navigate(target);
    if (!chained) demoSet(false);
  };

  const next = () => {
    if (!run) return;
    const steps = TOURS[run.ctx].steps;
    if (run.idx >= steps.length - 1) finish(run.ctx, true);
    else setRun({ ...run, idx: run.idx + 1 });
  };

  // "Encerrar": termina o tour na hora e volta pra Encontrar rolê,
  // sem passar pelo resto das funcionalidades
  const quit = () => {
    if (!run) return;
    finish(run.ctx, false);
    navigate('/');
  };

  // "Voltar": retorna ao passo exibido anterior. O histórico só guarda
  // passos que apareceram de verdade — nunca cai num passo pulado.
  const back = () => {
    if (!run || histRef.current.length <= 1) return;
    histRef.current.pop();
    const prev = histRef.current[histRef.current.length - 1];
    shownRef.current = histRef.current.length;
    setStepNo(shownRef.current);
    setRun({ ...run, idx: prev });
  };

  // (re)inicia o tour do contexto atual se ainda não rodou nele
  useEffect(() => {
    unlift();
    setRun(null);
    setRect(null);
    setPos(null);
    setStepNo(0);
    shownRef.current = 0;
    histRef.current = [];
    if (!tour) { demoSet(false); return; }
    // migração única: quem já tinha flags agita_tour_* da época em que
    // cada tela tinha tour próprio ganha o flag global — nunca mais vê.
    // Usuário novo não tem flag nenhum → migração só marca, não bloqueia.
    try {
      if (!localStorage.getItem('agita_tour_migrated')) {
        localStorage.setItem('agita_tour_migrated', '1');
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (k && k.startsWith('agita_tour_') && k !== 'agita_tour_migrated' && k !== 'agita_tour_done') {
            localStorage.setItem('agita_tour_done', '1');
            break;
          }
        }
      }
    } catch {}
    const done = !!localStorage.getItem('agita_tour_done') || !!localStorage.getItem(`agita_tour_${ctx}`);
    // home, bate-papo fake e Encerradas são os contextos do tour
    // encadeado: ligam os dados fake pra cada seção ter conteúdo;
    // qualquer outro contexto (ou tour já rodado) desliga tudo
    if ((ctx === 'home' || ctx === 'archive' || ctx === 'demoParty') && !done) demoSet(true);
    else demoSet(false);
    if (done) return;
    const t = setTimeout(() => { try { localStorage.setItem(`agita_tour_${ctx}`, '1'); } catch {} setRun({ ctx, idx: 0 }); }, 350);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctx]);

  // espera o alvo do passo atual aparecer; se não vier, pula o passo
  useEffect(() => {
    if (!run) return;
    const steps = TOURS[run.ctx].steps;
    // passos esgotados sem clique do usuário: home ainda encadeia pra
    // Encerradas (fluxo do tour); archive NÃO navega — só volta pra
    // Encontrar rolê quando o usuário clica "Entendi"
    if (run.idx >= steps.length) { finish(run.ctx, run.ctx !== 'archive'); return; }
    const step = steps[run.idx];
    const key = `${run.ctx}:${run.idx}`;
    let dead = false;
    // NÃO limpa rect/pos aqui: o card continua visível enquanto o alvo
    // do próximo passo é procurado — antes ele sumia ~0.5-2s e o toque
    // em "Próximo" parecia não registrar (tinha que tocar de novo)

    (async () => {
      // passos opcionais (opt) desistem rápido: elemento que não existe
      // não pode deixar a tela escura parada — era o "delay" sentido
      // antes do card "Não se interessou?"
      const tries = step.opt ? 2 : 12;
      const tick = step.opt ? 160 : 220;
      for (let i = 0; i < tries && !dead; i++) {
        const el = document.querySelector(step.sel);
        const r = el && el.getBoundingClientRect();
        if (el && r && r.width > 0 && r.height > 0) {
          // já visível? mede direto; senão centraliza e espera o scroll
          const vw = window.innerWidth, vh = window.innerHeight;
          const inView = r.top >= 0 && r.bottom <= vh && r.left >= 0 && r.right <= vw;
          if (!inView) {
            try { el.scrollIntoView({ block: 'center' }); } catch {}
            await new Promise(r2 => setTimeout(r2, tick));
            if (dead) return;
          } else {
            await new Promise(r2 => setTimeout(r2, 40));
            if (dead) return;
          }
          if (step.act === 'click' && !clickedRef.current[key]) {
            clickedRef.current[key] = 1;
            el.click();
            await new Promise(r2 => setTimeout(r2, 280));
            if (dead) return;
          }
          const r2 = el.getBoundingClientRect();
          if (r2.width > 0) {
            // colado na borda? afasta o elemento pra spotlight circular tudo
            lift(el);
            // "Voltar" já deixa o idx no topo do histórico — não pode
            // empurrar de novo ou o passo conta dobrado e o Voltar trava
            if (histRef.current[histRef.current.length - 1] !== run.idx) {
              histRef.current.push(run.idx);
            }
            shownRef.current = histRef.current.length;
            setStepNo(shownRef.current);
            setRect(rectOf(el));
            return;
          }
        }
        await new Promise(r2 => setTimeout(r2, tick));
      }
      if (!dead) setRun(r => (r && r.idx === run.idx ? { ...r, idx: r.idx + 1 } : r));
    })();
    return () => { dead = true; unlift(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run?.ctx, run?.idx]);

  // acompanha scroll/resize enquanto o passo está visível
  useEffect(() => {
    if (!run || !rect) return;
    const measure = () => {
      const el = document.querySelector(TOURS[run.ctx].steps[run.idx].sel);
      if (el) {
        const r = el.getBoundingClientRect();
        if (r.width > 0) setRect(rectOf(el));
      }
    };
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => {
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run?.ctx, run?.idx, !!rect]);

  // posiciona o card depois de medir a altura real dele
  useLayoutEffect(() => {
    if (!run || !rect || !cardRef.current) return;
    const h = cardRef.current.offsetHeight;
    setPos(cardPos(rect, CARD_W, h, window.innerWidth, window.innerHeight, TOURS[run.ctx].steps[run.idx].place));
  }, [run, rect]);

  if (!run || !tour || !rect) return null;
  const step = tour.steps[run.idx];
  if (!step) return null;
  const last = run.idx === tour.steps.length - 1;

  // spotlight com box-shadow gigante; card nunca cobre o alvo.
  // O retângulo é grampeado na viewport: elementos colados na borda
  // (ex: composer do chat, sempre no pé da tela) tinham o contorno
  // cortado embaixo e o destaque parecia cobrir só a parte de cima
  const vw = window.innerWidth, vh = window.innerHeight;
  const sTop = Math.max(0, rect.top - PAD);
  const sLeft = Math.max(0, rect.left - PAD);
  const sRight = Math.min(vw, rect.right + PAD);
  const sBottom = Math.min(vh, rect.bottom + PAD);
  const spot = {
    position: 'fixed',
    top: sTop,
    left: sLeft,
    width: Math.max(0, sRight - sLeft),
    height: Math.max(0, sBottom - sTop),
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
        <div className="tour-step">Passo {stepNo}</div>
        <div className="tour-title">{step.title}</div>
        <div className="tour-text">{step.text}</div>
        <div className="tour-btns">
          {stepNo > 1 && <button type="button" className="tour-back" onClick={back}>Voltar</button>}
          <button type="button" className="tour-skip" onClick={quit}>Encerrar</button>
          <button type="button" className="tour-next" onClick={next}>
            {last ? 'Entendi' : 'Próximo'}
          </button>
        </div>
      </div>
    </>
  );
}
