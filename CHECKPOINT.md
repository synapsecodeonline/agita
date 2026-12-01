# 🏷️ CHECKPOINT — Agita v1.0.20

> **Este é o "nosso Snapchat".** Tudo abaixo está testado e funcionando.
> APK atual: **v20 / 1.0.20** — build SEMPRE via `C:\Users\tisom\build-apk-full.ps1`
> (vite → cap sync → bump versionCode → gradle → copia APK → docker rebuild).
> Mudança só de JS/CSS não exige APK novo — o app baixa do servidor.
> **Regra de ouro: não mexer em nada que já funciona.**
> Qualquer mudança nova = commit separado, fácil de reverter.

---

## 🏠 O que é
PWA + APK Android de detecção de festas: mapa de festas rolando perto de você,
chat em tempo real, presença por GPS, login Google/Apple/anônimo.

Stack: React + Vite (PWA) · Node/Express · SQLite · Socket.IO · Capacitor (APK) · Gemini (IA) · Web Push (VAPID).

Deploy: `docker compose up -d --build` → porta 3100 → ngrok `https://slicer-rebel-catering.ngrok-free.dev`

---

## ✅ FUNCIONANDO (validado)

### Autenticação
- **Anônimo automático**: entra sem cadastro, alias aleatório único ("Neon Rider" etc.)
- **1 aparelho = 1 anon** (índice único + corrida tratada) — não duplica mais
- **Login Google** (web): redirect na mesma aba → volta pra `/festa/ID?g_token=` →
  loading espera o token → cai no chat já logado + toast "✅ Login feito"
- **Login Google** (APK): navegador do sistema + deep link `agita://auth?token=`
- **Login Apple**: JS SDK (se configurado)
- **Logout**: rotate device_id → anon novo de propósito
- **Conta logada remove o anon do aparelho** (`/me/claim` por device_id,
  3 tentativas) — check-in na nova conta é imediato (mediador vale na hora)

### Fluxo "Baixar APK" → "Acessar o app" (NAVEGADOR → APP, sem merge)
- Anon do navegador clica **Baixar APK** → `POST /api/migrate-intent` **mata o
  participante na hora** (checkins/sessions/fcm_tokens/push_subs/claim_tokens,
  limpa device_id+migrating_at, posta msg de sistema; a row fica pro histórico
  do chat) → navegador volta pra Home com flag permanente `agita_app_only`
  (localStorage, exportada por `appOnlyMode()`/`setAppOnlyMode()` em api.js)
- `ensureAuth` retorna null quando appOnly → **nunca recria anon** naquele
  navegador (zero fantasma). Banner fixo "📲 Acessar o app" com botão que abre
  `agita://open` via **iframe invisível** (href direto caía em ERR_UNKNOWN_URL_SCHEME
  do Chrome e matava a aba); ✕ limpa a flag e volta a usar no navegador
- App instalado cria **participante novo e independente** — sem claim, sem merge,
  sem janela de tempo. Endpoints `/claim`, `/claim-token`, `adoptUser` ainda
  existem no server mas estão sem uso no fluxo
- "Sem conexão com o servidor" (falso positivo quando user=null) é escondido
  quando `claimPending()`/`showClaimed`/`appOnly` — o appOnly cobre esse caso
- Login social entre abas: BroadcastChannel + localStorage `agita_social_token`
  + polling 2.5s; cada aba marca `agita_social_seen` (sessionStorage) pra não
  processar 2x; `loginGrace` 10s ignora openAuth depois de login

### Festa / presença
- Criar/entrar em festa, mapa, raio de presença por GPS
- **Mapa global**: Home busca `/api/parties` sem lat/lng → servidor devolve
  TODAS as festas ativas do mundo (antes filtrava ±30km). `FitAll` enquadra
  todos os marcadores; mapa sem arrastar/pinch — só zoom +/- dos botões
- **Hero da Home dinâmico**: subtítulo reage à lista — LIVE → "N rolês no
  ar", qualquer rolê → "N rolês rolando — dá uma olhada", vazio → "seja o
  primeiro a agitar" (antes só olhava status LIVE e mentia com candidato)
