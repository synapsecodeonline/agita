# FestaLive — PRD / Documento de Contexto

> App de rede social para descobrir **eventos e festas ao vivo** — shows, teatro, festas eletrônicas e rolês espontâneos, incluindo festas privadas — sem precisar de ninguém avisar que está rolando. Detecção automática por sinais dos próprios usuários, chat persistente por festa, eventos agendados no mapa, modo anônimo + login.
>
> **Status**: **v1 IMPLEMENTADO E EM PRODUÇÃO** (PWA + APK Android, VPS Hostinger + SQLite local no volume Docker — Turso suportado mas desligado).
> Stack real divergiu da sugestão da seção 6: React/Vite PWA + Capacitor (APK) +
> Node/Express/SQLite/Socket.IO — detalhes e estado atual em `README.md`.
> **Última atualização**: 14/12/2026

---

## 1. Visão

Rede social local para eventos e festas de qualquer gênero. A unidade central não é o evento cadastrado — é a **festa detectada ao vivo**. Quando um cluster de pessoas é detectado como "em festa", o sistema:

1. Marca a festa como **LIVE**
2. Envia push pros usuários num raio (ex: 2–5 km)
3. A notificação faz **deep link direto pro chat daquela festa**
4. O chat **nunca morre** — depois da festa vira arquivo/histórico da noite (fotos, tracklist, lost & found, pós-festa)

### Diferenciais vs. concorrentes

| Concorrente | O que falta |
|---|---|
| Resident Advisor | Eventos estáticos, cadastrados antes. Sem camada social ao vivo |
| SoundCloud | Distribuição de áudio, não carreira/cena local |
| WhatsApp/Discord | Não há discovery — você precisa já estar no grupo |
| Yik Yak/Jodel | Chat anônimo geo existiu, morreu por moderação. Sem detecção de festa |
| Instagram/TikTok | Stories morrem em 24h, sem histórico estruturado |

**O inédito**: detecção automática de festa rolando + notificação que cai direto no chat + histórico permanente por festa ("snapshot" da noite).

---

## 2. Conceito central: a "festa" como entidade viva

Cada festa é uma entidade persistente no banco:

```
Party {
  id, nome/alias,                     // ex: "Festa na praça", "Rave X"
  venue_geo (lat/lng + raio),         // onde acontece
  status: CANDIDATE → LIVE → COOLING → ENDED → ARCHIVED
  confidence_score,                   // 0-100, calculado pelo motor de detecção
  detected_at, live_since, ended_at,
  genre_tags[],                        // inferido depois por votos/áudio
  host_user_id (nullable),             // quem "criou" ou foi confirmado
  cover_image,                        // gerada ou postada
  stats: { peak_users, messages, photos }
}

PartyChat {
  // chat único por festa, persistente pra sempre
  messages[] (texto, foto, reply, sistema)
  // mensagens de sistema: "Festa detectada", "Fulano chegou", "Chegou no pico"
}

PartySnapshot {                        // o "snapshot" pedido: resumo da noite
  party_id, date, duration_hours,
  peak_concurrent_users, total_messages, total_photos,
  top_tracks[] (se tracklist detection existir),
  recap_auto_gerado (texto + top fotos)
}
```

**Regra de ouro**: o chat da festa é imortal. Quando status = ENDED, ele vira "arquivo" — usuário pode voltar meses depois e ler "como foi aquela noite". Isso é o que nenhuma rede social de festa tem (WhatsApp apaga, Instagram expira).

---

## 3. Motor de detecção (deep dive já feito)

A festa é detectada por **convergência de sinais fracos**, nunca por uma fonte única (anti-fake).

### Sinais coletados (por dispositivo)

| Sinal | Como | Custo bateria | Confiabilidade |
|---|---|---|---|
| Geofence nativo | Android `GeofencingClient` / iOS `CLCircularRegion` | ~0% | Alto pra entrar/sair de área |
| Significant Location Change | API nativa do SO | ~0% | Acorda o app a cada ~500m de movimento |
| Wi-Fi SSID conectado | `WifiInfo` / `NEHotspotNetwork` | ~0% | **Alto** — festa profissional tem Wi-Fi próprio/venue |
| GPS esparso | a cada 5-15min quando em movimento | Baixo | Médio |
| Acelerômetro parado + horário noturno | sensores on-device | Baixo | Médio ("pessoa parada 2h+ às 23h = provável festa") |
| Microfone (só em festa detectada) | amostra 10s a cada 3min, fingerprint de áudio | Médio | Médio — identifica "agora tocando" aproximado |
| Check-in manual | usuário confirma "tô nessa festa" | Zero | Semente — precisa de massa crítica |

