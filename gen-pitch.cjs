const PDFDocument = require('pdfkit');
const fs = require('fs');
const path = require('path');

const OUT = path.join(__dirname, 'client', 'public', 'Agita-Pitch.pdf');
const doc = new PDFDocument({ size: 'A4', margin: 0, info: { Title: 'Agita — Pitch', Author: 'Agita' } });
doc.pipe(fs.createWriteStream(OUT));

const W = 595.28, H = 841.89;
const C = {
  bg: '#150A24', surface: '#1E1140', accent: '#7C3AED', accent2: '#EC4899',
  orange: '#F97316', text: '#FFFFFF', muted: '#B8A8D9', green: '#22C55E',
};

function bg() { doc.rect(0, 0, W, H).fill(C.bg); }
function accentBar() {
  doc.rect(0, 0, W, 10).fill(C.accent);
  doc.rect(0, 10, W, 4).fill(C.accent2);
  doc.rect(0, 14, W, 3).fill(C.orange);
}
function header(kicker, title) {
  accentBar();
  doc.font('Helvetica-Bold').fontSize(10).fillColor(C.accent2)
    .text(kicker.toUpperCase(), 56, 44, { characterSpacing: 2 });
  doc.font('Helvetica-Bold').fontSize(26).fillColor(C.text)
    .text(title, 56, 62, { width: W - 112 });
  doc.moveTo(56, 120).lineTo(W - 56, 120).strokeColor(C.accent).lineWidth(1).stroke();
}
function bullets(items, y, opts = {}) {
  const size = opts.size || 12.5, gap = opts.gap || 10;
  let yy = y;
  for (const it of items) {
    const [head, ...rest] = Array.isArray(it) ? it : [it];
    const body = rest.join(' ');
    doc.font('Helvetica-Bold').fontSize(size).fillColor(C.accent2).text('▸ ', 56, yy, { continued: false });
    doc.font('Helvetica-Bold').fontSize(size).fillColor(C.text)
      .text(head, 66, yy - 1, { width: W - 140, continued: !!body });
    if (body) {
      doc.font('Helvetica').fontSize(size - 1).fillColor(C.muted)
        .text(body, 66, doc.y, { width: W - 140 });
    }
    yy = doc.y + gap;
  }
  return yy;
}
function bigStat(x, y, value, label) {
  doc.roundedRect(x, y, 150, 84, 10).fill(C.surface);
  doc.font('Helvetica-Bold').fontSize(24).fillColor(C.accent2).text(value, x + 14, y + 16, { width: 122 });
  doc.font('Helvetica').fontSize(9).fillColor(C.muted).text(label, x + 14, y + 52, { width: 122 });
}
function footer() {
  doc.font('Helvetica').fontSize(8).fillColor(C.muted)
    .text('Agita — O rolê é agora.  ·  contato: contato@agita.app', 56, H - 34, { width: W - 112, align: 'center' });
}
function newPage() { doc.addPage({ size: 'A4', margin: 0 }); bg(); }

// ============ 1. CAPA ============
bg(); accentBar();
doc.font('Helvetica-Bold').fontSize(64).fillColor(C.text).text('AGITA', 56, 200, { characterSpacing: 6 });
doc.font('Helvetica-Bold').fontSize(30).fillColor(C.accent2).text('O rolê é agora.', 56, 300);
doc.font('Helvetica').fontSize(14).fillColor(C.muted)
  .text('A plataforma que detecta festas rolando perto de você —\ne conecta a galera em tempo real, com segurança primeiro.', 56, 350, { width: W - 112, lineGap: 6 });
doc.roundedRect(56, 480, 220, 60, 12).fill(C.accent);
doc.font('Helvetica-Bold').fontSize(15).fillColor('#fff').text('MVP em produção', 76, 502);
doc.font('Helvetica').fontSize(11).fillColor(C.muted)
doc.y = 570;
doc.text('Pitch para infraestrutura e divulgação — 2025', 56, 570);
doc.text('PWA · Android · iOS-ready · geolocalização em tempo real', 56, 592);
footer();

// ============ 2. PROBLEMA ============
newPage();
header('O problema', 'A cena eletrônica explode — e a organização ficou no WhatsApp');
bullets([
  ['Fragmentação total:', 'a cena vive em grupos de WhatsApp, stories de Instagram e boca a boca. Ninguém sabe onde tá rolando AGORA.'],
  ['Festa improvisada invisível:', 'festinhas, afters e open airs casuais — que são a maior parte da cena — simplesmente não existem pra quem chega depois.'],
  ['Zero contexto social:', 'você chega num rolê e não conhece ninguém. A multidão é uma massa anônima.'],
  ['Segurança frágil:', 'principalmente pra mulheres, encontrar alguém numa festa desconhecida hoje é um risco real e sem registro.'],
  ['Produtores no escuro:', 'quem organiza não tem ideia de quantas pessoas confirmaram, onde elas estão ou se o evento tá pegando.'],
], 150);
footer();

