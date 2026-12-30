# Contexto para a IA (Agita) — uso no Kaggle

Este arquivo é o briefing do projeto para qualquer IA/agente que vá mexer
no código a partir da VM do Kaggle (Ollama `qwen2.5-coder:32b` via SSH, ou
Devin via túnel SSH). Leia `README.md` e `PRD.md` para o contexto completo
do produto — este arquivo resume o essencial operacional.

## O que é

Rede social que descobre **eventos e festas rolando ao vivo** — shows,
teatro, festas eletrônicas e rolês espontâneos. Detecção automática por
sinais dos usuários, chat persistente por festa, eventos agendados no mapa
e arquivo histórico de cada noite.

Produção: `https://agitaweb.tech` · Repositório:
`github.com/synapsecodeonline/agita` (público — `git clone` direto).

## Stack e layout

| Pasta | O que é |
|---|---|
| `server/` | Backend Node.js + Express + Socket.IO + SQLite (`agita.db`) — `index.js` é o entrypoint |
| `client/` | Frontend React + Vite + Leaflet (PWA instalável) + Capacitor (APK Android) |
| `site/` | Site institucional estático (HTML/CSS/JS puro) |
| `divulgacao/`, `store-assets/`, `scripts/` | Marketing, assets das lojas, utilitários |
| `agita/`, `agita.pub` | Scripts/chaves de deploy na VPS (não commitar segredos) |

- **Banco**: SQLite via `@libsql/client` — arquivo local em
  `server/data/agita.db` (volume Docker em produção). Turso é suportado
  via `TURSO_DATABASE_URL` mas desligado em produção.
- **IA**: Gemini (dado 🎲, enquetes) com fallback Pollinations; coleta de
  eventos usa JSON-LD + extração por IA.
- **Pagamento**: Stripe Checkout + webhook → Premium.
- **Push**: FCM nativo no APK; Web Push no navegador.
- **Deploy**: VPS Hostinger + Docker + Traefik → `agitaweb.tech`.
  `docker-compose.override.yml` existe **só na VPS** (labels Traefik +
  rede `apps`) — nunca commitar.

## Comandos

```bash
# dev local (sem Docker)
cd server && npm install && npm run dev   # :3000
cd client && npm install && npm run dev   # :5173 (proxy p/ API)

# docker (produção-like)
docker compose up --build                 # :3100
```

**Não há suíte de testes automatizados** — verificação é `npm run build`
no `client/` e smoke manual das rotas do `server/`. Seja conservador:
mudanças pequenas e localizadas, sem refactors grandes.

## Convenções e pontos de atenção

- Backend é JS puro (sem TS), CommonJS, arquivos grandes e denso em
  comentário — os comentários explicam o PORQUÊ de cada regra de negócio.
  **Não remova comentários existentes.**
- Regras de negócio críticas documentadas no README/CHANGELOG:
  moderação (`pornHit`, `party_mutes`, denúncia→mediador), GPS com salto
  de cidade por maioria de fixes, live com anti-freeze em 3 camadas,
  bate-papo de evento morre na virada do dia (horário de Brasília).
- Versionamento SemVer: bump `version` em `client/package.json` e
  `server/package.json` + entrada no `CHANGELOG.md` ao lançar.
- Deploy na VPS é por rsync + docker compose; o override do Traefik não
  pode entrar no repo.
- Nunca commitar segredos (`.env`, chaves FCM/Stripe/Gemini).

## Como trabalhar neste repo via Kaggle

1. `git clone https://github.com/synapsecodeonline/agita` (público).
2. Para mudanças grandes, trabalhe numa branch e abra PR — ou gere um
   `git diff > melhorias.patch` para o Devin aplicar localmente.
3. Valide com `cd client && npm install && npm run build` (o build do
   Vite pega erros de sintaxe/JSX) e `node --check server/index.js`.
4. A VM do Kaggle não tem Android SDK/Xcode — mudanças no APK nativo
   (`client/android`) não podem ser compiladas lá; limite-se ao JS.