- Check-in automático: só junta em festa existente se a ≤**200m fixos** do
  centro (antes era radius+200 → festinha grudava em qualquer festa da
  região). Ponto diferente → cria festa nova. Quem quer entrar em festa
  existente usa "confirmar presença"
- **Nome da festa = lugar específico** (`nearbyPlaceName()` no server):
  reverse-geocode Nominatim zoom=18 monta `Tipo — número, rua, bairro`
  (house_number + road/pedestrian/footway + neighbourhood/suburb/city…),
  dedup de partes, fallback cidade/estado. Colisão de nome ativo → sufixo
  romano (II, III…). ID único (UUID) é o que diferencia o chat de verdade
- **Presença verificada** (`isHere()` server): check-in fresco (<45min) E
  posição conhecida dentro de `radius+200m`. O client manda lat/lng em toda
  chamada (msgs, recognize, live); sem coordenada → conta como "fora".
  Check-in sem GPS grava NULL no banco (antes caía nas coords da festa =
  distância zero fake — era a brecha do modo longe)
- **Fora do raio**: modo "longe" — conversa no chat (texto/reply/dado/ETA/
  reação), vê a live e reage; foto/voz/enquete/ponto/paquera/live/transmitir
  ficam bloqueados (servidor + botões escondidos — inclusive os botões 🔒 de
  anônimo, que antes apareciam sempre). Toda msg de quem tá fora ganha selo
  `fora` (coluna `from_far` no banco)
- **Live**: `live/start` exige `isHere`; `live/frame` revalida a cada ~30s e
  derruba a transmissão se o cara se afastou
- Status: CANDIDATE → LIVE → ENDED/ARCHIVED · mediador com poderes
- **Live da festa = WebRTC P2P real** (não mais JPEG): mesh por espectador,
  sinalização `live:rtc` via socket (relay no server), STUN Google/Cloudflare
  + TURN openrelay.metered.ca, VP8→H264, 30fps, ~2.5Mbps/viewer, áudio junto.
  Fallback JPEG 640×360@~1fps só pra quem não consegue P2P. Card recolhível,
  preview local pro transmissor, botão 🔄 virar câmera (só touch — valida que
  a câmera realmente trocou: facingMode primeiro, fallback enumerateDevices
  por deviceId; WebView pode devolver a mesma cam sem erro), 🔊 desmutar
  (autoplay começa mudo). Limite do mesh: cada viewer = 1 encode+upload do
  transmissor — acima de ~4-5 viewers em 4G degrada (próximo nível seria SFU)
- **Push a cada festa criada**: party:new → sendPushToAll (só festa
  pública — secreta nunca notifica). Avisos de festa AO VIVO e "perto de
  você" são SÓ por notificação do sistema (web push / LocalNotifications);
  nada de toast/mensagem dentro do app
- **Festa secreta na lista**: tabela party_access grava quem abriu o link;
  /api/parties inclui is_private só pra quem tem acesso. No mapa os
  marcadores secretos ficam ocultos — aparecem só na lista (com 🔒)
- **Notificação de festa perto**: chegando a radius+200m de uma festa →
  notificação local (APK) ou Notification API (web/PWA), máx 1x a cada 6h
  por festa, cooldown em localStorage
- **Alerta de proximidade**: 2 participantes a ≤100m → toast só pros dois
  ("Fulano tá pertinho de você — a 80m") + notificação local no APK, cooldown
  10min por dupla, aviso pendente entregue quando o socket entra na festa.
  Anti-auto-alerta: compara `install_id` (ID de instalação estável, nunca
  rotaciona — mesmo aparelho com contas diferentes não se alerta). Som
  exclusivo: chime 2 tons (660→990Hz) ≠ beep de mensagem — toca até com app
  em background
- **Presença por participante**: GET /party devolve `presence`+`dist_m` por
  pessoa (checkins lat/lng). Chip dos OUTROS: borda verde=na festa,
  amarela=perto (~3× raio), vermelha=longe + distância em m/km embaixo do
  nome. Chip próprio: primeiro da lista, sem borda/distância, tag "você"

### Chat
- Texto, **fotos** (galeria/selfie), **mensagem de voz** (🎤, até 60s, Opus/MP4,
  bolha com play/pause/duração), **enquetes**, ponto de encontro 📍, reação por
  mensagem + fileira rápida ❤️😂🔥👏🙌😮, responder, excluir, fixar