// ============ 3. MERCADO ============
newPage();
header('Mercado', 'Um dos maiores e mais aquecidos do entretenimento');
bigStat(56, 160, 'US$ 11,8 bi', 'indústria global de música eletrônica (IMS Business 2024)');
bigStat(222, 160, '+17%', 'crescimento em 12 meses — acima de qualquer outro gênero');
bigStat(388, 160, 'R$ 116 bi', 'PIB da música no Brasil — 81% vem de eventos ao vivo (ANAFIMA 2025)');
bigStat(56, 260, '100 mil+', 'datas de eventos ao vivo no Brasil em 2024');
bullets([
  ['Brasil = território-chave:', 'IMS aponta Brasil, México, Índia e África do Sul como os mercados que mais expandem o público da eletrônica.'],
  ['Público ideal:', '22-38 anos, renda média-alta, obcecada por experiência e pertencimento — exatos early adopters de app social.'],
  ['Geração Z puxa o crescimento:', 'jovens ultra-conectados viralizam eventos no TikTok e transformam afters em destino.'],
  ['Comportamento certo:', 'estudo Play BPM: 22% do público vai a MAIS de 10 eventos por ano — uso recorrente, não one-off.'],
], 380);
footer();

// ============ 4. CONCORRÊNCIA ============
newPage();
header('Concorrência', 'Todos resolvem um pedaço. Ninguém resolve a festa que está rolando agora');
bullets([
  ['Resident Advisor / Eventim / DICE:', 'listings e ingressos de eventos OFICIAIS. Não veem a festinha, o after ou o open air improvisado — que é a maior parte da cena.'],
  ['Partiful / WhatsApp:', 'guestlist e organização de grupo. Não detectam nada, não têm mapa, não têm segurança.'],
  ['Qrush / Dizko:', 'descoberta de vida noturna em cidade — estático, focado em venues cadastrados, sem camada social de presença.'],
  ['Kigs, MIXMAPP, partygoat:', ' startups certas na tese (confiança e contexto social) mas early-stage e fora do Brasil.'],
  ['O espaço em branco:', 'detecção em TEMPO REAL por GPS + chat da festa + camada de segurança. É exatamente o que o Agita faz hoje, em produção.'],
], 150);
footer();

// ============ 5. PRODUTO ============
newPage();
header('O produto', 'Agita — já está no ar e funcionando');
bullets([
  ['🗺️ Detecção por GPS:', 'o app percebe festas rolando num raio de até 1,5km — festinha, after, open air, rave ou estúdio — e mostra no mapa em tempo real.'],
  ['💬 Chat por festa:', 'texto, fotos, enquetes, prompts de quebra-gelo temáticos por tipo de rolê, fixação, live de câmera e "tô a caminho".'],
  ['🎧 Identidade musical:', 'votação de estilo em tempo real e badge "mesma tribo" 🔥 — você acha afinidade na pista antes mesmo de falar.'],
  ['🛡️ Segurança primeiro:', 'confirmação de encontro com registro — pedido e resposta visíveis no chat, prova de que você avisou alguém. Feito pra mulheres, útil pra todos.'],
  ['📡 Live na pista:', 'qualquer um transmite a câmera pro chat — o rolê vira show ao vivo compartilhado.'],
  ['👑 Mediação comunitária:', 'o primeiro presente logado modera a festa: tranca chat, fixa mensagens, encerra, define capa e "agora tocando".'],
], 150, { size: 12, gap: 9 });
footer();

// ============ 6. DIFERENCIAL ============
newPage();
header('Diferencial', 'O que ninguém mais tem');
bullets([
  ['Segurança embutida, não acessório:', 'o fluxo de confirmação de encontro com registro público é único no mercado — resolve um medo real que trava adoção feminina.'],
  ['Presença real, não RSVP:', 'check-in por GPS prova quem está fisicamente lá — não é "vou", é "tô". Elimina festa fantasma.'],
  ['Tribo musical:', 'estilos dominantes + badge de afinidade criam conexão instantânea — o gatilho de paquera/amizade da cena.'],
  ['Tipos de rolê:', 'cada formato (festinha → festival) tem raio, prompts e dinâmica próprios — o app se adapta ao rolê, não o contrário.'],
  ['Comunidade auto-moderada:', 'mediador rotativo elimina custo de moderação humana em escala.'],
], 150);
footer();