### State machine da festa

```
CANDIDATE ──(≥5 sinais convergentes em 30min, 22h-6h)──→ LIVE
LIVE ──(sinais caem 45min / Wi-Fi cai)──→ COOLING
COOLING ──(novo pico de sinais)──→ LIVE (reabre)
COOLING ──(2h sem sinal)──→ ENDED
ENDED ──(24h)──→ ARCHIVED (vira snapshot permanente)
```

### Regras anti-falso-positivo

- Mínimo **5 pessoas** com sinal convergente no mesmo raio/30min
- Horário pesa: 22h–6h peso cheio; 6h–10h limiar menor (after); demais quase zero
- Sinal precisa **sustentar 45–60min** antes de notificar (evita "5 pessoas no bar")
- Feedback passivo: notificado pode marcar "não tá rolando" — 1 voto negativo de alguém **no local** pesa mais que 10 check-ins distantes
- Anti-gaming: convergência exigida (Wi-Fi do venue + GPS parado + horário), não só botão

### Raio de notificação dinâmico

- Detectada → notifica raio de **2 km**
- Check-ins sobem → raio **expande até 5 km** (festa bombando)
- Pico cai → raio **contrai**

### Bônus: "agora tocando"

Se usuário conceder microfone *contextualmente* (só quando festa detectada — Android permite permissão contextual):
- Amostragem esparsa → fingerprint → match em catálogo (Chromaprint/AcoustID open source)
- Em multidão, low-end (kick/bass) sobrevive ao ruído — match por embeddings de baixa frequência
- Taxa estimada 60–70% → cada confirmação de ouvinte melhora
- Alternativa MVP: **voto manual** "tô ouvindo X agora" com lista de sugestões

---

## 4. Funcionalidades

### MVP (v1) — ✅ IMPLEMENTADO

- [x] Onboarding: **login obrigatório** (Google/Apple) — modo anônimo **descontinuado na entrada** (IntroGate bloqueia até autenticar); o backend ainda entende `is_anon`/`claimAnonFor` pra migração de sessões antigas
- [x] Permissões no APK: os 2 diálogos (**localização → notificação**) são pedidos na IntroGate, antes do login; registro do token FCM só depois, autenticado
- [x] Check-in por geolocalização automático por GPS (auto-join só a ≤400m do centro, escolhendo o rolê mais próximo — ponto diferente cria festa nova; heartbeat 60s sempre emitido, server preserva última posição se GPS falha; kick geo, expiração 45min; nome da festa gerado por reverse-geocode do lugar: número + rua + bairro)
- [x] **Tipos de rolê**: festa tem tipo **espontâneo** (Rolêzinho, After/Madrugada, Open Air, Rave/Festival, Estúdio/Sessão — só o que rola sem planejamento ou de última hora; ocasiões planejadas entram como evento agendado) com label/ícone/descrição/prompts via `/api/config` (`PARTY_TYPES` em `server/utils.js`); seletor na Home com cards + scroll
- [x] **Eventos agendados de shows/festas** (`server/events.js`, 09/12/2026): coletor busca eventos de hoje no Sympla, Rolebom, Ingresse e Bilheteria Digital (DF); cada evento recebe `category` via `eventCategory()` (eletronica, shows, comedia, teatro, esportes, infantil, religioso, outros — `EVENT_CATEGORIES` em `server/utils.js`, exposta no `/api/config`), mas **só categorias de entretenimento entram no mapa** (`MAP_CATEGORIES`: eletrônica, shows, festa, bares — eletrônica conta como festa; teatro/infantil/comédia/esportes/religioso/outros são classificados e descartados) e `RELIGIOUS_VETO` remove qualquer evento com termo religioso mesmo se classificar como show (nada de gospel/culto/igreja). `scheduled_events` (só hoje) + `event_catalog` (multi-dia, ~2x/dia) guardam a categoria; `/api/events` devolve os eventos do mapa e o Home filtra por chips com preferência em `localStorage`, cor/ícone por categoria no marcador, popup e legenda. Check-in por `event_id` cria/entra no rolê do evento sem exigir GPS (modo longe)
- [x] **Termômetro do rolê**: Aquecendo → AO VIVO → NO TALO (LIVE + ≥10 pessoas) → Esfriando → Encerrado/Arquivado
- [x] **@menção** estilo WhatsApp no chat: digita @ → sugere pessoas do rolê → destaque no texto + notificação (socket + FCM) pra quem foi marcado
- [x] **Live-away**: sair do app durante live de outra pessoa dispara notificação "AO VIVO no rolê" que volta pro chat
- [x] **DJ do rolê**: mediador marca 1 participante como DJ (só contas logadas) —
  badge no nome, card fixo no topo do chat com link de divulgação clicável;
  live do DJ derruba qualquer transmissão rolando (push pro derrubado + aviso
  "🎧 Live do DJ" pra todos)