- **Reações visíveis em TODO tipo de msg** (texto, enquete, voz, meetup, ETA,
  paquera, prompt) — `reactionChips()` compartilhado; antes só texto/foto
  mostrava a contagem
- **Sem duplicatas**: dedup por id em todos os caminhos (socket+POST+poll)
- **Anônimo**: chat/reação/paquera/dado liberados; foto/voz/enquete/ponto = 🔒
  (bloqueio no servidor também, não só na UI)

### Social
- **Paquera** 😘: matriz de permissões —
  **contador**: anônimo + free + premium veem o número;
  **ver quem é + mensagem**: só logado premium (`suitors` no payload);
  **mandar paquera**: free + premium (anon toma 403 → CTA de conta);
  conta pode paquerar anônimo (anon recebe e vê o contador subir);
  paquera **não aparece no chat** — só conta no modal "😘 Quem te paquerou"
- **Carona** 🛻: bidirecional — `rides` (offer/request, 1 aberto por user,
  premium-only pra **pedir** 🙋; qualquer conta **oferece** 🚗) +
  `ride_calls` (chamada nos DOIS sentidos: pedinte chama oferta,
  motorista chama pedido). Fluxo: publica → aparece na lista → outro lado
  chama/oferece → "aceitar" → "🤝 combinados" → "📍 Combinar" manda
  localização pro chat. Recusa bloqueia re-chamada; combinado trava novos
  posts até "↩️ Desfazer"
- **Barra de participantes** recolhida por padrão (avatars+contador,
  expande no toque, avatares maiores); ordenação: você primeiro, resto A-Z
- **🎲 Dado**: mensagens adultas + perguntas de set/DJ/estrutura (IA Gemini ou
  33 templates locais, tom sério com estilo)
- ~~🎧 Identificar música~~ e ~~agora tocando~~: **REMOVIDOS** a pedido —
  coluna `parties.now_playing` ainda existe no schema mas sem uso
- **Enquetes automáticas**: a cada ~15min, festa LIVE com 2+ pessoas recebe uma

### Notificações / PWA
- **Push web REMOVIDO** — navegador/PWA: zero push, avisos só in-app
  (toast/banner). APK: FCM nativo (ver seção "Push / Notificações" abaixo)
- **AuthModal**: abas **Entrar** (padrão) | **Apelido**; "Sair da conta" só na
  aba Entrar; header da festa: ⚙️ engrenagem (menu) + 🚪 logout SVG à direita;
  pill "📍 aqui" removido do topo (presença vive nos chips).
  **Menu da engrenagem**: `position:fixed` + posição calculada em
  `useLayoutEffect` MEDINDO o tamanho real renderizado — abre pra cima se
  não couber embaixo, clamp de 8px em todos os lados, scroll se exceder
  (versões anteriores cortavam opções no mobile)
- **APK nativo**: `RECORD_AUDIO` + `MODIFY_AUDIO_SETTINGS` + `CAMERA` no
  manifest + plugins `MicPermission` e `CameraPermission` (Capacitor 7) →
  microfone e câmera pedem permissão na tela nativa do Android de verdade
  (`requestNativeMediaPerms()` antes de live/mic)
- **Permissão de notificação**: pedida em SEQUÊNCIA após a de localização
  (polling no Home.jsx) — pedir as duas juntas fazia o Android negar uma
  na corrida. Se negar, modal "🔔 Ativar notificações" → `AgitaNative.
  openNotificationSettings()` abre os ajustes direto
- **Service worker**: `skipWaiting`+`clientsClaim` (deploys se propagam sozinhos),
  auto-reload em chunk velho **no app nativo E no navegador** (hash do
  bundle comparado com `/api/client-version` — navegador também recarrega
  se servir JS velho). No APK o SW é desregistrado no boot
- **Instalação**: banners "Baixar o app Agita"/"Acessar o app" no topo
  (visual: gradiente roxo→magenta, ícone em chip glass, CTA laranja) +
  `/Agita.apk` direto. Modal "🔗 Links direto no app" no 1º boot do APK
  (só botão "⚙️ Abrir configuração" → `AgitaNative.openAppLinkSettings()`
  → tela "Abrir links compatíveis" dos ajustes; sem botões de fechar)
