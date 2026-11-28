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
    label: 'Festinha', icon: '🎉', radius: 300,
    desc: 'Casa, quintal, rolê íntimo',
    prompts: [
      '🏠 Casa cheia: quem aqui é da família e quem é visita?',
      '🎧 O rolê mais insano que essa festinha já copiou?',
      '😎 Saideira ou a noite inteira? Honestidade total',
      '🎶 Se essa festa fosse uma faixa, qual o BPM do clima?',
      '✨ O que ninguém da galera sabe que você faz?',
      '🥂 Brinde coletivo: o que você tá bebendo hoje?',
      '🎧 DJ de quintal: quem assume o comando do som?',
      '🔥 Maior "deu ruim" que essa festinha já viu? Conta',
    ],
  },
  after: {
    label: 'After / Madrugada', icon: '🌙', radius: 400,
    desc: 'Depois do evento, alta madrugada',
    prompts: [
      '🌙 Madrugada viva: quem dorme 4h e volta pra pista?',
      '☕ Esquenta pro after ou direto na pista?',
      '🎧 O set que tá segurando essa madrugada',
      '🔥 Sobrevivência ou festa? Qual o plano real?',
      '🥤 Água e café: o que tá te mantendo de pé?',
      '🎶 Qual track só toca depois das 4h? Nomeia',
      '🌅 Quem vai até o pôr do sol — ou além dele?',
      '💜 O after que você nunca vai esquecer',
    ],
  },
  openair: {
    label: 'Open Air', icon: '🌳', radius: 800,
    desc: 'Evento ao ar livre, parque, praia',
    prompts: [
      '🌳 Sol na cara e grave no peito: status do rolê?',
      '📍 Ponto de encontro marcado com a galera? 📍',
      '🎧 Artista que tinha que tá no lineup desse open air',
      '🥤 Hidratação check — no open air, água é lei',
      '📸 Melhor spot da pista pra foto ou vídeo?',
      '🎶 O som que tá marcando esse dia',
      '😎 Look mais insano da galera — descreve',
      '🔥 Melhor open air da tua vida?',
    ],
  },
  rave: {
    label: 'Rave / Festival', icon: '🎆', radius: 1500,
    desc: 'Festival, rave grande, evento com estrutura',
    prompts: [
      '🎆 Festival mode: qual palco é o teu hoje?',
      '🎧 Set que vai ser lembrado daqui 10 anos?',
      '👥 Grupo de sobrevivência montado? 🫂',
      '💧 Água check — o grave não para, a hidratação também',
      '🎶 Artista que tinha que fechar o festival',
      '📍 Ponto oficial do grupo marcado?',
      '🔥 Melhor rave ou festival da tua vida?',
      '✨ O que te fez vir nesse evento?',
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
    'Festa da Esquina', 'Domingo de Farra', 'Aniversário Surpresa', 'Sofá & Sintonia',
    'Rola na Varanda', 'Bagunça Boa', 'Ciranda no Quintal', 'A casa tá cheia',
  ],
  after: [
    'Madrugada Eterna', 'After Off', '4h da Manhã Club', 'Noite que Não Acaba',
    'Resenha da Madrugada', 'Sol nascendo na pista', 'Coffee & Bass',
    'Sobrevivência Noturna', 'O depois da festa', 'Turno da madrugada',
  ],
  openair: [
    'Open Air na Praça', 'Pôr do Sol & Grave', 'Festa a Céu Aberto', 'Praça Sonora',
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
  'Lista VIP', 'Quem Sabe, Sabe', 'Clube do Segredo', 'Festa Fantasma',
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
  'Pista','Cabine','After','Open','Air','Set','Mix','Master',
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