- [x] **Arquivo**: "Encerradas" lista só rolês onde o usuário tem check-in **ou mensagem**
- [x] **Fora do raio**: chat liberado (texto/reply/dado/ETA/reação) + live visível;
  foto/voz/enquete/ponto/paquera/transmitir bloqueados; msgs marcadas com selo `fora`
- [x] Motor de detecção v1: massa crítica de check-ins + horário + duração mínima
- [x] Push notification → deep link direto no chat da festa (FCM nativo no APK — aparece como app "Agita"; navegador sem push, avisos in-app)
- [x] Chat persistente por festa (texto + foto + voz + enquetes + ponto de encontro + reações + responder + fixar)
- [x] Mapa "semáforo": festas live num raio, com contagem de pessoas
- [x] Fim de festa → snapshot automático e vai pro **Arquivo**
- [x] Histórico: festa arquivada acessível pra sempre
- [x] **Live de câmera ao vivo** (além do PRD original): WebRTC P2P mesh,
  ~30fps com áudio, fallback JPEG, preview local, virar câmera, card recolhível.
  **Vertical 9:16** (stories) pra transmissor e viewers; **anti-freeze**:
  foreground service no APK + watchdogs no viewer + servidor derruba live
  com frame congelado >12s (iOS segue limitado — WKWebView não roda câmera
  em background)
- [x] **Alerta de proximidade**: 2 participantes a ≤100m → aviso só pros dois
  + chime sonoro exclusivo
- [x] **Presença por participante**: borda verde/amarela/vermelha + distância
  real em metros nos chips do painel de participantes

### v2 — parcialmente implementado

- [x] "Agora tocando": botão 🎧 grava 10s do mic (MediaRecorder) → servidor
  normaliza via ffmpeg (WAV 16k + loudnorm) → **Gemini** reconhece → posta
  no chat e atualiza "Tocando agora" (cooldown 30s/usuário, anônimo liberado)
- [x] "Cheguei" / ETA coordination: mensagem `eta` ("🚗 Tô a caminho", borda azul)
  liberada até pra quem tá fora do raio; bloqueio de chat longe do raio —
  presença verificada por GPS (`isHere`: check-in fresco + posição no raio),
  vale pra anônimo e logado; mapa mostra todas as festas ativas do mundo
- [x] Enquetes: criação + votação + **enquetes automáticas** a cada ~15min em
  festa LIVE com 2+ pessoas
- [x] ~~🎲 Dado~~: prompts de IA **removidos do client** a pedido (botão do dado
  não existe mais; endpoint `/ai-prompt` segue no server pra APKs antigos)
- [x] Paquera: card do participante com frase adulta aleatória + confirmação
  de encontro (request/accept)
- [ ] Wi-Fi SSID detection (sinal forte)
- [ ] Sub-chats por tribo ("quem curte techno aqui?")
- [ ] Modo undercover: festa só visível pra convidados/marcados
- [ ] Tracklist colaborativa por voto
- [ ] Lost & found dedicado por festa
- [x] Ride-share board: carona offer/request + chamada bidirecional (re-chamada de pendente não re-notifica)
- [ ] Live em grupo grande: mesh P2P degrada com muitos viewers — avaliar SFU
- [ ] Recap da festa: resumo automático no fim (pessoas, msgs, fotos, duração)
  + compartilhável — a tabela `snapshots` já existe
- [ ] Match pós-festa: "rolê em comum" entre participantes → base pra
  amizade/paquera que sobrevive ao app
