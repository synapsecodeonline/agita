# Agita 🎉

Rede social que descobre **eventos e festas rolando ao vivo** — shows, teatro, festas eletrônicas e rolês espontâneos, incluindo festas privadas — sem ninguém precisar avisar. Detecção automática por sinais dos usuários, chat persistente por festa, eventos agendados no mapa e arquivo histórico de cada noite.

> Contexto completo do produto: ver `PRD.md`

## Stack

- **Frontend**: React + Vite + Leaflet (mapa) — PWA instalável + **APK Android via Capacitor**
- **Live de vídeo**: WebRTC P2P mesh (STUN + TURN Metered próprio), ~30fps com áudio, fallback JPEG **vertical 9:16** (stories); foreground service no APK mantém a câmera viva em background; detecção de frame congelado no servidor (frames idênticos >12s → live encerrada) + watchdogs de track/play no viewer
- **Backend**: Node.js + Express + Socket.IO + SQLite/libsql — **arquivo local no volume Docker do VPS** (`/app/server/data/agita.db`); Turso é suportado via `TURSO_DATABASE_URL` mas está desligado em produção
- **IA**: Gemini (dado 🎲, enquetes)
- **Push**: FCM nativo no APK (notificações do app "Agita") — navegador não tem push
- **Pagamento**: Stripe Checkout + webhook → Premium (carona, paquera, festa secreta, stats)
- **Deep links**: `agita://` + App Links verificados (`assetlinks.json` com fingerprints release+debug); intent-filter só captura paths do app (`/app`, `/festa`, `/arquivo`, `/premium`, `/billing`) — `/` e `/site` ficam no navegador
- **Deploy**: **VPS Hostinger** (Docker + Traefik/Let's Encrypt) → `https://agitaweb.tech`; docker-compose local continua funcionando com SQLite em arquivo. No VPS, `/opt/agita/docker-compose.override.yml` adiciona as labels do Traefik + rede `apps` (arquivo só existe lá — não commitar; rsync de deploy deve excluí-lo)
- **URLs**: `/` → site institucional (`/site/`); `/app` → o app; paths legados `/festa/:id` etc. seguem abrindo o app (links já compartilhados não quebram)

## Rodar com Docker (recomendado)

```bash
cd agita
docker compose up --build
```

Abre em `http://localhost:3100`. No celular (mesmo Wi-Fi): `http://<ip-do-pc>:3100`. Produção: `https://agitaweb.tech` (`/app` = app, `/` = site institucional).

## Rodar em dev (sem Docker)

```bash
# terminal 1 — backend
cd server && npm install && npm run dev   # porta 3000

# terminal 2 — frontend
cd client && npm install && npm run dev   # porta 5173 (proxy pra API)
```

## Como funciona o MVP

1. **Check-in**: automático por GPS — a ≤400m do centro de uma festa existente você entra nela (o servidor escolhe a mais próxima); num ponto diferente o app cria uma festa nova com nome do lugar (número + rua + bairro via mapa); heartbeat a cada 60s (sempem emitido — se o GPS falha, o server preserva a última posição); fora do raio só dá pra mandar texto/🚗 — foto, voz, enquete, ponto, paquera e transmitir live ficam bloqueados, vale pra anônimo também
2. **Detecção**: o motor conta pessoas com sinal nos últimos 45min. Massa crítica em horário noturno → festa vira **LIVE**
3. **Termômetro**: rótulo da festa por status — Aquecendo → AO VIVO → **NO TALO** (LIVE com ≥10 pessoas) → Esfriando → Encerrado/Arquivado
4. **Tipos de rolê**: cada festa tem um tipo **espontâneo** — 🎉 Rolêzinho, 🌙 After/Madrugada, 🌳 Open Air, 🎆 Festival, 🪩 Festa (chave `eletronica` no banco), 🎛️ Estúdio/Sessão (só rolês que rolam sem planejamento ou de última hora; eventos marcados entram pelo coletor, item 5) — com rótulo, ícone, descrição e prompts temáticos vindos de `/api/config` (`PARTY_TYPES` em `server/utils.js`) — o seletor na Home mostra cards com scroll (swipe/drag/rodinha) e fade nas bordas
5. **Eventos agendados**: o coletor (`server/events.js`) busca os eventos de hoje no **Sympla, Rolebom e Ingresse** (locais, por cidade) + catálogo nacional multi-dia (**Ingresse, Meu Bilhete, Funwave**; Bilheteria Digital cobre só DF) e classifica cada um (`eventCategory()` + `EVENT_CATEGORIES` em `server/utils.js`), mas o mapa mostra **só festas, shows e similares** — entram em `scheduled_events` só **eletrônica (= festa), shows, festa e bares** (`MAP_CATEGORIES`; eletrônica conta como festa no cliente também); todo o resto — teatro, infantil, comédia, esportes, religioso, político/jurídico/educação/governo e outros gêneros — é classificado e descartado, e **vetos** removem qualquer evento religioso (culto/igreja/gospel), cultural/temático não-farra (natal, coro, orquestra, concerto, ópera, balé) ou cívico/educacional (política, jurídico, palestras, governo, feiras — eletrônica é isenta). Evento com `ends_at` vencido some do mapa na hora (filtro na coleta, na leitura do `/api/events` e no client). No mapa, cada evento tem cor e ícone da categoria, popup com data/local/descrição, e uma **barra de chips de filtro** no topo (com contagem, preferência salva em `localStorage`). Tocar no evento cria o rolê dele — ou entra direto se já existe; quem tá longe participa no modo "longe" do chat. **Bate-papo de evento vive só no dia do evento**: o engine encerra (`ENDED`) todo `event_id` na virada do dia (0h, horário de Brasília)
6. **Push**: festa LIVE dispara push pra todos inscritos — FCM nativo no APK + preview de mensagem em todo push de texto + notificação quando alguém chega a 100m de você + **@menção** notifica quem foi marcado
7. **Chat**: Socket.IO por sala de festa, mensagens persistem no SQLite pra sempre — o mapa mostra **todas** as festas ativas do mundo, não só as num raio fixo. Tem **@menção** estilo WhatsApp (digita @, escolhe a pessoa, nome fica destacado e ela é notificada), reações (picker embaixo da mensagem), responder, fixar, enquetes, ponto de encontro, ETA, paquera, voz e **vídeo** (até ~10MB — aba "Mídia" junta foto+vídeo, com botão de download direto pro celular). Quando o GPS morre em silêncio (sem fix >45s), o app detecta e reinicia o watch sozinho
8. **Live de vídeo**: um participante transmite a câmera **em vertical 9:16** (preview do transmissor e viewers veem o mesmo recorte — JPEG fallback já sai cropado 360×640); viewers assistem via WebRTC P2P (~30fps, com som — tocar 🔊 pra desmutar) ou JPEG fallback. Anti-freeze em 3 camadas: **foreground service** no APK segura câmera+WebView em background, **watchdogs** no viewer detectam track morta/`<video>` pausado e reconectam sozinhos, e o **servidor** derruba a live se chegar frame idêntico por >12s (imagem congelada). Ao encerrar (stop, freeze, festa acabada ou DJ assumindo), o servidor costura os frames amostrados a cada ~4s num **timelapse MP4** postado no chat — o recap fica na timeline onde a live aconteceu. Sair do app durante live **de outra pessoa** dispara notificação "AO VIVO no rolê"; quem tá transmitindo e sai recebe aviso "sua imagem pode congelar"
9. **DJ do rolê**: o mediador marca um participante como DJ (botão no card da pessoa, só contas logadas) — badge com ícone de fones no nome, card fixo no topo do chat com **link de divulgação** (Spotify/YouTube/etc, clicável). Um DJ por vez; live do DJ **derruba** qualquer transmissão rolando (o outro recebe push) e todo mundo é avisado "🎧 Live do DJ"
10. **Presença**: cada chip do painel mostra distância real e borda por proximidade (verde=na festa, amarela=perto, vermelha=longe). Posição compartilhada Home→chat via cache (`geo.js`) — entrar no chat não "busca localização" de novo; dentro do chat o GPS roda em watch contínuo com retentativa a cada 5s até conseguir fix de novo
11. **Arquivo**: "Encerradas" lista rolês encerrados onde você tem **check-in ou mensagem** — **recurso Premium** (free vê a tela de bloqueio com CTA); cards abrem a festa (`?resumo=1`) e mostram estatísticas da noite. Rolê encerrado/arquivado é **histórico só-leitura**: sem engrenagem/sair/participantes/campo de mensagem, abas de paquera e carona mostram o histórico pra quem tem check-in, e o servidor rejeita mensagens de usuário. Mediador do rolê pode ser **anônimo** se o rolê todo for anônimo (antes o chat ficava limitado sem ninguém logado). **Bate-papo encerrado/arquivado ou inexistente (404) → redirect pra home** com aviso "já foi encerrado" — abrir link morto nunca deixa a pessoa presa numa tela morta
12. **Snapshot**: festa encerrada gera resumo automático e vai pro **Arquivo**
13. **Home em 2 abas**: "Encontrar rolê" (mapa sempre aberto com eventos raspados + rolês de usuário + seções "Bate-papos rolando agora / de sites de evento / de previsão pra hoje" — tocar num item da lista voa o mapa até o ponto e abre o popup com Bate-Papo/Ingresso) × "Criar meu rolê" (criar rolê + mapa só dos seus + "Bate-Papo do seu rolê" — bate-papos de evento **não** aparecem aqui). CTA "Não curtiu nenhum? → Criar meu rolê" fecha a aba Encontrar. Pontos do mapa só renderizam depois que o voo de zoom termina (`FitAll` avisa `moveend`)

## Testar no celular

- Mesmo Wi-Fi: `http://IP-DO-PC:3100` (descubra com `ipconfig`)
- Permita geolocalização + câmera/microfone no navegador
- Para **push real**: precisa de HTTPS — produção (`agitaweb.tech`) já fornece;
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

## Rotas (produção)

| URL | O que abre |
|---|---|
| `/` | redirect → `/site/` (site institucional) |
| `/site/` | landing + sobre + privacidade + termos |
| `/app` e `/app/*` | o app (PWA no navegador, base do APK) |
| `/festa/:id`, `/arquivo`, `/premium` | app também (paths legados — links de festa compartilhados antes da mudança) |
| `/api/*`, `/Agita.apk`, `/.well-known/*` | API, download do APK, App Links |

> O router detecta o prefixo: em `/app` o `BrowserRouter` usa `basename="/app"`;
> nos paths legados usa `/`. Links de compartilhar geram `/app/festa/:id`.
> PWA `start_url=/app`; SW não intercepta a raiz (site).

## Versionamento

- **SemVer do produto**: `version` em `client/package.json` e `server/package.json` (`1.0.0` = primeiro release estável)
- **Release notes**: `CHANGELOG.md` — toda versão estável ganha entrada lá
- **Marco/release**: tag git anotada — `git tag -a v1.0.0 -m "..." && git push origin v1.0.0`
- **APK**: `versionCode` auto-incrementa a cada `scripts/build-apk.sh` (obrigatório pro Android aceitar update por cima); `versionName` vem do `package.json` do client; `app-version.json` publicado alimenta o banner de update in-app

## Estrutura

```
├── PRD.md               # contexto completo do produto
├── CHANGELOG.md         # release notes por versão (SemVer)
├── docker-compose.yml
├── Dockerfile           # multi-stage: build React → serve via Node
├── server/
│   ├── index.js         # API REST + Socket.IO + FCM + rotas / e /app
│   ├── db.js            # schema SQLite
│   ├── engine.js        # motor de detecção (state machine)
│   ├── events.js        # coletor de eventos (Sympla/Rolebom/Ingresse locais + catálogo nacional → scheduled_events)
│   └── utils.js         # geo (haversine), PARTY_TYPES, EVENT_CATEGORIES/classificador
├── client/
│   └── src/
│       ├── pages/       # Home (mapa), Party (chat + live WebRTC), Archive, Premium
│       ├── components/  # AuthModal, Icons
│       ├── api.js       # cliente HTTP + auth token
│       └── geo.js       # cache de posição compartilhado entre telas
├── site/                # site institucional estático (/site/)
└── scripts/             # build-apk.sh (pipeline WSL)
```

## Arquivos fora do repo (WSL ~)

- `~/.agita-keys/agita-upload.keystore` — keystore de upload do AAB
  (`client/android/keystore.properties` aponta pra cá; backup em local seguro)
- `~/tools/jdk`, `~/tools/node`, `~/Android/Sdk` — toolchain de build
  (usado por `scripts/build-apk.sh` via `JAVA_HOME`/`ANDROID_HOME`)
- APK buildado: `client/Agita.apk` (servido em `/Agita.apk`)

## Roadmap (ver PRD.md seção 4)

- **v2**: detecção por Wi-Fi SSID, "agora tocando" por microfone, sub-chats, modo undercover, lost & found, recap da festa, match pós-festa, álbum de fotos do rolê, mapa de rolês, quiet hours, botão de pânico, denúncia de usuário
- **v3**: festas verificadas, métricas pra organizers, monetização (pagamento real Stripe + plano B2B pra venues)

## Login com Google

- **Login é obrigatório** — não existe mais modo anônimo; a IntroGate (vídeo + botão Google) bloqueia o app até autenticar. No APK, os 2 diálogos de permissão (**localização → notificação**) são pedidos na IntroGate, antes do login; o token FCM só registra depois, já autenticado
- **Android (APK)**: o deep link `agita://` é bloqueado pelo Chrome sem gesto do usuário — o fluxo usa **polling**: `/api/auth/google/callback` guarda o token em `pendingLogins` por `device_id` (uso único, TTL 10min) e o app busca em `GET /api/auth/pending` a cada 2.5s. A telinha `/auth-app-done` faz `peek` (não consome) e avisa "voltando pro app" quando o app consome; botão "📲 Voltar pro app" (`agita://open`) e fallback "Continuar no navegador" (`?g_token=`) cobrem os demais casos
- **Navegador desktop**: popup → `/auth-popup-done` → BroadcastChannel/localStorage → todas as abas logam
- **Mobile web (iOS/Android browser)**: redirect na mesma aba → `?g_token=` no retorno

### Setup

1. Crie um projeto em https://console.cloud.google.com
2. **APIs e serviços → Tela de permissão OAuth** → configure (externo, escopo email/profile)
3. **Credenciais → Criar credenciais → ID do cliente OAuth** → tipo **App da Web**
4. Em "URIs de redirecionamento autorizados" adicione:
   - http://localhost:3100/api/auth/google/callback (dev local)
   - https://agitaweb.tech/api/auth/google/callback (produção)
   - https://agitaweb.tech/auth-popup-done
5. Copie o **Client ID** pro `.env` como `GOOGLE_CLIENT_ID=xxxxx.apps.googleusercontent.com`
6. `docker compose up -d` — o botão "Entrar com Google" aparece no modal de login

## Premium / Festa secreta

- **Festa secreta** (🔒): invisível no mapa e na lista pra quem não tem acesso — só entra quem tiver o link (abrir a festa ou o check-in libera o `party_access`). O convidado entra **mesmo de longe** (modo "longe" do chat), como num rolê de evento. Aparece com cadeado 🔒 pra quem já entrou. Requer `is_premium` pra criar.
- **Assinatura Premium** (R$ 9,90/mês), dois canais com a **mesma conta** (`is_premium`):
  - **Stripe** (site/PWA/APK sideload): botão "Assinar" → Stripe Checkout → webhook ativa `is_premium` na hora; "Gerenciar assinatura" abre o portal. Em `.env`: `STRIPE_SECRET_KEY`, `STRIPE_PRICE_ID`, `STRIPE_WEBHOOK_SECRET` (produção usa `sk_live_`). Webhook: `/api/stripe/webhook`.
  - **Google Play Billing** (app instalado pela Play Store): plugin nativo `PlayBillingPlugin` detecta a origem da instalação (`isPlayDistribution`) — app da Play abre a sheet de assinatura do Google, o `purchaseToken` vai pra `POST /api/billing/google/verify` que valida na Play Developer API; RTDN (`POST /api/billing/google/rtdn`, push do Pub/Sub) revalida renovações/cancelamentos. Em `.env`: `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` (service account com escopo `androidpublisher`) e `GOOGLE_PLAY_PACKAGE` (default `com.agita.app`). Produto no Play Console: assinatura `premium_mensal`. Gerenciar abre a página de assinaturas do Google Play; "Restaurar compra" revalida token em reinstalação.
- **Moderação UGC** (exigência do Google Play): bloquear (`POST /api/block`, `GET /api/blocks` — esconde mensagens nos dois sentidos) e denunciar (`POST /api/report` — grava em `reports` com motivo) a partir do card da pessoa no chat.
- **Exclusão de conta**: `POST /api/me/delete` (botão "🗑️ Excluir minha conta" no modal de login) — cancela assinatura Stripe se houver, desvincula rolês criados e apaga o usuário (cascade limpa sessões/check-ins; mensagens ficam anonimizadas).
- **Reset de dados de teste** (apaga rolês/chats e/ou zera premium+Stripe): defina `WIPE_TOKEN` no `.env` e chame `POST /api/admin/reset` com header `x-wipe-token` e body `{"scope":"all"|"chats"|"payments"|"logins"}` — `logins` apaga sessões + usuários anônimos (todo mundo reloga). Wipe total (inclui usuários registrados) é feito direto no banco: `DELETE` em todas as tabelas de dados + bump de `state_v`
- Premium manual continua: defina `ADMIN_TOKEN` no `.env` e chame:

  curl -X POST http://localhost:3100/api/admin/premium -H "x-admin-token: SEU_ADMIN_TOKEN" -H "Content-Type: application/json" -d '{"username":"fulano","premium":true}'

## Limites anônimo vs. conta

| Recurso | 🎭 Anônimo | ✅ Conta free | 💎 Premium |
|---|---|---|---|
| Ler festas, mapa | ✔ | ✔ | ✔ |
| Chat texto, reações, responder | ✔ | ✔ | ✔ |
| Ver contador de paquera 😘 | ✔ | ✔ | ✔ |
| Foto, vídeo, mensagem de voz, enquete, ponto de encontro | ✖ | ✔ | ✔ |
| Check-in, "tô aqui", embora, ETA, votar estilo, enquetes (votar) | ✔ | ✔ | ✔ |
| Mandar paquera 😘, oferecer carona 🚗 | ✖ | ✔ | ✔ |
| Ver quem paquerou + responder, pedir carona 🙋 | ✖ | ✖ | ✔ |
| Criar enquete, definir capa | ✖ | ✔ | ✔ |
| Live de vídeo (transmitir/assistir) | ✔ | ✔ | ✔ |
| Festa secreta 🔒, estatísticas da noite, arquivo de rolês encerrados | ✖ | ✖ | ✔ |

> Fluxo "Baixar para Android": o anon do navegador **morre na hora** do clique e o app
> cria participante novo — sem merge.

## 🤖 IA no Kaggle (acesso via SSH)

Este repo tem um pacote pronto para usar o **Kaggle como backend de IA de
código** — via **Gemini API** (API gratuita do Google AI Studio (Kaggle Models): Gemini 2.5 Flash,
Llama-3.3-70b, Codestral...), autenticada pelo seu PAT. **Sem GPU, sem
Ollama** — o notebook roda com Accelerator **None** e sobe em segundos.

- **`kaggle/kaggle-ollama.ipynb`** — notebook para importar no Kaggle
  (File → Import Notebook). Sobe o clone do repo + sshd + túnel SSH e
  configura o token automaticamente.
- **`kaggle/CONTEXTO.md`** — briefing do projeto para a IA/agente.
- **`kaggle/ia-cli.sh`** — `chat` (conversa simples) e `agent`
  (executa comandos, edita arquivos, roda testes e commita).

**Fluxo**: importar o notebook no Kaggle → Settings **Accelerator None** +
Internet ON → rodar a **célula 1** (grava `GOOGLE_API_KEY`→`.iakey` e `GH_TOKEN`→git, e testa a
API) → célula de clone → **SSH-1** → **TS-1/TS-2** (Tailscale, IP fixo
`100.x.x.x` que nunca expira — recomendado) ou **PG-1** (Pinggy,
`tcp://host:porta`, expira ~60min). A **MAGICA** (última célula) sobe
tudo de uma vez quando a VM reiniciar. Conectar:

```
kaggle-ssh 100.x.x.x          # Tailscale
# ou kaggle-ssh tcp://host:porta   # Pinggy
cd /kaggle/working/agita
bash kaggle/ia-cli.sh chat --ctx "pergunta"   # chat simples
bash kaggle/ia-cli.sh agent                  # agente com ferramentas
```

`git push` funciona automático (o token do secret vira credential helper).
Trocar de modelo: `IA_MODEL=gemini-2.5-pro bash kaggle/ia-cli.sh agent`.
Detalhes e limites em `kaggle/CONTEXTO.md`.