- **Login entre abas**: BroadcastChannel + localStorage + polling (fallbacks)
- **Toasts do navegador** têm botão ✕ (toast do chat, da Home e o de login)
- **Volta de tela**: `localStorage.agita_premium_from` (quem abriu o Premium)
  e `agita_last_path` (última rota não-premium, salva a cada navegação).
  sessionStorage foi abandonado — morre quando o Android recria o WebView
  no checkout. Cold start do app restaura `/festa/...` se era a última tela

### Compartilhar
- Modal com botões: WhatsApp, Telegram, Instagram, X, Facebook, Copiar link, "⋯ Mais apps"

### 💳 Billing (Stripe — modo TESTE)
- **Produto**: "Agita Premium" R$**9,90 BRL/mês** recorrente
  (`price_1Uh8L0JaS8RSjJ5BSkqW9rRy`, product `prod_ViZTMEFDgpXqc1`)
- **Fluxo**: Premium.jsx → `POST /api/billing/checkout` → Stripe Checkout
  hospedado (cartão/Pix) → webhook `/api/stripe/webhook` (body RAW antes do
  express.json, verifica assinatura `whsec_`) → `is_premium=1`
- **Webhook trata**: `checkout.session.completed`, `invoice.paid` (ativa E
  renova — busca `metadata.user_id` da subscription), `customer.subscription.*`
  (deleted → remove premium), `invoice.payment_failed` (só log)
  - **Pegadinha resolvida**: o destino de eventos do dashboard não tinha
    `checkout.session.*` assinado — `invoice.paid` cobre ativação+renovação.
    Eventos foram adicionados via API (`enabled_events`)
- **Cancelamento self-service**: botão "💳 Gerenciar assinatura" →
  `POST /api/billing/portal` → Customer Portal do Stripe (cancela/troca
  cartão/faturas; config de cancelamento no dashboard Settings→Billing)
- **Env**: `STRIPE_SECRET_KEY` (sk_test_…), `STRIPE_PRICE_ID`,
  `STRIPE_WEBHOOK_SECRET` (whsec_…) — webhook endpoint:
  `https://slicer-rebel-catering.ngrok-free.dev/api/stripe/webhook`
- **Retorno do pagamento**: `success_url`/`cancel_url` = `/billing/return?sub=`
  (NÃO `/premium` direto — https puro abriria no navegador e criaria anon
  fantasma). A página tenta `agita://premium` via iframe + botão manual +
  fallback web 10s. **App Links verificados**: `/.well-known/assetlinks.json`
  serve as fingerprints SHA256 do keystore de **release E debug** — sem a
  debug os APKs de teste nunca verificavam o domínio. No app, deep link
  https `/billing/return` é traduzido pra `/premium` (não é rota React)
- **Produção**: trocar p/ chaves `sk_live_`/`whsec_` live + recriar
  product/price em live mode + endpoint live no webhook
- Premium manual continua: `POST /api/admin/premium` com `ADMIN_TOKEN`

---

## 🗄️ Banco (server/db.js)
users (google_id, apple_sub, device_id, is_anon, photo_url, is_premium,
stripe_customer_id, stripe_subscription_id, color, avatar, migrating_at) ·
meta · sessions (30d) · parties (lat/lng/radius, status, mediator_id,
chat_locked, live_by/live_started/live_frame, pinned_message_id, cover,
party_type, is_private, banned_words, style_votes, flag_count,
now_playing†) · party_access (links de festa secreta) · checkins (last_seen
heartbeat 45min, lat/lng, install_id) · messages (kind: text/photo/voice/poll/eta/
reaction/system/pin/confirm/nearby…, ref_id, from_far) · push_subs ·
fcm_tokens · rides + ride_calls · party_cmods (co-mediadores) ·
confirm_requests + confirmations · snapshots · claim_tokens (legado,
fluxo desativado) · oauth_states (memória, 10min)
† now_playing: coluna existe mas o recurso "agora tocando" foi removido

## 🔑 Variáveis (.env)
GOOGLE_CLIENT_ID/SECRET · APPLE_CLIENT_ID · VAPID_PUBLIC/PRIVATE · PORT ·
GEMINI_API_KEY/MODEL · STRIPE_SECRET_KEY/PRICE_ID/WEBHOOK_SECRET ·
ADMIN_TOKEN · PUBLIC_URL