// ============ 7. MODELO DE RECEITA ============
newPage();
header('Modelo de receita', 'Três camadas — do usuário ao evento');
bullets([
  ['① Freemium (hoje):', 'tudo gratuito. Premium R$ 9,90/mês: festa secreta ilimitada, chat sem limites, selo, prioridade de mediação. Stripe em implantação.'],
  ['② Produtores e DJs (curto prazo):', 'festa secreta + link de guestlist é exatamente o que organizador de after/open air precisa. Pacote "Produtor" com destaque no mapa.'],
  ['③ B2B Eventos (o grande dinheiro):', 'uma rave de 10 mil pessoas vale mais em patrocínio digital do que 1.000 assinantes. Modo Evento: QR no ingresso, lineup, mapa do venue, push segmentado, métricas de público. Ticket médio de patrocínio estimado R$ 2–10 mil/evento.'],
  ['④ Dados da cena (longo prazo):', 'mapa de calor de festas, estilos dominantes por região e horário — inteligência que nenhuma plataforma brasileira tem hoje.'],
], 150);
footer();

// ============ 8. ROADMAP ============
newPage();
header('Roadmap', 'Da festinha ao festival');
bullets([
  ['✅ FEITO — MVP completo:', 'detecção GPS, 5 tipos de rolê com configs próprias, chat com live/fotos/enquetes/prompts, votos de estilo e tribo, confirmação de encontro, push, PWA + APK Android, login Google/Apple, iOS-ready.'],
  ['🔜 30–60 dias:', 'Stripe no Premium, perfil de artista (DJ/produtor com link), modo convidado por link sem conta, métricas de retenção.'],
  ['🎯 60–120 dias — Modo Evento:', 'check-in por QR/ingresso, lineup do evento, mapa do venue com pins (palco, água, banheiro), chat por tópicos, contagem de público ao vivo para o produtor.'],
  ['🚀 Escala:', 'parcerias com crews e DJs da cena, presença em festivais como ativação, expansão São Paulo → capitais.'],
], 150, { size: 12.5, gap: 11 });
footer();

// ============ 9. GO-TO-MARKET ============
newPage();
header('Go-to-market', 'Como sair do zero à massa crítica');
bullets([
  ['Fase 1 — Uma cidade, um evento:', 'lançar em UM evento grande (rave/open air com 3–10 mil pessoas). Seed com crews, DJs e influencers da cena local. Massa crítica por evento, não por downloads orgânicos.'],
  ['Fase 2 — Comunidade:', 'parceria com promoters e estúdios; o app vira a "infraestrutura social" do rolê — todo mundo baixa pra entrar no chat da festa.'],
  ['Fase 3 — Produtores:', 'oferecer festa secreta + métricas grátis para organizersEarly — eles trazem o público deles.'],
  ['Canais:', 'TikTok/Reels da cena (antes/depois da pista), grupos de WhatsApp de ravers, parceria com coletivos e sound systems.'],
  ['Métrica-chave:', 'festas criadas por semana e pessoas por festa — não downloads. O loop viral é "entra na festa do amigo".'],
], 150);
footer();

// ============ 10. PEDIDO ============
newPage();
bg(); accentBar();
doc.font('Helvetica-Bold').fontSize(13).fillColor(C.accent2).text('O PEDIDO', 56, 60, { characterSpacing: 3 });
doc.font('Helvetica-Bold').fontSize(34).fillColor(C.text).text('O que precisamos para escalar', 56, 88, { width: W - 112 });
doc.moveTo(56, 140).lineTo(W - 56, 140).strokeColor(C.accent).lineWidth(1).stroke();
bullets([
  ['Infraestrutura:', 'servidor robusto (hoje roda em Docker local + túnel), banco escalável, CDN para mídia, e push confiável — estimativa inicial R$ 500–2.000/mês conforme tração.'],
  ['Divulgação:', 'parcerias com DJs/produtores da cena, creators de música eletrônica, presença em 2–3 eventos âncora — estimativa R$ 3–10 mil por ativação.'],
  ['Produto:', '1 desenvolvedor full-stack para o Modo Evento e integrações (Stripe, ingressos) — o núcleo já está construído e em produção.'],
  ['O que já existe:', 'produto funcional, identidade visual, app Android, web app, sistema de segurança diferenciado e proposta de receita em 3 camadas. Falta escala, não visão.'],
], 170, { size: 13, gap: 13 });
doc.font('Helvetica-Bold').fontSize(16).fillColor(C.orange)
  .text('“O rolê é agora. A galera é aqui.”', 56, 720, { width: W - 112, align: 'center' });
footer();

doc.end();
console.log('PDF gerado em', OUT);
