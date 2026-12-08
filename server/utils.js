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
};
export const DEFAULT_PARTY_TYPE = 'festinha';
export function partyType(t) { return PARTY_TYPES[t] || PARTY_TYPES[DEFAULT_PARTY_TYPE]; }

// ---------- nomes automáticos de festa ----------
// o app nomeia sozinho: tipo + clima do horário + clima da festa. Nunca o nome de quem criou.
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

const PARTY_NAMES = {
  festinha: [
    'Sextou no Quintal', 'Churras & Sintonia', 'Cerveja no Jardim', 'Quintal Sonoro',
    'Rolê da Esquina', 'Domingo de Farra', 'Aniversário Surpresa', 'Sofá & Sintonia',
    'Rola na Varanda', 'Bagunça Boa', 'Ciranda no Quintal', 'A casa tá cheia',
  ],
  after: [
    'Madrugada Eterna', 'After Off', '4h da Manhã Club', 'Noite que Não Acaba',
    'Resenha da Madrugada', 'Sol nascendo no Rolê', 'Coffee & Bass',
    'Sobrevivência Noturna', 'O depois do Rolê', 'Turno da madrugada',
  ],
  openair: [
    'Open Air na Praça', 'Pôr do Sol & Grave', 'Rolê a Céu Aberto', 'Praça Sonora',
    'Rolê ao Ar Livre', 'Grama & Grave', 'Piquenique Eletrônico', 'Sol, areia e drop',
  ],
  rave: [
    'Rave de Quintal', 'Festival Relâmpago', 'Palco & Poeira', 'Insônia Coletiva',
    'Grave até o Sol', 'Multidão Sonora', 'Rave Relâmpago', 'Céu Aberto & Alto Falante',
  ],
  estudio: [
    'Sessão do Porão', 'Do Nada pro Grave', 'Estúdio Aberto', 'Bate & Sample',
    'Noite de Produção', 'Do DAW pro Mundo', 'Sessão Secreta', 'Fone & Fantasia',
  ],
};
const SECRET_NAMES = [
  'Encontro Secreto', 'Círculo Fechado', 'Só Convida', 'Porta dos Fundos',
  'Lista VIP', 'Quem Sabe, Sabe', 'Clube do Segredo', 'Rolê Fantasma',
];
const TIME_FLAVOR = [
  [0, 5, ['Madrugada', 'Alta Madrugada', 'Madrugadão']],
  [6, 11, ['Manhã', 'Domingo de Manhã', 'Café & Ritmo']],
  [12, 17, ['Tarde', 'Rolê da Tarde', 'Sol Alto']],
  [18, 23, ['Noite', 'Noite de', 'Sextou à Noite']],
];

export function partyName(type, isPrivate) {
  if (isPrivate) return pick(SECRET_NAMES);
  const names = PARTY_NAMES[type] || PARTY_NAMES[DEFAULT_PARTY_TYPE];
  // 65% nome pronto do tipo · 35% mistura horário + nome
  if (Math.random() < 0.35) {
    const hour = parseInt(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Sao_Paulo', hour: 'numeric', hour12: false }).format(new Date()), 10);
    const flavor = TIME_FLAVOR.find(([a, b]) => hour >= a && hour <= b)?.[2] || ['Noite'];
    const nm = pick(names);
    return `${pick(flavor)} ${nm.charAt(0).toLowerCase() + nm.slice(1)}`.replace(/\s+/g, ' ').trim();
  }
  return pick(names);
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
