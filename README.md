# Agita 🎉

Rede social que descobre festas de música eletrônica **rolando ao vivo** — sem ninguém precisar avisar. Detecção automática por sinais dos usuários, chat persistente por festa e arquivo histórico de cada noite.

> Contexto completo do produto: ver `PRD.md`

## Stack

- **Frontend**: React + Vite + Leaflet (mapa) — PWA instalável
- **Backend**: Node.js + Express + Socket.IO + SQLite (better-sqlite3)
- **Push**: Web Push (VAPID) — requer HTTPS pra funcionar de verdade
- **Deploy**: Docker (container único)

## Rodar com Docker (recomendado)

```bash
cd festa-app
docker compose up --build
```

Abre em `http://localhost:3000`. No celular (mesmo Wi-Fi): `http://<ip-do-pc>:3000`.

## Rodar em dev (sem Docker)

```bash
# terminal 1 — backend
cd server && npm install && npm run dev   # porta 3000

# terminal 2 — frontend
cd client && npm install && npm run dev   # porta 5173 (proxy pra API)
```

## Como funciona o MVP

1. **Check-in**: usuário toca "Tô agitando aqui" → app pega GPS → cria/entra numa festa próxima (raio ~500m)
2. **Detecção**: a cada 30s o motor conta pessoas com sinal nos últimos 45min. ≥4 pessoas em horário noturno → festa vira **LIVE**
3. **Push**: festa LIVE dispara Web Push pra todos inscritos (precisa HTTPS — em teste local ver limitações abaixo)
4. **Chat**: Socket.IO por sala de festa, mensagens persistem no SQLite pra sempre
5. **Snapshot**: festa encerrada gera resumo automático (duração, pico, msgs) e vai pro **Arquivo**

## Testar no celular

- Mesmo Wi-Fi: `http://IP-DO-PC:3000` (descubra com `ipconfig`)
- Permita geolocalização no navegador
- Para **push real**: precisa de HTTPS. Opções:
  - `tailscale serve` (você já tem Tailscale!) expõe com HTTPS válido
  - Cloudflare Tunnel (`cloudflared tunnel --url http://localhost:3000`)
  - Em HTTP puro, o app funciona normal — só as notificações push não disparam (o toast in-app continua)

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
        ├── pages/       # Home (mapa), Party (chat), Archive
        ├── components/  # AuthModal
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
- Pra liberar premium manualmente, defina `ADMIN_TOKEN` no `.env` e chame:

  curl -X POST http://localhost:3100/api/admin/premium -H "x-admin-token: SEU_ADMIN_TOKEN" -H "Content-Type: application/json" -d '{"username":"fulano","premium":true}'

- Futuro: plugar Mercado Pago/Stripe pra cobrar de verdade.

## Limites anônimo vs. conta

| Recurso | 🎭 Anônimo | ✅ Com conta |
|---|---|---|
| Ler festas, mapa, arquivo | ✔ | ✔ |
| Chat, fotos, reações, responder | ✔ (10 msgs/min) | ✔ (30/min) |
| Check-in, "tô aqui", embora, ETA, votar estilo, enquetes (votar) | ✔ | ✔ |
| Criar enquete | ✖ | ✔ |
| Definir capa | ✖ | ✔ |
| Marcar "agora tocando" | ✖ | ✔ |
| Festa secreta | ✖ | premium |