- [ ] Álbum de fotos do rolê: galeria compartilhada da festa (fotos hoje
  ficam só como mensagens no chat)
- [ ] Mapa de rolês: pins das festas ativas (hoje é lista)
- [ ] Quiet hours / modo silencioso: horário sem push (ex: 7h–18h)
- [ ] Botão de pânico / check-in de segurança: "tô indo embora, avisa fulano"
- [ ] Denúncia de usuário com contexto (existe `flag_count`/`banned_words`,
  falta fluxo de report)
- [ ] iOS de verdade: hoje só web + APK Android (iOS via Appetize é teste)

### v3 (monetização)

- [x] **Assinatura Premium R$9,90/mês** em dois canais com a mesma conta
  (`is_premium`): **Stripe** (site/APK sideload — Checkout + webhook +
  Customer Portal) e **Google Play Billing** (app da Play Store — plugin
  nativo + verify via Play Developer API + RTDN). Pendente: chaves Stripe
  live (`sk_live_`/`whsec_` live) e conta Play Console (produto
  `premium_mensal`, service account p/ RTDN)
- [x] **Moderação UGC + exclusão de conta** (requisitos do Google Play):
  bloqueio/denúncia de usuário no chat e `POST /api/me/delete`
- [ ] Festas verificadas (selo pro organizador/DJ)
- [ ] Destaque pago de festa no mapa
- [ ] Painel pro organizer: métricas de público, check-ins ao vivo
- [ ] Parcerias com venues/bebidas — plano B2B: venue paga pra patrocinar
  rolê (badge + raio de notificação maior)

---

## 5. Modelo de permissão (importante pra aprovação nas stores)

- **Localização**: ~~pedir contextual depois do primeiro uso~~ → **implementado**: os 2 diálogos de permissão (localização + notificação) aparecem na IntroGate antes do login, em sequência; `ACCESS_COARSE_LOCATION` + geofencing (background location só se justificar bem na review — Google Play é rigoroso com background location)
- **Microfone**: só quando festa detectada, com explicação clara ("identificar músicas tocando")
- **Notificações**: categorias separadas — "festas perto de mim" vs "mensagens no chat"

---

## 6. Stack sugerida (a decidir)

**Recomendação**: React Native (Expo) + backend gerenciado.

| Camada | Opção | Por quê |
|---|---|---|
| App | Expo / React Native | iOS+Android, geofencing maduro (`expo-location`), push (`expo-notifications`) |
| Backend | Supabase ou Firebase | Auth Google/Apple, Postgres/Firestore, Realtime (chat), Functions pra motor de detecção |
| Push | Expo Push / FCM | deep link nativo |
| Chat | Firestore Realtime ou Supabase Realtime | mensagens persistentes por design |
| Motor de detecção | Edge Functions / Cloud Functions | state machine + geo queries (PostGIS ou geohash) |
| Mapas | Mapbox ou Google Maps | clusters de festas |

**Custo**: free tier cobre MVP tranquilo (Supabase free: 500MB DB, 50k MAU auth; Firebase Spark similar).

**Alternativa mais simples ainda**: PWA + backend — mas geofencing/background é limitado em iOS Safari, então app nativo vale a pena.

---

## 7. Riscos honestos

1. **Cold start**: app precisa de massa de usuários pra detectar festa — sem usuários numa cidade, nada funciona. Estratégia: lançar numa cidade só (a do dev) e crescer denso antes de expandir
2. **Moderação anônima**: chat anônimo atrai troll — começar com anônimo só-leitura + reações, login pra postar
3. **Privacidade**: localização é sensível — dados de posição nunca públicos, só agregados ("5 pessoas num raio")
4. **Bateria**: a arquitetura em camadas existe exatamente por isso — nunca GPS contínuo
5. **Festa secreta**: modo undercover resolve, mas exige identidade verificada dos "convidados"

---

## 8. Nome (a decidir)

Sugestões: **Rolando**, **Vibe**, **FestaLive**, **Tá Rolando?**, **Scene**, **Balaio**

---

## 9. Decisões tomadas (27/11/2026)

