import React, { useEffect, useState, useRef, useCallback, useLayoutEffect } from 'react';
import { createPortal } from 'react-dom';
import { useParams, useNavigate, useLocation } from 'react-router-dom';
import { api, getToken, getInstallId, requestNativeGeoPermission, liveServiceStart, liveServiceStop, setLivePip, enterLivePip } from '../api.js';
import { useAuth } from '../App.jsx';
import { io } from 'socket.io-client';
import { Capacitor } from '@capacitor/core';
import { App as CapApp } from '@capacitor/app';
import { registerPlugin } from '@capacitor/core';
import Icon from '../components/Icons.jsx';
import { getGeo, saveGeo } from '../geo.js';

const MicPermission = registerPlugin('MicPermission');
const CamPermission = registerPlugin('CameraPermission');
const SystemUi = registerPlugin('AgitaSystemUi');

// no APK, pede as permissões nativas do Android antes do getUserMedia -
// é isso que faz a tela de permissão aparecer (WebView não mostra dialog própria)
async function requestNativeMediaPerms() {
  if (!Capacitor.isNativePlatform()) return;
  await MicPermission.request().catch(() => {});
  await CamPermission.request().catch(() => {});
}

// pede permissão de microfone: no app nativo vai pro Android, no navegador pro getUserMedia
async function ensureMic() {
  if (Capacitor.isNativePlatform()) {
    try { await MicPermission.request(); }
    catch (e) { throw new Error('mic_denied'); }
  }
  if (!navigator.mediaDevices?.getUserMedia) {
    if (window.isSecureContext === false) throw new Error('mic_insecure');
    throw new Error('mic_unsupported');
  }
  // se o usuário já negou uma vez, o Chrome NÃO pergunta de novo, detecta e orienta
  try {
    const st = await navigator.permissions?.query({ name: 'microphone' });
    if (st?.state === 'denied') throw new Error('mic_denied');
  } catch (e) { if (e?.message === 'mic_denied') throw e; }
  return navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
}
function micErrorMsg(e) {
  const n = e?.name || '';
  if (n === 'NotAllowedError' || n === 'SecurityError' || e?.message === 'mic_denied')
    return '🎤 Microfone bloqueado, no Chrome clica no ícone de ajustes/cadeado na barra de endereço → Permissões → Microfone → Permitir, e tenta de novo';
  if (e?.message === 'mic_insecure')
    return '🎤 Microfone só funciona em site seguro, abre pelo link https:// do app ou localhost';
  if (n === 'NotFoundError' || n === 'OverconstrainedError') return '🎤 Nenhum microfone encontrado';
  if (e?.message === 'mic_unsupported') return '🎤 Esse navegador não libera microfone';
  if (n === 'NotReadableError') return '🎤 Microfone ocupado por outro app, fecha o que estiver usando';
  return '🎤 Não consegui acessar o microfone, tenta de novo';
}

// no app (WebView) target=_blank não abre nada, usa o navegador/app do sistema
function openExternal(url) {
  if (Capacitor.isNativePlatform()) {
    CapApp.openUrl({ url }).catch(() => window.open(url, '_blank'));
  } else {
    window.open(url, '_blank');
  }
}

// baixa foto/vídeo do bate-papo direto pro dispositivo:
// APK → MediaStore (aparece na galeria/Downloads); web → blob download
async function downloadMedia(dataUrl, name = 'agita', onDone) {
  const isVideo = dataUrl.startsWith('data:video');
  const ext = (dataUrl.match(/^data:[^/]+\/([^;,]+)/) || [])[1] || (isVideo ? 'mp4' : 'jpg');
  const fileName = `${name}.${ext === 'quicktime' ? 'mov' : ext}`;
  if (Capacitor.isNativePlatform()) {
    try {
      const { Filesystem, Directory } = await import('@capacitor/filesystem');
      // Directory.Media = MediaStore → cai na galeria (foto) ou Filmes (vídeo)
      // do aparelho, sem share sheet e sem permissão extra no Android 10+
      await Filesystem.writeFile({
        path: fileName, data: dataUrl.split(',')[1] || '',
        directory: Directory.Media, recursive: true
      });
      onDone?.(isVideo ? '🎬 Vídeo salvo nos Filmes' : '📸 Foto salva na galeria');
      return;
    } catch {}
  }
  try {
    const blob = await (await fetch(dataUrl)).blob();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = fileName;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  } catch { openExternal(dataUrl); }
}
function haversineKm(lat1, lng1, lat2, lng2) {
  const R = 6371, t = d => d * Math.PI / 180;
  const a = Math.sin(t(lat2 - lat1) / 2) ** 2 +
    Math.cos(t(lat1)) * Math.cos(t(lat2)) * Math.sin(t(lng2 - lng1) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}
function distLabel(km) {
  if (km < 0.05) return 'aqui do lado';
  if (km < 1) return `a ${Math.round(km * 1000)} m de você`;
  return `a ${km.toFixed(1)} km de você`;
}
// SQLite devolve 'YYYY-MM-DD HH:MM:SS', 'espaço'+'Z' é formato inválido e
// browsers de desktop retornam Invalid Date (NaN quebrava a barra de progresso)
function dbDate(s) { return new Date(String(s || '').replace(' ', 'T') + 'Z'); }

const STATUS_LABEL = {
  CANDIDATE: 'Aquecendo',
  LIVE: 'AO VIVO',
  COOLING: 'Esfriando',
  ENDED: 'Encerrado',
  ARCHIVED: 'Arquivado',
};
// festa LIVE com gente suficiente vira "No talo" no termômetro
const BOMBANDO_MIN = 10;
const REACTIONS = ['👍', '🔥', '❤️', '😂', '😮', '🥶', '😘', '🥵', '👀'];
const QUICK_REACTIONS = ['❤️', '😂', '🔥', '👏', '🙌', '😮'];
const FLIRT_LINES = [
  'esse look combinou demais com o rolê, quero te conhecer melhor',
  'tô sentindo uma conexão dançante entre a gente', 'bora sair dessa roda e tomar um drink?',
  'seu sorriso vale mais que o drop', 'bora dançar até o grave parar de vez?',
  'tô afim de te tirar pra dançar agora', 'e aí, bora dividir o mesmo groove?',
  'sua energia tá contagiante, bora curtir junto?', 'tô imaginando a gente no after, sem pressa',
  'bora trocar uma ideia depois do set? ☕', 'fica comigo nesse drop, depois a gente conversa',
  'tô afim de algo mais que só dançar com você', 'bora aproveitar a noite inteira juntos?',
  'sua companhia já animou minha noite, bora mais?', 'depois do último set, a noite ainda tem muito a dizer, bora ver?',
  'o rolê inteiro mexe, mas meu foco é você 😉', 'esse drop tem nome, e acho que o seu também. bora dançar?',
];

// guia rápido por tipo de rolê, pra explicar o app e usar o que cada um tem de essencial
const TYPE_TIPS = {
  festinha: ['Rolêzinho: quem chega depois entra por quem já tá dentro', '📍 marca onde tá rolando pra galera se achar', '🛡️ confirmação de encontro: prova de que você avisou alguém'],
  after: ['Alta madrugada: o 📍 vira seu ponto de reencontro', '📍 presença é automática, saiu do rolê, some do bate-papo', '🛡️ às 4h da manhã, confirmar com alguém é essencial'],
  openair: ['Evento grande ao ar livre: 📍 marca portão, palco ou camping', '🎲 prompts falam de lineup, água e visual', '🗳️ enquetes organizam a galera sem grito'],
  rave: ['Festival/rave: 📍 é o ponto de encontro oficial do grupo', '🎧 playlist do rolê define o clima, respeita o set', '🛡️ em multidão, confirmação de encontro salva'],
  eletrônica: ['Festa/balada: 📍 marca o ponto de encontro da galera', '🎧 o som do rolê define o clima, respeita o groove', '🛡️ confirmação de encontro: quem foi embora avisa alguém'],
  estudio: ['Sessão colaborativa: o set é construído em conjunto', '🎲 prompts falam de sample, BPM e reference track', '🛡️ confirmação de encontro: quem saiu da sessão avisa alguém'],
};

const NAME_COLORS = ['#f97316', '#22c55e', '#38bdf8', '#e879f9', '#facc15', '#fb7185', '#a78bfa', '#34d399'];
const nameColor = (id) => NAME_COLORS[[...(id || '')].reduce((a, c) => a + c.charCodeAt(0), 0) % NAME_COLORS.length];
// divisor de dia no chat: "Hoje" / "Ontem" / data curta
function dayLabel(ts) {
  const d = dbDate(ts), t = new Date();
  const y = new Date(t); y.setDate(t.getDate() - 1);
  if (d.toDateString() === t.toDateString()) return 'Hoje';
  if (d.toDateString() === y.toDateString()) return 'Ontem';
  return d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' }) + ' ' + d.toLocaleTimeString('pt-BR', { hour: '2-digit' });
}
const sameDay = (a, b) => dbDate(a).toDateString() === dbDate(b).toDateString();
// vibração ao receber mensagem, só faz algo no APK/Android; navegador ignora
function buzz(ms = 60) { try { navigator.vibrate?.(ms); } catch {} }
const msgAvatar = (m) => m.photo_url
  ? <img className="msg-avatar" src={m.photo_url} alt="" referrerPolicy="no-referrer" />
  : <>{m.avatar || (m.is_anon ? '🎭 ' : '')}</>;

let audioCtx = null;
function beep() {
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    // iOS mantém o AudioContext suspenso até gesto do usuário, tenta destravar sempre
    if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    const o = audioCtx.createOscillator();
    const g = audioCtx.createGain();
    o.frequency.value = 880; o.type = 'sine';
    g.gain.setValueAtTime(0.08, audioCtx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.25);
    o.connect(g); g.connect(audioCtx.destination);
    o.start(); o.stop(audioCtx.currentTime + 0.25);
  } catch {}
}

// chime de proximidade: dois tons ascendentes, som exclusivo de "tem alguém perto"
function chime() {
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    const t = audioCtx.currentTime;
    [660, 990].forEach((freq, i) => {
      const o = audioCtx.createOscillator();
      const g = audioCtx.createGain();
      o.frequency.value = freq; o.type = 'sine';
      const start = t + i * 0.18;
      g.gain.setValueAtTime(0.0001, start);
      g.gain.exponentialRampToValueAtTime(0.12, start + 0.03);
      g.gain.exponentialRampToValueAtTime(0.001, start + 0.35);
      o.connect(g); g.connect(audioCtx.destination);
      o.start(start); o.stop(start + 0.4);
    });
  } catch {}
}

// WebRTC da live: STUN + TURN público de último recurso - NAT simétrico de
// operadora (comum em 4G) só conecta via TURN
const RTC_CFG = {
  iceServers: [
    { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] },
    // TURN próprio (Metered free) - NAT simétrico de operadora quase sempre
    // precisa de TURN; o openrelay público é congestionado e caía muito
    { urls: ['turn:global.turn.metered.ca:80', 'turn:global.turn.metered.ca:443', 'turns:global.turn.metered.ca:443'],
      username: '2d1316fbc12e54fd110d6c6b', credential: 'qQLEjA6+AGh059Xk' },
    { urls: 'turn:openrelay.metered.ca:80', username: 'openrelayproject', credential: 'openrelayproject' },
    { urls: 'turn:openrelay.metered.ca:443', username: 'openrelayproject', credential: 'openrelayproject' },
    { urls: 'turns:openrelay.metered.ca:443', username: 'openrelayproject', credential: 'openrelayproject' },
  ]
};
// ICE servers podem vir do servidor (/api/config → env RTC_ICE_SERVERS) -
// permite plugar TURN próprio (ex: Metered grátis) sem rebuild do app
let _iceServers = null;
async function rtcIceServers() {
  if (_iceServers) return _iceServers;
  try {
    const r = await api('/config');
    if (Array.isArray(r.data?.rtcIceServers) && r.data.rtcIceServers.length)
      _iceServers = r.data.rtcIceServers;
  } catch {}
  return _iceServers || RTC_CFG.iceServers;
}

// enfileira candidatos ICE que chegam antes do remoteDescription estar pronto
function addIce(pc, cand) {
  if (!pc) return;
  if (cand && !pc.remoteDescription) { (pc._iceQ ||= []).push(new RTCIceCandidate(cand)); return; }
  if (cand) pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
  if (pc._iceQ?.length) {
    const q = pc._iceQ; pc._iceQ = [];
    q.forEach(c => pc.addIceCandidate(c).catch(() => {}));
  }
}

function liveAge(liveSince) {
  if (!liveSince) return '';
  const min = Math.max(0, (Date.now() - new Date(liveSince + 'Z').getTime()) / 60000);
  if (min < 1) return 'agora mesmo';
  if (min < 60) return `há ${Math.floor(min)}min`;
  const h = Math.floor(min / 60);
  return `há ${h}h${min % 60 >= 30 ? '30' : ''}`;
}

function parsePoll(m) {
  try { return JSON.parse(m.body); } catch { return null; }
}

// pin de localização: fica fixado no topo por 30s com barra de progresso,
// depois some sozinho (a mensagem continua no chat). A contagem usa o
// created_at da mensagem, todos veem a mesma janela de tempo.
const MEETUP_PIN_SECONDS = 30;
function MeetupBanner({ lm, pos }) {
  const [left, setLeft] = useState(MEETUP_PIN_SECONDS);
  useEffect(() => {
    const created = dbDate(lm.created_at).getTime();
    const tick = () => setLeft(Math.max(0, MEETUP_PIN_SECONDS - (Date.now() - created) / 1000));
    tick();
    const t = setInterval(tick, 250);
    return () => clearInterval(t);
  }, [lm.id, lm.created_at]);
  if (left <= 0) return null;
  let mp = null;
  try { mp = JSON.parse(lm.body); } catch {}
  if (!mp) return null;
  const d = pos ? distLabel(haversineKm(pos.lat, pos.lng, mp.lat, mp.lng)) : '';
  const url = `https://www.google.com/maps/search/?api=1&query=${mp.lat},${mp.lng}`;
  const pct = Math.round((left / MEETUP_PIN_SECONDS) * 100);
  return (
    <a className="meetup-banner" href={url} target="_blank" rel="noreferrer"
      onClick={ev => { ev.preventDefault(); openExternal(url); }}>
      <span className="meetup-pin">📍</span>
      <span className="meetup-banner-text">
        <b>{mp.label || 'Ponto de encontro'}</b>
        <small>{[lm.display_name ? `por ${lm.display_name}` : null, lm.from_far ? 'longe do rolê' : null, d || null].filter(Boolean).join(' · ')}</small>
        <span className="meetup-timer"><i style={{ width: pct + '%' }} /></span>
      </span>
      <span className="meetup-go">Ir ›</span>
    </a>
  );
}

