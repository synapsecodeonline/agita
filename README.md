# Agita 🎉

Rede social que descobre festas de música eletrônica **rolando ao vivo** — sem ninguém precisar avisar. Detecção automática por sinais dos usuários, chat persistente por festa e arquivo histórico de cada noite.

> Contexto completo do produto: ver `PRD.md`

## Stack

- **Frontend**: React + Vite + Leaflet (mapa) — PWA instalável + **APK Android via Capacitor**
- **Live de vídeo**: WebRTC P2P mesh (STUN/TURN), ~30fps com áudio, fallback JPEG
- **Backend**: Node.js + Express + Socket.IO + SQLite (better-sqlite3)
- **IA**: Gemini (dado 🎲, enquetes)
- **Push**: FCM nativo no APK (notificações do app "Agita") — navegador não tem push
- **Pagamento**: Stripe Checkout + webhook → Premium (carona, paquera, festa secreta, stats)
- **Deep links**: `agita://` + App Links verificados (`assetlinks.json` com fingerprints release+debug)
- **Deploy**: Docker (container único) + ngrok → `https://slicer-rebel-catering.ngrok-free.dev` (porta 3100)

## Rodar com Docker (recomendado)

```bash
cd festa-app
docker compose up --build
```

Abre em `http://localhost:3100` (em produção o ngrok aponta pra cá). No celular (mesmo Wi-Fi): `http://<ip-do-pc>:3100`.

## Rodar em dev (sem Docker)

```bash
# terminal 1 — backend
cd server && npm install && npm run dev   # porta 3000

# terminal 2 — frontend
cd client && npm install && npm run dev   # porta 5173 (proxy pra API)
```

## Como funciona o MVP

1. **Check-in**: automático por GPS — a ≤200m do centro de uma festa existente você entra nela; num ponto diferente o app cria uma festa nova com nome do lugar (número + rua + bairro via mapa); heartbeat a cada 60s; fora do raio só dá pra mandar texto/🚗/🎲 — foto, voz, enquete, ponto, paquera, 🎧 e transmitir live ficam bloqueados, vale pra anônimo também
2. **Detecção**: o motor conta pessoas com sinal nos últimos 45min. Massa crítica em horário noturno → festa vira **LIVE**
3. **Push**: festa LIVE dispara push pra todos inscritos — Web Push (Chrome) no browser/PWA e FCM nativo (notificação do app "Agita") no APK + notificação quando alguém chega a 100m de você
4. **Chat**: Socket.IO por sala de festa, mensagens persistem no SQLite pra sempre — o mapa mostra **todas** as festas ativas do mundo, não só as num raio fixo
5. **Live de vídeo**: um participante transmite a câmera; viewers assistem via WebRTC P2P (~30fps, com som — tocar 🔊 pra desmutar) ou JPEG fallback
6. **Presença**: cada chip do painel mostra distância real e borda por proximidade (verde=na festa, amarela=perto, vermelha=longe)
7. **Snapshot**: festa encerrada gera resumo automático e vai pro **Arquivo**

## Testar no celular

- Mesmo Wi-Fi: `http://IP-DO-PC:3100` (descubra com `ipconfig`)
- Permita geolocalização + câmera/microfone no navegador
- Para **push real**: precisa de HTTPS. Em produção o ngrok já fornece —
  em HTTP puro o app funciona normal, só as notificações push não disparam
  (o toast in-app continua)

## Testar sozinho (festa vira LIVE com 1 pessoa)

Crie um `.env` na raiz (ver `.env.example`) com:

```
MIN_USERS_LIVE=1
MIN_AGE_MIN=1
ACTIVITY_WINDOW_MIN=10
COOLING_MIN=10
ENDED_MIN=30
```

Depois `docker compose up -d` de novo. Em ~1 min de check-in a festa fica LIVE.

## Estrutura

```
├── PRD.md               # contexto completo do produto
├── docker-compose.yml
├── Dockerfile           # multi-stage: build React → serve via Node
├── server/
│   ├── index.js         # API REST + Socket.IO + web-push
│   ├── db.js            # schema SQLite
│   ├── engine.js        # motor de detecção (state machine)
│   └── utils.js         # geo (haversine), janela noturna
└── client/
    └── src/
        ├── pages/       # Home (mapa), Party (chat + live WebRTC), Archive, Premium
        ├── components/  # AuthModal, Icons
        └── api.js       # cliente HTTP + auth token
```

## Roadmap (ver PRD.md seção 4)

- **v2**: detecção por Wi-Fi SSID, "agora tocando" por microfone, sub-chats, modo undercover, lost & found
- **v3**: festas verificadas, métricas pra organizers, monetização

## Login com Google

1. Crie um projeto em https://console.cloud.google.com
2. **APIs e serviços → Tela de permissão OAuth** → configure (externo, escopo email/profile)
3. **Credenciais → Criar credenciais → ID do cliente OAuth** → tipo **App da Web**
4. Em "Origens JavaScript autorizadas" adicione:
   - http://localhost:3100
   - http://192.168.15.3:3100 (seu IP local)
   - o domínio final quando tiver HTTPS
5. Copie o **Client ID** pro `.env` como `GOOGLE_CLIENT_ID=xxxxx.apps.googleusercontent.com`
6. `docker compose up -d` — o botão "Entrar com Google" aparece no modal de login

## Premium / Festa secreta

- **Festa secreta** (🔒): invisível no mapa e na lista — só entra quem tiver o link. Requer `is_premium`.
- **Assinatura Stripe** (R$ 9,90/mês): botão "Assinar" → Stripe Checkout → webhook ativa `is_premium` na hora; "Gerenciar assinatura" abre o portal pra cancelar/trocar cartão. Em `.env`: `STRIPE_SECRET_KEY`, `STRIPE_PRICE_ID`, `STRIPE_WEBHOOK_SECRET` (modo teste atualmente — trocar p/ `sk_live_`/`whsec_` em produção). Webhook: `/api/stripe/webhook`.
- Premium manual continua: defina `ADMIN_TOKEN` no `.env` e chame:

  curl -X POST http://localhost:3100/api/admin/premium -H "x-admin-token: SEU_ADMIN_TOKEN" -H "Content-Type: application/json" -d '{"username":"fulano","premium":true}'

## Limites anônimo vs. conta

| Recurso | 🎭 Anônimo | ✅ Conta free | 💎 Premium |
|---|---|---|---|
| Ler festas, mapa, arquivo | ✔ | ✔ | ✔ |
| Chat texto, reações, responder, dado 🎲 | ✔ | ✔ | ✔ |
| Ver contador de paquera 😘 | ✔ | ✔ | ✔ |
| Foto, mensagem de voz, enquete, ponto de encontro | ✖ | ✔ | ✔ |
| Check-in, "tô aqui", embora, ETA, votar estilo, enquetes (votar) | ✔ | ✔ | ✔ |
| Mandar paquera 😘, oferecer carona 🚗 | ✖ | ✔ | ✔ |
| Ver quem paquerou + responder, pedir carona 🙋 | ✖ | ✖ | ✔ |
| Criar enquete, definir capa | ✖ | ✔ | ✔ |
| Live de vídeo (transmitir/assistir) | ✔ | ✔ | ✔ |
| Festa secreta 🔒, estatísticas da noite | ✖ | ✖ | ✔ |

> Fluxo "Baixar APK": o anon do navegador **morre na hora** do clique e o app
> cria participante novo — sem merge. Ver `CHECKPOINT.md` → "Fluxo Baixar APK".