## 🚀 Operação
- Wipe total (testes): deleta messages, parties, checkins, saved_chats,
  confirmations, sessions — script usado a cada deploy de teste
- Build APK: `JAVA_HOME=C:\Program Files\Microsoft\jdk-21.0.13.102-hotspot`
  `ANDROID_HOME=C:\Android\Sdk` + gradlew → `client/Agita.apk`
- Node no Windows: usar `npm.cmd`/`node.exe` (ps1 bloqueado)

## ⚠️ Cuidados conhecidos
- Ngrok free mostra intersticial às vezes no fluxo OAuth — se travar, é isso
- `oauth_states` é em memória → restart do server entre /start e callback
  invalida o login (raro, só em deploy no meio do login)
- Músicas eletrônicas são difíceis pro reconhecimento — fallback manual existe
- **Cache**: `index.html` e não-assets vão com `Cache-Control: no-cache`;
  `/assets/*` (hash) com immutable — sem isso o app rodava bundle velho pra
  sempre (foi a causa de "live lenta" parecer não melhorar)
- **WebRTC gotchas já resolvidos**: `transceiver.kind` pode ser `undefined`
  em WebView Android antigo (usar `receiver.track.kind`); `replaceTrack` não
  preenche `e.streams` no ontrack (montar MediaStream por track); React não
  aplica `muted` de forma confiável (setar propriedade direto); callback ref
  inline reseta o `<video>` a cada render (usar useCallback estável);
  autoplay com som é bloqueado no mobile (começar mudo)
- Push iPhone: só funciona com PWA instalado na Tela de Início (iOS 16.4+)
- **"Versão velha" no WebView — RESOLVIDO de vez (APK v17+)**:
  `AgitaApplication.purgeWebViewStorageOnce()` roda no `Application.onCreate()`
  ANTES de qualquer WebView existir e apaga `app_webview/Default/{Service Worker,
  Cache, Code Cache, GPUCache}` (uma vez por instalação, flag
  `webview_purged_v17` em SharedPreferences). Preserva LocalStorage/Cookies/
  IndexedDB → sessão mantida. Versões antigas do APK registravam o SW do PWA
  no WebView e serviam precache velho pra sempre — o mecanismo foi extinto
  (main.jsx não registra SW no nativo). NÃO usar alpha=0/hide/reload como
  disfarce — a versão velha é apagada, não escondida
- **Deep links**: SEMPRE via iframe invisível ou `agita://` — `location.href`
  pra scheme customizado navega a página inteira e o Chrome mostra
  ERR_UNKNOWN_URL_SCHEME se o intent falhar (matava a aba do navegador)
- **App Links**: `autoVerify` no manifest + `assetlinks.json` com as DUAS
  fingerprints (release `46:BF:…:0B` + debug `33:16:…:4C`). Android verifica
  na instalação/atualização do APK — reinstalar força re-verificação
- **JavascriptInterface** (`AgitaNative.*`) roda em thread de fundo —
  `startActivity` precisa de `runOnUiThread` + `FLAG_ACTIVITY_NEW_TASK`
- Permissão de app (notificação/localização) negada uma vez = Android não
  pergunta de novo → sempre ter fallback que abre os ajustes do app

### 🚀 Play Store (preparado)
- **AAB release assinado**: `client/android` → `gradlew bundleRelease` →
  `app/build/outputs/bundle/release/app-release.aab` (cópia em
  `C:\Users\tisom\Agita-1.0.0.aab`). Assinado com upload key
  `C:\Users\tisom\agita-keys\agita-upload.keystore` (senha em
  `client/android/keystore.properties` — GITIGNORED, fazer backup!)
- **versionCode 1 / versionName 1.0.0** — subir +1 a cada release
- **Política de privacidade**: `/privacidade.html` (pública, usar como URL
  no Data Safety da Play Console)
- **Assets da loja** em `store-assets/`: `icon-512-play.png` (hi-res icon),
  `feature-graphic-1024x500.png`
- **iOS**: sem app nativo — banner no app instrui "Safari → Compartilhar →
  Adicionar à Tela de Início" (só iOS/Android mobile; desktop não vê mais)
