import crypto from 'crypto';

// ---------- helpers ----------
export const uuid = () => crypto.randomUUID();
export const hashPass = (p) => crypto.createHash('sha256').update('agita:' + p).digest('hex');

export function haversineM(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

// hora local do servidor (Brasil ~ UTC-3; simplificação aceitável pro MVP)
export function localHour() {
  return new Date().getHours();
}

export const STYLES = [
  'Techno', 'House', 'Trance', 'Drum & Bass', 'Dubstep',
  'Hardstyle', 'Phonk', 'Trap', 'Melodic Techno', 'Bass',
  'Ambient', 'Disco',
];

// ---------- tipos de rolê ----------
// cada tipo define: rótulo, ícone, raio de detecção e prompts de quebra-gelo próprios
export const PARTY_TYPES = {
  festinha: {
    label: 'Rolêzinho', icon: '🎉', radius: 300,
    desc: 'Casa, quintal, roda de amigos — o rolê mais próximo',
    prompts: [
      '🏠 Casa cheia: quem é da família e quem é visita?',
      '🎧 O rolê mais insano que essa casa já copiou?',
      '🍾 Saideira ou a noite inteira? Responde com sinceridade',
      '🎶 Se esse rolê fosse uma faixa, qual o BPM do clima?',
      '✨ O que ninguém da galera sabe que você faz?',
      '🥂 Brinde pra abrir a noite — o que tá no copo?',
      '🎧 Quem assume o comando do som hoje?',
      '🔥 O pior "deu ruim" desse rolê — e como sobreviveu?',
      '🤠 E aí, candango: quem aqui é do DF nesse rolê?',
    ],
  },
  after: {
    label: 'After / Madrugada', icon: '🌙', radius: 400,
    desc: 'Depois do evento, alta madrugada',
    prompts: [
      '🌙 Madrugada viva: quem aguenta até o sol nascer?',
      '☕ Esquenta pro after ou direto pro drop?',
      '🎧 O set que tá segurando essa madrugada',
      '🔥 Sobrevivência ou tem mais? Qual o plano real?',
      '🥤 Água e café: o que tá te mantendo de pé?',
      '🎶 Qual track só toca depois das 4h? Nomeia',
      '🌅 Quem vai até o pôr do sol — ou além dele?',
      '💜 O after mais marcante que você já viveu',
    ],
  },
  openair: {
    label: 'Open Air', icon: '🌳', radius: 800,
    desc: 'Evento ao ar livre, parque, praia',
    prompts: [
      '🌳 Sol na cara e grave no peito: status do rolê?',
      '📍 Ponto de encontro marcado com a galera?',
      '🎧 Artista que tinha que tá no lineup desse rolê',
      '🥤 Hidratação check — no open air, água é lei',
      '📸 Melhor spot do rolê pra foto ou vídeo?',
      '🎶 O som que tá marcando esse dia',
      '😎 Look mais insano da galera — descreve',
      '🔥 Melhor rolê ao ar livre da tua vida?',
    ],
  },
  rave: {
    label: 'Rave / Festival', icon: '🎆', radius: 1500,
    desc: 'Festival, rave grande, evento com estrutura',
    prompts: [
      '🎆 Festival mode: qual palco é o teu hoje?',
      '🎧 Set que vai ser lembrado daqui 10 anos?',
      '👥 Grupo de sobrevivência montado?',
      '💧 Água check — o grave não para, a hidratação também',
      '🎶 Artista que tinha que fechar o festival',
      '📍 Ponto oficial do grupo marcado?',
      '🔥 Melhor rave ou festival da tua vida?',
      '✨ O que te fez vir nesse rolê?',
    ],
  },
  estudio: {
    label: 'Estúdio / Sessão', icon: '🎛️', radius: 200,
    desc: 'Produção, DJ set, sessão de som',
    prompts: [
      '🎛️ O que tá saindo do forno hoje?',
      '🎧 Estilo da sessão — techno, house, drum?',
      '💿 Sample ou synth viciado do momento',
      '🎚️ BPM da sessão: rápido ou pesado?',
      '✨ Inspiração do dia — o que te move?',
      '🎶 Reference track do momento — manda',
      '🎧 Quem aqui produz também?',
      '🔥 Projeto que você tem vergonha (mas ama)?',
      '🤠 E aí, candango: quem aqui é do DF nessa sessão?',
    ],
  },
  aniversario: {
    label: 'Aniversário', icon: '🎂', radius: 300,
    desc: 'Festa de aniversário, bolo, parabéns',
    prompts: [
      '🎂 Feliz aniversário! Qual a idade que tá fazendo?',
      '🕯️ Quantas velas vai soprar esse ano?',
      '🍾 O presente mais doido que já ganharam pra você',
      '🎤 A música que não pode faltar no parabéns',
      '✨ O que você mais curtiu até agora da festa?',
      '🥳 Aniversário de quem? Manda parabéns no chat',
      '🎁 Presente da galera: o melhor e o mais esquisito?',
      '🔥 Melhor aniversário que você já viveu — conta aí',
    ],
  },
  churrasco: {
    label: 'Churrasco', icon: '🍖', radius: 400,
    desc: 'Churrasco, churras, derby de carne',
    prompts: [
      '🍖 Ponto da carne hoje: mal passada, ao ponto ou bem passada?',
      '🔥 Quem é o churrasqueiro oficial da resenha?',
      '🥤 Chope ou refri? O veredito da galera',
      '🍔 Pão de alho ou mandioca? Não vale fugir',
      '🎤 O sertanejo que não pode faltar na caixa',
      '😋 O melhor churrasco que você já foi na vida?',
      '🥩 Carne de primeira ou a conversa é que é o prato?',
      '✨ O que não pode faltar na sua mesa de churrasco?',
    ],
  },
  namorados: {
    label: 'Dia dos Namorados', icon: '💑', radius: 300,
    desc: 'Encontro romântico, date, dia dos namorados',
    prompts: [
      '💑 Como vocês se conheceram? Conta a origem',
      '✨ O que te conquistou na primeira vez?',
      '🍷 Jantar à luz de vela ou programa mais roots?',
      '🎁 Presente trocado ou ainda deve? Sem pressão',
      '🥰 Melhor date que vocês já viveram juntos?',
      '💌 Uma mensagem pro crush que tá do lado',
      '🌙 Plano pro resto da noite — e pro dia seguinte?',
      '💍 E aí, tem pedido rolando ou tá na fase de curtir?',
    ],
  },
  recepcao: {
    label: 'Recepção / Casamento', icon: '🥂', radius: 500,
    desc: 'Casamento, formatura, festa de debutante',
    prompts: [
      '🥂 Brinde de abertura — o que tá na taça?',
      '💃 Primeira dança: quem arrisca primeiro?',
      '✨ O look mais impecável da festa — descreve',
      '🎂 O momento mais marcante até agora?',
      '📸 Foto oficial do grupo — para tudo e sorri',
      '💌 Manda um recado pra quem não pôde vir',
      '🎶 O hit que tá tocando e todo mundo cantando junto',
      '🥰 Pra quem é essa festa — o motivo da celebração?',
    ],
  },
};
export const DEFAULT_PARTY_TYPE = 'festinha';
export function partyType(t) { return PARTY_TYPES[t] || PARTY_TYPES[DEFAULT_PARTY_TYPE]; }

// ---------- categorias de eventos externos ----------
// o classificador roda sobre nome + descrição + venue + organizador de
// cada evento raspado. A ordem importa: a primeira categoria que casar
// vence — termos mais específicos (comédia, infantil, religioso) vêm
// antes dos genéricos (shows, outros).
export const EVENT_CATEGORIES = {
  eletronica: { label: 'Eletrônica', icon: '🎧', color: '#ec4899', desc: 'Techno, house, rave, funk, bass' },
  shows:      { label: 'Shows', icon: '🎤', color: '#f97316', desc: 'Banda, sertanejo, MPB, rock, turnê' },
  comedia:    { label: 'Stand-up', icon: '🎤', color: '#eab308', desc: 'Comédia, stand-up, improviso' },
  teatro:     { label: 'Teatro', icon: '🎭', color: '#a78bfa', desc: 'Peça, musical, monólogo, ópera' },
  esportes:   { label: 'Esportes', icon: '⚽', color: '#22c55e', desc: 'Futebol, corrida, ginástica, treino' },
  infantil:   { label: 'Infantil', icon: '🧸', color: '#38bdf8', desc: 'Teatro infantil, circo, festa kids' },
  religioso:  { label: 'Religioso', icon: '⛪', color: '#f59e0b', desc: 'Culto, missa, louvor, gospel' },
  outros:     { label: 'Outros', icon: '🎪', color: '#94a3b8', desc: 'Feiras, workshops, eventos diversos' },
};

// boundary unicode: \b do JS é ASCII e falha em palavras terminadas em
// acento ("Forró", "axé", "turnê") — (?<!\p{L})/(?!\p{L}) cobre tudo
const WB = '(?<![\\p{L}\\p{N}])(?:%s)(?![\\p{L}\\p{N}])';
const catRE = inner => new RegExp(WB.replace('%s', inner), 'iu');
const EVENT_CATEGORY_RULES = [
  ['comedia', catRE('stand[\\s-]?up|com[eé]dia|improviso|humor|palestrante c[oô]mico|risadas? garantidas?')],
  ['infantil', catRE('infantil|kids|children\'?s|circo|m[aá]gica para crian|personagens?|princesas?|kids club|teatro infantil|festa infantil')],
  ['religioso', catRE('culto|missa|gospel|louvor|adora[cç][aã]o|prega[cç][aã]o|evang[eé]lic|cat[oó]lic|assembleia de deus|adventista|batista|metodista|umbanda|candombl[eé]|terreiro|festival gospel')],
  ['esportes', catRE('futebol|fut[ée]is|society|basquete|v[oô]lei|handebol|futsal|corrida|maratona|meia maratona|ciclismo|bike|pedal|trilha|trilhada|caminhada|surf|skate|gin[aá]stica|yoga|crossfit|corrida de rua|desafio|campeonato|competi[cç][aã]o|exposi[cç][aã]o|treino funcional')],
  ['teatro', catRE('pe[cç]a|teatro|musical|mon[oó]logo|[oó]pera|ballet|dramaturgia|espet[aá]culo teatral|mostra de teatro|encontro de teatro')],
  ['eletronica', catRE('techno|house|psy[-\\s]?trance|psy|rave|open[-\\s]?air|drum\\s*(?:and|n\'?n?)\\s*bass|dnb|dubstep|trance|electro|phonk|baile funk|funk 150|hardstyle|breakbeat|synthwave|future rave|edm|melodic|festival de m[uú]sica eletr[oô]nica|m[uú]sica eletr[oô]nica|bass|trap|grave|hardgroove|bass house|afro ?house|funk carioca|mandelao')],
  ['shows', catRE('show|turn[eê]|concert|live music|banda|artista|sertanejo|forr[oó]|pagode|samba|ax[eé]|mpb|rock|pop|soul|reggae|hip[- ]?hop|rap|eletr[oô]nica|orquestra|cover|karaok[eê]|festival de m[uú]sica|feira de som|mod[aã]o|country|vanera|ranchera|banda gospel')],
];

// devolve a chave da categoria dominante do texto (nome+desc+venue+org).
// Sem match → 'outros'. Usado por TODOS os coletores (Sympla, Rolebom,
// Ingresse, Bilheteria) — texto já vem concatenado pelo chamador.
export function eventCategory(text) {
  for (const [cat, re] of EVENT_CATEGORY_RULES) {
    if (re.test(text || '')) return cat;
  }
  return 'outros';
}

// ---------- saneamento de nome de rolê ----------
// bloqueia termos duvidosos em nomes auto-gerados (IA ou lugar do mapa)
// ou digitados à mão — palavrão, drogas, conteúdo sexual, política
const BAD_NAME_RE = /\b(merda|puta|putaria|puto|caralho|cacete|buceta|cu\b|viado|viadagem|bicha|arrombado|arrombada|fdp|corno|cuzão|maconha|maconheiro|coca[ií]na|coca\b|crack|ecstasy|balinha de melhoria|ketamina|lsd|porn[oô]|xvideos|orgia|suruba|gozo|gozar|bucetinha|piroca|rola\b|xota|pepeca|rabuda|bunda grande|novinha|novinho|loli|lolita|prefeitura|governo|lula|bolsonaro|petista|bolsonarista)\b/i;

export function cleanPartyName(raw, maxLen = 60) {
  if (typeof raw !== 'string') return null;
  // normaliza: tira aspas/quebras, colapsa espaços, remove emojis soltos nas pontas
  let n = raw.replace(/["'“”‘’`]/g, '').replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
  n = n.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N})\]]+$/gu, '').trim();
  if (!n || n.length < 3 || n.length > maxLen) return null;
  if (BAD_NAME_RE.test(n)) return null;
  return n;
}

