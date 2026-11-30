# 🏷️ CHECKPOINT — Agita v1.0-estavel

> **Este é o "nosso Snapchat".** Tudo abaixo está testado e funcionando.
> Tag git: `v1.0-estavel` · Último commit: `9901e55`
> **Regra de ouro a partir daqui: não mexer em nada que já funciona.**
> Qualquer mudança nova = commit separado, fácil de reverter com `git revert`/`git checkout v1.0-estavel`.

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
- **Login Google** (APK): navegador do sistema + deep link `agita://`
- **Merge anon→conta**: transfere `created_by`, check-ins, confirmações, fotos ANTES
  de deletar o anon (FK corrigida) + `device_id` reivindicado → impossível fantasma
- **Login Apple**: JS SDK (se configurado)
- **Logout**: rotate device_id → anon novo de propósito

### Festa / presença
- Criar/entrar em festa, mapa, raio de presença por GPS
- **Mapa global**: Home busca `/api/parties` sem lat/lng → servidor devolve
  TODAS as festas ativas do mundo (antes filtrava ±30km). `FitAll` enquadra
  todos os marcadores; mapa sem arrastar/pinch — só zoom +/- dos botões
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
- **Paquera**: card do participante → frase adulta aleatória; foto de perfil só
  pra logado; "confirmar encontro" (request/accept)
- **Barra de participantes** recolhida por padrão (avatars+contador,
  expande no toque, avatares maiores); ordenação: você primeiro, resto A-Z
- **🎲 Dado**: mensagens adultas + perguntas de set/DJ/estrutura (IA Gemini ou
  33 templates locais, tom sério com estilo)
- **🎧 Identificar música**: MediaRecorder grava 7s do microfone → servidor
  transcodifica p/ WAV 16k mono via **ffmpeg + loudnorm** (normaliza volume de
  festa) → **Gemini com fallback de modelos** (3.8-flash → 3.5-flash →
  2.5-flash; 2.5-flash sozinho não reconhecia nada — 3.5 provou acerto real).
  Modelo "pensa" → resposta 15-40s, overlay cobre a espera. Cooldown 30s/user.
  Prompt aceita palpite mesmo com pouca confiança (UNKNOWN só se não houver
  música). Anônimo liberado (rate limit mantido). WAV de cada tentativa salvo
  em `/tmp/last-recognize.wav` pra debug de volume
- **Enquetes automáticas**: a cada ~15min, festa LIVE com 2+ pessoas recebe uma

### Notificações / PWA
- **Push web**: VAPID + SW, subscribe com timeouts por etapa + erro detalhado;
  `ensurePushSubscription` reenvia inscrição silenciosa a cada abertura.
  **vapid.json em `/app/server/data/` (volume persistente)** — antes regenerava
  a cada rebuild e matava todas as inscrições (era a causa do push morto).
  Cliente compara chave VAPID atual vs. usada na inscrição e reinscreve se mudou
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
- **Service worker**: `skipWaiting`+`clientsClaim` (deploys se propagam sozinhos),
  auto-reload em chunk velho, registro em todo load
- **Instalação**: banner "Baixar o app" fixo NO TOPO + `/Agita.apk` direto
- **Login entre abas**: BroadcastChannel + localStorage + polling (fallbacks)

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
- **Produção**: trocar p/ chaves `sk_live_`/`whsec_` live + recriar
  product/price em live mode + endpoint live no webhook
- Premium manual continua: `POST /api/admin/premium` com `ADMIN_TOKEN`

---

## 🗄️ Banco (server/db.js)
users (google_id, apple_sub, device_id, is_anon, photo_url, is_premium,
stripe_customer_id, stripe_subscription_id) · sessions (30d) ·
parties (lat/lng/radius, status, mediator_id, chat_locked, now_playing,
live_by/live_started/live_frame, pinned_message_id) · checkins (last_seen
heartbeat 45min, lat/lng, install_id) · messages (kind: text/photo/voice/poll/eta/
reaction/system/pin/confirm/nearby…, ref_id, from_far) · push_subs ·
oauth_states (memória, 10min)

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
- **AgitaApplication limpa o cache do WebView a cada boot** — nunca servir
  UI velha de cache. Ao gerar APK SEMPRE rodar
  `C:\Users\tisom\build-apk-full.ps1` (vite build → cap sync → gradle →
  copia p/ client/Agita.apk e ~/Agita.apk → docker rebuild) e conferir o
  MD5 do /Agita.apk servido vs o build.

## Premium — features implementadas

- 😘 Quem te paquerou: free vê contagem, premium vê lista + responde
  (`GET /api/parties/:id/flirts`, modal 😘 na tab bar)
- 🛻 Carona: `rides` table + `GET/POST /api/parties/:id/rides` +
  `/rides/:rid/close` — premium-only, isHere; 1 open ride por usuário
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
