# Contexto para a IA (Agita) — uso no Kaggle

Este arquivo é o briefing do projeto para qualquer IA/agente que vá mexer
no código a partir da VM do Kaggle (Ollama `qwen3-coder:30b` via SSH, ou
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

1. O notebook **clona o repo sozinho** em `/kaggle/working/agita` —
   `git clone` anônimo → `GH_TOKEN` (Kaggle Secret) → tarball do
   `codeload.github.com` (o GitHub às vezes responde 401 para git vinda
   de IP de datacenter; o tarball não pede auth). Se falhar tudo,
   cadastre o secret `GH_TOKEN` (Add-ons → Secrets) e rode a célula 6
   de novo.
2. Para mudanças grandes, trabalhe numa branch e abra PR — ou gere um
   `git diff > melhorias.patch` para o Devin aplicar localmente.
3. Valide com `cd client && npm install && npm run build` (o build do
   Vite pega erros de sintaxe/JSX) e `node --check server/index.js`.
4. A VM do Kaggle não tem Android SDK/Xcode — mudanças no APK nativo
   (`client/android`) não podem ser compiladas lá; limite-se ao JS.

## Sessões paralelas (rodar vários projetos ao mesmo tempo)

Cada notebook `kaggle/kaggle-ollama.ipynb` é **independente**: importar e
rodar os 3 notebooks abre 3 VMs separadas no Kaggle, cada uma com seu
próprio Ollama, sshd e túnel Pinggy. As portas internas (11434, 2222)
são iguais mas **nunca conflitam** — são máquinas diferentes.

- A célula de clone grava `/kaggle/working/PROJETO.txt` e a célula **PG-1**
  imprime `>>> PROJETO:` junto do `tcp://host:porta` — use isso para saber
  qual túnel SSH pertence a qual repo.
- **Cota de GPU é compartilhada** (~30h/semana por conta): 3 sessões
  T4×2 drenam ~3× mais rápido. Para uso esporádico ok; para uso pesado,
  escalone.
- **Pinggy grátis pode limitar túneis simultâneos** — se a PG-1 do 2º/3º
  notebook falhar ou não imprimir endereço, rode a célula de novo; cada
  túnel é independente e expira em ~60min.
- Sessões interativas simultâneas podem ficar na fila do Kaggle — se uma
  VM demorar para subir GPU, é normal; o modelo (~20GB) baixa em minutos
  no datacenter do Kaggle.

## Como usar a IA (Gemini API — sem GPU, sem Ollama)

A IA roda via **Gemini API** (Google AI Studio — modelo oficial do Kaggle
Models, endpoint OpenAI-compatible gratuito). A célula 1 do notebook grava
`/kaggle/working/.iakey` a partir do secret `GOOGLE_API_KEY` (peça grátis em
https://aistudio.google.com) e usa o secret `GH_TOKEN` para configurar o
`git credential.helper` (push automático, sem pedir senha).

**Não precisa de GPU** — Settings do notebook: Accelerator **None**,
Internet ON. A VM sobe em segundos e não consome cota de GPU.

### Chat simples (sem ferramentas)

```bash
cd /kaggle/working/agita
bash kaggle/ia-cli.sh chat "sua pergunta"        # resposta direta
bash kaggle/ia-cli.sh chat --ctx "pergunta"      # injeta CONTEXTO/README/AGENTS
python3 kaggle/ia.py --ctx --prompt-file /tmp/p.txt --out /tmp/r.txt   # file-based
```

### Agente (executa comandos, edita arquivos, testa, commita)

```bash
bash kaggle/ia-cli.sh agent                      # chat interativo agente
bash kaggle/ia-cli.sh agent "adicione testes para X"   # one-shot
```

Ferramentas: `shell`, `read_file`, `write_file`, `git commit/push`.
O system prompt injeta `kaggle/CONTEXTO.md` + `AGENTS.md` + `README.md`
automaticamente — o modelo já "conhece" o projeto.

### Trocar de modelo

Default `gemini-2.5-flash`. Outros modelos Gemini:

```bash
IA_MODEL=gemini-2.5-pro bash kaggle/ia-cli.sh agent
IA_MODEL=gemini-2.0-flash bash kaggle/ia-cli.sh chat "..."
```

Se aparecer erro 429 (rate limit do free tier), troque de modelo ou
espere alguns minutos.

### Ollama local (fallback opcional — não é mais o padrão)

Só se quiser modelo open local: `bash kaggle/ia-cli.sh local pull
qwen3-coder:30b`, `bash kaggle/ia-cli.sh local run qwen3-coder:30b`,
`bash kaggle/ia-cli.sh agent-local "tarefa"`. Exige GPU T4x2 e download
de ~18GB — evite, o Gemini API é melhor e mais rápido.

## Acesso SSH + chat — passo a passo completo

### 1. Subir a VM (no Kaggle, por projeto)

1. Abra `kaggle/kaggle-ollama.ipynb` deste repo no Kaggle
   (File → Import Notebook, ou baixe o arquivo e suba).
2. Settings (painel direito): **Accelerator = None**, **Internet = ON**.
3. Rode as células **na ordem**: **1** (token+teste), **clone**, **6b**,
   **SSH-1** e **TS-1/TS-2** (ou PG-1).
   > **VM reiniciou?** — rode **APENAS a última célula (MAGICA)**: ela sobe
   > token + repo + sshd + túnel Pinggy de uma vez. As células 1-7 só
   > precisam rodar na primeira vez.

### 2. Escolher o acesso SSH — Tailscale (recomendado) ou Pinggy

#### A) Tailscale — IP fixo, NUNCA expira (recomendado)

Requer conta grátis em **login.tailscale.com** (uma vez só) e o Tailscale
instalado no PC (`sudo apt install tailscale && sudo tailscale up` ou app
oficial). Depois, no Kaggle:

1. Rode as células **TS-1** e **TS-2** (seção Tailscale do notebook).
2. O TS-1 imprime um link `login.tailscale.com/a/xxxxx` — abra no
   navegador e aprove (1x por VM).
3. O TS-2 imprime o **IP fixo** `100.x.x.x` e expõe o sshd via
   `tailscale serve`.

> **Atenção**: o container do Kaggle não tem `/dev/net/tun`, então o
> daemon roda em **modo userspace** (`--tun=userspace-networking`) e o
> acesso SSH é via `tailscale serve --tcp=2222` — as células já fazem
> isso automaticamente. Não tente `tailscaled` sem essa flag.

Conexão (o IP é permanente enquanto a VM viver — sem túnel, sem expirar):

```bash
kaggle-ssh 100.x.x.x            # porta 2222 assumida automaticamente
# ou salve o IP uma vez e use:  kaggle-ssh ts
```

#### B) Pinggy — fallback (expira ~60min, endereço muda)

A célula **PG-1** imprime o túnel:

```
tcp://xxxxx-34-26-133-182.run.pinggy-free.link:36839
>>> PROJETO: <NOME DO PROJETO> — repo: <repo>
```

Conexão (copie o `tcp://` **novo** a cada vez — o antigo nunca mais resolve):

```bash
kaggle-ssh tcp://<HOST>:<PORTA>
# ex: kaggle-ssh tcp://qwwjt-34-26-133-182.run.pinggy-free.link:40975
```

### 3. Conversar com a IA

```bash
cd /kaggle/working/agita
bash kaggle/ia-cli.sh chat --ctx "leia o CONTEXTO e o README e me resuma as regras"
bash kaggle/ia-cli.sh agent      # agente com ferramentas reais
```

### 4. Rodar os 3 projetos ao mesmo tempo

Cada notebook = **VM separada**: repo clonado, sshd e túnel próprios.
Sem GPU, cada VM é leve — pode rodar os 3 em paralelo sem gastar cota
de GPU nenhuma. Cada PG-1 imprime `>>> PROJETO:` identificando qual
túnel é de qual repo.

## Repo público — clone automático (3 tentativas)

Este repo é **público** no GitHub. A célula de clone e a MAGICA tentam
nesta ordem, todas automáticas:

1. `git clone` anônimo (`GIT_TERMINAL_PROMPT=0`, 3 retries) — funciona da
   maioria dos lugares, mas o GitHub às vezes responde **401 para git
   vinda de IP de datacenter** (foi o que aconteceu no Kaggle).
2. `git clone` com o secret **`GH_TOKEN`** dos Kaggle Secrets
   (Add-ons → Secrets → Add Secret → name `GH_TOKEN`, value = Personal
   Access Token do GitHub com escopo `repo`). **Recomendado cadastrar** —
   é o caminho garantido (o `GH_TOKEN` também alimenta git push e clone).
3. **Tarball do `codeload.github.com`** — baixa o repo como `.tar.gz`
   (host diferente, não pede auth), extrai e monta um `git init` local
   para `git diff`/patch continuarem funcionando.

Se as 3 falharem, a célula imprime `repo NAO clonado` — rode a célula de
clone de novo ou verifique o secret `GH_TOKEN`.

## Deploy na VPS

A VM não tem a chave SSH da VPS por padrão — para o agente fazer deploy
(`ssh vps 'cd /opt/... && git pull && docker compose up -d'`), guarde a
chave privada da VPS em `/kaggle/working/.vps_key` (chmod 600) e peça ao
agente para usar `ssh -i /kaggle/working/.vps_key`.

## Outros backends openai-compat

O `ia-agent.py`/`ia.py` aceitam qualquer API OpenAI-compatible via env:

```bash
IA_BACKEND=openai IA_API_BASE=<url> IA_API_KEY=<key> IA_MODEL=<model> \
  python3 kaggle/ia-agent.py "tarefa"
```

Funciona com Groq, Gemini (endpoint OpenAI-compat), OpenRouter etc.
O backend padrão do `ia-cli.sh` já é a Gemini API — sem flags extras.
