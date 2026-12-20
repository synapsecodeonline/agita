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

// coordenada plausível pro app (Brasil): GPS bugado ou geocoder
// devolvendo lugar errado colocava marcador/party em qualquer lugar
export function inBrazil(lat, lng) {
  return isFinite(lat) && isFinite(lng) &&
    lat >= -33.8 && lat <= 5.3 && lng >= -74.0 && lng <= -32.4;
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
    desc: 'Casa, quintal ou confraternização entre amigos — o rolê mais próximo e espontâneo',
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
    desc: 'Continuação da noite: after de evento, boteco ou casa — quando a festa não acaba às 2h',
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
    desc: 'Evento ao ar livre: parque, praia, camping ou festival de rua',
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
    label: 'Festival', icon: '🎆', radius: 1500,
    desc: 'Festival, rave ou evento grande com estrutura — multidão, palco e som alto',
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
  eletrônica: {
    label: 'Festa', icon: '🪩', radius: 600,
    desc: 'Festa, balada ou noite de groove: set ao vivo, club, confraternização ou techno/house',
    prompts: [
      '🎧 O set que tá segurando essa noite?',
      '⚡ Techno, house ou bass — qual tá no comando?',
      '🎶 Reference track do momento — manda o nome',
      '💧 Hidratação check: o drop não perdoa',
      '🔥 Melhor festa de eletrônica que você já viveu?',
      '🎚️ Esse groove tá mais rápido ou mais pesado hoje?',
      '✨ O que te fez vir nesse rolê?',
      '🤠 E aí, candango: quem aqui é do DF nessa noite?',
    ],
  },
  estudio: {
    label: 'Estúdio / Sessão', icon: '🎛️', radius: 200,
    desc: 'Produção musical: sessão de DJ, ensaio de banda ou estúdio caseiro',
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

// ---------- categorias de eventos externos ----------
// o classificador roda sobre nome + descrição + venue + organizador de
// cada evento raspado. A ordem importa: a primeira categoria que casar
// vence — termos mais específicos (comédia, infantil, religioso) vêm
// antes dos genéricos (shows, outros).
export const EVENT_CATEGORIES = {
  eletronica: { label: 'Eletrônica', icon: '🎧', color: '#f59e0b', desc: 'Techno, house, rave, funk, bass' },
  shows:      { label: 'Shows', icon: '🎤', color: '#f59e0b', desc: 'Banda, sertanejo, MPB, rock, turnê' },
  festa:      { label: 'Festas', icon: '🎊', color: '#f59e0b', desc: 'Balada, música eletrônica, confraternização, happy hour' },
  comedia:    { label: 'Stand-up', icon: '😂', color: '#f59e0b', desc: 'Comédia, stand-up, improviso' },
  teatro:     { label: 'Teatro', icon: '🎭', color: '#f59e0b', desc: 'Peça, musical, monólogo, ópera' },
  esportes:   { label: 'Esportes', icon: '⚽', color: '#f59e0b', desc: 'Futebol, corrida, ginástica, treino' },
  infantil:   { label: 'Infantil', icon: '🧸', color: '#f59e0b', desc: 'Teatro infantil, circo, festa kids' },
  religioso:  { label: 'Religioso', icon: '⛪', color: '#f59e0b', desc: 'Culto, missa, louvor, gospel' },
  bares:      { label: 'Bares', icon: '🍻', color: '#f59e0b', desc: 'Boteco, bar, pub, chope, transmissão de jogo' },
  outros:     { label: 'Outros', icon: '🎪', color: '#f59e0b', desc: 'Feiras, workshops, eventos diversos' },
};

// boundary unicode: \b do JS é ASCII e falha em palavras terminadas em
// acento ("Forró", "axé", "turnê") — (?<!\p{L})/(?!\p{L}) cobre tudo
const WB = '(?<![\\p{L}\\p{N}])(?:%s)(?![\\p{L}\\p{N}])';
const catRE = inner => new RegExp(WB.replace('%s', inner), 'iu');
// termos de música eletrônica — a categoria virou 'festa', mas a flag
// `electronic` do catálogo continua marcando "é rolê eletrônico" pra
// telemetria/fallback. Regex única: classificação e flag nunca divergem.
const ELECTRONIC_RE = catRE('techno|house music[\\p{L}\\p{N}]*|deep house[\\p{L}\\p{N}]*|tech house[\\p{L}\\p{N}]*|house festival[\\p{L}\\p{N}]*|noite de house[\\p{L}\\p{N}]*|house set[\\p{L}\\p{N}]*|house party[\\p{L}\\p{N}]*|festival house[\\p{L}\\p{N}]*|festival de house[\\p{L}\\p{N}]*|psy[-\\s]?trance[\\p{L}\\p{N}]*|psy|rave[\\p{L}\\p{N}]*|open[-\\s]?air[\\p{L}\\p{N}]*|drum\\s*(?:and|n\'?n?)\\s*bass[\\p{L}\\p{N}]*|dnb[\\p{L}\\p{N}]*|dubstep[\\p{L}\\p{N}]*|trance[\\p{L}\\p{N}]*|electro[\\p{L}\\p{N}]*|phonk[\\p{L}\\p{N}]*|baile funk[\\p{L}\\p{N}]*|funk 150[\\p{L}\\p{N}]*|hardstyle[\\p{L}\\p{N}]*|breakbeat[\\p{L}\\p{N}]*|synthwave[\\p{L}\\p{N}]*|future rave[\\p{L}\\p{N}]*|edm[\\p{L}\\p{N}]*|melodic[\\p{L}\\p{N}]*|festival de m[uú]sica eletr[oô]nica[\\p{L}\\p{N}]*|m[uú]sica eletr[oô]nica[\\p{L}\\p{N}]*|eletr[oô]nic[ao]s?|bass[\\p{L}\\p{N}]*|trap|grave|hardgroove[\\p{L}\\p{N}]*|bass house[\\p{L}\\p{N}]*|afro ?house[\\p{L}\\p{N}]*|funk carioca[\\p{L}\\p{N}]*|mandelao[\\p{L}\\p{N}]*|tecnobrega[\\p{L}\\p{N}]*|piseiro[\\p{L}\\p{N}]*|arrocha[\\p{L}\\p{N}]*');
export const isElectronicText = t => ELECTRONIC_RE.test(t || '');
const EVENT_CATEGORY_RULES = [
  ['comedia', catRE('stand[\\s-]?up|com[eé]dia|improviso|humor|palestrante c[oô]mico|risadas? garantidas?')],
  ['infantil', catRE('infantil|kids|children\'?s|circo|m[aá]gica para crian|personagens?|princesas?|kids club|teatro infantil|festa infantil')],
  // esportes foi pro FIM das regras (antes de 'outros'): "Piseiro dos
  // sem freio" no Socyete Futebol Clube é FESTA — o nome do venue
  // roubava a classificação e o evento sumia do mapa. Termo de
  // esporte só decide quando nada de festa/show casou antes.
  ['teatro', catRE('pe[cç]a|teatro|musical|mon[oó]logo|[oó]pera|ballet|dramaturgia|espet[aá]culo teatral|mostra de teatro|encontro de teatro')],
  // sufixo [\p{L}\p{N}]* só em stems inequívocos de gênero; termos curtos
  // ambíguos (pop, rap, rock, metal, soul, trap, psy, techno, show) ficam
  // sem sufixo ou com s? — senão "popular", "showroom", "psychology",
  // "trapiche" e "technology" virariam eletrônica/shows.
  // eletrônica FOI PROMOVIDA a "festa": música eletrônica (techno, house,
  // rave, funk, bass...) é categoria 'festa' no mapa — não existe mais
  // chip "Eletrônica" separado. A regra continua na posição dela (antes
  // de shows/religioso) pra termos de gênero vencerem como antes.
  // 'house' SOLO com contexto musical — "Beer House", "Club House",
  // "Warehouse" são nomes de venue/bar, não gênero (bug real: a
  // Confraternização ACIC-DF no Beer House virava "eletrônica")
  ['festa', ELECTRONIC_RE],
  // shows = música ao vivo de verdade. Termos de venue/promo (boteco,
  // bar de, happy hour) NÃO são tipo de evento — moram em 'festa'.
  ['shows', catRE('shows?|turn[eê]s?[\\p{L}\\p{N}]*|concert[\\p{L}\\p{N}]*|live music[\\p{L}\\p{N}]*|bandas?[\\p{L}\\p{N}]*|artistas?[\\p{L}\\p{N}]*|sertanejo[\\p{L}\\p{N}]*|forr[oó][\\p{L}\\p{N}]*|pagode[\\p{L}\\p{N}]*|samba[\\p{L}\\p{N}]*|ax[eé][\\p{L}\\p{N}]*|mpb|rocks?|pops?|souls?|reggae[\\p{L}\\p{N}]*|hip[- ]?hop[\\p{L}\\p{N}]*|rap|cover band[\\p{L}\\p{N}]*|karaok[eê][\\p{L}\\p{N}]*|festival de m[uú]sica[\\p{L}\\p{N}]*|feira de som[\\p{L}\\p{N}]*|mod[aã]o[\\p{L}\\p{N}]*|country|vanera[\\p{L}\\p{N}]*|ranchera[\\p{L}\\p{N}]*|samba-rock[\\p{L}\\p{N}]*|bossa nova[\\p{L}\\p{N}]*|jazz[\\p{L}\\p{N}]*|blues[\\p{L}\\p{N}]*|flamenco[\\p{L}\\p{N}]*|tango[\\p{L}\\p{N}]*|valsa[\\p{L}\\p{N}]*|chorinho[\\p{L}\\p{N}]*|orquestra de choro[\\p{L}\\p{N}]*|big band[\\p{L}\\p{N}]*|metals?|punk[\\p{L}\\p{N}]*|indie[\\p{L}\\p{N}]*|bailes?|choro|centro de conven[cç][oõ]es|ulisses')],
  ['religioso', catRE('culto|missa|gospel|louvor|adora[cç][aã]o|prega[cç][aã]o|evang[eé]lic|cat[oó]lic|assembleia de deus|adventista|batista|metodista|umbanda|candombl[eé]|terreiro|festival gospel|par[oó]quia|igreja|templo|liturgia|eucaristia|missa do galo|pastoral|di[aá]cono|bispo|cardeal|vaticano|romaria|peregrina[cç][aã]o|retiro espiritual|encontro de jovens|culto jovem|desperta|show gospel|espet[aá]culo gospel')],
  // festa = evento de confraternização/pista sem artista nomeado —
  // última antes do 'outros' pra não roubar show/eletrônica já casados.
  // SÓ tipo de evento aqui — venue (boteco, clube, bar) NÃO entra,
  // senão "Clube do Choro" virava festa.
  ['festa', catRE('festa[\\p{L}\\p{N}]*|balada[\\p{L}\\p{N}]*|boate[\\p{L}\\p{N}]*|danceteria[\\p{L}\\p{N}]*|sextou[\\p{L}\\p{N}]*|confraterniza[\\p{L}\\p{N}]*|happy ?hours?[\\p{L}\\p{N}]*|arrasta|seresta[\\p{L}\\p{N}]*|reveillon[\\p{L}\\p{N}]*|trio el[eé]trico[\\p{L}\\p{N}]*|arrai[aá][\\p{L}\\p{N}]*|quadrilha[\\p{L}\\p{N}]*|s[aã]o jo[aã]o[\\p{L}\\p{N}]*|vaquejada[\\p{L}\\p{N}]*|rodeio[\\p{L}\\p{N}]*|carnaval[\\p{L}\\p{N}]*|bloco de|bloco afro|after party|after\\s*(?:oficial|p[óo]s[- ]?(?:show|festa|evento)|do show|da festa)|afterparty|quermesse[\\p{L}\\p{N}]*|junina[\\p{L}\\p{N}]*|pr[eé][- ]carnaval[\\p{L}\\p{N}]*|samba de enredo[\\p{L}\\p{N}]*|desfile de bloco[\\p{L}\\p{N}]*|botecagem[\\p{L}\\p{N}]*|churrasco[\\p{L}\\p{N}]*|piquenique[\\p{L}\\p{N}]*|degusta[cç][aã]o[\\p{L}\\p{N}]*')],
  // bares = ÚLTIMA antes do 'outros': venue/bar + programa de TV.
  // Depois de festa/shows/religioso pra termo explícito sempre vencer
  // ("festa no bar" é festa; "happy hour" já caiu em festa antes).
  ['bares', catRE('boteco|buteco|choperia|cervejaria|brewpub|brewery|growler|adega|barzinho|\\bbar\\b|\\bpub\\b|lounge|irish|chopp|chope|vinho|open bar|mundial|libertadores|champions league|brasileir[aã]o|copa do brasil|olimp[ií]ada|cop[a] do mundo|jogo do|partida|transmiss[aã]o|tel[aã]o|vingamento|derby|cl[aá]ssico')],
  ['esportes', catRE('futebol|fut[ée]is|society|basquete|v[oô]lei|handebol|futsal|corrida|maratona|meia maratona|ciclismo|bike|pedal|trilha|trilhada|caminhada|surf|skate|gin[aá]stica|yoga|crossfit|corrida de rua|desafio|campeonato|competi[cç][aã]o|exposi[cç][aã]o|treino funcional')],
];

// devolve a chave da categoria dominante do texto (nome+desc+venue+org).
// Sem match → 'outros'. Usado por TODOS os coletores (Sympla, Rolebom,
// Ingresse, Bilheteria) — texto já vem concatenado pelo chamador.
export function eventCategory(text) {
  // normaliza acentos ANTES de casar: "RÉVEILLON" não casa 'reveillon' e o
  // evento inteiro sumia do mapa. Todos os padrões usam classes [eé]/[aã]
  // que casam nos dois formatos — flat nunca quebra match existente.
  const t = (text || '').normalize('NFD').replace(/[̀-ͯ]/g, '');
  for (const [cat, re] of EVENT_CATEGORY_RULES) {
    if (re.test(t)) {
      // 'eletronica' é sinônimo de 'festa' — nunca devolve chip próprio
      return cat === 'eletronica' ? 'festa' : cat;
    }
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

// ---------- filtro de drogas no chat ----------
// Bloqueia nomes literais + gírias/apelidos conhecidos no contexto BR.
// Match em texto normalizado (sem acento) cobre "cocaina"/"cocaína",
// "extase"/"êxtase" etc. Termos ambíguos que também são palavras comuns
// ficam de fora de propósito: "pô" (interjeição), "erva" (erva-mate),
// "droga" ("que droga"), "oxi" (interjeição "oxi!"), "joint"
// (joint venture), "molly"/"adam" (nomes), "cristal" (vidro),
// "doce"/"papel"/"dose"/"trago" (doce de leite, papel, dose de remédio).
const DRUG_PATTERNS = [
  // nomes literais
  'cocaina', 'cocaine', 'coke', 'maconha', 'cannabis', 'ganja', 'weed',
  'prensado', 'skunk', 'haxixe', 'haxix', 'baseado', 'blunt',
  'pre[ -]?roll', 'crack', 'pedra', 'balas?', 'selinho', 'lanca[ -]?perfume',
  'lsd', 'ecstasy', 'extase', 'xtc', 'mdma', 'acido',
  'ketamina', 'cetamina', 'ketamine', 'quetamina', 'keta', 'special[ -]?k',
  'anfetamina', 'metanfetamina', 'anfeta', 'speed', 'rebite',
  'merla', 'ritalina', 'concerta',
  'rivotril', 'clonazepam', 'diazepam', 'alprazolam', 'tramadol',
  'codeina', 'zolpidem', 'fentanil', 'fentanyl', 'metadona',
  'mescalina', 'peyote', 'ayahuasca', 'yage', 'daime', 'hoasca', 'dmt',
  'shrooms?', 'magic mushrooms?', 'cogumelos? magicos?', 'fungos? magicos?',
  'poppers', 'nitrito', 'narcotico', 'entorpecente', 'neve',
];
const DRUG_RE = catRE(DRUG_PATTERNS.join('|'));
// "coca" é gíria de cocaína mas "Coca-Cola"/"coca cola" não pode cair —
// match próprio com exceção do refrigerante
const COCA_RE = /(?<![\p{L}\p{N}])coca(?![\p{L}\p{N}])/iu;
const COCA_EXC = /coca[\s-]*cola|cocacola/iu;
// termos que dependem do acento pra não pegar palavra comum:
// "pó" (droga) vs "pô" (interjeição), "loló" (droga) vs "lolo" (apelido)
const DRUG_RAW_RE = /(?<![\p{L}\p{N}])(?:pó|loló)(?![\p{L}\p{N}])/iu;

export function drugHit(text) {
  const raw = String(text || '');
  if (!raw) return false;
  const low = raw.toLowerCase();
  if (DRUG_RAW_RE.test(low)) return true;
  const norm = low.normalize('NFD').replace(/[̀-ͯ]/g, '');
  if (DRUG_RE.test(norm)) return true;
  return COCA_RE.test(norm) && !COCA_EXC.test(norm);
}

// ---------- filtro de pornografia no chat ----------
// Termos EXPLÍCITOS: anatomia, atos sexuais e referência a pornografia.
// Flerte sugere mas não descreve ("lindo", "gata", "tesão", "safada")
// e fica de fora de propósito pra não quebrar a feature de paquera.
// Match em texto normalizado (sem acento), boundary unicode dos dois
// lados — "pica-pau" (pássaro), "Pirulito" e "foda" (gíria positiva)
// não caem.
const PORN_PATTERNS = [
  // anatomia explícita
  'bucet[\\p{L}\\p{N}]*', 'xota[\\p{L}\\p{N}]*', 'xoxota[\\p{L}\\p{N}]*',
  'punhet[\\p{L}\\p{N}]*', 'piroca[\\p{L}\\p{N}]*', 'piru', 'cacete[\\p{L}\\p{N}]*',
  'pica(?!-?pau)', '(?<!pica-)pau(?!-)', 'cu', 'cuzao[\\p{L}\\p{N}]*', 'bunda[\\p{L}\\p{N}]*',
  'teta[\\p{L}\\p{N}]*', 'xereca[\\p{L}\\p{N}]*', 'penis[\\p{L}\\p{N}]*',
  'vagina[\\p{L}\\p{N}]*', 'clitor[\\p{L}\\p{N}]*',
  'semen[\\p{L}\\p{N}]*', 'sperma[\\p{L}\\p{N}]*', 'esperma[\\p{L}\\p{N}]*',
  // atos sexuais explícitos
  'boquete[\\p{L}\\p{N}]*', 'mamada[\\p{L}\\p{N}]*', 'mamando[\\p{L}\\p{N}]*',
  'suruba[\\p{L}\\p{N}]*', 'orgia[\\p{L}\\p{N}]*', 'gangbang', 'orgy',
  'anal',
  // formas inequívocas de gozar (gozo/gozada/gozado/gozando/gozou…)
  'goz(?:ou|ado|ada|ando|o|inho|inha)[\\p{L}\\p{N}]*',
  // "goza/gozar/gozas/gozam" é ambíguo ("vou gozar da festa"/"com a
  // galera" = curtir) — o lookahead vem DEPOIS do [\\p{L}\\p{N}]*
  // guloso, então só libera quando a palavra inteira é seguida de
  // artigo ou "com" (da/do/de/na/no/a/o/as/os/com)
  'goza[\\p{L}\\p{N}]*(?!\\s+(?:d[aeo]s?|n[ao]s?|[ao]s?|com)\\b)',
  'fode[\\p{L}\\p{N}]*',
  'transar[\\p{L}\\p{N}]*', 'transando[\\p{L}\\p{N}]*', 'transou[\\p{L}\\p{N}]*',
  'masturba[\\p{L}\\p{N}]*', 'ejacul[\\p{L}\\p{N}]*',
  // referência a pornografia
  'porn[\\p{L}\\p{N}]*', 'nudes?', 'xvideos', 'pornhub', 'xhamster',
  'redtube', 'onlyfans', 'fansly',
];
const PORN_RE = catRE(PORN_PATTERNS.join('|'));

export function pornHit(text) {
  const raw = String(text || '');
  if (!raw) return false;
  const norm = raw.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  return PORN_RE.test(norm);
}