- [x] **Stack**: React (Vite/PWA) + Node/Express + SQLite + Socket.IO, tudo em **Docker local** — fácil de testar no navegador do celular via LAN
- [x] **MVP**: enxuto — check-in geo, detecção por massa crítica, push pro chat, chat persistente, modo anônimo + login simples
- [x] **Cidade**: Brasília (launch)
- [x] **Nome**: **Agita** — ⚠️ CONFLITO POTENCIAL: existe "Agitaí" (app brasileiro de contratação de artistas/eventos, de Curitiba) e "Agita Palco". "Agita" exato parece livre, mas avaliar marca antes de publicar. Alternativas: Agitaê, Agitando
- [ ] Conta de dev Apple ($99/ano) e Google Play ($25) — necessário só quando for pras lojas
- [x] **Deploy**: Docker na **VPS Hostinger** (`agitaweb.tech`, Traefik+Let's Encrypt) + **Turso** (SQLite cloud);
  APK Android via **Capacitor** (não React Native — detalhes no README.md)
- [x] **Rotas (02/12/2026)**: `/` → site institucional (`/site/`), `/app` → o app.
  Paths legados (`/festa/:id`, `/arquivo`, `/premium`) seguem abrindo o app pra não
  quebrar links compartilhados. Router usa `basename="/app"` quando a URL está em
  `/app`; PWA `start_url=/app`; `capacitor.server.url` aponta pra `/app`;
  links de compartilhar geram `/app/festa/:id`. Site usa wordmark texto "Agita."
  (sem ícone) igual ao app. Pasta do projeto: `~/agita` (renomeada de `agita-app`)
- [x] **Push**: FCM nativo no APK (web push removido — navegador sem push);
  APK usa plugin nativo de permissão de microfone/câmera

## 9.2 O que foi implementado ALÉM do PRD original

- **Live de vídeo ao vivo** dentro do chat da festa (WebRTC P2P — detalhes no README.md)
- ~~Identificar música~~ 🎧 e "agora tocando": implementados e depois **removidos** a pedido
- **🎲 Dado** (depois removido do client), **paquera** com frases adultas, **confirmação de encontro**
- **DJ do rolê**: mediador marca DJ, link de divulgação, live exclusiva que derruba outras lives
- **Presença granular**: distância real e status (na festa/perto/longe) por participante
- **Alerta de proximidade** a 100m entre participantes, com som exclusivo
- **Enquetes automáticas** do sistema a cada ~15min
- **Live vertical 9:16 + anti-freeze** (04/12/2026): foreground service no
  APK (`LiveForegroundService`/`LiveServicePlugin`, tipos camera|microphone),
  detecção de frame idêntico >12s no servidor, watchdogs de track e
  retomada de `<video>` no viewer, JPEG fallback cropado 360×640
- **Live WebRTC estabilizada** (08/12/2026): TURN próprio Metered
  (`global.turn.metered.ca`, credenciais embutidas no `RTC_CFG` do client,
  override via env `RTC_ICE_SERVERS`→`/api/config`); H264 preferido
  (Safari/iOS não codifica VP8); timeout de conexão 4s→12s (ICE+TURN em
  4G leva mais); re-auth tardio de socket (`auth` event + `resolveUser`
  lazy) — sem isso viewers anônimos caíam no JPEG pra sempre; `<video>`
  de preview preso ao DOM (iOS não decodifica detachado); trava
  `frameBusy` contra POSTs de frame sobrepostos
- **Eventos multi-gênero + categorias** (09/12/2026): fim do filtro
  "só eletrônica" — todas as fontes entram e cada evento ganha
  `category` no banco; chips de filtro no mapa com preferência salva.
  Depois restringido a **só entretenimento** (`MAP_CATEGORIES` —
  eletrônica, shows, festa, bares; esportes/religioso/comédia/
  stand-up/outros não aparecem, e vetos remove gospel/culto/igreja
  mesmo se classificado como show, além de evento cultural/temático
  não-farra (natal, coro, orquestra, concerto, ópera, balé —
  `NON_PARTY_VETO`, isento pra eletrônica)).
  Tentativa de `party_type` por ocasião (Aniversário, Churrasco,
  Namorados, Recepção) foi **revertida** — tipos de rolê são só os
  espontâneos/de última hora; evento planejado já chega pelo coletor.
  **Festa privada via link** passou a aceitar check-in de longe
  (modo "longe"), como rolê de evento — o link é a autorização
  (`party_access`)

### 16/12/2026 — Polish da Home e fixes de produção

- **Abas renomeadas**: "Encontrar rolês" → **"Encontrar rolê"** e
  "🎉 Seu rolê" → **"Criar meu rolê"** (sem emojis nos rótulos)
- **Aba Encontrar rolê reorganizada**: seções "Bate-papos rolando
  agora / de sites de evento / de previsão pra hoje" nascem recolhidas
  com hints explicativos sempre visíveis (amarelo = conteúdo externo/
  eventos). Hero restaurado, cards de evento enxutos, fonte "via {site}"
  em amarelo. CTA "Não curtiu nenhum? → Criar meu rolê" após as seções
- **Toque na lista = índice do mapa**: rola até o mapa, voa até o ponto,
  trava a câmera (navLock + camHold — FitAll não sequestra de volta) e
  abre o popup do marcador com retry; popup tem Bate-Papo e Ingresso
  lado a lado, altura útil maior e scrollbar visível
- **Tipo de rolê**: "Eletrônica" → **"Festa"** (label/tips/prompts;
  chave `eletronica` preservada no banco)
- **Login**: rate limit de `/api/auth/*` (40/min) estourava pelo próprio
  poll de `/api/auth/pending` (~24/min) somando NATs de operadora →
  alerta falso "muitos logins". `/pending` ganhou balde próprio (240/min)
  e o client ignora 429. Aviso de lentidão do IntroGate reformulado
- **Site**: CTAs de download com logo da Play Store, texto "Baixar para
  Android" em todas as páginas
- **Radar do login**: eventos em destaque (âmbar, contagem maior) acima
  de rolês de usuário

### 17/12/2026 — Tour guiado com dados fake e reset de produção

- **Tour completo encadeado**: Encontrar rolê → bate-papo fake
  (`/festa/demo-*`) → Encerradas → volta pra Encontrar rolê. Cada card
  tem **Voltar** (passo exibido anterior, some no 1º), **Encerrar**
  (sai na hora, apaga os fake) e **Próximo/Entendi**; a seção de
  previsão não aparece durante o tour
- **Dados fake só durante o tour** (`demoTour.js` + `DemoParty.jsx`):
  seções mostram exemplos de Brasília no lugar dos dados reais;
  `demo:true` bloqueia navegação com toast; flag some ao terminar
- **Fixes do tour**: spotlight grampeado na viewport (composer do chat
  não é mais cortado), card não cobre mais o input (`rectOf` sem
  `right`/`bottom` → `NaN`), passos `opt` desistem em ~450ms, transições
  ~2× mais rápidas, barra de progresso/mapa-lock ocultos no tour
- **Bilheteria Digital**: `ends_at` inventado (+12h) removido → `null`,
  app aplica padrão de +6h
- **Site**: seção Notificações (menu na ordem das seções); seção de
  GIFs + iPhone flutuante adicionada e depois removida
- **Reset de produção**: wipe manual no banco (users, parties,
  messages, checkins, snapshots, fcm_tokens, sessions…) + bump de
  `state_v`; `event_catalog`/`scheduled_events`/`meta` preservados
- **Descoberta de fontes locais**: a coleta por cidade agora faz uma
  **pesquisa geral antes** das fontes fixas — IA lista os sites de
  evento/balada da cidade (locais + nacionais regionais; Gemini com
  fallback Pollinations sem chave quando a cota acaba) **complementada
  pelo Google News RSS** (imprensa que cobre a noite local, sem chave).
  Gravados em `city_sources` (~60d); `kind='manual'` (cadastradas à
  mão) raspam primeiro, nunca saem na re-descoberta e não contam pro
  freshness; rodízio por `last_ok` cobre todas as fontes; portais com
  subdomínio por cidade (`{cidade}.dominio`, ex: `brasilia.deboa.com`)
  têm o apex provado e trocado pelo subdomínio quando ele existe.
  Cada site é raspado por JSON-LD; sem markup, a IA extrai os eventos
  de hoje do texto da página (cache/dia em `event_detail`). Filtros:
  só hoje, cita cidade/UF ou geo <120km

### 10–11/12/2026 — UX da Home, ciclo de vida dos bate-papos e login Android

- **Home em 2 abas**: "🎉 Seu rolê" (criar rolê + mapa compacto dos
  próprios + "Bate-Papo do seu rolê") × "🧭 Encontrar rolês" (mapa de
  eventos + "Bate-Papo dos eventos que estão rolando"). Bate-papo de
  evento (`event_id`) aparece **só** na aba Encontrar. Marcadores do mapa
  só renderizam após o voo de zoom (`FitAll` → `moveend`)
- **Bate-papo de evento expira no dia**: o engine encerra todo
  `event_id` na virada do dia (0h, BRT) — vive só "no seu dia"
- **Encerrar rolê expulsa todo mundo**: `POST /end` já emitia
  `party:state`; `party:update` com `ENDED`/`ARCHIVED` agora navega pra
  home em todos os participantes. Engine passou a emitir `party:update`
  nas transições (antes só `party:state` — auto-end não expulsava ninguém)
- **Fix engine — fim prematuro**: `minsSinceSignal` media `MAX(last_seen)`
  só na janela de 45min → NULL → `Infinity` → COOLING→ENDED ~1min depois
  de esfriar. Agora `lastSignal` mede sem janela; ENDED respeita os 120min
- **Link morto/encerrado → home + aviso**: 404 ou status
  `ENDED`/`ARCHIVED` no load redireciona pra `/` com toast "já foi
  encerrado" (`sessionStorage agita_party_gone`). Arquivo abre recap via
  `?resumo=1` (exceção proposital)
- **Login Google no Android**: `agita://` é bloqueado pelo Chrome sem
  gesto — callback guarda token em `pendingLogins` por `device_id`
  (uso único, TTL 10min) e o app faz polling em `/api/auth/pending`;
  `/auth-app-done` vigia com `?peek=1` e avisa quando o app consome
- **Permissões antes do login**: IntroGate dispara localização → notificação
  em sequência; `requestNotifPermissionOnly()` pede o diálogo sem
  registrar FCM (endpoint exige auth — token registra no Home)
- **Site institucional enxuto**: removido mock de celular redundante,
  textos de Recursos/Eventos/Como-funciona encurtados
- **Admin reset**: `scope` aceita `"logins"` (sessões + anônimos);
  wipe total (usuários registrados inclusive) é manual no banco +
  bump de `state_v` — apps recarregam a home sozinhos

## 9.3 Migração pra nuvem (07–08/12/2026)

- [x] **Saiu do PC local**: Docker+ngrok desligados; produção 100% cloud
- [x] **VPS Hostinger KVM1** (`187.127.8.18`, Docker+Traefik) →
  `https://agitaweb.tech` — SEM cold start (container sempre ligado);
  migrou do Render em 09/12/2026 junto com Ofertaço Radar, Aquelainternet e Chatwoot
- [x] **Turso free** (`agita` @ `aws-sa-east-1`): `@libsql/client` async
  substituiu `better-sqlite3` (~230 call sites + `express-async-errors`);
  `db.js` aceita `TURSO_DATABASE_URL`/`TURSO_AUTH_TOKEN` ou `file:` local —
  **em produção hoje roda `file:` no volume Docker** (Turso desligado,
  envs vazias no container)
- [x] **Reset de dados de teste**: `POST /api/admin/reset` com header
  `x-wipe-token` (=env `WIPE_TOKEN`), body `{"scope":"all"|"chats"|"payments"|"logins"}`
- [x] **Motor de detecção**: promoção CANDIDATE→LIVE exige `MIN_AGE_MIN`
  (20min default, env configurável) — antes bastava 1 check-in e o rolê
  virava AO VIVO no primeiro tick
- [x] **Pendências do usuário**: `PUBLIC_URL`, redirect URIs do Google
  OAuth (`/api/auth/google/callback` + `/auth-popup-done`), webhook Stripe,
  cron anti-sleep

## 9.1 Direção de design

Visual **jovial mas inclusivo**: cores vibrantes (roxo/rosa/laranja), cantos bem arredondados, tipografia playful (Fredoka/Baloo), cards grandes, emojis com moderação. Funciona pra 16+ e pra quem é mais velho também — clean, não infantilizado.

## 10. Como usar este documento

Este arquivo é o **contexto completo** do projeto. Para continuar o desenvolvimento:

1. Abrir pasta `~/agita` (WSL; antes `C:\Users\tisom\agita-app`) no Devin
2. Dizer: *"Leia o PRD.md e continue de onde parou"* — toda decisão de produto já está aqui
3. As decisões pendentes da seção 9 precisam ser respondidas antes do scaffolding