// aliases aleatórios pra usuários anônimos — duas palavras da cena, tipo "Neon Rider"
export const ANON_ADJ = [
  'Neon','Lunar','Elétrico','Sagrado','Brutal','Vapor','Digital','Analógico',
  'Onda','Grave','Agudo','Fantasma','Noturno','Solar','Cósmico','Rítmico',
  'Sônico','Psy','Tribal','Urbano','Selvagem','Místico','Veloz','Pesado',
  'Leve','Laser','Holograma','Zen','Tóxico','Doce','Azedo','Suave',
  'Hard','Melódico','Minimal','Máximo','Sub','Mid','Tremor','Pulso',
];
export const ANON_NOUN = [
  'Profeta','Andarilho','Viajante','Rider','Runner','Dancer','Listener','Maker',
  'Keeper','Hunter','Walker','Drifter','Surfer','Raver','Head','Selector',
  'Musher','Shaman','Totem','Sinal','Vetor','Pulso','Onda','Frequência',
  'Vibe','Ritmo','Batida','Drop','Build','Riser','Bass','Kick',
  'Snare','Synth','Vinil','Fita','Walkman','Rolê','Rave','Booth',
  'Cipher','Cabine','After','Open','Air','Set','Mix','Master',
];
export function anonName() {
  const a = ANON_ADJ[Math.floor(Math.random() * ANON_ADJ.length)];
  const n = ANON_NOUN[Math.floor(Math.random() * ANON_NOUN.length)];
  return `${a} ${n}`;
}

// janela noturna: peso 1 entre 22h-6h, 0.5 entre 6h-10h e 18h-22h, 0.1 resto
export function nightWeight() {
  const h = localHour();
  if (h >= 22 || h < 6) return 1;
  if ((h >= 6 && h < 10) || (h >= 18 && h < 22)) return 0.5;
  return 0.1;
}
