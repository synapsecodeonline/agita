# 🏷️ CHECKPOINT — Agita v1.0-estavel

> **Este é o "nosso Snapchat".** Tudo abaixo está testado e funcionando.
> Tag git: `v1.0-estavel` · Commit: `dfe7c0e`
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
- Check-in automático dentro do raio · "🙋 você chegou" no chat
- **Fora do raio**: só envia "🚗 Tô a caminho" (msg `eta`, borda azul); resto é leitura
- Status: CANDIDATE → LIVE → ENDED/ARCHIVED · mediador com poderes
- Live da festa (transmissão de câmera ~1.5s/frame, único transmissor)

### Chat
- Texto, **fotos** (galeria/selfie), **mensagem de voz** (🎤, até 60s, Opus/MP4,
  bolha com play/pause/duração), **enquetes**, ponto de encontro 📍, reação por
  mensagem + fileira rápida ❤️😂🔥👏🙌😮, responder, excluir, fixar
- **Sem duplicatas**: dedup por id em todos os caminhos (socket+POST+poll)
- **Anônimo**: chat/reação/paquera/dado liberados; foto/voz/enquete/ponto = 🔒
  (bloqueio no servidor também, não só na UI)

### Social
- **Paquera**: card do participante → frase adulta aleatória; foto de perfil só
  pra logado; "confirmar encontro" (request/accept)
- **Barra de participantes** sempre visível: chips foto+nome, borda laranja no "você"
- **🎲 Dado**: mensagens adultas + perguntas de set/DJ/estrutura (IA Gemini ou
  33 templates locais, tom sério com estilo)
- **🎧 Identificar música**: grava 7s do microfone → Gemini reconhece → posta
  `🎧 Fulano identificou: Artista - Título` + atualiza "Tocando agora" (90s/user)
- **Enquetes automáticas**: a cada ~15min, festa LIVE com 2+ pessoas recebe uma

### Notificações / PWA
- **Push web**: VAPID + SW, subscribe com timeouts por etapa + erro detalhado;
  `ensurePushSubscription` reenvia inscrição silenciosa a cada abertura
- **APK nativo**: `RECORD_AUDIO` + `MODIFY_AUDIO_SETTINGS` no manifest +
  plugin `MicPermission` (Capacitor 7) → microfone funciona de verdade
- **Service worker**: `skipWaiting`+`clientsClaim` (deploys se propagam sozinhos),
  auto-reload em chunk velho, registro em todo load
- **Instalação**: banner "Baixar o app" fixo NO TOPO + `/Agita.apk` direto
- **Login entre abas**: BroadcastChannel + localStorage + polling (fallbacks)

### Compartilhar
- Modal com botões: WhatsApp, Telegram, Instagram, X, Facebook, Copiar link, "⋯ Mais apps"

---

## 🗄️ Banco (server/db.js)
users (google_id, apple_sub, device_id, is_anon, photo_url) · sessions (30d) ·
parties (lat/lng/radius, status, mediator_id, chat_locked, now_playing,
live_started, pinned_message_id) · checkins (last_seen heartbeat 45min) ·
messages (kind: text/photo/voice/poll/eta/reaction/system/pin/confirm…) ·
push_subs · oauth_states (memória, 10min)

## 🔑 Variáveis (.env)
GOOGLE_CLIENT_ID/SECRET · APPLE_CLIENT_ID · VAPID_PUBLIC/PRIVATE · PORT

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