- **Pagamento**: Stripe Checkout desabilitado DENTRO do APK (Play proíbe
  pagamento de bem digital fora do Play Billing) — botão fica "em breve";
  web/PWA continua com Stripe normal. Assinantes existentes ainda gerenciam
  pelo portal. Play Billing = pendente (precisa app criado no Play Console)


## Push / Notificações (estado final)

- **Navegador: ZERO push.** Web push/VAPID removido — eventos aparecem só
  como mensagem dentro do app (toast/banner). Sem subscribe, sem SW de push.
- APK Android: FCM nativo via **serviço próprio `AgitaMessagingService`**
  (não o do plugin) — payload é DATA-ONLY (sem bloco `notification`) pra
  forçar `onMessageReceived`, que monta a notificação com botões de ação.
  - Confirmação de encontro: notificação na barra com "✅ Confirmo" /
    "❌ Não confirmo" — `ConfirmActionReceiver` chama
    `POST /api/push/confirm-action` (sem login; token HMAC
    `actionToken(reqId,userId)` no campo `action_token` do payload).
  - Toque na notif abre o app via deep-link `agita://` (MainActivity
    onNewIntent → App.jsx escuta e navega).
  - Token em fcm_tokens (POST /api/push/fcm); envio via firebase-admin
    (sendFcmToUser/sendFcmToAll). Credenciais: FIREBASE_SERVICE_ACCOUNT_JSON
    no .env; google-services.json em client/android/app/.
  - Canal 'agita' criado no serviço nativo; foreground → LocalNotifications.
  - Permissão de notificação pedida DEPOIS da de localização, em sequência
    rígida (polling no Home.jsx) → GPS via navigator.geolocation + retry.
  - **APK NÃO registra service worker** — WebView servia precache velho.
    Mudanças de JS não exigem reinstalar; só nativo sim (foi o caso do
    AgitaMessagingService — APK novo já gerado).
  - Diagnóstico: POST /api/push/fcm-log grava eventos no log do container.
- **AgitaApplication purga Service Worker/caches do WebView 1x por
  instalação** (v17+, flag `webview_purged_v17`) — detalhes na seção
  "Cuidados conhecidos". `MainActivity` também faz `webView.clearCache(true)`
  + `LOAD_NO_CACHE` a cada abertura fria. Ao gerar APK SEMPRE rodar
  `C:\Users\tisom\build-apk-full.ps1` (vite build → cap sync → gradle →
  copia p/ client/Agita.apk e ~/Agita.apk → docker rebuild) e conferir o
  MD5 do /Agita.apk servido vs o build.

## Premium — features implementadas

- 😘 Quem te paquerou: TODOS veem o contador 😘 N (anon/free/premium);
  premium vê a lista + responde; só contas mandam paquera
  (`GET /api/parties/:id/flirts`, modal 😘 na tab bar)
- 🛻 Carona: `rides` + `ride_calls` + `GET/POST /api/parties/:id/rides` +
  `/rides/:rid/close` + calls — **pedir** é premium-only, **oferecer** é
  qualquer conta, isHere; 1 open ride por usuário; chamada bidirecional
  (ver seção Social)
- 📊 Estatísticas da noite: `/api/archive` retorna `stats` (peak,
  duration_min, messages, photos, people, peak_hour, top_styles) só pra
  premium — card `.night-stats` em Encerradas, 🔒 pro free
- 👥 Co-mediadores: `party_cmods` table; mediador principal (premium)
  convida/remove quem tá no rolê — `isModerator()` = mediador OU comod,
  cobre rename/lock/end/cover; UI "👥 Mídia & filtro" no menu da engrenagem
- 🚫 Filtro do chat: `parties.banned_words` (JSON); mediador premium bane
  termos via `POST /api/parties/:id/banned-words`; msgs text/reply/flirt/
  poll com palavra banida → 400
- 📸 Fotos: chat 1600px@0.85, capa 1600px@0.85 (era 1000/1200 @0.7) —
  todos, não é premium
- Removidos: "ouvir/identificar música", "marcar o que tá tocando",
  "chats salvos" (tabela saved_chats + endpoints + seção Arquivo)
- Aba Arquivo → **Encerradas**: só rolês encerrados onde o usuário tem
  check-in; Home lista só status ativos