export default function Party() {
  const { id } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  // guarda a tela atual pra volta do Premium (e do Stripe) retornar pro chat
  const openPremium = () => {
    // localStorage: sessionStorage zera quando o Android recria o WebView no checkout
    try { localStorage.setItem('agita_premium_from', location.pathname + location.search); } catch {}
    navigate('/premium');
  };
  const { user, openAuth } = useAuth();
  const [party, setParty] = useState(null);
  // dica "o rolê é o bate-papo": aparece 1x por rolê por aparelho -
  // explica o conceito sem ocupar o topo do bate-papo pra sempre
  const [showBpHint, setShowBpHint] = useState(false);
  useEffect(() => {
    if (!party?.id) return;
    let seen = new Set();
    try { seen = new Set(JSON.parse(localStorage.getItem('agita-bp-hint') || '[]')); } catch {}
    if (seen.has(party.id)) { setShowBpHint(false); return; }
    seen.add(party.id);
    try { localStorage.setItem('agita-bp-hint', JSON.stringify([...seen].slice(-200))); } catch {}
    setShowBpHint(true);
  }, [party?.id]);
  // dica única do botão Compartilhar: na primeira vez que entra num
  // bate-papo ativo, balão aponta o atalho por ~8s (some sozinho ou
  // quando compartilha). Uma vez por usuário, não por rolê.
  const [shareHint, setShareHint] = useState(false);
  useEffect(() => {
    if (!party?.id) return;
    const isActive = party.status !== 'ENDED' && party.status !== 'ARCHIVED';
    if (!isActive) return;
    let seen = false;
    try { seen = !!localStorage.getItem('agita-share-hint'); } catch {}
    if (seen) return;
    const t = setTimeout(() => setShareHint(true), 1400);
    return () => clearTimeout(t);
  }, [party?.id, party?.status]);
  useEffect(() => {
    if (!shareHint) return;
    const t = setTimeout(() => {
      setShareHint(false);
      try { localStorage.setItem('agita-share-hint', '1'); } catch {}
    }, 8000);
    return () => clearTimeout(t);
  }, [shareHint]);
  const dismissShareHint = () => {
    setShareHint(false);
    try { localStorage.setItem('agita-share-hint', '1'); } catch {}
  };
  const [messages, setMessages] = useState([]);
  const [people, setPeople] = useState(0);
  const [peopleList, setPeopleList] = useState([]);
  const [peopleOpen, setPeopleOpen] = useState(false);
  const [youHere, setYouHere] = useState(false);
  const [youParticipant, setYouParticipant] = useState(false); // check-in fresco, dentro ou fora do raio
  const [joinBlocked, setJoinBlocked] = useState(false); // saiu de propósito → auto-join bloqueado até entrar de novo
  const [chatFs, setChatFs] = useState(true); // bate-papo sempre abre em tela cheia; botão ⛶ sai
  const toggleFs = () => setChatFs(f => !f);
  // a classe vai no <body> porque topbar/banners moram no App.jsx,
  // fora da árvore do Party - cleanup garante que nunca vaza
  useEffect(() => {
    document.body.classList.toggle('chat-fs', chatFs);
    if (Capacitor.isNativePlatform()) {
      // no APK esconde também as barras do sistema (status/nav) - o CSS
      // só cobre o chrome do app. Cleanup restaura se sair do bate-papo
      SystemUi.set({ enabled: chatFs }).catch(() => {});
    }
    return () => {
      document.body.classList.remove('chat-fs');
      if (Capacitor.isNativePlatform()) SystemUi.set({ enabled: false }).catch(() => {});
    };
  }, [chatFs]);


  const [typingName, setTypingName] = useState(null);
  const [text, setText] = useState('');
  const [reactTo, setReactTo] = useState(null);
  const [replyTo, setReplyTo] = useState(null);
  const [view, setView] = useState('chat'); // chat | photos
  const [showPoll, setShowPoll] = useState(false);
  const [pollQ, setPollQ] = useState('');
  const [pollOpts, setPollOpts] = useState(['', '']);
  const [toast, setToast] = useState(null);
  const [mediator, setMediator] = useState(null);
  const [isMediator, setIsMediator] = useState(false);
  const [pinnedMsg, setPinnedMsg] = useState(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuAnchor, setMenuAnchor] = useState(null);
  const menuBtnRef = useRef(null);
  const menuRef = useRef(null);
  function toggleMenu() {
    if (menuOpen) { setMenuOpen(false); return; }
    const r = menuBtnRef.current?.getBoundingClientRect();
    setMenuAnchor(r ? { top: r.top, bottom: r.bottom, left: r.left, right: r.right } : null);
    setMenuOpen(true);
  }
  // posiciona o menu DEPOIS de renderizar, medindo o tamanho real -
  // assim ele sempre fica inteiro dentro da tela, nunca corta
  useLayoutEffect(() => {
    if (!menuOpen || !menuAnchor || !menuRef.current) return;
    const el = menuRef.current;
    const GAP = 8, EDGE = 8;
    const vw = window.innerWidth, vh = window.innerHeight;
    el.style.maxHeight = 'none'; // mede a altura total antes de limitar
    const h = el.offsetHeight;
    const spaceBelow = vh - menuAnchor.bottom - EDGE;
    const spaceAbove = menuAnchor.top - EDGE;
    const openUp = spaceBelow < h + GAP && spaceAbove > spaceBelow;
    const availH = Math.max(140, (openUp ? spaceAbove : spaceBelow) - GAP);
    const shownH = Math.min(h, availH);
    el.style.maxHeight = availH + 'px';
    let top = openUp ? menuAnchor.top - GAP - shownH : menuAnchor.bottom + GAP;
    top = Math.max(EDGE, Math.min(top, vh - EDGE - shownH));
    const w = el.offsetWidth;
    let left = menuAnchor.right - w;
    left = Math.max(EDGE, Math.min(left, vw - EDGE - w));
    el.style.top = top + 'px';
    el.style.left = left + 'px';
    el.style.right = 'auto';
    el.style.bottom = 'auto';
  }, [menuOpen, menuAnchor]);
  const [live, setLive] = useState(null); // {by, started, frame, is_me}
  const [liveFrame, setLiveFrame] = useState(null); // só p/ saber se tem frame (condicional)
  const liveFrameRef = useRef(null);  // frame mais recente, atualiza o <img> direto, sem re-render do bate-papo
  const liveImgRef = useRef(null);
  const [liveOpen, setLiveOpen] = useState(false);
  const [liveAsk, setLiveAsk] = useState(false); // confirma antes de começar a live
  const [liveWarnOff, setLiveWarnOff] = useState(null); // chave da live cujo aviso foi dispensado
  const rtcPeers = useRef(new Map());   // transmissor: viewerId -> RTCPeerConnection
  const myRtc = useRef(null);           // viewer: minha conexão com o transmissor
  const viewerStream = useRef(null);    // MediaStream montada track a track (replaceTrack não preenche e.streams)
  const [rtcStream, setRtcStream] = useState(null);
  const rtcStreamRef = useRef(null);   // callback ref estável lê daqui, evita reset do <video> a cada render
  const rtcMutedRef = useRef(true);
  const [rtcMuted, setRtcMuted] = useState(true); // começa mudo: autoplay só é liberado sem som (WebView/iOS)
  const [rtcState, setRtcState] = useState('');
  const [rtcDiag, setRtcDiag] = useState(''); // diagnóstico visível quando RTC falha
  const rtcVideoRef = useRef(null);
  const liveRef = useRef(null);
  useEffect(() => { liveRef.current = live; }, [live]);
  const [confirmReqs, setConfirmReqs] = useState([]);
  const [flirtInfo, setFlirtInfo] = useState({ count: 0, suitors: [], premium: false });
  const [showFlirts, setShowFlirts] = useState(false);
  const [rides, setRides] = useState([]);
  const [showRides, setShowRides] = useState(false);
  const [confirmFor, setConfirmFor] = useState(null);
  const [showMedia, setShowMedia] = useState(false);
  const [comods, setComods] = useState([]);
  const [mutes, setMutes] = useState([]);
  const [openReports, setOpenReports] = useState(0);
  const [bannedText, setBannedText] = useState('');
  const [personMenu, setPersonMenu] = useState(null);
  const [blockedIds, setBlockedIds] = useState(() => new Set());
  const [reportFor, setReportFor] = useState(null);
  const [reportReason, setReportReason] = useState('');
  const [dj, setDj] = useState(null); // {id, display_name, is_anon, avatar, link}
  const djRef = useRef(null);
  useEffect(() => { djRef.current = dj; }, [dj]);
  const [djLinkOpen, setDjLinkOpen] = useState(false);
  const [djLinkDraft, setDjLinkDraft] = useState('');
  const [djOpen, setDjOpen] = useState(false); // card do DJ expandido/recolhido
  const [flirtFor, setFlirtFor] = useState(null);
  const [flirtText, setFlirtText] = useState('');
  const [confirmAsk, setConfirmAsk] = useState(null); // {title, text, okText, danger, onOk}
  const [renameDraft, setRenameDraft] = useState(null); // string = modal aberto
  const [meetupDraft, setMeetupDraft] = useState(false);
  const [meetupLabel, setMeetupLabel] = useState('');
  const [rideDraft, setRideDraft] = useState(null);
  const [rideNote, setRideNote] = useState('');
  const [partyTypes, setPartyTypes] = useState({});
  const [showTypeInfo, setShowTypeInfo] = useState(false);
  const [incomingConfirm, setIncomingConfirm] = useState(null);
  const liveStream = useRef(null);
  const liveTimer = useRef(null);
  const camFacingRef = useRef('user'); // 'user' (frontal) | 'environment' (traseira)
  const videoRef = useRef(null);
  const [pos, setPos] = useState(null);
  const posRef = useRef(null);   // fix mais recente, heartbeat/geoFields leem daqui
  const posUiAt = useRef(0);     // throttle do setPos (loadParty não dispara a cada fix)
  const lastFixAt = useRef(0);   // timestamp do último fix, detecta GPS "morto" em silêncio
  const geoCtl = useRef({ restart: null }); // startWatch/clearWatch expostos p/ requestGeo e visibilitychange
  // posição atual vai junto nas chamadas que o servidor usa pra checar presença
  const geoFields = () => { const p = posRef.current || pos; return p ? { lat: p.lat, lng: p.lng, ...(typeof p.acc === 'number' ? { acc: p.acc } : {}) } : {}; };
  // telemetria do pipeline de GPS, diagnostica "demora pra localizar" no server
  const geoT0 = useRef(Date.now());
  function geoLog(event, extra) {
    api('/geo-log', { method: 'POST', body: JSON.stringify({ event, t: Date.now() - geoT0.current, ...extra }) }).catch(() => {});
  }
  const [geoState, setGeoState] = useState('pending'); // pending | ok | denied
  const [distance, setDistance] = useState(null);
  const [loadErr, setLoadErr] = useState(''); // último erro ao carregar a festa, visível na tela de loading
  const [atBottom, setAtBottom] = useState(true); // scroll do bate-papo colado embaixo → esconde o botão ↓
  const [joinFx, setJoinFx] = useState(false); // animação "você entrou no rolê"
  const joinFxDone = useRef(false);
  const chatRef = useRef(null);
  const liveChatRef = useRef(null); // overlay de comentários dentro da live (estilo Instagram)
  const atBottomRef = useRef(true); // espelho do state pro effect de scroll sem re-render
  const unreadFromId = useRef(0); // id da última msg lida, marcador "Novas mensagens" + contador do ↓
  const partyReady = useRef(false); // false enquanto a festa não carregou, drive do retry
  const autoJoined = useRef(false);
  const autoJoinedFar = useRef(false); // join "de longe" (evento/privado) já tentado
  const myPresenceRef = useRef(null); // último tier próprio visto, 'party:presence' dispara reload ao virar
  const lastCheckinTry = useRef(0);
  const bottomRef = useRef(null);
  const fileRef = useRef(null);
  const selfieRef = useRef(null);
  const coverRef = useRef(null);
  const socketRef = useRef(null);
  const seenIds = useRef(new Set());
  const lastMsgId = useRef(0);

  // câmera traseira: foco contínuo quando a API expõe (nitidez em movimento)
  async function widenRearCamera(stream) {
    try {
      const track = stream?.getVideoTracks?.()[0];
      if (!track) return;
      const caps = track.getCapabilities?.();
      if (caps?.focusMode?.includes?.('continuous')) {
        await track.applyConstraints({ focusMode: 'continuous' }).catch(() => {});
      }
    } catch {}
  }

  // ---------- live: transmissor único, frames ~1.5s ----------
  async function startLive() {
    // live é PRESENCIAL: só dentro do raio do rolê (mesma tolerância do
    // tooFar, raio + 200m + accuracy). Fora → aviso legal, sem transmitir
    if (party && pos && distance !== null) {
      const acc = Math.min((pos?.acc ?? posRef.current?.acc) || 0, 500);
      if (distance > (party.radius_m + 200 + acc)) {
        flash('📡 Você tá longe do rolê, live só transmite de dentro do rolê. Chega mais perto 🔴');
        return;
      }
    }
    try {
      const isRear = camFacingRef.current === 'environment';
      const videoCfg = { facingMode: camFacingRef.current, width: { ideal: isRear ? 1920 : 1280 }, height: { ideal: isRear ? 1080 : 720 }, frameRate: { ideal: 30 } };
      // no APK, abre a tela de permissão do Android pra câmera E microfone
      await requestNativeMediaPerms();
      // vídeo e áudio em pedidos separados: mic negado não derruba o vídeo
      // e vice-versa (o getUserMedia conjunto falhava inteiro por causa de um só)
      let vStream;
      try {
        vStream = await navigator.mediaDevices.getUserMedia({ video: videoCfg });
      } catch {
        vStream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } } });
      }
      const aStream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }).catch(() => null);
      if (!aStream) flash('🎤 Microfone bloqueado, a live vai sem som');
      const stream = new MediaStream([...vStream.getVideoTracks(), ...(aStream?.getAudioTracks() || [])]);
      if (isRear) widenRearCamera(vStream);
      liveStream.current = stream;
      const v = document.createElement('video');
      v.srcObject = stream; v.muted = true; v.playsInline = true;
      v.setAttribute('muted', ''); v.setAttribute('playsinline', ''); v.setAttribute('autoplay', '');
      // iOS Safari não decodifica frames de <video> fora do DOM, sem isso
      // videoWidth fica 0 e a live não gera nenhum frame JPEG de fallback
      v.style.cssText = 'position:fixed;left:-9999px;top:0;width:2px;height:2px;opacity:0;pointer-events:none';
      document.body.appendChild(v);
      videoRef.current = v;
      await v.play();
      const res = await api('/parties/' + id + '/live/start', { method: 'POST', body: JSON.stringify(geoFields()) });
      if (!res.ok) {
        stopLiveLocal();
        if (res.data?.premium) { openPremium(); return; }
        flash(res.data?.error || 'Não deu pra entrar ao vivo, tenta de novo');
        return;
      }
      setLive(l => ({
        ...(l || {}), is_me: true,
        // já preenche quem tá no palco, o chip não mostra "Alguém" no
        // intervalo até o socket/loadParty confirmar
        by: l?.by?.id ? l.by : { id: user?.id, display_name: user?.display_name, avatar: user?.avatar },
      }));
      // APK: foreground service mantém câmera + WebView acordados em background -
      // sem ela o Android congela o stream e a live "trava" pra todo mundo
      liveServiceStart();
      // se a câmera for suspensa pelo SO (mute) ou morrer (ended), avisa na hora
      const warnFrozen = () => flash('📷 Sua imagem congelou, mantém o app aberto na tela');
      stream.getTracks().forEach(t => { t.onmute = warnFrozen; t.onended = warnFrozen; });
      // JPEG fallback em vertical 9:16 (stories): canvas 360x640 com crop
      // cover no centro, viewers sem RTC já recebem o recorte pronto
      const canvas = document.createElement('canvas');
      canvas.width = 360; canvas.height = 640;
      const ctx = canvas.getContext('2d');
      let jpegTick = 0;
      let frameBusy = false; // iOS: POST de ~100KB pode demorar >500ms, sem a
      // trava as requests empilhavam, o server respondia 429 e frames se perdiam
      let lastJpeg = ''; // frame congelado (app em background) gera JPEG idêntico -
      // sem o dedup o server grava o mesmo frame parado e o recap herda a imagem
      liveTimer.current = setInterval(() => {
        if (frameBusy || !v.videoWidth) return;
        // câmera suspensa pelo SO (app em background sem FGS, economia de
        // bateria) ou track morta → não queima CPU codificando frame parado
        const vt = stream.getVideoTracks()[0];
        if (!vt || vt.readyState !== 'live' || vt.muted) return;
        // com WebRTC conectado, JPEG vira fallback p/ quem chegar depois -
        // 1 frame a cada ~2s basta e alivia a CPU do transmissor
        if (rtcPeers.current.size > 0 && ++jpegTick % 4 !== 0) return;
        const vw = v.videoWidth, vh = v.videoHeight;
        // cover: escala até cobrir o canvas todo e corta o excedente
        const scale = Math.max(canvas.width / vw, canvas.height / vh);
        const sw = canvas.width / scale, sh = canvas.height / scale;
        ctx.drawImage(v, (vw - sw) / 2, (vh - sh) / 2, sw, sh, 0, 0, canvas.width, canvas.height);
        const data = canvas.toDataURL('image/jpeg', 0.72);
        if (data === lastJpeg) return; // vídeo congelado, não envia frame repetido
        lastJpeg = data;
        frameBusy = true;
        api('/parties/' + id + '/live/frame', {
          method: 'POST',
          body: JSON.stringify({ data })
        }).catch(() => {}).finally(() => { frameBusy = false; });
      }, 400);
    } catch (e) {
      const denied = e?.name === 'NotAllowedError' || e?.name === 'SecurityError';
      flash(denied
        ? 'Câmera/microfone bloqueado, no Chrome clica no ícone de ajustes/cadeado na barra de endereço → Permissões → Câmera e Microfone → Permitir, e tenta de novo'
        : 'Câmera negada, libera a permissão e tenta de novo');
    }
  }
  function stopLiveLocal() {
    if (liveTimer.current) { clearInterval(liveTimer.current); liveTimer.current = null; }
    rtcPeers.current.forEach(pc => pc.close());
    rtcPeers.current.clear();
    liveStream.current?.getTracks().forEach(t => t.stop());
    liveStream.current = null;
    videoRef.current?.remove();
    videoRef.current = null;
    liveServiceStop();
  }
  // troca frontal/traseira: abre a outra câmera e faz swap da track de vídeo
  // no stream + em todos os peers RTC, a live e os viewers não caem
  async function flipCamera() {
    const next = camFacingRef.current === 'user' ? 'environment' : 'user';
    const old = liveStream.current;
    const oldVideo = old?.getVideoTracks?.()[0];
    const oldSet = oldVideo?.getSettings?.() || {};
    const isSameCam = t => {
      const s = t?.getSettings?.() || {};
      if (s.deviceId && oldSet.deviceId) return s.deviceId === oldSet.deviceId;
      return (s.facingMode || camFacingRef.current) === camFacingRef.current;
    };
    const openCam = async constraints => {
      const s = await navigator.mediaDevices.getUserMedia({ video: { ...constraints, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } }, audio: false });
      const t = s.getVideoTracks()[0];
      if (!t) { s.getTracks().forEach(x => x.stop()); throw new Error('no video track'); }
      return { stream: s, track: t };
    };
    try {
      if (Capacitor.isNativePlatform()) await CamPermission.request().catch(() => {});
      let got = null;
      // 1ª tentativa: facingMode, simples e funciona na maioria dos aparelhos
      try {
        const r = await openCam({ facingMode: next });
        if (!isSameCam(r.track)) got = r; else r.stream.getTracks().forEach(t => t.stop());
      } catch {}
      // 2ª tentativa: enumerar câmeras reais e pegar uma deviceId diferente da atual
      if (!got) {
        const curId = oldSet.deviceId;
        const cams = (await navigator.mediaDevices.enumerateDevices())
          .filter(d => d.kind === 'videoinput' && d.deviceId && d.deviceId !== curId);
        for (const c of cams.slice(0, 3)) {
          try {
            const r = await openCam({ deviceId: { exact: c.deviceId } });
            if (!isSameCam(r.track)) { got = r; break; }
            r.stream.getTracks().forEach(t => t.stop());
          } catch {}
        }
      }
      if (!got) throw new Error('same camera');
      const ns = got.stream, nv = got.track;
      if ((nv.getSettings?.().facingMode || next) === 'environment') widenRearCamera(ns);
      // mesma vigilância da câmera original: se o SO suspender a track nova, avisa
      nv.onmute = () => flash('📷 Sua imagem congelou, mantém o app aberto na tela');
      nv.onended = () => flash('📷 Sua imagem congelou, mantém o app aberto na tela');
      if (old) {
        if (oldVideo) old.removeTrack(oldVideo);
        old.addTrack(nv);
      } else {
        liveStream.current = new MediaStream([nv]);
      }
      rtcPeers.current.forEach(pc => pc.getSenders?.().forEach(s => {
        if (s.track?.kind === 'video') s.replaceTrack(nv).catch(() => {});
      }));
      oldVideo?.stop();
      // o deviceId pode não bater com facingMode, lê de volta o que a câmera reporta
      camFacingRef.current = nv.getSettings?.().facingMode || next;
    } catch {
      flash('Não achei a outra câmera nesse aparelho');
    }
  }

  // ---------- WebRTC mesh: viewers oferecem, transmissor responde ----------
  function rtcEmit(payload) {
    // garante que o server conhece o user antes do offer/answer, cobre o
    // caso do token (anon) ter sido criado depois do socket conectar
    const t = getToken();
    if (t) socketRef.current?.emit('auth', { token: t });
    socketRef.current?.emit('live:rtc', { party_id: id, ...payload });
  }
  function preferH264(transceiver) {
    try {
      const caps = RTCRtpSender.getCapabilities?.('video')?.codecs || [];
      // H264 primeiro: Safari/iOS não codifica VP8, com VP8 na frente a
      // live transmitida do iPhone negociava codec que o aparelho não
      // consegue enviar e o vídeo nunca fluía
      const order = ['video/H264', 'video/VP8', 'video/VP9', 'video/AV1'];
      const prefs = order.map(m => caps.find(c => c.mimeType.toLowerCase() === m.toLowerCase())).filter(Boolean);
      if (prefs.length) transceiver.setCodecPreferences(prefs);
    } catch {}
  }
  // transmissor: chegou offer de um viewer → cria peer e responde.
  // Padrão correto: setRemoteDescription PRIMEIRO, os transceivers que o offer
  // criou já existem; é só replaceTrack neles. addTransceiver antes do offer
  // cria m-lines que não casam e a mídia nunca flui.
  async function onRtcOffer(d) {
    // transmissor sem stream (reload, câmera morreu): live_by ficou órfão no
    // servidor, encerra pra todo mundo cair no fallback em vez de conectar vazio
    if (!liveStream.current) {
      rtcEmit({ to: d.from, type: 'rtc_error', reason: 'sem-stream' });
      api('/parties/' + id + '/live/stop', { method: 'POST', body: '{}' }).catch(() => {});
      setLive(null); setLiveFrame(null); liveFrameRef.current = null;
      return;
    }
    try {
      const pc = new RTCPeerConnection({ iceServers: await rtcIceServers() });
      rtcPeers.current.set(d.from, pc);
      pc.onicecandidate = e => { if (e.candidate) rtcEmit({ to: d.from, type: 'ice', candidate: e.candidate.toJSON() }); };
      pc.onconnectionstatechange = () => {
        // 'disconnected' é transitório (ICE pode se recuperar), só fecha em failed/closed
        if (['failed', 'closed'].includes(pc.connectionState)) {
          pc.close(); rtcPeers.current.delete(d.from);
        }
      };
      await pc.setRemoteDescription({ type: 'offer', sdp: d.sdp });
      const tracks = liveStream.current?.getTracks() || [];
      pc.getTransceivers().forEach(tr => {
        const kind = tr.receiver.track?.kind || tr.kind; // WebView antigo: kind do transceiver pode ser undefined
        const track = tracks.find(t => t.kind === kind);
        tr.direction = track ? 'sendonly' : 'inactive';
        if (track) {
          tr.sender.replaceTrack(track).catch(() => {});
          if (kind === 'video') {
            preferH264(tr);
            // bitrate estilo WhatsApp: até ~2.5Mbps, teto de 30fps no encoder
            try {
              const p = tr.sender.getParameters();
              p.encodings = p.encodings?.length ? p.encodings : [{}];
              p.encodings[0].maxBitrate = 2500000;
              p.encodings[0].maxFramerate = 30;
              tr.sender.setParameters(p).catch(() => {});
            } catch {}
          }
        }
      });
      await pc.setLocalDescription(await pc.createAnswer());
      addIce(pc, null); // flush de candidatos enfileirados
      rtcEmit({ to: d.from, type: 'answer', sdp: pc.localDescription.sdp });
      const dirs = pc.getTransceivers().map(t => `${t.receiver.track?.kind || t.kind}:${t.direction}/${t.currentDirection}`).join(' ');
      socketRef.current?.emit('live:rtc_diag', { party_id: id, state: 'answer-sent dirs=' + dirs });
    } catch {}
  }
  // viewer: entra ao vivo → cria peer recvonly e manda offer pro transmissor.
  // retenta se a conexão não establishing (offer pode se perder
  // se o socket ainda não tinha subido quando a live apareceu)
  function startRtcViewer() {
    const l = liveRef.current;
    // viewer só RECEBE, não precisa de mediaDevices (câmera/mic); exigir
    // isso impedia o RTC de sequer tentar em Safari/iOS onde a API falta
    if (myRtc.current || !l?.by?.id) return;
    let tries = 0;
    const attempt = async () => {
      const lv = liveRef.current;
      if (myRtc.current || !lv || lv.is_me || !lv.by?.id) return;
      if (typeof RTCPeerConnection === 'undefined') { setRtcDiag('navegador sem WebRTC'); return; }
      try {
        const pc = new RTCPeerConnection({ iceServers: await rtcIceServers() });
        myRtc.current = pc;
        pc.addTransceiver('video', { direction: 'recvonly' });
        pc.addTransceiver('audio', { direction: 'recvonly' });
        // replaceTrack no transmissor não associa stream, e.streams vem vazio.
        // Monta a MediaStream manualmente a partir de cada track recebida.
        viewerStream.current = new MediaStream();
        pc.ontrack = e => {
          socketRef.current?.emit('live:rtc_diag', { party_id: id, state: 'track:' + e.track.kind });
          if (e.track && viewerStream.current) {
            viewerStream.current.addTrack(e.track);
            setRtcStream(viewerStream.current);
          }
          // watchdog da track remota: se o transmissor congelar (app em
          // background, aba suspensa), a track para de produzir frames -
          // 'mute' por >8s ou 'ended' = RTC morto → cai pro fallback de
          // imagem e tenta reconectar, senão o vídeo fica congelado
          const tr = e.track;
          if (!tr) return;
          let muteT = null;
          const dropRtc = () => {
            if (muteT) { clearTimeout(muteT); muteT = null; }
            if (myRtc.current === pc) { try { pc.close(); } catch {} myRtc.current = null; }
            setRtcStream(null);
            setTimeout(() => { if (liveRef.current && !liveRef.current.is_me) startRtcViewer(); }, 3000);
          };
          tr.onunmute = () => { if (muteT) { clearTimeout(muteT); muteT = null; } };
          tr.onmute = () => {
            if (muteT) return;
            muteT = setTimeout(() => { muteT = null; if (tr.muted || tr.readyState === 'ended') dropRtc(); }, 8000);
          };
          tr.onended = dropRtc;
        };
        pc.onicecandidate = e => { if (e.candidate) rtcEmit({ to: lv.by.id, type: 'ice', candidate: e.candidate.toJSON() }); };
        const upd = () => {
          const s = pc.connectionState + '/' + pc.iceConnectionState;
          setRtcState(s);
          socketRef.current?.emit('live:rtc_diag', { party_id: id, state: s });
        };
        pc.oniceconnectionstatechange = upd;
        pc.onconnectionstatechange = () => {
          upd();
          if (['failed', 'closed'].includes(pc.connectionState)) {
            setRtcStream(null);
            if (myRtc.current === pc) myRtc.current = null;
            // reconecta sozinho, antes o viewer ficava no fallback pra sempre
            setTimeout(() => { if (liveRef.current && !liveRef.current.is_me) startRtcViewer(); }, 3000);
          }
        };
        pc.createOffer().then(async o => {
          await pc.setLocalDescription(o);
          addIce(pc, null);
          rtcEmit({ to: lv.by.id, type: 'offer', sdp: pc.localDescription.sdp });
        }).catch(e => setRtcDiag('offer: ' + (e?.message || e)));
        // ICE+TURN em 4G/operadora pode levar 10s+, antes o timeout de 4s
        // fechava conexão saudável ainda 'connecting' e desistia após 5
        // tentativas, jogando todo mundo pro fallback JPEG (~2fps)
        setTimeout(() => {
          if (myRtc.current === pc && pc.connectionState === 'failed') {
            pc.close(); myRtc.current = null;
            attempt();
          } else if (myRtc.current === pc && ['new', 'connecting'].includes(pc.connectionState) && ++tries < 3) {
            // 12s sem sair de 'new'/'connecting' = offer/answer se perdeu de
            // verdade, só aí fecha e tenta de novo
            pc.close(); myRtc.current = null;
            attempt();
          } else if (myRtc.current === pc && pc.connectionState === 'failed') {
            setRtcDiag('A conexão caiu, tenta de novo');
          }
        }, 12000);
      } catch {}
    };
    attempt();
  }
  function stopRtcViewer() {
    myRtc.current?.close();
    myRtc.current = null;
    viewerStream.current = null;
    setRtcStream(null);
    setRtcState('');
    setRtcDiag('');
  }
  useEffect(() => {
    const l = liveRef.current;
    if (l && !l.is_me && l.by?.id) startRtcViewer();
    else stopRtcViewer();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live?.by?.id, live?.is_me]);
  // segurança: se o estado diz que a live não é mais minha (evento perdido,
  // loadParty, etc.) mas o stream/timer continuam vivos, derruba o zumbi -
  // senão o client fica postando frames e o servidor acha que ainda tem live
  useEffect(() => {
    if (live && !live.is_me && liveStream.current) stopLiveLocal();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live?.is_me]);
  useEffect(() => {
    rtcStreamRef.current = rtcStream;
    rtcMutedRef.current = rtcMuted;
    const v = rtcVideoRef.current;
    if (v && rtcStream) {
      if (v.srcObject !== rtcStream) v.srcObject = rtcStream;
      v.muted = rtcMuted; // React não aplica muted de forma confiável, seta a propriedade direto
      v.play().catch(() => setTimeout(() => v.play().catch(() => {}), 600));
    }
  }, [rtcStream, rtcMuted]);
  // refs estáveis: identidade constante entre renders → React não desanexa/reattacha
  // o <video>/<img> a cada mensagem do bate-papo (causava piscadas no vídeo da live)
  const attachRtcVideo = useCallback(el => {
    rtcVideoRef.current = el;
    const s = rtcStreamRef.current;
    if (el && s) {
      el.srcObject = s; el.muted = rtcMutedRef.current;
      el.play().catch(() => setTimeout(() => el.play().catch(() => {}), 600));
    }
  }, []);
  const attachLiveImg = useCallback(el => {
    liveImgRef.current = el;
    if (el && liveFrameRef.current) el.src = liveFrameRef.current;
  }, []);
  const attachSelfPreview = useCallback(el => {
    if (el && liveStream.current && el.srcObject !== liveStream.current) {
      el.srcObject = liveStream.current; el.muted = true; el.play().catch(() => {});
    }
  }, []);
  useEffect(() => () => { stopRtcViewer(); rtcPeers.current.forEach(pc => pc.close()); rtcPeers.current.clear(); }, []);
  async function stopLive() {
    stopLiveLocal();
    await api('/parties/' + id + '/live/stop', { method: 'POST', body: '{}' }).catch(() => {});
    setLive(null); setLiveFrame(null); liveFrameRef.current = null;
    loadParty(pos?.lat, pos?.lng);
  }
  useEffect(() => () => stopLiveLocal(), []);

  // ---------- "shazam" da festa: grava ~7s do mic e a IA identifica a música ----------
  function wavEncode(pcm, sampleRate) {
    const buf = new ArrayBuffer(44 + pcm.length * 2);
    const v = new DataView(buf);
    const ws = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    ws(0, 'RIFF'); v.setUint32(4, 36 + pcm.length * 2, true); ws(8, 'WAVEfmt ');
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * 2, true);
    v.setUint16(32, 2, true); v.setUint16(34, 16, true); ws(36, 'data');
    v.setUint32(40, pcm.length * 2, true);
    for (let i = 0; i < pcm.length; i++) {
      const s = Math.max(-1, Math.min(1, pcm[i]));
      v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7FFF, true);
    }
    return buf;
  }
  function b64encode(buf) {
    const bytes = new Uint8Array(buf);
    let s = '';
    for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return btoa(s);
  }
  // ---------- mensagem de voz ----------
  const [voice, setVoice] = useState(null); // { secs }
  const [playingVoice, setPlayingVoice] = useState(null);
  const voiceRec = useRef(null), voiceStream = useRef(null), voiceChunks = useRef([]);
  const voiceStart = useRef(0), voiceTimer = useRef(null), voiceAudio = useRef(null);
  const fmtDur = s => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

  async function startVoice() {
    if (voiceRec.current) return;
    let stream;
    try {
      stream = await ensureMic();
    } catch (e) {
      flash(micErrorMsg(e));
      return;
    }
    try {
      if (typeof MediaRecorder === 'undefined') throw new Error('no_mr');
      // mp4 primeiro: iPhone grava e toca nativamente; Chrome moderno também grava mp4.
      // webm/ogg ficam de fallback, o servidor transcodifica pra mp4 de qualquer jeito.
      const mime = MediaRecorder.isTypeSupported('audio/mp4') ? 'audio/mp4'
        : MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus'
        : MediaRecorder.isTypeSupported('audio/webm') ? 'audio/webm'
        : MediaRecorder.isTypeSupported('audio/ogg;codecs=opus') ? 'audio/ogg;codecs=opus' : '';
      const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      voiceChunks.current = [];
      rec.ondataavailable = e => { if (e.data?.size) voiceChunks.current.push(e.data); };
      voiceStream.current = stream;
      voiceStart.current = Date.now();
      rec.start(250);
      voiceRec.current = rec;
      setVoice({ secs: 0 });
      voiceTimer.current = setInterval(() => {
        const s = Math.floor((Date.now() - voiceStart.current) / 1000);
        setVoice(v => (v ? { secs: s } : v));
        if (s >= 60) stopVoice(true);
      }, 500);
    } catch (e) {
      stream?.getTracks().forEach(t => t.stop());
      flash(e?.message === 'no_mr' ? '🎤 Esse navegador não grava áudio' : '🎤 Não consegui iniciar a gravação');
    }
  }

  function stopVoice(send) {
    const rec = voiceRec.current;
    if (!rec) return;
    if (voiceTimer.current) { clearInterval(voiceTimer.current); voiceTimer.current = null; }
    const secs = Math.max(1, Math.round((Date.now() - voiceStart.current) / 1000));
    const mime = rec.mimeType || 'audio/mp4';
    rec.onstop = async () => {
      voiceStream.current?.getTracks().forEach(t => t.stop());
      voiceStream.current = null;
      voiceRec.current = null;
      setVoice(null);
      const blob = new Blob(voiceChunks.current, { type: mime });
      voiceChunks.current = [];
      if (!send || blob.size < 400) return;
      try {
        const dataUrl = 'data:' + mime + ';base64,' + b64encode(await blob.arrayBuffer());
        const res = await api('/parties/' + id + '/messages', {
          method: 'POST',
          body: JSON.stringify({ kind: 'voice', body: JSON.stringify({ a: dataUrl, d: Math.min(secs, 60) }), ...geoFields() })
        });
        if (res.ok && res.data?.message) {
          setMessages(m => m.some(x => x.id === res.data.message.id) ? m : [...m, res.data.message]);
          seenIds.current.add(res.data.message.id);
        } else flash(res.data?.error || 'Erro ao enviar áudio');
      } catch { flash('Erro ao enviar áudio'); }
    };
    try { rec.stop(); } catch { rec.onstop?.(); }
  }

  function playVoice(src, mid) {
    if (voiceAudio.current) {
      const wasSame = playingVoice === mid;
      voiceAudio.current.pause();
      voiceAudio.current = null;
      setPlayingVoice(null);
      if (wasSame) return;
    }
    const a = new Audio(src);
    voiceAudio.current = a;
    setPlayingVoice(mid);
    a.onended = a.onerror = () => { if (voiceAudio.current === a) { voiceAudio.current = null; setPlayingVoice(null); } };
    a.play().catch(() => { voiceAudio.current = null; setPlayingVoice(null); });
  }

  useEffect(() => () => {
    if (voiceTimer.current) clearInterval(voiceTimer.current);
    voiceAudio.current?.pause();
    voiceStream.current?.getTracks().forEach(t => t.stop());
    try { voiceRec.current?.stop(); } catch {}
  }, []);

  // ---------- confirmação de encontro (segurança) ----------
  function openPerson(m, ev) {
    ev?.stopPropagation();
    if (!m.user_id || m.user_id === user?.id || m.kind === 'system') {
      if (m.user_id === user?.id) flash('😉 Esse é você, toca em outra pessoa');
      return;
    }
    setPersonMenu({
      id: m.user_id, display_name: m.display_name, photo_url: m.photo_url,
      avatar: m.avatar, is_anon: m.is_anon,
    });
  }

  // bloqueios: esconde mensagens em tempo real (o GET do histórico já filtra no server)
  useEffect(() => {
    api('/blocks').then(r => {
      if (!r.ok) return;
      setBlockedIds(new Set([...(r.data.blocked || []), ...(r.data.blockers || [])]));
    }).catch(() => {});
  }, [user?.id]);

  async function toggleBlock(p) {
    const res = await api('/block', { method: 'POST', body: JSON.stringify({ user_id: p.id }) });
    if (!res.ok) { flash(res.data?.error || 'Erro'); return; }
    setBlockedIds(s => {
      const n = new Set(s);
      // bloqueado some das duas listas, não sei se agora eu bloqueio ou ele me bloqueia,
      // então atualizo pelo retorno do server na próxima carga; aqui só escondo na hora
      n.add(p.id);
      return n;
    });
    flash(res.data.blocked ? `🚫 ${p.display_name || 'A pessoa'} bloqueada, some do bate-papo` : `✅ ${p.display_name || 'A pessoa'} desbloqueada`);
    setPersonMenu(null);
    api('/blocks').then(r => {
      if (r.ok) setBlockedIds(new Set([...(r.data.blocked || []), ...(r.data.blockers || [])]));
    }).catch(() => {});
  }

  async function sendReport() {
    if (!reportFor) return;
    const res = await api('/report', {
      method: 'POST',
      body: JSON.stringify({ user_id: reportFor.id, party_id: id, reason: reportReason.trim() })
    });
    setReportFor(null); setReportReason('');
    flash(res.ok ? '🚩 Denúncia enviada, o mediador foi avisado' : (res.data?.error || 'Erro'));
  }
  function sendMeetup() {
    if (!pos) return flash('📍 Ativa a localização pra marcar o ponto de encontro');
    setMeetupLabel(''); setMeetupDraft(d => !d);
  }
  function submitMeetup() {
    if (!pos) return;
    const label = meetupLabel.trim() || 'Ponto de encontro';
    setMeetupDraft(false);
    api('/parties/' + id + '/messages', {
      method: 'POST',
      body: JSON.stringify({ kind: 'meetup', body: JSON.stringify({ lat: pos.lat, lng: pos.lng, label }), ...geoFields() })
    }).then(r => {
      if (r.ok && r.data?.message) {
        setMessages(m => m.some(x => x.id === r.data.message.id) ? m : [...m, r.data.message]);
      } else flash(r.data?.error || 'Erro');
    });
  }

  function sendFlirt(p, customText) {
    if (user?.is_anon) { openAuth(); return; }
    const line = (customText || '').trim().slice(0, 140) || FLIRT_LINES[Math.floor(Math.random() * FLIRT_LINES.length)];
    api('/parties/' + id + '/messages', {
      method: 'POST',
      body: JSON.stringify({ kind: 'flirt', body: JSON.stringify({ t: p.id, n: p.display_name, line }), ...geoFields() })
    }).then(r => {
      if (r.ok && r.data?.message) {
        seenIds.current.add(r.data.message.id);
        setMessages(m => m.some(x => x.id === r.data.message.id) ? m : [...m, r.data.message]);
        flash(r.data?.flirt_target_premium
          ? `😘 Cantada enviada pra ${p.display_name || 'a pessoa'}, já pode ver sua mensagem! 💌`
          : `😘 Cantada enviada pra ${p.display_name || 'a pessoa'}! Se for Premium, vê quem foi e a sua mensagem`);
      } else flash(r.data?.error || 'Erro');
    });
    setFlirtFor(null); setFlirtText('');
  }

  // ---------- DJ do rolê ----------
  function setPartyDj(target) {
    const removing = dj?.id === target.id;
    if (removing) {
      setConfirmAsk({
        title: '🎧 Remover artista',
        text: `Tirar ${target.display_name || 'a pessoa'} do posto de artista?`,
        okText: 'Remover',
        danger: true,
        onOk: () => setPartyDjNow(target.id, true, target.display_name)
      });
      return;
    }
    setPartyDjNow(target.id, false, target.display_name);
  }
  async function setPartyDjNow(userId, removing, name) {
    const res = await api('/parties/' + id + '/dj', {
      method: 'POST', body: JSON.stringify({ user_id: removing ? '' : userId })
    });
    flash(res.ok
      ? (removing ? `🎧 ${name} deixou de ser artista` : `🎧 ${name} agora é o artista do rolê!`)
      : (res.data?.error || 'Erro'));
  }
  async function saveDjLink() {
    const res = await api('/parties/' + id + '/dj/link', {
      method: 'POST', body: JSON.stringify({ url: djLinkDraft.trim() })
    });
    if (res.ok) { setDjLinkOpen(false); flash(djLinkDraft.trim() ? '🎧 Link do artista atualizado!' : '🎧 Link removido'); }
    else flash(res.data?.error || 'Erro');
  }
  function djLinkLabel(url) {
    try {
      const h = new URL(url).hostname.replace(/^www\./, '');
      if (h.includes('spotify')) return 'Spotify';
      if (h.includes('youtube') || h.includes('youtu.be')) return 'YouTube';
      if (h.includes('soundcloud')) return 'SoundCloud';
      if (h.includes('instagram')) return 'Instagram';
      if (h.includes('tiktok')) return 'TikTok';
      return h;
    } catch { return 'link'; }
  }

  async function askConfirm(target, chat) {
    const res = await api('/parties/' + id + '/confirm', {
      method: 'POST',
      body: JSON.stringify({ target_id: target.id, chat })
    });
    setConfirmFor(null);
    flash(res.ok ? `🛡️ Pedido enviado pra ${target.display_name}` : (res.data?.error || 'Erro'));
  }
  async function answerConfirm(accept) {
    const res = await api('/parties/' + id + '/confirm/' + incomingConfirm.request_id, {
      method: 'POST', body: JSON.stringify({ accept })
    });
    setIncomingConfirm(null);
    if (res.ok && accept) flash('✅ Confirmação registrada!');
  }

  const flash = (m) => {
    // APK: NADA de mensagem dentro do app, tudo vai pra barra de notificações.
    // Navegador: toast dentro do app.
    if (Capacitor.isNativePlatform()) {
      import('@capacitor/local-notifications').then(({ LocalNotifications }) =>
        LocalNotifications.schedule({ notifications: [{
          id: (Date.now() + Math.floor(Math.random() * 1000)) % 2147483647,
          title: 'Agita', body: String(m).slice(0, 180),
          channelId: 'agita', smallIcon: 'ic_notification'
        }] })
      ).catch(() => {});
      return;
    }
    setToast(m); setTimeout(() => setToast(null), 3000);
  };

  function fetchFlirts() {
    api('/parties/' + id + '/flirts').then(r => {
      if (r.ok) setFlirtInfo({ count: r.data.count || 0, suitors: r.data.suitors || [], premium: !!r.data.premium });
    }).catch(() => {});
  }

  function fetchRides() {
    api('/parties/' + id + '/rides').then(r => {
      if (r.ok) setRides(r.data.rides || []);
    }).catch(() => {});
  }

  async function postRide(direction, note) {
    const res = await api('/parties/' + id + '/rides', {
      method: 'POST', body: JSON.stringify({ direction, note: (note || '').trim() })
    });
    if (res.ok) { setRides(res.data.rides || []); setRideDraft(null); setRideNote(''); flash(direction === 'offer' ? '🛻 Carona publicada!' : '🛻 Pedido de carona no ar!'); }
    else if (res.data?.premium) openPremium();
    else flash(res.data?.error || 'Erro');
  }

  async function callRide(r) {
    const res = await api(`/parties/${id}/rides/${r.id}/call`, { method: 'POST', body: '{}' });
    if (res.ok) { setShowRides(false); flash(`🛻 Chamei ${r.display_name || 'a pessoa'} pra combinar carona!`); }
    else if (res.data?.premium) { flash('💎 Chamar carona é recurso premium'); openPremium(); }
    else if (res.data?.login) openAuth();
    else flash(res.data?.error || 'Erro ao chamar');
  }

  // "📍 Combinar": manda a localização atual pro chat como ponto de encontro
  async function combineRide(otherName) {
    if (!pos) return flash('📍 Ativa a localização pra combinar o ponto');
    const res = await api('/parties/' + id + '/messages', {
      method: 'POST',
      body: JSON.stringify({ kind: 'meetup', body: JSON.stringify({ lat: pos.lat, lng: pos.lng, label: `🛻 Carona: encontrar ${otherName || 'a pessoa'}` }), ...geoFields() })
    });
    if (res.ok && res.data?.message) {
      seenIds.current.add(res.data.message.id);
      setMessages(m => m.some(x => x.id === res.data.message.id) ? m : [...m, res.data.message]);
      setShowRides(false);
      flash('📍 Localização enviada, se acham por aí!');
    } else flash(res.data?.error || 'Erro');
  }

  async function respondCall(cid, accept) {
    const res = await api(`/parties/${id}/rides/calls/${cid}/respond`, {
      method: 'POST', body: JSON.stringify({ accept })
    });
    if (res.ok) flash(accept ? '🤝 Combinado! Se encontram no rolê.' : 'Chamada recusada.');
    else flash(res.data?.error || 'Erro');
  }

  async function closeRide(rid, done) {
    const res = await api(`/parties/${id}/rides/${rid}/close`, {
      method: 'POST', body: JSON.stringify({ status: done ? 'done' : 'cancelled' })
    });
    if (res.ok) setRides(res.data.rides || []);
    else flash(res.data?.error || 'Erro');
  }

  // "Desfazer combinado": rollback, some a carona dos dois lados e libera tudo
  async function uncombineRide() {
    const res = await api(`/parties/${id}/rides/uncombine`, { method: 'POST', body: '{}' });
    if (res.ok) { setRides(res.data.rides || []); flash('🛻 Combinação desfeita, carona liberada de novo!'); }
    else flash(res.data?.error || 'Erro');
  }

  function openMedia() {
    setBannedText((party?.banned_words || []).join(', '));
    api('/parties/' + id + '/comods').then(r => {
      if (r.ok) setComods(r.data.comods || []);
    }).catch(() => {});
    refreshMutes();
    loadParty(); // atualiza open_reports também
    setShowMedia(true);
  }

  async function inviteComod(p) {
    const res = await api('/parties/' + id + '/comods', {
      method: 'POST', body: JSON.stringify({ user_id: p.id })
    });
    if (res.ok) { setComods(c => [...c, { id: p.id, display_name: p.display_name, avatar: p.avatar, is_anon: p.is_anon }]); flash('👥 ' + (p.display_name || 'Alguém') + ' agora é da mídia!'); }
    else if (res.data?.premium) openPremium();
    else flash(res.data?.error || 'Erro');
  }

  async function removeComod(uid) {
    const res = await api(`/parties/${id}/comods/${uid}`, { method: 'DELETE' });
    if (res.ok) setComods(c => c.filter(x => x.id !== uid));
    else flash(res.data?.error || 'Erro');
  }

  async function saveBanned() {
    const words = bannedText.split(',').map(w => w.trim()).filter(Boolean);
    const res = await api('/parties/' + id + '/banned-words', {
      method: 'POST', body: JSON.stringify({ words })
    });
    if (res.ok) {
      setParty(p => ({ ...p, banned_words: res.data.words || [] }));
      flash(words.length ? '🚫 Filtro atualizado!' : '🚫 Filtro liberado');
    }
    else if (res.data?.premium) openPremium();
    else flash(res.data?.error || 'Erro');
  }

  async function muteUser(uid) {
    const res = await api(`/parties/${id}/mutes`, {
      method: 'POST', body: JSON.stringify({ user_id: uid })
    });
    if (res.ok) {
      setMutes(m => [{ user_id: uid, muted_by: user?.id, display_name: personMenu?.display_name, is_anon: personMenu?.is_anon, avatar: personMenu?.avatar, created_at: new Date().toISOString() }, ...m.filter(x => x.user_id !== uid)]);
      flash('🔇 Silenciado nesse rolê');
    } else flash(res.data?.error || 'Erro');
    setPersonMenu(null);
  }
  async function unmuteUser(uid) {
    const res = await api(`/parties/${id}/mutes/${uid}`, { method: 'DELETE' });
    if (res.ok) {
      setMutes(m => m.filter(x => x.user_id !== uid));
      flash('🔊 Pessoa reativada');
    } else flash(res.data?.error || 'Erro');
    setPersonMenu(null);
  }
  async function refreshMutes() {
    const res = await api(`/parties/${id}/mutes`);
    if (res.ok) setMutes(res.data.mutes || []);
  }

  function loadParty(lat, lng, acc) {
    // acc vem do fix atual (posRef), cobre todos os call sites que só
    // passam lat/lng; acc explícito só quando difere (ex.: fix antigo)
    const a = (typeof acc === 'number') ? acc : posRef.current?.acc;
    let q = (lat && lng) ? `?lat=${lat}&lng=${lng}` : '';
    if (q && typeof a === 'number') q += `&acc=${Math.round(a)}`;
    api('/parties/' + id + q).then(r => {
      if (r.ok) {
        // bate-papo encerrado/arquivado → home + aviso, a não ser que tenha
        // vindo do Arquivo (?resumo=1) pra rever o recap
        const ended = ['ENDED', 'ARCHIVED'].includes(r.data.party.status);
        const fromArchive = new URLSearchParams(window.location.search).get('resumo') === '1';
        if (ended && !fromArchive) {
          try { sessionStorage.setItem('agita_party_gone', '1'); } catch {}
          navigate('/');
          return;
        }
        partyReady.current = true;
        setLoadErr('');
        setParty(r.data.party);
        // momento "uau" do app: festa carregou → animação de entrada (1x por visita)
        if (!joinFxDone.current) { joinFxDone.current = true; setJoinFx(true); setTimeout(() => setJoinFx(false), 2400); }
        setPeople(r.data.people_here);
        setYouHere(r.data.you_are_here);
        setYouParticipant(!!r.data.you_participant);
        if (r.data.you_participant) setJoinBlocked(false);
        setPeopleList(r.data.people_list || []);
        myPresenceRef.current = (r.data.people_list || []).find(p => p.id === user?.id)?.presence ?? null;
        setMediator(r.data.mediator || null);
        setIsMediator(!!r.data.is_mediator);
        setMutes(r.data.mutes || []);
        setOpenReports(r.data.open_reports || 0);
        setPinnedMsg(r.data.pinned_message || null);
        setLive(r.data.live || null);
        setDj(r.data.dj || null);
        if (r.data.live?.frame) { liveFrameRef.current = r.data.live.frame; setLiveFrame(r.data.live.frame); }
        setConfirmReqs(r.data.confirm_reqs || []);
        fetchFlirts();
        fetchRides();
        if (r.data.distance_m != null) setDistance(r.data.distance_m);
        // auto check-in: dentro do raio e festa ativa → presença confirmada sozinha
        // se falhar (GPS ainda carregando, leitura torta), tenta de novo a cada 15s
        const active = !['ENDED', 'ARCHIVED'].includes(r.data.party.status);
        if (active && r.data.within_radius === true && !r.data.you_are_here && !autoJoined.current
            && Date.now() - lastCheckinTry.current > 15000) {
          autoJoined.current = true;
          lastCheckinTry.current = Date.now();
          api('/checkin', {
            method: 'POST',
            body: JSON.stringify({ party_id: id, lat, lng, acc: typeof a === 'number' ? a : undefined, install_id: getInstallId(), auto: true })
          }).then(cr => {
            geoLog('checkin', { ok: !!cr.ok, err: cr.data?.error || null });
            if (cr.ok && cr.data?.rejoin_blocked) setJoinBlocked(true);
            else if (cr.ok) { setYouHere(true); setYouParticipant(true); setPeople(cr.data.people_here); }
            else autoJoined.current = false; // libera nova tentativa no próximo load
          }).catch(() => { autoJoined.current = false; });
        }
        // join "de longe": QUALQUER bate-papo aceita participante sem
        // prova de presença, entrar na conversa = virar participante na
        // hora (a posição real fica gravada e aparece como "longe desse
        // rolê"). Antes só evento/privada; rolê orgânico de longe ficava
        // só "visitante" e nunca aparecia nos chips
        else if (active && !r.data.you_participant && !autoJoinedFar.current
            && Date.now() - lastCheckinTry.current > 15000) {
          autoJoinedFar.current = true;
          lastCheckinTry.current = Date.now();
          api('/checkin', {
            method: 'POST',
            body: JSON.stringify({
              party_id: id, install_id: getInstallId(), auto: true,
              ...(lat && lng ? { lat, lng, acc: typeof a === 'number' ? a : undefined } : {})
            })
          }).then(cr => {
            if (cr.ok && cr.data?.rejoin_blocked) setJoinBlocked(true);
            else if (cr.ok) { setYouParticipant(true); setPeople(cr.data.people_here); }
            else autoJoinedFar.current = false;
          }).catch(() => { autoJoinedFar.current = false; });
        }
      } else if (r.status === 404) {
        // bate-papo não existe mais → home + aviso (a Home lê a flag no mount)
        try { sessionStorage.setItem('agita_party_gone', '1'); } catch {}
        navigate('/');
      }
      else {
        // 401/rede/outros erros: mostra na tela e tenta de novo no próximo load/poll
        setLoadErr('HTTP ' + r.status + (r.data?.error ? ', ' + r.data.error : ''));
        partyReady.current = false;
        console.warn('loadParty falhou:', r.status, r.data);
      }
    }).catch(e => { partyReady.current = false; setLoadErr('rede: ' + (e?.message || e)); console.warn('loadParty erro', e); });
  }

  // depois do login Google/Apple: check-in imediato na nova conta → mediador vale na hora
  const lastUserId = useRef(user?.id);
  useEffect(() => {
    if (user?.id && user.id !== lastUserId.current && pos) {
      lastUserId.current = user.id;
      autoJoined.current = false;
      api('/checkin', { method: 'POST', body: JSON.stringify({ party_id: id, lat: pos.lat, lng: pos.lng, acc: pos.acc ?? undefined, install_id: getInstallId() }) })
        .then(cr => {
          if (cr.ok) { setYouHere(true); setYouParticipant(true); setPeople(cr.data.people_here); }
          loadParty(pos.lat, pos.lng);
        })
        .catch(() => loadParty(pos.lat, pos.lng));
    } else if (user?.id && user.id !== lastUserId.current) {
      lastUserId.current = user.id;
    }
  }, [user?.id]);

  // toda posição nova passa por aqui: cache + refs sempre frescos; setPos
  // (que dispara loadParty) só quando anda >30m ou passam 30s
  function applyGeoFix(lat, lng, acc) {
    const prev = posRef.current;
    posRef.current = { lat, lng, acc: typeof acc === 'number' ? acc : null };
    lastFixAt.current = Date.now();
    saveGeo(lat, lng, acc);
    setGeoState('ok');
    geoLog('fix', { acc: typeof acc === 'number' ? Math.round(acc) : null, hadPrev: !!prev });
    const moved = !prev || haversineKm(prev.lat, prev.lng, lat, lng) > 0.03;
    if (moved || Date.now() - posUiAt.current > 30000) {
      posUiAt.current = Date.now();
      setPos({ lat, lng, acc: posRef.current.acc });
    }
  }

  // tentativa única de GPS, usada pelo banner e como reforço do watch
  function attemptGeoNow() {
    const ok = p => { if (p?.coords) applyGeoFix(p.coords.latitude, p.coords.longitude, p.coords.accuracy); };
    const fail = e => { if (e?.code === 1) setGeoState('denied'); };
    if (window.Capacitor?.isNativePlatform?.()) {
      setGeoState(s => (s === 'ok' ? s : 'pending'));
      requestNativeGeoPermission(); // dispara o diálogo nativo (compartilhado c/ Home)
      import('@capacitor/geolocation').then(({ Geolocation }) =>
        // baixa precisão primeiro: fix quase instantâneo via rede/Wi-Fi (e o
        // maximumAge generoso devolve a posição em cache do SO na hora);
        // o watch de alta precisão refina depois
        Geolocation.getCurrentPosition({ enableHighAccuracy: false, maximumAge: 300000, timeout: 8000 }).then(ok).catch(fail)
      ).catch(fail);
      return;
    }
    if (!navigator.geolocation) { setGeoState('denied'); return; }
    navigator.geolocation.getCurrentPosition(ok, fail, { enableHighAccuracy: false, maximumAge: 300000, timeout: 8000 });
  }

  // pede localização, no app nativo usa o plugin Capacitor (o navigator.geolocation
  // do WKWebView no iOS não dispara a permissão nativa); na web usa o browser
  function requestGeo() {
    // cache de QUALQUER idade pinta a posição na hora, o fix fresco do GPS
    // refina segundos depois. Antes era só <5min: cache velho = chat ficava
    // "Localizando..." por até 1min esperando o 1º fix real do GPS.
    const cached = getGeo(86400000);
    geoLog('cache', cached ? { ageS: Math.round((Date.now() - (cached.ts || 0)) / 1000), acc: cached.acc } : { hit: false });
    if (cached && !posRef.current) applyGeoFix(cached.lat, cached.lng, cached.acc);
    // restart completo: sobe watch novo + fix rápido, não basta o getCurrent
    //Position, que morre junto se o watch tiver sido morto pelo SO
    if (geoCtl.current.restart) geoCtl.current.restart();
    else attemptGeoNow();
  }

  // GPS contínuo, se perder o sinal, retenta a cada 5s PRA SEMPRE enquanto o
  // chat estiver aberto. Antes era um getCurrentPosition único: uma falha e o
  // chat ficava "sem localização" até o usuário tocar no banner.
  useEffect(() => {
    let alive = true;
    let retryTimer = null;
    let watchGen = 0;
    const watchIds = new Set(); // TODOS os watches vivos, antes era 1 id e
    // watches sobrepostos vazavam (id sobrescrito, watch zumbi comendo GPS)
    const isNative = () => !!window.Capacitor?.isNativePlatform?.();
    const geoWaitStart = Date.now(); // p/ escalar o pending mesmo sem nunca ter fix
    const clearWatch = () => {
      watchGen++; // invalida callbacks pendentes dos watches mortos já
      const ids = [...watchIds]; watchIds.clear();
      for (const id of ids) {
        try {
          if (isNative()) import('@capacitor/geolocation').then(({ Geolocation }) => Geolocation.clearWatch({ id })).catch(() => {});
          else navigator.geolocation.clearWatch(id);
        } catch {}
      }
    };
    const onErr = e => {
      if (!alive) return;
      geoLog('err', { code: e?.code ?? null, msg: e?.message || null });
      if (e?.code === 1) setGeoState('denied'); // permissão negada, segue retentando (pode liberar nas configs)
      clearWatch();
      if (!retryTimer) retryTimer = setTimeout(() => { retryTimer = null; if (alive) { startWatch(); attemptGeoNow(); } }, 5000);
    };
    const startWatch = () => {
      if (!alive) return;
      const gen = ++watchGen;
      const stale = () => !alive || gen !== watchGen;
      // DOIS watches em paralelo: alta precisão (GPS) + baixa (rede/Wi-Fi).
      // Em ambiente fechado o GPS demora ou não fixa nunca, a rede responde
      // em ~1s e já basta pra presença/distância. Antes era só alta precisão:
      // "tem hora que funciona, tem hora que não".
      const onFix = p => { if (!stale() && p?.coords) applyGeoFix(p.coords.latitude, p.coords.longitude, p.coords.accuracy); };
      if (isNative()) {
        requestNativeGeoPermission();
        import('@capacitor/geolocation').then(({ Geolocation }) => {
          if (stale()) return;
          const mk = opts => Geolocation.watchPosition(opts, (pos, err) => {
            if (stale()) return;
            if (pos?.coords) applyGeoFix(pos.coords.latitude, pos.coords.longitude, pos.coords.accuracy);
            else onErr(err || {});
          }).then(id => {
            if (stale()) { Geolocation.clearWatch({ id }).catch(() => {}); return; }
            watchIds.add(id);
          }).catch(() => { if (!stale()) onErr({}); });
          mk({ enableHighAccuracy: true, timeout: 15000 });
          mk({ enableHighAccuracy: false, timeout: 15000 });
        }).catch(() => { if (!stale()) onErr({}); });
        return;
      }
      if (!navigator.geolocation) { setGeoState('denied'); return; }
      const mk = opts => {
        try {
          const id = navigator.geolocation.watchPosition(onFix, e => { if (!stale()) onErr(e); }, opts);
          if (gen === watchGen) watchIds.add(id);
        } catch { if (!stale()) onErr({}); }
      };
      mk({ enableHighAccuracy: true, maximumAge: 10000, timeout: 15000 });
      mk({ enableHighAccuracy: false, maximumAge: 30000, timeout: 15000 });
    };
    startWatch();
    // posição única imediata, o watch pode demorar o 1º fix
    attemptGeoNow();
    // restart completo exposto: requestGeo (banner/botão) e a volta do
    // background chamam isso, mata o watch velho e sobe um novo na hora
    geoCtl.current.restart = () => {
      if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
      clearWatch();
      startWatch();
      attemptGeoNow();
    };
    // GPS morto em silêncio: o WebView pode parar de entregar fixes sem
    // disparar erro (app em background, economia de bateria). Se ficar >45s
    // sem fix novo, ou se NUNCA fixou desde que abriu, volta o banner e
    // tenta subir o watch de novo. Antes o check pulava quando lastFixAt=0:
    // GPS morto desde o início deixava a tela pendurada em "Localizando".
    const staleTimer = setInterval(() => {
      if (!alive) return;
      const last = lastFixAt.current || geoWaitStart;
      if (Date.now() - last > 45000) {
        setGeoState('pending');
        geoLog('stale-restart', { lastFixAgeS: Math.round((Date.now() - last) / 1000) });
        geoCtl.current.restart?.();
      }
    }, 15000);
    return () => {
      alive = false;
      clearInterval(staleTimer);
      geoCtl.current.restart = null;
      if (retryTimer) clearTimeout(retryTimer);
      clearWatch();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    api('/config').then(r => { if (r.ok && r.data.partyTypes) setPartyTypes(r.data.partyTypes); });
    // 1ª carga JÁ com coords do cache, sem isso distance/within_radius
    // vinham null e o chat de evento longe ficava travado esperando o
    // 1º fix do GPS + um 2º loadParty pra calcular tooFar
    const c0 = getGeo(86400000);
    loadParty(c0?.lat, c0?.lng, c0?.acc);
    requestGeo();
    // se a festa não carregar (token ainda processando, rede), tenta de novo rápido até subir
    const lpRetry = setInterval(() => { if (!partyReady.current) loadParty(); }, 3000);
    api('/parties/' + id + '/messages').then(r => {
      if (r.ok) {
        setMessages(r.data.messages);
        r.data.messages.forEach(m => { seenIds.current.add(m.id); if (m.id > lastMsgId.current) lastMsgId.current = m.id; });
        unreadFromId.current = lastMsgId.current; // histórico inicial = já lido
      }
    });
    return () => clearInterval(lpRetry);
  }, [id]);

  // "você ainda tá no rolê": no APK vira notificação da barra enquanto o app
  // tá em 2º plano; no navegador, um aviso dentro do app ao voltar
  const [awayWarn, setAwayWarn] = useState(false);
  const stayNotifId = useRef(null);
  const liveNotifId = useRef(null);
  const liveOwnerNotifId = useRef(null);
  useEffect(() => {
    const onVis = () => {
      if (document.hidden) {
        // última cartada pro PiP: se autoEnter/onUserLeaveHint falharem,
        // tenta entrar direto, pode não pegar se a activity já pausou.
        // pipOn.current já reflete "live && liveOpen" sem closure velha
        if (pipOn.current) enterLivePip();
        // live de outra pessoa rolando → notificação "tá ao vivo" pra voltar
        const lv = liveRef.current;
        const liveOther = lv && lv.by && !lv.is_me ? lv.by.display_name || 'Alguém' : null;
        // EU tô transmitindo e saí do app → avisa que a live pausa e retoma ao voltar
        if (lv?.is_me && liveOwnerNotifId.current == null) {
          const nid = (Date.now() + 13) % 2147483647;
          liveOwnerNotifId.current = nid;
          const title = '⏸️ Live pausada';
          const body = 'Sua transmissão pausa em 2º plano e retoma sozinha quando você voltar pro app';
          if (Capacitor.isNativePlatform()) {
            import('@capacitor/local-notifications').then(({ LocalNotifications }) =>
              LocalNotifications.schedule({ notifications: [{
                id: nid,
                title,
                body,
                channelId: 'agita', smallIcon: 'ic_notification'
              }] })
            ).catch(() => {});
          } else if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
            try { new Notification(title, { body }); } catch {}
          }
        }
        if (Capacitor.isNativePlatform()) {
          if (stayNotifId.current == null) {
            const nid = Date.now() % 2147483647;
            stayNotifId.current = nid;
            import('@capacitor/local-notifications').then(({ LocalNotifications }) =>
              LocalNotifications.schedule({ notifications: [{
                id: nid,
                title: '📍 Você ainda tá no rolê',
                body: `${party?.name || 'Rolê'}, pra sair de vez, arrasta o app pra fora da memória`,
                channelId: 'agita', smallIcon: 'ic_notification'
              }] })
            ).catch(() => {});
          }
          if (liveOther && liveNotifId.current == null) {
            const nid = (Date.now() + 7) % 2147483647;
            liveNotifId.current = nid;
            import('@capacitor/local-notifications').then(({ LocalNotifications }) =>
              LocalNotifications.schedule({ notifications: [{
                id: nid,
                title: '🔴 AO VIVO no rolê',
                body: `${liveOther} tá transmitindo, toca pra assistir`,
                channelId: 'agita', smallIcon: 'ic_notification'
              }] })
            ).catch(() => {});
          }
        } else {
          setAwayWarn(true);
          if (liveOther) flash(`🔴 ${liveOther} continua ao vivo, bem perto`);
        }
      } else {
        setAwayWarn(false);
        geoCtl.current.restart?.();
        // voltou pro app: se o RTC morreu enquanto eu tava fora, reconecta já -
        // sem isso o viewer ficava preso no fallback de imagem parada
        const lv = liveRef.current;
        if (lv && !lv.is_me && lv.by?.id && !myRtc.current) startRtcViewer();
        // o WebView pausa o <video> em background e não retoma sozinho -
        // sem esse play() a imagem fica congelada com cara de "play"
        const vv = rtcVideoRef.current;
        if (vv && rtcStreamRef.current) vv.play().catch(() => {});
        // mesmo pro vídeo oculto que alimenta os frames JPEG da transmissão
        if (videoRef.current) videoRef.current.play().catch(() => {});
        if (stayNotifId.current != null || liveNotifId.current != null || liveOwnerNotifId.current != null) {
          import('@capacitor/local-notifications').then(({ LocalNotifications }) =>
            LocalNotifications.cancel({ notifications: [
              ...(stayNotifId.current != null ? [{ id: stayNotifId.current }] : []),
              ...(liveNotifId.current != null ? [{ id: liveNotifId.current }] : []),
              ...(liveOwnerNotifId.current != null ? [{ id: liveOwnerNotifId.current }] : []),
            ] })
          ).catch(() => {});
          stayNotifId.current = null;
          liveNotifId.current = null;
          liveOwnerNotifId.current = null;
        }
      }
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [id, party?.name]);

  // PiP do Android: assistindo live de outra pessoa com o player aberto,
  // sair do app coloca o app na telinha flutuante, o vídeo continua
  // rodando em vez de congelar em background
  const pipOn = useRef(false);
  useEffect(() => {
    // qualquer live aberta em tela cheia: assistindo mostra o vídeo do
    // outro, transmitindo mostra o preview da própria câmera
    const watching = !!(live && liveOpen);
    if (watching === pipOn.current) return;
    pipOn.current = watching;
    setLivePip(watching);
  }, [live, liveOpen]);
  useEffect(() => () => setLivePip(false), []);

  // polling de mensagens: garante entrega mesmo se o socket cair (app em background, troca de rede)
  function pollMessages() {
    api(`/parties/${id}/messages?after=${lastMsgId.current}`).then(r => {
      if (!r.ok || !r.data?.messages?.length) return;
      r.data.messages.forEach(msg => {
        if (msg.id <= lastMsgId.current) return;
        lastMsgId.current = msg.id;
        seenIds.current.add(msg.id);
        if (msg.user_id !== user?.id) buzz(40);
        setMessages(m => m.some(x => x.id === msg.id) ? m : [...m, msg]);
      });
    }).catch(() => {});
  }

  useEffect(() => {
    const socket = io({ auth: { token: getToken() } });
    socketRef.current = socket;
    const joinRoom = () => {
      const t = getToken();
      if (t) socket.emit('auth', { token: t }); // re-auth tardio (token anon pode chegar depois do connect)
      socket.emit('join', id);
      const g = posRef.current || getGeo(86400000);
      loadParty(g?.lat, g?.lng, g?.acc);
      pollMessages();
    };
    socket.on('connect', joinRoom);
    joinRoom();
    socket.on('message', msg => {
      if (msg.id > lastMsgId.current) lastMsgId.current = msg.id;
      if (!seenIds.current.has(msg.id)) {
        seenIds.current.add(msg.id);
        if (document.hidden) beep();
      }
      setMessages(m => m.some(x => x.id === msg.id) ? m : [...m, msg]);
      if (msg.user_id !== user?.id) buzz(); // vibra no APK quando chega msg dos outros
      // quem chegou no rolê merece um aviso, o sistema já posta no chat,
      // o toast garante que não passa batido no meio da conversa
      if (msg.kind === 'system' && /chegou no rolê/.test(msg.body || ''))
        flash(`🙋 ${msg.display_name || 'Alguém'} chegou no rolê`);
      if (msg.kind === 'flirt') {
        fetchFlirts();
        // cantada recebida → notifica de verdade (premium vê quem+texto, free vê genérico)
        if (msg.user_id !== user?.id) {
          try {
            const f = JSON.parse(msg.body || '{}');
            if (f.t === user?.id) {
              flash(user?.is_premium
                ? `😘 ${f.n || msg.display_name || 'Alguém'} te mandou uma cantada${f.line ? `: “${f.line}”` : ''}`
                : '😘 Alguém flertou com você! Seja Premium pra ver quem foi 💌');
            }
          } catch {}
        }
      }
    });
    socket.on('party:rides', d => { if (d.party_id === id) setRides(d.rides || []); });
    // alguém chamou você pra combinar carona → aviso na barra (APK) ou na tela (web)
    socket.on('ride:call', d => {
      if (d.party_id !== id || d.to_id !== user?.id) return;
      const msg = `🛻 ${d.from_name || 'Alguém'} te chamou pra combinar carona!`;
      if (window.Capacitor?.isNativePlatform?.()) {
        import('@capacitor/local-notifications').then(({ LocalNotifications }) =>
          LocalNotifications.schedule({ notifications: [{
            id: (Date.now() + Math.floor(Math.random() * 1000)) % 2147483647,
            title: 'Carona', body: msg, channelId: 'agita', smallIcon: 'ic_notification'
          }] })
        ).catch(() => {});
      } else flash(msg);
    });
    // alguém te marcou com @ no chat → aviso na barra (APK) ou toast (web)
    socket.on('party:mention', d => {
      if (d.party_id !== id || d.to_id !== user?.id) return;
      const msg = `📣 ${d.from_name || 'Alguém'} te marcou: "${(d.snippet || '').slice(0, 60)}"`;
      if (window.Capacitor?.isNativePlatform?.()) {
        import('@capacitor/local-notifications').then(({ LocalNotifications }) =>
          LocalNotifications.schedule({ notifications: [{
            id: (Date.now() + Math.floor(Math.random() * 1000)) % 2147483647,
            title: 'Menção no rolê', body: msg, channelId: 'agita', smallIcon: 'ic_notification'
          }] })
        ).catch(() => {});
      } else flash(msg);
    });
    // dono aceitou/recusou sua chamada de carona
    socket.on('ride:call_result', d => {
      if (d.party_id !== id || d.caller_id !== user?.id) return;
      const msg = d.accepted
        ? `🤝 ${d.owner_name || 'A pessoa'} aceitou, combinados pra carona!`
        : `❌ ${d.owner_name || 'A pessoa'} não pode agora`;
      if (window.Capacitor?.isNativePlatform?.()) {
        import('@capacitor/local-notifications').then(({ LocalNotifications }) =>
          LocalNotifications.schedule({ notifications: [{
            id: (Date.now() + Math.floor(Math.random() * 1000)) % 2147483647,
            title: 'Carona', body: msg, channelId: 'agita', smallIcon: 'ic_notification'
          }] })
        ).catch(() => {});
      } else flash(msg);
    });
    socket.on('message:update', msg =>
      setMessages(m => m.map(x => x.id === msg.id ? msg : x))
    );
    socket.on('party:pin', d => { if (d.party_id === id) setPinnedMsg(d.message); });
    socket.on('party:dj', d => {
      if (d.party_id !== id) return;
      setDj(d.dj || null);
      // o chip da pessoa guarda is_dj próprio, sem isso o 🎧 ficava
      // grudado no nome até o próximo loadParty
      setPeopleList(pl => pl.map(p => ({ ...p, is_dj: !!d.dj && p.id === d.dj.id })));
    });
    socket.on('party:live_state', d => {
      if (d.party_id !== id) return;
      const wasMine = liveRef.current?.is_me;
      setLive(prev => d.live_by
        ? { ...(prev || {}),
            // preserva nome/avatar se já conhecia a pessoa, senão o chip
            // mostrava "AO VIVO · Alguém" até o próximo loadParty
            by: prev?.by?.id === d.live_by ? prev.by : { id: d.live_by },
            is_me: d.live_by === user?.id }
        : null);
      if (!d.live_by) { setLiveFrame(null); liveFrameRef.current = null; }
      loadParty(pos?.lat, pos?.lng);
      // live do DJ começou → aviso pra todo mundo; se a minha foi derrubada, desligo a câmera
      if (d.live_by && djRef.current && d.live_by === djRef.current.id) {
        flash(`🎧 Live do artista: ${djRef.current.display_name} tá transmitindo`);
      }
      if (wasMine && d.live_by !== user?.id) {
        stopLiveLocal();
        // só avisa "DJ assumiu" quando outro assumiu de verdade, live_by null
        // é só encerramento (botão, freeze, afastamento), não troca de palco
        if (d.live_by) flash('🎧 Sua live foi encerrada, o artista assumiu o palco');
      }
    });
    socket.on('party:live_frame', d => {
      if (d.party_id !== id) return;
      liveFrameRef.current = d.data;
      setLiveFrame(prev => prev ? prev : d.data); // 1 render só na transição null→frame
      if (liveImgRef.current) liveImgRef.current.src = d.data; // resto vai direto pro DOM
    });
    socket.on('live:rtc', d => {
      if (d.party_id !== id || d.to !== user?.id) return;
      const l = liveRef.current;
      if (!l) return;
      if (d.type === 'rtc_error') { setRtcDiag(d.reason || 'erro rtc'); return; }
      if (l.is_me) {
        if (d.type === 'offer') onRtcOffer(d);
        else if (d.type === 'ice') addIce(rtcPeers.current.get(d.from), d.candidate);
      } else if (d.from === l.by?.id) {
        if (d.type === 'answer' && myRtc.current) {
          myRtc.current.setRemoteDescription({ type: 'answer', sdp: d.sdp }).then(() => addIce(myRtc.current, null)).catch(() => {});
        } else if (d.type === 'ice') addIce(myRtc.current, d.candidate);
      }
    });
    socket.on('party:confirm_req', d => {
      // no APK a resposta é só pela barra de notificações (botões ✅/❌) -
      // no navegador o pedido aparece como modal dentro do app
      if (d.party_id === id && d.target_id === user?.id && !Capacitor.isNativePlatform()) setIncomingConfirm(d);
    });
    socket.on('party:confirm_done', d => {
      setConfirmReqs(r => r.filter(x => x.id !== d.request_id));
    });
    socket.on('message:deleted', ({ id }) => {
      setMessages(m => m.filter(x => x.id !== id));
      setPinnedMsg(p => p?.id === id ? null : p);
    });
    socket.on('party:people_changed', () => {
      setTimeout(() => loadParty(pos?.lat, pos?.lng), 300);
    });
    // presença em tempo real: servidor avisa quando alguém muda de
    // aqui/perto/longe, chips atualizam na hora, sem reload da página
    socket.on('party:presence', d => {
      if (d.party_id !== id) return;
      const pres = d.presences || {};
      setPeopleList(pl => pl.map(p => pres[p.id] ? { ...p, presence: pres[p.id] } : p));
      if (!user?.id) return;
      if (!(user.id in pres)) {
        // eu saí do mapa de presença = check-in caiu (expirou/saiu do rolê)
        if (myPresenceRef.current !== null) {
          myPresenceRef.current = null;
          setYouParticipant(false); setYouHere(false);
          loadParty(posRef.current?.lat, posRef.current?.lng);
        }
        return;
      }
      const mine = pres[user.id];
      setYouParticipant(true);
      if (myPresenceRef.current !== null && mine !== myPresenceRef.current) {
        myPresenceRef.current = mine;
        // meu próprio selo virou (saí/entrei do raio) → distância,
        // banner "longe" e botão de live atualizam na hora
        loadParty(posRef.current?.lat, posRef.current?.lng);
      } else myPresenceRef.current = mine;
    });
    socket.on('party:nearby', d => {
      if (d.party_id !== id) return;
      if (d.a_id !== user?.id && d.b_id !== user?.id) return;
      const other = d.a_id === user?.id ? d.name_b : d.name_a;
      chime();
      // APK: só notificação da barra (spec: zero mensagem dentro do app).
      // Navegador: a mensagem aparece dentro do app.
      if (!Capacitor.isNativePlatform()) flash(`📍 ${other} tá pertinho de você, a ${d.dist}m`);
      if (Capacitor.isNativePlatform()) {
        import('@capacitor/local-notifications').then(({ LocalNotifications }) =>
          LocalNotifications.schedule({ notifications: [{ id: Date.now() % 2147483647, title: '📍 Gente pertinho!', body: `${other} tá a ${d.dist}m de você`, channelId: 'agita', smallIcon: 'ic_notification' }] })
        ).catch(() => {});
      }
    });
    socket.on('party:update', d => {
      if (d.id !== id) return;
      // rolê encerrado/arquivado → todo mundo volta pra home na hora
      if (d.status === 'ENDED' || d.status === 'ARCHIVED') { navigate('/'); return; }
      setParty(p => {
        if (!p) return p;
        const next = { ...p, top_styles: d.top_styles ?? p.top_styles, status: d.status || p.status, mediator_id: d.mediator_id ?? p.mediator_id, chat_locked: d.chat_locked ?? p.chat_locked };
        if ((d.mediator_id !== undefined && d.mediator_id !== p.mediator_id) ||
            (d.chat_locked !== undefined && !!d.chat_locked !== !!p.chat_locked)) {
          setTimeout(() => pos ? loadParty(pos.lat, pos.lng) : loadParty(), 300);
        }
        return next;
      });
    });
    socket.on('typing', d => {
      setTypingName(d.name);
      clearTimeout(socket._typingT);
      socket._typingT = setTimeout(() => setTypingName(null), 2500);
    });
    const hb = setInterval(() => {
      // heartbeat SEMPRE sai, se o GPS falhar (timeout comum em ambiente
      // fechado), manda sem coords: o servidor preserva as últimas e só
      // atualiza last_seen. Antes o heartbeat inteiro era pulado e a
      // presença expirava em 45min ("perdia o sinal").
      const emit = (lat, lng, acc) => socket.emit('heartbeat', {
        party_id: id, install_id: getInstallId(),
        ...(typeof lat === 'number' && typeof lng === 'number' ? { lat, lng, acc: typeof acc === 'number' ? acc : undefined } : {}),
      });
      // 1) fix mais fresco do watch contínuo; 2) cache da Home; 3) GPS avulso
      const fresh = posRef.current;
      if (fresh) { emit(fresh.lat, fresh.lng, fresh.acc); return; }
      const cached = getGeo(300000);
      if (cached) { emit(cached.lat, cached.lng, cached.acc); return; }
      const gpsOk = p => { if (p?.coords) { applyGeoFix(p.coords.latitude, p.coords.longitude, p.coords.accuracy); emit(p.coords.latitude, p.coords.longitude, p.coords.accuracy); } else emit(); };
      if (window.Capacitor?.isNativePlatform?.()) {
        import('@capacitor/geolocation').then(({ Geolocation }) =>
          Geolocation.getCurrentPosition({ timeout: 5000 }).then(gpsOk).catch(() => emit())
        ).catch(() => emit());
      } else if (navigator.geolocation) {
        navigator.geolocation.getCurrentPosition(gpsOk, () => emit(), { enableHighAccuracy: false, timeout: 5000, maximumAge: 30000 });
      } else emit();
    }, 15000); // 15s: presença (aqui/perto/longe) reage rápido a quem sai/entra do raio
    // rede de segurança: puxa mensagens novas a cada 6s mesmo com socket vivo
    const poll = setInterval(pollMessages, 6000);
    const onVis = () => { if (!document.hidden) { pollMessages(); attemptGeoNow(); loadParty(pos?.lat, pos?.lng); } };
    document.addEventListener('visibilitychange', onVis);
    return () => { socket.emit('leave', id); socket.disconnect(); clearInterval(hb); clearInterval(poll); document.removeEventListener('visibilitychange', onVis); };
  }, [id, user?.id]); // reconecta com o token novo depois de login/logout

  // quando a posição chega, recarrega a festa com distância real
  useEffect(() => {
    if (pos) loadParty(pos.lat, pos.lng);
  }, [pos]);

  // comentários flutuando na live: sempre cola no mais recente
  useEffect(() => {
    const el = liveChatRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, liveOpen]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
    // colado no fim → tudo que chegou já é "lido", some o marcador e o contador
    if (atBottomRef.current) unreadFromId.current = lastMsgId.current;
  }, [messages, view]);

  async function send(e) {
    e.preventDefault();
    if (!text.trim()) return;
    const payload = replyTo
      ? { body: text.trim(), kind: 'reply', ref_id: replyTo.id }
      : { body: text.trim(), kind: 'text' };
    Object.assign(payload, geoFields());
    const res = await api(`/parties/${id}/messages`, {
      method: 'POST',
      body: JSON.stringify(payload)
    });
    if (res.ok) {
      // dedup: o socket pode entregar a msg antes da resposta do POST
      setMessages(m => m.some(x => x.id === res.data.message.id) ? m : [...m, res.data.message]);
      seenIds.current.add(res.data.message.id);
      setText(''); setReplyTo(null);
    }
    else if (res.status === 401) openAuth();
    else flash(res.data.error || 'Erro');
  }

  // comentário da live: só texto, marcado in_live → o chat mostra "ao vivo"
  async function sendLive(e) {
    e.preventDefault();
    if (!text.trim()) return;
    const payload = replyTo
      ? { body: text.trim(), kind: 'reply', ref_id: replyTo.id, in_live: true }
      : { body: text.trim(), kind: 'text', in_live: true };
    Object.assign(payload, geoFields());
    const res = await api(`/parties/${id}/messages`, {
      method: 'POST',
      body: JSON.stringify(payload)
    });
    if (res.ok) {
      setMessages(m => m.some(x => x.id === res.data.message.id) ? m : [...m, res.data.message]);
      seenIds.current.add(res.data.message.id);
      setText(''); setReplyTo(null);
    }
    else if (res.status === 401) openAuth();
    else flash(res.data.error || 'Erro');
  }

  async function sendEta(e) {
    e?.preventDefault?.();
    const body = text.trim() || 'Tô a caminho, já já chego 💨';
    const res = await api(`/parties/${id}/messages`, {
      method: 'POST', body: JSON.stringify({ body, kind: 'eta', ...geoFields() })
    });
    if (res.ok) {
      setMessages(m => m.some(x => x.id === res.data.message.id) ? m : [...m, res.data.message]);
      seenIds.current.add(res.data.message.id);
      setText('');
    } else flash(res.data.error || 'Erro');
  }

  async function react(emoji, refId) {
    setReactTo(null);
    const res = await api(`/parties/${id}/messages`, {
      method: 'POST',
      body: JSON.stringify({ body: emoji, kind: 'reaction', ref_id: refId, ...geoFields() })
    });
    if (res.ok) {
      setMessages(m => m.some(x => x.id === res.data.message.id) ? m : [...m, res.data.message]);
      seenIds.current.add(res.data.message.id);
    }
  }

  async function votePoll(msg, optIdx) {
    const res = await api(`/parties/${id}/messages/${msg.id}/poll-vote`, {
      method: 'POST', body: JSON.stringify({ option: optIdx })
    });
    if (res.ok) setMessages(m => m.map(x => x.id === msg.id ? res.data.message : x));
  }

  function fileToDataUrl(file, maxSize, cb, quality = 0.85) {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const canvas = document.createElement('canvas');
      const scale = Math.min(1, maxSize / Math.max(img.width, img.height));
      canvas.width = img.width * scale;
      canvas.height = img.height * scale;
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      cb(canvas.toDataURL('image/jpeg', quality));
    };
    img.src = url;
  }

  function pickCover(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    fileToDataUrl(file, 1600, async (dataUrl) => {
      const res = await api(`/parties/${id}/cover`, {
        method: 'POST',
        body: JSON.stringify({ cover: dataUrl })
      });
      if (res.ok) setParty(p => ({ ...p, cover: dataUrl }));
      else flash(res.data.error || 'Erro ao definir capa');
    });
    e.target.value = '';
  }

  function del(msg) {
    setConfirmAsk({
      title: '🗑️ Apagar mensagem',
      text: 'Apagar essa mensagem? Isso não dá pra desfazer.',
      okText: 'Apagar',
      danger: true,
      onOk: async () => {
        const res = await api(`/parties/${id}/messages/${msg.id}`, { method: 'DELETE' });
        if (res.ok) setMessages(m => m.filter(x => x.id !== msg.id));
      }
    });
  }

  function pickPhoto(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    const isVideo = file.type.startsWith('video/');
    // vídeo vai direto como dataURL (sem re-encode), teto de ~10MB de arquivo
    if (isVideo && file.size > 10 * 1024 * 1024) {
      flash('🎬 Vídeo muito grande, manda um de até ~10MB');
      e.target.value = '';
      return;
    }
    if (isVideo) {
      const reader = new FileReader();
      reader.onload = async () => {
        const res = await api(`/parties/${id}/messages`, {
          method: 'POST',
          body: JSON.stringify({ body: reader.result, kind: 'video', ...geoFields() })
        });
        if (res.ok) {
          setMessages(m => m.some(x => x.id === res.data.message.id) ? m : [...m, res.data.message]);
          seenIds.current.add(res.data.message.id);
        } else if (res.status === 401) openAuth();
        else flash(res.data.error || 'Erro ao enviar vídeo');
      };
      reader.readAsDataURL(file);
      e.target.value = '';
      return;
    }
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = async () => {
      const canvas = document.createElement('canvas');
      const max = 1600;
      const scale = Math.min(1, max / Math.max(img.width, img.height));
      canvas.width = img.width * scale;
      canvas.height = img.height * scale;
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
      const res = await api(`/parties/${id}/messages`, {
        method: 'POST',
        body: JSON.stringify({ body: dataUrl, kind: 'photo', ...geoFields() })
      });
      if (res.ok) {
        setMessages(m => m.some(x => x.id === res.data.message.id) ? m : [...m, res.data.message]);
        seenIds.current.add(res.data.message.id);
      }
      else if (res.status === 401) openAuth();
    };
    img.src = url;
    e.target.value = '';
  }

  function endParty() {
    setConfirmAsk({
      title: '🏁 Encerrar rolê',
      text: 'Encerrar o rolê? A noite vira arquivo com o resumo.',
      okText: 'Encerrar',
      danger: true,
      onOk: async () => {
        const res = await api(`/parties/${id}/end`, { method: 'POST', body: '{}' });
        if (res.ok) navigate('/');
        else flash(res.data.error || 'Erro');
      }
    });
  }

  async function saveRename() {
    const name = (renameDraft || '').trim();
    setRenameDraft(null);
    if (!name || name === party.name) return;
    const res = await api(`/parties/${id}/name`, { method: 'POST', body: JSON.stringify({ name }) });
    if (res.ok) setParty(p => ({ ...p, name: res.data.name }));
    else flash(res.data.error || 'Erro');
  }

  async function togglePin(msg) {
    const mid = pinnedMsg?.id === msg.id ? null : msg.id;
    const res = await api(`/parties/${id}/pin`, { method: 'POST', body: JSON.stringify({ message_id: mid }) });
    if (res.ok && mid === null) setPinnedMsg(null);
  }

  async function unpin() {
    await api(`/parties/${id}/pin`, { method: 'POST', body: JSON.stringify({ message_id: null }) });
    setPinnedMsg(null);
  }

  async function toggleLock() {
    const res = await api(`/parties/${id}/lock`, {
      method: 'POST', body: JSON.stringify({ locked: !party.chat_locked })
    });
    if (res.ok) setParty(p => ({ ...p, chat_locked: res.data.chat_locked }));
    else flash(res.data.error || 'Erro');
  }

  async function flag() {
    await api(`/parties/${id}/flag`, { method: 'POST', body: '{}' });
    flash('Valeu pelo toque, o Agita vai reavaliar esse rolê');
  }

  async function leaveChat() {
    // navigate SEMPRE roda, uma falha de rede no /leave não pode
    // prender o usuário no chat (o check-in expira pelo last_seen)
    try { await api(`/parties/${id}/leave`, { method: 'POST', body: '{}' }); } catch {}
    navigate('/');
  }

  // rejoin explícito: o auto-join respeita o túmulo de saída, então quem
  // saiu só volta por aqui (ou pelo botão do evento) — check-in sem a
  // flag auto limpa o túmulo no servidor
  async function rejoinChat() {
    const p = posRef.current;
    const cr = await api('/checkin', {
      method: 'POST',
      body: JSON.stringify({
        party_id: id, install_id: getInstallId(),
        ...(p?.lat && p?.lng ? { lat: p.lat, lng: p.lng, acc: p.acc ?? undefined } : {})
      })
    }).catch(() => null);
    if (cr?.ok) {
      setJoinBlocked(false);
      setYouParticipant(true);
      setYouHere(!!cr.data?.you_are_here);
      if (cr.data?.people_here != null) setPeople(cr.data.people_here);
      loadParty(p?.lat, p?.lng);
    } else flash('Não deu pra entrar de novo, tenta já');
  }

  const [shareOpen, setShareOpen] = useState(false);
  const shareText = () => `Bora agitar? ${party?.name || 'Rolê no Agita'}, ${window.location.origin}/app/festa/${id}`;
  const shareUrl = () => window.location.origin + '/app/festa/' + id;

  async function shareTo(app) {
    const url = shareUrl();
    const text = shareText();
    const enc = encodeURIComponent;
    if (app === 'copy') {
      try { await navigator.clipboard.writeText(text); } catch { await navigator.clipboard.writeText(url); }
      setShareOpen(false); return flash('Link copiado! Manda pra galera');
    }
    const targets = {
      whatsapp: 'https://wa.me/?text=' + enc(text),
      telegram: 'https://t.me/share/url?url=' + enc(url) + '&text=' + enc(party?.name || 'Bora agitar no Agita'),
      x: 'https://twitter.com/intent/tweet?text=' + enc(text),
      facebook: 'https://www.facebook.com/sharer/sharer.php?u=' + enc(url),
    };
    openExternal(targets[app]);
    setShareOpen(false);
  }

  async function shareNative() {
    const url = shareUrl();
    try {
      if (navigator.share) {
        await navigator.share({ title: party?.name || 'Agita', text: 'Bora agitar? ', url });
        setShareOpen(false);
      }
    } catch {}
  }

  const lastTyping = useRef(0);
  function onType() {
    const now = Date.now();
    if (now - lastTyping.current > 2000) {
      lastTyping.current = now;
      const socket = socketRef?.current;
      socket?.emit('typing', id);
    }
  }

  async function createPoll(e) {
    e.preventDefault();
    const options = pollOpts.map(o => o.trim()).filter(Boolean);
    if (!pollQ.trim() || options.length < 2) { flash('A enquete precisa de pergunta e 2 opções'); return; }
    const res = await api(`/parties/${id}/messages`, {
      method: 'POST',
      body: JSON.stringify({ body: JSON.stringify({ q: pollQ.trim(), options }), kind: 'poll', ...geoFields() })
    });
    if (res.ok) {
      setMessages(m => m.some(x => x.id === res.data.message.id) ? m : [...m, res.data.message]);
      seenIds.current.add(res.data.message.id);
      setShowPoll(false); setPollQ(''); setPollOpts(['', '']);
    } else flash(res.data.error || 'Erro');
  }

  // presença pendente (GPS ok mas servidor ainda não confirmou): re-tenta o
  // loadParty a cada 15s, antes não existia poll nenhum e o chat ficava
  // travado em "Toca pra ativar" até a posição andar 30m ou trocar de tela.
  // PRECISA ficar ANTES do early-return de !party: hook depois de return
  // condicional quebra a ordem de hooks e derruba a tela inteira.
  const presencePending = !!(party
    && party.status !== 'ENDED' && party.status !== 'ARCHIVED'
    && !party.chat_locked && !youHere
    && !(pos && distance !== null
      && distance > (party.radius_m + 200 + Math.min(((pos?.acc ?? posRef.current?.acc) || 0), 500))));
  useEffect(() => {
    if (!presencePending) return;
    const t = setInterval(() => {
      const p = posRef.current;
      if (p) loadParty(p.lat, p.lng); else loadParty();
    }, 15000);
    return () => clearInterval(t);
  }, [presencePending]);

  if (!party) return (
    <div className="loading">
      <p>Entrando no rolê...</p>
      {loadErr && <p style={{ color: '#f97316', fontSize: 13, maxWidth: 320, wordBreak: 'break-word' }}>{loadErr}</p>}
    </div>
  );
  const st = party.status === 'LIVE' && people >= BOMBANDO_MIN ? 'No talo' : (STATUS_LABEL[party.status] || party.status);
  const active = party.status !== 'ENDED' && party.status !== 'ARCHIVED';
  const chatLocked = !!party.chat_locked;
  // tooFar usa a MESMA tolerância do servidor (raio + 200 + accuracy, teto
  // 500m), antes era raio+200 fixo e divergia do within_radius do backend
  const geoAcc = (pos?.acc ?? posRef.current?.acc) || 0;
  const tooFar = pos && distance !== null && distance > (party.radius_m + 200 + Math.min(geoAcc, 500)) && !youHere;
  // "dentro do rolê" pros recursos presenciais (paquera, carona, live):
  // dentro do raio + tolerância de accuracy - MESMA régua do tooFar.
  // Sem GPS não dá pra provar que tá longe → libera (mesma filosofia do canPost)
  const inRange = !tooFar;
  const farFeatureMsg = '📍 Você tá longe do rolê, chega no rolê pra usar esse recurso. Não libera nem sendo premium 😉';
  // canPost espelha o servidor: texto/reply/eta/prompt/reaction passam
  // mesmo de longe (FAR_OK). Só trava enquanto dá pra provar que a
  // pessoa está DENTRO do raio aguardando o auto-check-in, longe ou
  // sem GPS o chat abre na hora (antes exigia pos+distance e o rolê de
  // evento distante ficava "carregando" até o 1º fix do GPS)
  const canPost = active && !chatLocked && !joinBlocked && (youHere || tooFar || !(pos && distance !== null));
  // presença de um participante pelo id, usada nos cards que mostram nome
  // de gente fora do fluxo de mensagem (carona, confirmação, menu da pessoa)
  const presOf = uid => peopleList.find(p => p.id === uid)?.presence;
  const farTag = uid => presOf(uid) === 'far' ? <> <i className="far-tag">longe do rolê</i></> : null;
  // quem tá no palco da live, resolve nome/avatar pelo peopleList quando
  // o socket só mandou o id, pro chip sair IGUAL pra quem assiste e pra
  // quem transmite (antes mostrava "AO VIVO · Alguém" pros dois)
  const liveWho = (() => {
    const b = live?.by;
    if (!b?.id) return b;
    const p = peopleList.find(x => x.id === b.id);
    return p ? { ...b, display_name: b.display_name || p.display_name, avatar: b.avatar || p.avatar } : b;
  })();
  // aviso "você pode estar sendo transmitido": aparece pra quem NÃO é o
  // transmissor e está dentro do raio do rolê (inRange). A chave inclui
  // quem transmite + quando começou, então uma live NOVA reavisa mesmo
  // se a pessoa já tinha dispensado a anterior
  const liveWarnKey = live && !live.is_me ? `${live.by?.id || '?'}:${live.started || ''}` : null;
  const showLiveWarn = !!(liveWarnKey && liveWarnOff !== liveWarnKey && active && inRange);

  function onChatScroll() {
    const el = chatRef.current; if (!el) return;
    const b = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    atBottomRef.current = b;
    setAtBottom(b);
    if (b) unreadFromId.current = lastMsgId.current;
  }
  function jumpToBottom() {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
    unreadFromId.current = lastMsgId.current;
  }

  const reactionsByTarget = {};
  messages.filter(m => m.kind === 'reaction').forEach(m => {
    (reactionsByTarget[m.ref_id] ||= []).push(m);
  });
  // paquera não aparece no chat, só conta no "😘 Quem te paquerou"
  // bloqueados/bloqueadores somem do bate-papo (server já filtra o histórico)
  const visibleMessages = messages.filter(m =>
    m.kind !== 'reaction' && m.kind !== 'flirt' &&
    !(m.user_id && blockedIds.has(m.user_id)));
  // primeiro "chegou no rolê" do bate-papo, é onde o anônimo vê a sugestão de login
  const firstJoinMsgId = visibleMessages.find(m =>
    m.kind === 'system' && typeof m.body === 'string' && m.body.includes('chegou no rolê'))?.id;
  // índice da 1ª mensagem não lida, ganha o divisor "Novas mensagens";
  // some quando o usuário volta pro fim do bate-papo (unreadFromId avança no scroll)
  const firstNewIdx = visibleMessages.findIndex(m => m.id > unreadFromId.current);
  const newBelow = atBottom ? 0 : visibleMessages.filter(m => m.id > unreadFromId.current).length;
  // quem tem carona combinada fica travado: não oferta, não pede, não chama
  const hasCombined = rides.some(r => (r.calls || []).some(c =>
    c.status === 'accepted' && (r.user_id === user?.id || c.caller_id === user?.id)));

  // chips com contagem das reações, renderiza em TODO tipo de mensagem
  function reactionChips(m) {
    const reacts = reactionsByTarget[m.id] || [];
    const grouped = {};
    reacts.forEach(r => { grouped[r.body] = (grouped[r.body] || 0) + 1; });
    if (!Object.keys(grouped).length) return null;
    return (
      <div className="reactions">
        {Object.entries(grouped).map(([emoji, count]) => (
          <button key={emoji} className="reaction-chip" onClick={e => { e.stopPropagation(); react(emoji, m.id); }}>
            {emoji} {count > 1 && count}
          </button>
        ))}
      </div>
    );
  }

  // fileira de reações rápidas em toda mensagem, um toque e pronto
  function quickReacts(m) {
    const rs = reactionsByTarget[m.id] || [];
    return (
      <div className="quick-reacts">
        {QUICK_REACTIONS.map(e => {
          const mine = rs.some(r => r.user_id === user?.id && r.body === e);
          return (
            <button key={e} className={'qr-btn' + (mine ? ' mine' : '')}
              onClick={ev => { ev.stopPropagation(); if (!mine) react(e, m.id); }}
              title={mine ? 'Você já reagiu' : 'Reagir'}>{e}</button>
          );
        })}
      </div>
    );
  }
  // @menção estilo WhatsApp: digitar @ abre a lista de quem tá no rolê.
  // A menção vai como texto "@Nome", o server casa com os membros do rolê
  // e notifica; aqui só highlight + picker.
  const mentionMatch = text.match(/@([^\s@]{0,40})$/);
  const mentionQ = mentionMatch ? mentionMatch[1].toLowerCase() : null;
  const mentionMatches = mentionQ === null ? [] : peopleList
    .filter(p => p.id !== user?.id && p.display_name &&
      p.display_name.toLowerCase().includes(mentionQ))
    .slice(0, 5);
  function pickMention(p) {
    setText(t => t.replace(/@[^\s@]{0,40}$/, `@${p.display_name} `));
  }
  function renderMentionText(body) {
    const names = [...new Set(peopleList.map(p => p.display_name).filter(Boolean))]
      .sort((a, b) => b.length - a.length);
    if (!names.length || !body) return body;
    const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp('(@(?:' + names.map(esc).join('|') + '))', 'gi');
    return String(body).split(re).map((part, i) =>
      i % 2 === 1 ? <span key={i} className="mention">{part}</span> : part);
  }

  const photos = visibleMessages.filter(m => m.kind === 'photo' || m.kind === 'video');

  function renderPoll(m) {
    const poll = parsePoll(m);
    if (!poll) return <div className="msg-body">📊 enquete</div>;
    const total = poll.options.reduce((a, o) => a + (o.votes?.length || 0), 0);
    return (
      <div className="poll">
        <div className="poll-q">📊 {poll.q}</div>
        {poll.options.map((o, i) => {
          const n = o.votes?.length || 0;
          const pct = total ? Math.round((n / total) * 100) : 0;
          const mine = o.votes?.includes(user?.id);
          return (
            <button key={i} className={`poll-opt ${mine ? 'mine' : ''}`} onClick={ev => { ev.stopPropagation(); votePoll(m, i); }}>
              <span className="poll-bar" style={{ width: pct + '%' }} />
              <span className="poll-label">{o.t}{total > 0 ? ` · ${n}` : ''}</span>
            </button>
          );
        })}
        <div className="poll-total">{total > 0 ? `${total} voto${total === 1 ? '' : 's'}` : 'ninguém votou ainda'}</div>
      </div>
    );
  }

  return (
    <div className="party-page">
      {toast && <div className="toast"><span>{toast}</span><button className="toast-x" onClick={e => { e.stopPropagation(); setToast(null); }}>✕</button></div>}
      {joinFx && <div className="join-fx"><span>🎉 Você entrou no rolê!</span></div>}
      {party.cover && <img className="party-cover" src={party.cover} alt="capa do rolê" />}
      <input ref={coverRef} type="file" accept="image/*" style={{ display: 'none' }} onChange={pickCover} />
      <div className="party-header">
        <button className="back" onClick={() => navigate(-1)}>‹</button>
        <div className="party-header-info">
          <h1>{party.is_private ? '🔒 ' : ''}{party.name}</h1>
          {tooFar && pos && distance !== null && (
            <p className="party-styles-line">📍 você tá a <b className="dist-blue">{(distance / 1000).toFixed(1)} km</b> desse rolê</p>
          )}
          {showBpHint && <p className="party-styles-line">💬 O rolê acontece neste bate-papo, encontros, fotos e a conversa que continua depois.</p>}
        </div>
        <div className="party-actions">
          {/* rolê encerrado = histórico: só voltar + compartilhar -
              engrenagem e sair não fazem sentido num rolê que já acabou */}
          {active && (<div className="menu-wrap">
            <button className="btn-mini ghost hdr-icon" ref={menuBtnRef} onClick={toggleMenu} title="Opções"><Icon name="gear" size={16} /></button>
            {menuOpen && (
              <>
                <div className="menu-backdrop" onClick={() => setMenuOpen(false)} />
                <div className="party-menu" ref={menuRef}>
                  {active && !!user?.is_anon && (
                    <button onClick={() => { setMenuOpen(false); openAuth(); }}>🔒 Recursos com conta</button>
                  )}
                  {active && isMediator && (
                    <button onClick={() => {
                      setMenuOpen(false);
                      coverRef.current?.click();
                    }}>
                      {party.cover ? '🖼️ Trocar capa' : '🖼️ Definir capa'}
                    </button>
                  )}
                  <button onClick={() => { setMenuOpen(false); setShowTypeInfo(true); }}>ℹ️ Sobre esse rolê</button>
                  {(party.status === 'CANDIDATE' || party.status === 'LIVE') && (
                    <button onClick={() => { setMenuOpen(false); flag(); }}>✋ Não tá rolando</button>
                  )}
                  {isMediator && active && <div className="menu-sep" />}
                  {isMediator && active && (
                    <button onClick={() => { setMenuOpen(false); setRenameDraft(party.name); }}>✏️ Renomear rolê</button>
                  )}
                  {isMediator && active && (
                    <button onClick={() => { setMenuOpen(false); toggleLock(); }}>
                      {party.chat_locked ? '🔓 Abrir chat' : '🔒 Trancar chat'}
                    </button>
                  )}
                  {isMediator && active && (
                    <button onClick={() => { setMenuOpen(false); openMedia(); }}>
                      👥 Mídia & filtro
                    </button>
                  )}
                  {isMediator && active && (
                    <button className="menu-danger" onClick={() => { setMenuOpen(false); endParty(); }}>⏹ Encerrar rolê</button>
                  )}
                </div>
              </>
            )}
          </div>)}
          <span className="share-hint-wrap">
            {shareHint && <span className="share-hint">Chame seus amigos para o seu rolê.</span>}
            <button className={`btn-mini ghost hdr-icon${shareHint ? ' share-hint-pulse' : ''}`}
              onClick={() => { dismissShareHint(); setShareOpen(true); }} title="Compartilhar rolê"><Icon name="share" size={15} /></button>
          </span>
          <button className="btn-mini ghost hdr-icon" onClick={toggleFs}
            title={chatFs ? 'Sair da tela cheia' : 'Tela cheia'}>
            <Icon name={chatFs ? 'minimize' : 'fullscreen'} size={15} />
          </button>
          {active && <button className="btn-mini ghost hdr-icon" onClick={leaveChat} title="Sair do bate-papo"><Icon name="logout" size={14} /></button>}
        </div>
      </div>

      {active && geoState !== 'ok' && (
        <div className="geo-banner">
          <span>
            📍 {geoState === 'denied'
              ? 'Localização bloqueada, libera pra entrar no rolê'
              : geoState === 'pending'
                ? 'Localizando...'
                : 'Localização perdida, reativa pra participar do bate-papo'}
          </span>
          <button className="geo-banner-btn" onClick={() => {
            // iOS Safari não reabre o prompt depois de negado, só ajustes do site
            const iosWeb = !window.Capacitor?.isNativePlatform?.() && /iphone|ipad|ipod/i.test(navigator.userAgent);
            if (geoState === 'denied' && iosWeb) {
              flash('No Safari: toca em "aA" na barra do site → Ajustes do Site → Localização → Perguntar');
              return;
            }
            requestGeo();
          }}>
            {geoState === 'denied' ? '🔓 Liberar' : geoState === 'pending' ? '📍 Tentar de novo' : '📍 Ativar'}
          </button>
        </div>
      )}

      {showLiveWarn && (
        <div className="live-warn">
          <span>📡 Tem live rolando. Você pode estar sendo transmitido.</span>
          <button onClick={() => setLiveWarnOff(liveWarnKey)} aria-label="Dispensar aviso">✕</button>
        </div>
      )}

      {active && (<>
          <button className="people-toggle" onClick={() => setPeopleOpen(o => !o)}>
            <span className="people-toggle-face">
              {[...peopleList].sort((a, b) => (b.id === user?.id) - (a.id === user?.id)).slice(0, 4).map(p => (
                <span key={p.id} className="people-toggle-ava">
                  {p.photo_url
                    ? <img src={p.photo_url} alt="" referrerPolicy="no-referrer" />
                    : p.avatar || (p.is_anon ? '🎭' : '😎')}
                </span>
              ))}
              {peopleList.length > 4 && <span className="people-toggle-more">+{peopleList.length - 4}</span>}
            </span>
            👥 Participantes · {people} {people === 1 ? 'pessoa' : 'pessoas'} {peopleOpen ? '▾' : '▸'}
          </button>
          {peopleOpen && (
        <div className="people-panel">
          {peopleList.length === 0 && <p className="hint">Ninguém por aqui ainda, chega primeiro 😎</p>}
          {[...peopleList].sort((a, b) => (b.id === user?.id) - (a.id === user?.id)).map(p => {
            const fresh = p.last_seen && (Date.now() - new Date(p.last_seen + 'Z').getTime()) < 5 * 60000;
            const presColor = p.id !== user?.id
              ? (p.presence === 'here' ? '#22c55e'
                : p.presence === 'near' ? '#facc15'
                : p.presence === 'far' ? '#f43f5e' : null)
              : null;
            return (
              <span key={p.id} className="people-chip clickable"
                style={presColor ? { borderColor: presColor, borderWidth: 2 }
                  : p.id === user?.id ? { borderColor: 'transparent' } : {}}
                title={p.id === user?.id ? 'Esse é você' : 'Toca pra opções'}
                onClick={() => {
                  if (p.id === user?.id) return flash('😉 Esse é você');
                  if (!active) return flash('Esse rolê já acabou');
                  if (!youHere && !tooFar) return flash('📍 Ativa a localização pra entrar no rolê');
                  setPersonMenu(p);
                }}>
                <span className="chip-face">
                  {fresh && <i className="presence-dot" />}
                  {p.photo_url
                    ? <img className="chip-photo" src={p.photo_url} alt="" referrerPolicy="no-referrer" />
                    : <span className="chip-emoji">{p.avatar || (p.is_anon ? '🎭' : '😎')}</span>}
                </span>
                <span className="chip-name" style={p.color && p.id !== user?.id ? { color: p.color } : {}}>
                  {p.display_name}
                  {p.id === user?.id && <em className="you-tag">você</em>}
                  {!!p.is_mediator && ' 👑'}
                  {!!p.is_premium && ' 💎'}
                  {!!p.is_dj && <> <Icon name="headphones" size={11} /> artista</>}
                  {p.same_style && <b className="tribe-badge" title="Mesma tribo musical que você">🔥</b>}
                </span>
                {p.presence === 'here' && <span className="chip-pres here">aqui</span>}
                {p.presence === 'near' && <span className="chip-pres near">perto</span>}
                {p.presence === 'far' && <span className="chip-pres far">longe desse rolê</span>}
                {p.id !== user?.id && p.dist_m != null && p.dist_m >= 50 && (
                  <span className="chip-dist">{p.dist_m < 1000 ? `${p.dist_m}m` : `${(p.dist_m / 1000).toFixed(1).replace('.', ',')}km`}</span>
                )}
              </span>
            );
          })}
        </div>
          )}
        </>
      )}

      {(() => {
        const lm = [...messages].reverse().find(m => m.kind === 'meetup');
        return lm ? <MeetupBanner lm={lm} pos={pos} /> : null;
      })()}

      {pinnedMsg && (
        <div className="pin-banner">
          <span className="pin-icon">📌</span>
          <span className="pin-body">
            <b>{pinnedMsg.display_name || 'Alguém'}:</b>{pinnedMsg.from_far ? <> <i className="far-tag">longe do rolê</i></> : null}{pinnedMsg.in_live ? <> <i className="live-tag">ao vivo</i></> : null}{' '}
            {pinnedMsg.kind === 'poll' ? '📊 enquete' : (pinnedMsg.body || '').slice(0, 90)}
          </span>
          {isMediator && <button className="pin-x" onClick={unpin}>✕</button>}
        </div>
      )}

      {dj && (
        <div className="dj-card">
          <div className="dj-card-head" onClick={() => setDjOpen(o => !o)}>
            <span className="dj-badge"><Icon name="headphones" size={19} /></span>
            <div className="dj-card-info">
              <b>{dj.display_name}</b>
              <span className="dj-role">Artista do rolê</span>
            </div>
            {dj.link && (
              <a className="dj-link" href={dj.link} target="_blank" rel="noopener noreferrer"
                onClick={e => { e.stopPropagation(); openExternal(dj.link); }}>
                ▶️ {djLinkLabel(dj.link)}
              </a>
            )}
            <span className="dj-toggle">{djOpen ? '▾' : '▸'}</span>
          </div>
          {djOpen && (
            <div className="dj-card-body">
              {(dj.id === user?.id || isMediator) && (
                <div className="dj-card-actions">
                  <button className="dj-mini" onClick={() => {
                    setDjLinkDraft(dj.link || '');
                    setDjLinkOpen(o => !o);
                  }}>{dj.link ? '✏️ Link de divulgação' : '+ Link de divulgação'}</button>
                  {isMediator && dj.id !== user?.id && (
                    <button className="dj-mini" onClick={() => setPartyDj({ id: dj.id, display_name: dj.display_name })}>✕ Artista</button>
                  )}
                </div>
              )}
              {djLinkOpen && (dj.id === user?.id || isMediator) && (
                <div className="dj-link-form">
                  <input
                    className="text-input" value={djLinkDraft}
                    onChange={e => setDjLinkDraft(e.target.value)}
                    placeholder="https://open.spotify.com/... ou youtube.com/..."
                    inputMode="url"
                  />
                  <button className="btn-primary dj-save" onClick={saveDjLink}>salvar</button>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {live && (
        <button className="live-bar" onClick={() => setLiveOpen(true)}>
          <span className="live-dot" /> AO VIVO · {liveWho?.avatar || ''} {liveWho?.display_name || 'Alguém'}
          <span className="live-bar-hint">{live.is_me
            ? '📡 você tá transmitindo'
            : (rtcStream ? '⚡ toque pra assistir' : '📡 toque pra assistir')}</span>
          {live.is_me && (
            <span className="pin-x" onClick={e => { e.stopPropagation(); stopLive(); }}>✕ sair</span>
          )}
        </button>
      )}

      {/* viewer fullscreen via portal: vive no <body>, então nenhum overflow/
          transform do bate-papo consegue prender ou cortar a modal */}
      {live && liveOpen && createPortal(
        <div className="live-viewer" onClick={() => setLiveOpen(false)}>
          <div className="live-viewer-top" onClick={e => e.stopPropagation()}>
            <span className="live-dot" /> AO VIVO · {liveWho?.avatar || ''} {liveWho?.display_name || 'Alguém'}
            {rtcStream && (
              <button className="live-viewer-btn" onClick={e => {
                e.stopPropagation();
                setRtcMuted(m => { if (rtcVideoRef.current) rtcVideoRef.current.muted = !m; return !m; });
              }}>{rtcMuted ? '🔇' : '🔊'}</button>
            )}
            {live.is_me && (
              <button className="live-viewer-btn live-viewer-cam" onClick={e => { e.stopPropagation(); flipCamera(); }} aria-label="Virar câmera">🔄</button>
            )}
          </div>
          <button className="live-viewer-x" onClick={e => { e.stopPropagation(); setLiveOpen(false); }} aria-label="Fechar live">✕</button>
          <div className="live-viewer-media" onClick={e => e.stopPropagation()}>
            {live.is_me
              // transmissor vê a própria câmera em tempo real (preview local, sem JPEG)
              ? <video ref={attachSelfPreview} autoPlay playsInline muted className="live-frame-full" />
              : rtcStream
              ? <video ref={attachRtcVideo} autoPlay playsInline className="live-frame-full" muted={rtcMuted}
                  onClick={e => { e.target.muted = !e.target.muted; e.target.play().catch(() => {}); setRtcMuted(e.target.muted); }}
                  onPause={e => { if (document.visibilityState === 'visible' && rtcStreamRef.current) setTimeout(() => e.target.play().catch(() => {}), 400); }}
                  onStalled={e => { setTimeout(() => e.target.play().catch(() => {}), 800); }} />
              : liveFrame
                ? <img ref={attachLiveImg} src={liveFrame} alt="ao vivo" className="live-frame-full" />
                : <div className="live-waiting">📡 aguardando imagem...</div>}
          </div>
          {/* comentários flutuando sobre o vídeo, estilo live do Instagram:
              texto/reply dos outros, mais recente embaixo, some ao fechar */}
          <div className={`live-chat${canPost ? ' has-input' : ''}`} ref={liveChatRef}>
            {visibleMessages
              .filter(m => (m.kind === 'text' || m.kind === 'reply') && m.body)
              .slice(-500)
              .map(m => (
                <div key={m.id} className="live-chat-msg">
                  <b style={{ color: m.color || nameColor(m.user_id) }}>{m.display_name || 'Alguém'}:</b>{m.from_far ? <> <i className="far-tag">longe do rolê</i></> : null}{m.in_live ? <> <i className="live-tag">ao vivo</i></> : null}{' '}
                  {m.body.length > 120 ? m.body.slice(0, 120) + '…' : m.body}
                </div>
              ))}
          </div>

          {/* input flutuante dentro da live, só texto: comentário de live
              não tem anexos (foto/voz/enquete/ponto ficam no chat de baixo) */}
          {canPost && (
            <form className="live-input" onSubmit={sendLive} onClick={e => e.stopPropagation()}>
              <div className="input-row">
                <input
                  className="text-input"
                  value={text}
                  onChange={e => { setText(e.target.value); onType(); }}
                  onFocus={onType}
                  placeholder="Comenta na live..."
                  maxLength={500}
                />
                <button type="submit" className="btn-send" disabled={!text.trim()}>➤</button>
              </div>
            </form>
          )}
        </div>,
        document.body
      )}

      {active && confirmReqs.length > 0 && !incomingConfirm && !Capacitor.isNativePlatform() && (
        <button className="confirm-banner"
          onClick={() => setIncomingConfirm({
            request_id: confirmReqs[0].id,
            from: { id: confirmReqs[0].requester_id, display_name: confirmReqs[0].display_name, avatar: confirmReqs[0].avatar }
          })}>
          🛡️ {confirmReqs[0].display_name}{farTag(confirmReqs[0].requester_id)} pediu confirmação de encontro, tocar pra responder
        </button>
      )}

      {active && awayWarn && !Capacitor.isNativePlatform() && (
        <button className="confirm-banner" onClick={() => setAwayWarn(false)}>
          📍 Você ainda tá no rolê, toca aqui pra sair de vez
        </button>
      )}

      <div className="chat-tabs">
        <button className={view === 'chat' ? 'active' : ''} onClick={() => setView('chat')}>💬 Bate-papo</button>
        <button className={view === 'photos' ? 'active' : ''} onClick={() => setView('photos')}>📸 Mídia{photos.length > 0 ? ` (${photos.length})` : ''}</button>
        {/* encerrado: 😘/🛻 viram HISTÓRICO, abrem normal sem gate de
            distância/presença (o server libera pra quem já participou) */}
        <button className={`flirt-tab${active && !inRange ? ' far-off' : ''}`}
          title={active && !inRange ? farFeatureMsg : 'Quem flertou com você'}
          onClick={() => {
            if (active && !inRange) return flash(farFeatureMsg);
            setShowFlirts(true);
          }}>
          😘 {flirtInfo.count > 0 ? flirtInfo.count : ''}{flirtInfo.premium ? '' : ' 🔒'}
        </button>
        <button className={`flirt-tab${active && !inRange ? ' far-off' : ''}`}
          title={active && !inRange ? farFeatureMsg : (user?.is_anon ? 'Carona é só pra contas' : 'Carona')}
          onClick={() => {
            if (active && !inRange) return flash(farFeatureMsg);
            user?.is_anon ? openAuth() : setShowRides(true);
          }}>
          🛻{rides.length > 0 ? ` ${rides.length}` : ''}{user?.is_anon ? ' 🔒' : ''}
        </button>
      </div>

      {/* distância FIXADA, fora da área de scroll, nunca some nem
          rola junto com as mensagens */}
      {view === 'chat' && tooFar && pos && distance !== null && (
        <div className="msg-geo msg-geo-pin">
          📍 Você tá a <b>{(distance / 1000).toFixed(1)} km</b> desse rolê, bate-papo aberto por 24h a partir do início
          <div className="geo-chips">
            <span className="geo-chip">😘 Paquera</span>
            <span className="geo-chip">🔴 Live</span>
            <span className="geo-chip">🚗 Carona</span>
            <span className="geo-chip-hint">só funcionam de dentro do rolê</span>
          </div>
        </div>
      )}

      {view === 'photos' ? (
        <div className="photos-grid">
          {photos.length === 0 && <p className="empty">Nenhuma mídia ainda, registra o primeiro momento 📸</p>}
          {photos.map(m => (
            <div key={m.id} className="media-cell">
              <a href={m.body} target="_blank" rel="noreferrer"
                onClick={ev => { ev.preventDefault(); openExternal(m.body); }}>
                {m.kind === 'video'
                  ? <video src={m.body} preload="metadata" playsInline muted />
                  : <img src={m.body} alt="mídia do rolê" loading="lazy" />}
                {m.kind === 'video' && <span className="media-badge">▶</span>}
              </a>
              <button className="media-dl" title="Baixar"
                onClick={ev => { ev.stopPropagation(); downloadMedia(m.body, `agita-${m.id}`, flash); }}>
                <Icon name="download" size={14} />
              </button>
            </div>
          ))}
        </div>
      ) : (
      <div className="chat" ref={chatRef} onScroll={onChatScroll}>
        {visibleMessages.length === 0 && (
          <div className="chat-empty">
            <p>O bate-papo tá em silêncio...</p>
            <p className="hint">Manda um "cheguei", fala do som, da galera...</p>
          </div>
        )}
        {visibleMessages.map((m, i) => {
          const prevM = i > 0 ? visibleMessages[i - 1] : null;
          const isFirstNew = i === firstNewIdx;
          const showDay = !prevM || !sameDay(prevM.created_at, m.created_at);
          const dayDiv = (isFirstNew || showDay) ? (
            <div className="day-divider">{isFirstNew ? '🔔 Novas mensagens' : dayLabel(m.created_at)}</div>
          ) : null;
          if (m.kind === 'system') {
            return (
              <React.Fragment key={m.id}>
                {dayDiv}
                <div className="msg-system">{m.body}<span className="msg-system-time">{dbDate(m.created_at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}</span></div>
                {m.id === firstJoinMsgId && !!user?.is_anon && (
                  <button className="msg-login-chip" onClick={openAuth}>
                    <svg className="login-chip-g" viewBox="0 0 48 48" aria-hidden="true">
                      <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.9 1.2 8 3l5.7-5.7C34 6.1 29.3 4 24 4 13 4 4 13 4 24s9 20 20 20 20-9 20-20c0-1.3-.1-2.4-.4-3.5z"/>
                      <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.9 1.2 8 3l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/>
                      <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/>
                      <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C36.9 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/>
                    </svg>
                    {' '}Entra com sua conta e libera o rolê inteiro, bate-papo, reações, fotos e paquera 🔥
                  </button>
                )}
              </React.Fragment>
            );
          }
          if (m.kind === 'poll') {
            return (
              <div key={m.id} className="msg-wrap" style={{ '--uc': m.color || 'transparent' }} onClick={() => setReactTo(reactTo === m.id ? null : m.id)}>
                {dayDiv}
                <div className={`msg poll-msg ${m.user_id === user?.id ? 'me' : ''}`}>
                  <span className="msg-name person-name" style={{ color: m.color || nameColor(m.user_id) }} onClick={ev => openPerson(m, ev)}>
                    {msgAvatar(m)}{m.display_name || 'Alguém'}{dj && m.user_id === dj.id ? <> <Icon name="headphones" size={11} /> artista</> : null}{m.from_far ? <i className="far-tag">longe do rolê</i> : null}{m.in_live ? <i className="live-tag">ao vivo</i> : null}
                  </span>
                  {renderPoll(m)}
                  <span className="msg-time">
                    {dbDate(m.created_at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}
                  </span>
                </div>
                {reactionChips(m)}{quickReacts(m)}
                {m.user_id === user?.id && (
                  <button className="msg-del" onClick={ev => { ev.stopPropagation(); del(m); }}>✕</button>
                )}
              </div>
            );
          }
          if (m.kind === 'prompt') {
            return (
              <div key={m.id} className="msg-wrap" style={{ '--uc': m.color || 'transparent' }} onClick={() => setReactTo(reactTo === m.id ? null : m.id)}>
                {dayDiv}
                <div className="msg prompt-msg">
                  <span className="msg-name person-name" style={{ color: m.color || nameColor(m.user_id) }} onClick={ev => openPerson(m, ev)}>
                    {msgAvatar(m)}{m.display_name || 'Alguém'}{dj && m.user_id === dj.id ? <> <Icon name="headphones" size={11} /> artista</> : null}{m.from_far ? <i className="far-tag">longe do rolê</i> : null}{m.in_live ? <i className="live-tag">ao vivo</i> : null}
                  </span>
                  <span className="msg-body">{m.body}</span>
                  <span className="msg-time">
                    {dbDate(m.created_at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}
                  </span>
                </div>
                {reactionChips(m)}{quickReacts(m)}
              </div>
            );
          }
          if (m.kind === 'meetup') {
            let mp = null;
            try { mp = JSON.parse(m.body); } catch {}
            if (!mp) return null;
            const distKm = pos ? haversineKm(pos.lat, pos.lng, mp.lat, mp.lng) : null;
            return (
              <div key={m.id} className="msg-wrap" style={{ '--uc': m.color || 'transparent' }} onClick={() => setReactTo(reactTo === m.id ? null : m.id)}>
                {dayDiv}
                <div className="msg meetup-msg">
                  <span className="msg-name person-name" style={{ color: m.color || nameColor(m.user_id) }} onClick={ev => openPerson(m, ev)}>
                    {msgAvatar(m)}{m.display_name || 'Alguém'}{dj && m.user_id === dj.id ? <> <Icon name="headphones" size={11} /> artista</> : null}{m.from_far ? <i className="far-tag">longe do rolê</i> : null}{m.in_live ? <i className="live-tag">ao vivo</i> : null}
                  </span>
                  <a className="meetup-card" href={`https://www.google.com/maps/search/?api=1&query=${mp.lat},${mp.lng}`} target="_blank" rel="noreferrer"
                    onClick={ev => { ev.stopPropagation(); ev.preventDefault(); openExternal(ev.currentTarget.href); }}>
                    <span className="meetup-pin">📍</span>
                    <span className="meetup-info">
                      <b>{mp.label || 'Ponto de encontro'}</b>
                      <small>
                        {[distKm !== null ? distLabel(distKm) : 'toque pra abrir no Maps', m.display_name ? `por ${m.display_name}` : null].filter(Boolean).join(' · ')}
                      </small>
                    </span>
                    <span className="meetup-go">Ir ›</span>
                  </a>
                  <span className="msg-time">
                    {dbDate(m.created_at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}
                  </span>
                </div>
                {reactionChips(m)}{quickReacts(m)}
              </div>
            );
          }
          if (m.kind === 'eta') {
            return (
              <div key={m.id} className="msg-wrap" style={{ '--uc': m.color || 'transparent' }} onClick={() => setReactTo(reactTo === m.id ? null : m.id)}>
                {dayDiv}
                <div className={`msg eta-msg ${m.user_id === user?.id ? 'me' : ''}`}>
                  <span className="msg-name person-name" style={{ color: m.color || nameColor(m.user_id) }} onClick={ev => openPerson(m, ev)}>
                    {msgAvatar(m)}{m.display_name || 'Alguém'}{dj && m.user_id === dj.id ? <> <Icon name="headphones" size={11} /> artista</> : null}{m.from_far ? <i className="far-tag">longe do rolê</i> : null}{m.in_live ? <i className="live-tag">ao vivo</i> : null}
                  </span>
                  <span className="msg-body">🚗 {m.body}</span>
                  <span className="msg-time">
                    {dbDate(m.created_at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}
                  </span>
                </div>
                {reactionChips(m)}{quickReacts(m)}
              </div>
            );
          }
          if (m.kind === 'flirt') {
            let f = null;
            try { f = JSON.parse(m.body); } catch {}
            if (!f) return null;
            return (
              <div key={m.id} className="msg-wrap" style={{ '--uc': m.color || 'transparent' }} onClick={() => setReactTo(reactTo === m.id ? null : m.id)}>
                {dayDiv}
                <div className={`msg flirt-msg ${m.user_id === user?.id ? 'me' : ''}`}>
                  <span className="msg-name person-name" style={{ color: m.color || nameColor(m.user_id) }} onClick={ev => openPerson(m, ev)}>
                    {msgAvatar(m)}{m.display_name || 'Alguém'}{dj && m.user_id === dj.id ? <> <Icon name="headphones" size={11} /> artista</> : null}{m.from_far ? <i className="far-tag">longe do rolê</i> : null}{m.in_live ? <i className="live-tag">ao vivo</i> : null}
                  </span>
                  <span className="flirt-body">
                    😘 <b>{f.n || 'alguém'}</b>: “{f.line}”
                  </span>
                  <span className="msg-time">
                    {dbDate(m.created_at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}
                  </span>
                </div>
                {reactionChips(m)}{quickReacts(m)}
              </div>
            );
          }
          if (m.kind === 'voice') {
            let v = null;
            try { v = JSON.parse(m.body); } catch {}
            const src = v?.a;
            return (
              <div key={m.id} className="msg-wrap" style={{ '--uc': m.color || 'transparent' }} onClick={() => setReactTo(reactTo === m.id ? null : m.id)}>
                {dayDiv}
                <div className={`msg voice-msg ${m.user_id === user?.id ? 'me' : ''}`}>
                  <span className="msg-name person-name" style={{ color: m.color || nameColor(m.user_id) }} onClick={ev => openPerson(m, ev)}>
                    {msgAvatar(m)}{m.display_name || 'Alguém'}{dj && m.user_id === dj.id ? <> <Icon name="headphones" size={11} /> artista</> : null}{m.from_far ? <i className="far-tag">longe do rolê</i> : null}{m.in_live ? <i className="live-tag">ao vivo</i> : null}
                  </span>
                  {src ? (
                    <span className="voice-body">
                      <button
                        className={`voice-play${playingVoice === m.id ? ' on' : ''}`}
                        onClick={ev => { ev.stopPropagation(); playVoice(src, m.id); }}
                      >{playingVoice === m.id ? '⏸' : '▶'}</button>
                      <span className="voice-bars"><i /><i /><i /><i /></span>
                      <span className="voice-dur">{fmtDur(v?.d || 0)}</span>
                    </span>
                  ) : <span className="msg-body">🎤 áudio indisponível</span>}
                  <span className="msg-time">
                    {dbDate(m.created_at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}
                  </span>
                </div>
                {reactionChips(m)}{quickReacts(m)}
              </div>
            );
          }
          const isMedia = m.kind === 'photo' || m.kind === 'video';
          return (
            <div key={m.id} className="msg-wrap" style={{ '--uc': m.color || 'transparent' }} onClick={() => setReactTo(reactTo === m.id ? null : m.id)}>
                {dayDiv}
              <div className={`msg ${m.user_id === user?.id ? 'me' : ''} ${isMedia ? 'photo' : ''}`}>
                {!isMedia && <span className="msg-name person-name" style={{ color: m.color || nameColor(m.user_id) }} onClick={ev => openPerson(m, ev)}>
                  {msgAvatar(m)}{m.display_name || 'Alguém'}{dj && m.user_id === dj.id ? <> <Icon name="headphones" size={11} /> artista</> : null}{m.from_far ? <i className="far-tag">longe do rolê</i> : null}{m.in_live ? <i className="live-tag">ao vivo</i> : null}
                </span>}
                {isMedia
                  ? <>
                      {m.kind === 'video'
                        ? <video className="msg-img" src={m.body} controls playsInline preload="metadata" />
                        : <img className="msg-img" src={m.body} alt="mídia do rolê" loading="lazy" />}
                      <button className="media-dl" title="Baixar"
                        onClick={ev => { ev.stopPropagation(); downloadMedia(m.body, `agita-${m.id}`, flash); }}>
                        <Icon name="download" size={14} />
                      </button>
                    </>
                  : <>
                      {m.kind === 'reply' && m.ref_id && (() => {
                        const target = messages.find(x => x.id === m.ref_id);
                        return target ? (
                          <div className="reply-quote">
                            <b>{target.display_name || 'Alguém'}:</b>{target.from_far ? <> <i className="far-tag">longe do rolê</i></> : null}{target.in_live ? <> <i className="live-tag">ao vivo</i></> : null}{' '}
                            {target.kind === 'poll' ? '📊 enquete' : (target.body || '').slice(0, 80)}
                          </div>
                        ) : null;
                      })()}
                      <span className="msg-body">{renderMentionText(m.body)}</span>
                    </>}
                <span className="msg-time">
                  {dbDate(m.created_at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}
                </span>
              </div>
              {reactionChips(m)}{quickReacts(m)}
              {reactTo === m.id && (
                <div className="react-picker">
                  {REACTIONS.map(e => (
                    <button key={e} onClick={ev => { ev.stopPropagation(); react(e, m.id); }}>{e}</button>
                  ))}
                  <button className="react-reply" onClick={ev => {
                    ev.stopPropagation();
                    const snippet = m.kind === 'poll' ? '📊 enquete' : (m.body || '').slice(0, 60);
                    setReplyTo({ id: m.id, snippet });
                    setReactTo(null);
                  }}>↩ responder</button>
                  {isMediator && m.kind !== 'system' && (
                    <button className="react-reply" onClick={ev => {
                      ev.stopPropagation();
                      togglePin(m);
                      setReactTo(null);
                    }}>{pinnedMsg?.id === m.id ? '📌 desafixar' : '📌 fixar'}</button>
                  )}
                </div>
              )}
              {m.user_id === user?.id && m.kind !== 'system' && (
                <button className="msg-del" onClick={ev => { ev.stopPropagation(); del(m); }}>✕</button>
              )}
            </div>
          );
        })}
        <div ref={bottomRef} />
      </div>
      )}
      {!atBottom && newBelow > 0 && (
        <button className="jump-bottom" onClick={jumpToBottom}>↓ {newBelow > 99 ? '99+' : newBelow} nova{newBelow > 1 ? 's' : ''}</button>
      )}

      {chatLocked && (
        <div className="chat-notice">🔒 Bate-papo trancado pelo mediador, só leitura e reações</div>
      )}

      {typingName && <div className="typing-bar">{typingName} tá digitando...</div>}

      {replyTo && (
        <div className="reply-bar">
          <span>Respondendo a: {replyTo.snippet}…</span>
          <button onClick={() => setReplyTo(null)}>✕</button>
        </div>
      )}

      {!canPost && tooFar && active && !chatLocked && (
        <form className="chat-input geo-off" onSubmit={sendEta}>
          <input
            className="text-input"
            value={text}
            onChange={e => setText(e.target.value)}
            placeholder={`📍 Tô a caminho, avisa quando chega (ex: chego em 20min)`}
            maxLength={140}
          />
          <button type="submit" className="btn-send" disabled={!text.trim()}>🚗</button>
        </form>
      )}
      {/* saiu de propósito: auto-join bloqueado, voltar é explícito */}
      {active && joinBlocked && !youParticipant && (
        <div className="join-blocked-bar">
          <span>🚪 Você saiu desse bate-papo</span>
          <button type="button" className="btn-primary" onClick={rejoinChat}>💬 Entrar de novo</button>
        </div>
      )}
      {/* rolê encerrado = histórico puro: NENHUM campo de envio -
          nem o disabled de "confirmando presença" que aparecia antes */}
      {!active && (
        <div className="chat-ended-note">🏁 Rolê encerrado, histórico só leitura</div>
      )}
      {active && !canPost && !tooFar && (
        <form className="chat-input geo-off" onSubmit={e => e.preventDefault()}
          onClick={() => {
            const iosWeb = !window.Capacitor?.isNativePlatform?.() && /iphone|ipad|ipod/i.test(navigator.userAgent);
            if (geoState === 'denied' && iosWeb) {
              flash('No Safari: toca em "aA" na barra do site → Ajustes do Site → Localização → Perguntar');
              return;
            }
            requestGeo();
            const p = posRef.current; if (p) loadParty(p.lat, p.lng);
          }}
          style={{ cursor: 'pointer' }}>
          <input className="text-input" disabled placeholder={chatLocked ? '🔒 Bate-papo trancado' : geoState !== 'ok' ? '📍 Toca pra ativar a localização' : '⏳ Confirmando presença no rolê...'} />
          <button type="submit" className="btn-send" disabled>➤</button>
        </form>
      )}

      {canPost && showPoll && (
        <form className="poll-form" onSubmit={createPoll}>
          <input className="text-input" value={pollQ} onChange={e => setPollQ(e.target.value)} placeholder="Pergunta da enquete..." maxLength={140} />
          {pollOpts.map((o, i) => (
            <input className="text-input" key={i} value={o} onChange={e => {
              const next = [...pollOpts]; next[i] = e.target.value; setPollOpts(next);
            }} placeholder={`Opção ${i + 1}`} maxLength={60} />
          ))}
          <div className="poll-form-actions">
            {pollOpts.length < 5 && (
              <button type="button" className="btn-mini ghost" onClick={() => setPollOpts([...pollOpts, ''])}>+ opção</button>
            )}
            <button type="submit" className="btn-mini">Criar enquete</button>
            <button type="button" className="btn-mini ghost" onClick={() => setShowPoll(false)}>✕</button>
          </div>
        </form>
      )}

      {canPost && meetupDraft && (
        <form className="poll-form" onSubmit={e => { e.preventDefault(); submitMeetup(); }}>
          <input className="text-input" value={meetupLabel} onChange={e => setMeetupLabel(e.target.value)}
            placeholder="Nome do lugar + referência (ex: portão azul, perto do palco)" maxLength={140} autoFocus />
          <div className="poll-form-actions">
            <button type="submit" className="btn-mini">📍 Marcar ponto</button>
            <button type="button" className="btn-mini ghost" onClick={() => setMeetupDraft(false)}>✕</button>
          </div>
        </form>
      )}

      {canPost && (
      <form className="chat-input" data-tour="chat-input" onSubmit={send}>
        <input
          ref={fileRef}
          type="file"
          accept="image/*,video/*"
          style={{ display: 'none' }}
          onChange={pickPhoto}
        />
        <input
          ref={selfieRef}
          type="file"
          accept="image/*"
          capture="user"
          style={{ display: 'none' }}
          onChange={pickPhoto}
        />
        <div className="attach-row">
          {canPost && (
            <>
              <button type="button" className="btn-attach" onClick={() => fileRef.current?.click()} title="Foto da galeria"><Icon name="photo" /></button>
              <button type="button" className="btn-attach" onClick={() => selfieRef.current?.click()} title="Selfie"><Icon name="camera" /></button>
              {active && (
                live?.is_me
                  ? <button type="button" className="btn-attach live-on live-stop" onClick={stopLive} title="Parar live"><Icon name="stop" /> Parar live</button>
                  : (live && !(dj && dj.id === user?.id))
                    ? null
                    : <button type="button" className={`btn-attach live-btn${dj && dj.id === user?.id && live ? ' dj-takeover' : ''}${!inRange ? ' far-off' : ''}`} onClick={() => setLiveAsk(true)} title={!inRange ? 'Você tá longe do rolê, live só de dentro' : (dj && dj.id === user?.id && live ? 'Live do artista, toma o palco de quem tá ao vivo' : 'Transmitir ao vivo (só 1 por vez)')}><Icon name="video" /></button>
              )}
              <button type="button" className={`btn-attach${voice ? ' rec' : ''}`} onClick={voice ? () => stopVoice(false) : startVoice} title="Mensagem de voz">{voice ? <Icon name="stop" /> : <Icon name="mic" />}</button>
              <button type="button" className="btn-attach" onClick={() => setShowPoll(s => !s)} title="Criar enquete"><Icon name="poll" /></button>
              <button type="button" className="btn-attach" onClick={sendMeetup} title="Marcar ponto de encontro aqui"><Icon name="pin" /></button>
            </>
          )}
          {!youHere && (
            <button type="button" className="btn-attach" onClick={sendEta} title="Tô a caminho, avisa quando chega">🚗</button>
          )}
        </div>
        {mentionMatches.length > 0 && (
          <div className="mention-picker">
            {mentionMatches.map(p => (
              <button type="button" key={p.id} className="mention-opt" onClick={() => pickMention(p)}>
                {p.photo_url
                  ? <img src={p.photo_url} alt="" referrerPolicy="no-referrer" />
                  : <span>{p.avatar || (p.is_anon ? '🎭' : '😎')}</span>}
                {p.display_name}
              </button>
            ))}
          </div>
        )}
        <div className="input-row">
          <input
            className="text-input"
            value={text}
            onChange={e => { setText(e.target.value); onType(); }}
            onFocus={onType}
            placeholder="Joga a energia no bate-papo..."
            maxLength={500}
          />
          <button type="submit" className="btn-send" disabled={!text.trim()}>➤</button>
        </div>
        {voice && (
          <div className="voice-bar">
            <span className="voice-dot" />
            <span className="voice-rec-label">gravando {fmtDur(voice.secs)}</span>
            <button type="button" className="btn-mini ghost" onClick={() => stopVoice(false)}>✕</button>
            <button type="button" className="btn-send" onClick={() => stopVoice(true)}>➤</button>
          </div>
        )}
      </form>
      )}

      {liveAsk && (
        <div className="modal-backdrop" onClick={() => setLiveAsk(false)}>
          <div className="modal confirm-modal" onClick={e => e.stopPropagation()}>
            <button className="modal-close" onClick={() => setLiveAsk(false)}>✕</button>
            <h2>🎥 Começar live?</h2>
            <p className="hint">A live transmite o rolê em tempo real pra todo mundo que tiver o app aberto, e só funciona de dentro do rolê. Câmera e microfone serão ativados.</p>
            <button className="btn-primary big" onClick={() => { setLiveAsk(false); startLive(); }}>▶ Começar live</button>
            <button className="btn-secondary big" onClick={() => setLiveAsk(false)}>Cancelar</button>
          </div>
        </div>
      )}

      {showTypeInfo && party && (
        <div className="modal-backdrop" onClick={() => setShowTypeInfo(false)}>
          <div className="modal confirm-modal" onClick={e => e.stopPropagation()}>
            <button className="modal-close" onClick={() => setShowTypeInfo(false)}>✕</button>
            <h2>{partyTypes[party.party_type]?.label || 'Rolê'}</h2>
            <p className="hint">{partyTypes[party.party_type]?.desc || ''}</p>
            <div className="type-tips">
              {(TYPE_TIPS[party.party_type] || []).map((t, i) => (
                <p key={i} className="type-tip">{t}</p>
              ))}
            </div>
          </div>
        </div>
      )}

      {shareOpen && (
        <div className="modal-backdrop" onClick={() => setShareOpen(false)}>
          <div className="modal share-modal" onClick={e => e.stopPropagation()}>
            <button className="modal-close" onClick={() => setShareOpen(false)}>✕</button>
            <h2>↗ Compartilhar rolê</h2>
            <p className="hint">Manda o link pra galera entrar junto no rolê</p>
            <div className="share-grid">
              <button className="share-app wa" onClick={() => shareTo('whatsapp')}>
                <span className="share-ico">💬</span>WhatsApp
              </button>
              <button className="share-app tg" onClick={() => shareTo('telegram')}>
                <span className="share-ico">✈️</span>Telegram
              </button>
              <button className="share-app ig" onClick={async () => {
                try { await navigator.clipboard.writeText(shareText()); } catch {}
                setShareOpen(false); flash('Texto copiado, cola no direct do Instagram');
              }}>
                <span className="share-ico">📸</span>Instagram
              </button>
              <button className="share-app x" onClick={() => shareTo('x')}>
                <span className="share-ico">𝕏</span>X
              </button>
              <button className="share-app fb" onClick={() => shareTo('facebook')}>
                <span className="share-ico">f</span>Facebook
              </button>
              <button className="share-app cp" onClick={() => shareTo('copy')}>
                <span className="share-ico">🔗</span>Copiar link
              </button>
            </div>
            {navigator.share && (
              <button className="btn-secondary share-more" onClick={shareNative}>
                ⋯ Mais apps…
              </button>
            )}
          </div>
        </div>
      )}

      {personMenu && (
        <div className="modal-backdrop" onClick={() => setPersonMenu(null)}>
          <div className="modal confirm-modal" onClick={e => e.stopPropagation()}>
            <button className="modal-close" onClick={() => setPersonMenu(null)}>✕</button>
            <div className="person-card-head">
              {personMenu.photo_url
                ? <img className="person-photo" src={personMenu.photo_url} alt="" referrerPolicy="no-referrer" />
                : <span className="person-emoji">{personMenu.avatar || (personMenu.is_anon ? '🎭' : '😎')}</span>}
              <h2>{personMenu.display_name || 'Alguém'}{farTag(personMenu.id)}</h2>
            </div>
            <p className="hint">No rolê</p>
            {active && (
              <div className="confirm-actions">
                <button className={`btn-secondary${!inRange ? ' far-off' : ''}`}
                  title={!inRange ? farFeatureMsg : undefined}
                  onClick={() => {
                    if (!inRange) return flash(farFeatureMsg);
                    setFlirtFor(personMenu); setFlirtText(''); setPersonMenu(null);
                  }}>
                  😘 Paquerar
                </button>
                <button className={`btn-primary${!inRange ? ' far-off' : ''}`}
                  title={!inRange ? farFeatureMsg : undefined}
                  onClick={() => {
                    if (!inRange) return flash(farFeatureMsg);
                    setConfirmFor(personMenu); setPersonMenu(null);
                  }}>
                  🛡️ Pedir confirmação de encontro
                </button>
                {isMediator && !personMenu.is_anon && (
                  <button className="btn-secondary" onClick={() => { setPartyDj(personMenu); setPersonMenu(null); }}>
                    {dj?.id === personMenu.id
                      ? <><Icon name="headphones" size={13} /> Remover artista</>
                      : <><Icon name="headphones" size={13} /> Marcar como artista</>}
                  </button>
                )}
                {isMediator && personMenu.id !== user?.id && (
                  <button className="btn-secondary" onClick={() => {
                    const muted = mutes.some(m => m.user_id === personMenu.id);
                    (muted ? unmuteUser(personMenu.id) : muteUser(personMenu.id));
                  }}>
                    {mutes.some(m => m.user_id === personMenu.id)
                      ? '🔊 Reativar no rolê'
                      : '🔇 Silenciar no rolê'}
                  </button>
                )}
              </div>
            )}
            {!inRange && <p className="hint">📍 Paquera e confirmação só destravam dentro do rolê</p>}
            <div className="confirm-actions" style={{ marginTop: 10 }}>
              <button className="btn-secondary" onClick={() => toggleBlock(personMenu)}>
                {blockedIds.has(personMenu.id) ? '✅ Desbloquear' : '🚫 Bloquear'}
              </button>
              <button className="btn-secondary" onClick={() => { setReportFor(personMenu); setReportReason(''); setPersonMenu(null); }}>
                🚩 Denunciar
              </button>
            </div>
          </div>
        </div>
      )}

      {reportFor && (
        <div className="modal-backdrop" onClick={() => setReportFor(null)}>
          <div className="modal confirm-modal" onClick={e => e.stopPropagation()}>
            <button className="modal-close" onClick={() => setReportFor(null)}>✕</button>
            <h2>🚩 Denunciar {reportFor.display_name || 'a pessoa'}</h2>
            <p className="hint">O que aconteceu? (opcional)</p>
            <textarea
              className="text-input" rows={3} maxLength={300}
              placeholder="Ex: spam, assédio, golpe…"
              value={reportReason} onChange={e => setReportReason(e.target.value)}
            />
            <div className="confirm-actions">
              <button className="btn-secondary" onClick={() => setReportFor(null)}>Cancelar</button>
              <button className="btn-primary" onClick={sendReport}>Enviar denúncia</button>
            </div>
          </div>
        </div>
      )}

      {flirtFor && (
        <div className="modal-backdrop" onClick={() => setFlirtFor(null)}>
          <div className="modal confirm-modal" onClick={e => e.stopPropagation()}>
            <button className="modal-close" onClick={() => setFlirtFor(null)}>✕</button>
            <h2>😘 Cantada pra {flirtFor.display_name || 'a pessoa'}</h2>
            <p className="hint">Escreve sua cantada ou deixa vazio pra uma surpresa 🎲</p>
            <textarea
              className="text-input" rows={3} maxLength={140}
              placeholder="Ex: seu sorriso tá comprometendo a pista inteira"
              value={flirtText} onChange={e => setFlirtText(e.target.value)}
              style={{ width: '100%', resize: 'none' }}
            />
            <div className="confirm-actions" style={{ marginTop: 12 }}>
              <button className="btn-secondary" onClick={() => setFlirtText(FLIRT_LINES[Math.floor(Math.random() * FLIRT_LINES.length)])}>🎲 Surpreenda-me</button>
              <button className="btn-primary" onClick={() => sendFlirt(flirtFor, flirtText)}>💌 Enviar</button>
            </div>
            <p className="hint" style={{ marginTop: 10 }}>Se a pessoa for Premium, ela vê quem foi e a sua mensagem, free vê só a contagem 😘</p>
          </div>
        </div>
      )}

      {showRides && (
        <div className="modal-backdrop" onClick={() => setShowRides(false)}>
          <div className="modal rides-modal" onClick={e => e.stopPropagation()}>
            <button className="modal-close" onClick={() => setShowRides(false)}>✕</button>
            <h2>🛻 Carona</h2>
            <p className="hint">Oferece ou pede carona pra quem tá no rolê, a proposta aparece no bate-papo.</p>
            {rideDraft ? (
              <form className="poll-form" onSubmit={e => { e.preventDefault(); postRide(rideDraft, rideNote); }}>
                <input className="text-input" value={rideNote} onChange={e => setRideNote(e.target.value)}
                  placeholder={rideDraft === 'offer' ? 'Onde você pode deixar? (ex: Plano Piloto, Saída Sul)' : 'Pra onde você precisa? (opcional)'}
                  maxLength={140} autoFocus />
                <div className="poll-form-actions">
                  <button type="submit" className="btn-mini">{rideDraft === 'offer' ? '🚗 Publicar oferta' : '🙋 Publicar pedido'}</button>
                  <button type="button" className="btn-mini ghost" onClick={() => { setRideDraft(null); setRideNote(''); }}>✕</button>
                </div>
              </form>
            ) : hasCombined ? (
              <p className="hint">🚗 Você já tem carona combinada, desfaz o combinado no card pra oferecer de novo.</p>
            ) : (<>
            <div className="ride-actions">
              <button className={`btn-primary${!inRange ? ' far-off' : ''}`}
                title={!inRange ? farFeatureMsg : undefined}
                onClick={() => {
                  if (!inRange) return flash(farFeatureMsg);
                  setRideDraft('offer'); setRideNote('');
                }}>🚗 Posso dar carona</button>
              <button className={`btn-secondary${!inRange ? ' far-off' : ''}`}
                title={!inRange ? farFeatureMsg : undefined}
                onClick={() => {
                  if (!inRange) return flash(farFeatureMsg);
                  user?.is_premium ? (setRideDraft('request'), setRideNote('')) : openPremium();
                }}>
                🙋 Preciso de carona{!user?.is_premium ? ' 🔒' : ''}
              </button>
            </div>
            {!inRange && <p className="hint">📍 Carona é combinada no rolê, vem pra perto primeiro</p>}
            </>)}
            {rides.length === 0 && <p className="hint rides-empty">Ninguém de carona por aqui ainda.</p>}
            <div className="rides-list">
            {rides.map(r => {
              const isMine = r.user_id === user?.id;
              const myCall = (r.calls || []).find(c => c.caller_id === user?.id);
              const pendingCalls = isMine ? (r.calls || []).filter(c => c.status === 'pending') : [];
              const acceptedCall = isMine
                ? (r.calls || []).find(c => c.status === 'accepted')
                : (myCall?.status === 'accepted' ? myCall : null);
              const matchedName = isMine ? acceptedCall?.caller_name : r.display_name;
              const declined = !isMine && myCall?.status === 'declined';
              return (
              <div key={r.id} className={'ride-card' + (isMine ? ' mine' : '')}>
                <div className="ride-head">
                  <span className="ride-emoji">{r.direction === 'offer' ? '🚗' : '🙋'}</span>
                  <div className="ride-main">
                    <b>{r.display_name || 'Alguém'}</b>{farTag(r.user_id)}
                    <span className="ride-sub">
                      {isMine
                        ? (r.direction === 'offer' ? 'Ofertado por você' : 'Pedido seu')
                        : (r.direction === 'offer' ? 'pode levar' : 'precisa de carona')}
                    </span>
                  </div>
                  <div className="ride-btns">
                    {!isMine && !acceptedCall && !myCall && !declined && !user?.is_anon && !hasCombined && (
                      r.direction === 'offer'
                        ? (user?.is_premium
                          ? <button className="btn-primary small" onClick={() => callRide(r)}>💬 Chamar</button>
                          : <button className="btn-secondary small locked" onClick={() => { flash('💎 Só quem é premium pode chamar pra combinar carona'); openPremium(); }} title="Chamar carona é premium">💬 Chamar 🔒</button>)
                        : <button className="btn-primary small" onClick={() => callRide(r)}>🚗 Oferecer carona</button>
                    )}
                    {isMine && !acceptedCall && (
                      <button className="btn-secondary small" onClick={() => closeRide(r.id, false)}>Cancelar</button>
                    )}
                  </div>
                </div>
                {r.note && <p className="ride-note">“{r.note}”</p>}
                {myCall?.status === 'pending' && !isMine && (
                  <span className="ride-status-line">⏳ Esperando {r.display_name || 'a pessoa'} responder…</span>
                )}
                {declined && (
                  <span className="ride-status-line">❌ Recusado, não dá pra chamar de novo</span>
                )}
                {acceptedCall && !isMine && (
                  <span className="ride-status-line ok">🤝 Combinado com {matchedName || 'a pessoa'}</span>
                )}
                {isMine && acceptedCall && (
                  <span className="ride-status-line ok">🤝 Carona combinada!</span>
                )}
                {pendingCalls.length > 0 && (
                  <div className="ride-call-strip">
                    <span className="txt">📞 {pendingCalls.map(c => c.caller_name).join(', ')} quer{pendingCalls.length > 1 ? 'em' : ''} combinar essa carona, aceita?</span>
                    {pendingCalls.map(c => (
                      <span key={c.id} className="ride-btns">
                        <button className="btn-primary small" onClick={() => respondCall(c.id, true)}>✅ Aceitar</button>
                        <button className="btn-secondary small" onClick={() => respondCall(c.id, false)}>Recusar</button>
                      </span>
                    ))}
                  </div>
                )}
                {acceptedCall && (
                  <button className="btn-primary small ride-combine" onClick={() => combineRide(matchedName)}>📍 Combinar, manda minha localização</button>
                )}
                {acceptedCall && (
                  <button className="btn-secondary small ride-uncombine" onClick={uncombineRide}>↩️ Desfazer combinado</button>
                )}
              </div>
              );
            })}
            </div>
          </div>
        </div>
      )}

      {showFlirts && (
        <div className="modal-backdrop" onClick={() => setShowFlirts(false)}>
          <div className="modal confirm-modal" onClick={e => e.stopPropagation()}>
            <button className="modal-close" onClick={() => setShowFlirts(false)}>✕</button>
            <h2>😘 Quem flertou com você</h2>
            {!flirtInfo.premium ? (
              <div>
                <p className="hint">
                  {flirtInfo.count > 0
                    ? <><b>{flirtInfo.count}</b> pessoa{flirtInfo.count > 1 ? 's' : ''} flertou{flirtInfo.count > 1 ? 'ram' : ''} com você essa noite 🔒</>
                    : 'Ninguém flertou com você ainda. A primeira resposta é a mais difícil.'}
                </p>
                {flirtInfo.count > 0 && (
                  <button className="btn-primary" onClick={() => openPremium()}>⭐ Ver quem foi (Premium)</button>
                )}
              </div>
            ) : (
            <>
            {flirtInfo.suitors.length === 0 && (
              <p className="hint">Ninguém flertou com você ainda. A primeira resposta é a mais difícil.</p>
            )}
            {flirtInfo.suitors.map(s => (
              <div key={s.user_id + s.created_at} className="suitor-row">
                <span className="person-emoji">
                  {s.photo_url && !user?.is_anon
                    ? <img className="person-photo" src={s.photo_url} alt="" referrerPolicy="no-referrer" />
                    : (s.avatar || (s.is_anon ? '🎭' : '😎'))}
                </span>
                <span className="suitor-info">
                  <b>{s.display_name || 'Alguém'}</b>
                  <small>“{s.line}”</small>
                </span>
                <button className="btn-secondary small" onClick={() => { setShowFlirts(false); setFlirtFor({ id: s.user_id, display_name: s.display_name }); setFlirtText(''); }}>
                  Devolver
                </button>
              </div>
            ))}
            </>
            )}
          </div>
        </div>
      )}

      {showMedia && (
        <div className="modal-backdrop" onClick={() => setShowMedia(false)}>
          <div className="modal confirm-modal" onClick={e => e.stopPropagation()}>
            <button className="modal-close" onClick={() => setShowMedia(false)}>✕</button>
            <h2>👥 Mídia & filtro</h2>
            <>
                <h3 style={{ margin: '10px 0 6px' }}>Co-mediadores</h3>
                <p className="hint">Quem tá na mídia divide os poderes do mediador: renomear, trancar e encerrar o rolê.</p>
                {comods.map(c => (
                  <div key={c.id} className="suitor-row">
                    <span className="person-emoji">{c.avatar || (c.is_anon ? '🎭' : '😎')}</span>
                    <span className="suitor-info"><b>{c.display_name || 'Alguém'}</b><small>da mídia</small></span>
                    {(c.id === user?.id || user?.id === mediator?.id) && (
                      <button className="btn-secondary small" onClick={() => removeComod(c.id)}>Remover</button>
                    )}
                  </div>
                ))}
                {user?.id === mediator?.id && (
                <div style={{ marginTop: 10 }}>
                  {[...peopleList].filter(p => p.id !== user?.id && p.id !== mediator?.id && !comods.some(c => c.id === p.id)).map(p => (
                    <button key={p.id} className="btn-secondary small" style={{ margin: '0 6px 6px 0' }}
                      onClick={() => inviteComod(p)}>
                      + {p.display_name || 'Alguém'}
                    </button>
                  ))}
                </div>
                )}
                <h3 style={{ margin: '18px 0 6px' }}>🚫 Filtro do bate-papo</h3>
                <p className="hint">Palavras banidas, separadas por vírgula. Mensagens com elas são bloqueadas.</p>
                <input className="text-input" style={{ width: '100%', marginBottom: 8 }}
                  placeholder="ex: nome1, nome2, termo" value={bannedText}
                  onChange={e => setBannedText(e.target.value)} />
                <button className="btn-primary" onClick={saveBanned}>Salvar filtro</button>
                <h3 style={{ margin: '18px 0 6px' }}>🔇 Silenciados{openReports > 0 ? ` · 🚩 ${openReports} denúncia${openReports > 1 ? 's' : ''}` : ''}</h3>
                <p className="hint">Quem tá silenciado não manda mensagem nesse rolê. Com 3 denúncias o Agita silencia sozinho.</p>
                {mutes.length === 0 && <p className="hint">Ninguém silenciado.</p>}
                {mutes.map(mu => (
                  <div key={mu.user_id} className="suitor-row">
                    <span className="person-emoji">{mu.avatar || (mu.is_anon ? '🎭' : '😎')}</span>
                    <span className="suitor-info">
                      <b>{mu.display_name || 'Alguém'}</b>
                      <small>{mu.muted_by === 'auto' ? '🤖 automático por denúncias' : 'pelo mediador'}</small>
                    </span>
                    <button className="btn-secondary small" onClick={() => unmuteUser(mu.user_id)}>Reativar</button>
                  </div>
                ))}
            </>
          </div>
        </div>
      )}

      {confirmFor && (
        <div className="modal-backdrop" onClick={() => setConfirmFor(null)}>
          <div className="modal confirm-modal" onClick={e => e.stopPropagation()}>
            <button className="modal-close" onClick={() => setConfirmFor(null)}>✕</button>
            <h2>🛡️ Confirmação de encontro</h2>
            <p>Pede pra <b>{confirmFor.display_name}</b> confirmar que vocês tão juntos.
              {' '}O pedido e a resposta <b>aparecem no bate-papo</b>, nada fica secreto.</p>
            <div className="confirm-actions">
              <button className="btn-primary" onClick={() => askConfirm(confirmFor, true)}>🛡️ Enviar pedido de confirmação</button>
            </div>
          </div>
        </div>
      )}

      {incomingConfirm && !Capacitor.isNativePlatform() && (
        <div className="modal-backdrop" onClick={() => setIncomingConfirm(null)}>
          <div className="modal confirm-modal" onClick={e => e.stopPropagation()}>
            <button className="modal-close" onClick={() => answerConfirm(false)}>✕</button>
            <h2>🛡️ Confirmação de encontro</h2>
            <p><b>{incomingConfirm.from?.display_name || 'Alguém'}</b> pediu confirmação
              {' '}de que vocês estão juntos agora.</p>
            <p className="hint">Só confirme se for verdade, o registro fica salvo.</p>
            <div className="confirm-actions">
              <button className="btn-primary" onClick={() => answerConfirm(true)}>✅ Tô com essa pessoa</button>
              <button className="btn-secondary" onClick={() => answerConfirm(false)}>Não confirmo</button>
            </div>
          </div>
        </div>
      )}

      {confirmAsk && (
        <div className="modal-backdrop" onClick={() => setConfirmAsk(null)}>
          <div className="modal confirm-modal" onClick={e => e.stopPropagation()}>
            <button className="modal-close" onClick={() => setConfirmAsk(null)}>✕</button>
            <h2>{confirmAsk.title}</h2>
            <p>{confirmAsk.text}</p>
            <div className="confirm-actions">
              <button
                className={confirmAsk.danger ? 'btn-danger' : 'btn-primary'}
                onClick={() => { const f = confirmAsk.onOk; setConfirmAsk(null); f?.(); }}
              >
                {confirmAsk.okText || 'Confirmar'}
              </button>
              <button className="btn-secondary" onClick={() => setConfirmAsk(null)}>Cancelar</button>
            </div>
          </div>
        </div>
      )}

      {renameDraft !== null && (
        <div className="modal-backdrop" onClick={() => setRenameDraft(null)}>
          <div className="modal confirm-modal" onClick={e => e.stopPropagation()}>
            <button className="modal-close" onClick={() => setRenameDraft(null)}>✕</button>
            <h2>✏️ Renomear rolê</h2>
            <input
              className="text-input" style={{ width: '100%', margin: '10px 0 4px' }}
              maxLength={60} autoFocus
              value={renameDraft} onChange={e => setRenameDraft(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') saveRename(); }}
            />
            <div className="confirm-actions">
              <button className="btn-primary" onClick={saveRename}>Salvar</button>
              <button className="btn-secondary" onClick={() => setRenameDraft(null)}>Cancelar</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
