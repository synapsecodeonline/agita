# Changelog

Formato: [Keep a Changelog](https://keepachangelog.com/pt-BR/1.1.0/) · versionamento [SemVer](https://semver.org/lang/pt-BR/).

**Como lançar uma versão estável:**
1. bump `version` em `client/package.json` e `server/package.json`
2. entrada neste CHANGELOG
3. commit + `git tag -a vX.Y.Z -m "..."` + `git push origin vX.Y.Z`
4. APK novo (se houver mudança nativa): `./scripts/build-apk.sh` — versionCode sobe sozinho, versionName segue o package.json

---

## [Unreleased]

### Adicionado
- **Docs**: pacote `kaggle/` — notebook `kaggle-ollama.ipynb` (Ollama `qwen2.5-coder:32b` em 2×T4 + sshd + túnel Pinggy) e `kaggle/CONTEXTO.md` (briefing do projeto p/ IA); README ganhou seção "IA no Kaggle"
- **Moderação de rolê**: filtro global de pornografia (`pornHit`) bloqueia termos explícitos em texto/reply/paquera/enquete/ETA/encontro antes de gravar e também esconde mensagens antigas no histórico (flirte leve passa; falsos positivos tratados: pica-pau, "gozar da festa", "foda-se"); **silenciamento por rolê** (`party_mutes`) — mediador silencia/reativa pelo menu da pessoa ou no painel "Mídia & filtro" (seção "Silenciados" + contador de denúncias); **denúncia → mediador**: `/api/report` resolve o autor, avisa mediador e co-mediadores por push e, com **3+ denúncias abertas** do mesmo alvo no rolê, o app silencia automaticamente e posta aviso no chat; usuário silenciado recebe 403 em qualquer mensagem do rolê
- **Descoberta de fontes de evento por cidade**: antes das fontes fixas, o coletor pesquisa quais sites de evento/balada existem na cidade — locais (portais, casas de show, produtores) e nacionais que cubram a região — cacheados em `city_sources` (~60 dias); cada site é raspado por JSON-LD e, sem markup, por extração via IA do texto da página (cache por fonte/dia em `event_detail`); evento só entra se for de hoje, citar a cidade/UF ou geocodificar a <120km do centro
- Descoberta resiliente sem depender de cota: `aiJson` cai pro **Pollinations** (LLM gratuito, API OpenAI-compatible, sem chave) quando o Gemini está sem cota/fora do ar; e a pesquisa é **complementada pelo Google News RSS** (4 queries de balada/boate/festa/show por cidade, sem chave) que devolve os domínios da imprensa que cobre a noite local — sites dedicados da IA ficam na frente, a imprensa completa até 8; fontes `kind='manual'` nunca são apagadas na re-descoberta, são raspadas primeiro e não contam pro freshness; raspagem roda em rodízio por `last_ok` (última tentativa) pra nenhuma fonte ficar de fora
- Portais com **subdomínio por cidade** (`{cidade}.dominio`, ex: `brasilia.deboa.com`): na re-descoberta, fontes apex são provadas com o subdomínio da cidade — se responder e citar a cidade, a fonte vira o subdomínio
- Rolê encerrado/arquivado vira **histórico só-leitura**: sem engrenagem/sair/participantes/campo de mensagem; abas de paquera e carona mostram histórico pra quem tem check-in; servidor rejeita mensagens de usuário em ENDED/ARCHIVED
- **Tour guiado completo com dados fake** (`client/src/demoTour.js` + `DemoParty.jsx`): enquanto o tour roda, as seções da home mostram exemplos fictícios de Brasília (rolês rolando, eventos, lugares quentes, encerradas) — dados reais ficam de fora e tudo some quando o tour termina; tocar num item fake mostra toast "🎬 Isso é um exemplo do tour"
- Fluxo encadeado do tour: Encontrar rolê (9 passos) → **entra num bate-papo fake** (`/festa/demo-*`, 4 passos: abas, mensagens, composer com fileira de mídia, live) → Encerradas (cards fake) → volta pra Encontrar rolê; etapas já vistas são puladas na cadeia
- Cada card do tour tem 3 botões: **Voltar** (retorna ao passo exibido anterior, some no primeiro passo), **Encerrar** (termina na hora e volta pra Encontrar rolê, apagando os dados fake) e **Próximo**/**Entendi** (avança funcionalidade por funcionalidade)
- Site: seção **Notificações** no menu (na ordem das seções) com os avisos reais do app — menções, paquera, carona, live, proximidade e resumo das 18h
- `POST /leave` encerra na hora rolê orgânico que ficou sem ninguém
- Eventos: `ends_at` vencido some do mapa (filtro na coleta, leitura e client); eletrônica conta como festa; geocoder prioriza `venue + cidade` e desmascara pin de centróide
- GPS: salto de cidade exige maioria dos fixes recentes (≥60%, cooldown 60s); fix de rede não marca posição nem salta cidade enquanto GPS vive <10min; pontos do mapa só renderizam após o zoom terminar (inclui o do próprio usuário)
- Mapa bloqueado (gestos) durante a barra de progresso de coleta
- Site institucional reformulado pra lançamento: copy foca em encontrar rolês, seção Live promovendo transmissão ao vivo, CTA final de download, removidos textos de fase de testes e waitlist
- Home, aba Encontrar rolê: seções com título "Bate-papos ..." (rolando agora / de sites de evento / de previsão pra hoje), hints explicativos sempre visíveis, nascem recolhidas
- Home: tocar num item da lista rola até o mapa, voa até o ponto, trava a câmera (navLock + camHold, sem "passear") e abre o popup do marcador com retry; botões do popup lado a lado (Bate-Papo + Ingresso/link)
- Home: CTA "Não curtiu nenhum? [Criar meu rolê]" depois de todas as seções da aba Encontrar rolê
- Home: aba "Faça seu rolê" renomeada pra **"Criar meu rolê"**, hero com subtítulo em amarelo ("pode ser de última hora ou já programado, o bate-papo nasce na hora")
- Site: CTAs de download com logo da Play Store e texto "Baixar para Android" (nav + botões do index, todas as páginas)
- IntroGate: radar do login hierarquiza eventos (âmbar, maior) acima de rolês de usuário

### Adicionado
- Eventos: nova fonte **Uhuu** (uhuu.com) — ticketeira nacional com ~280 eventos; coordenada exata do local via Google Maps na página de detalhe

### Alterado
- Agenda de eventos: lista/mapa agora mostram **só eventos que começam hoje** (data de início em SP). Antes valia "sobrepõe hoje" — festa de ontem que terminava hoje ainda aparecia. Régua aplicada na leitura (`/api/events`, hook), na coleta (Sympla, sites, catálogo, publicação) e na limpeza diária
- Copy: travessão removido de todos os textos visíveis (chat, erros, pushes, login, site, tipos de rolê); "cantou" → "flertou com você" na paquera (site, modal, Premium, tour)
- Tipo de rolê **"Eletrônica" → "Festa"** (label, fallback, tips e prompts de IA; chave `eletronica` mantida no banco)
- Home, aba Encontrar rolê: seção de eventos renomeada pra **"Agenda de sites de evento"** (deixa claro que vem de fontes externas); hints em amarelo explicam origem e que cada item abre bate-papo
- Home: cards de evento enxutos (horário+categoria / via+venue / logística); fonte "via {site}" em amarelo; "rolês" → "rolê" em todo o app e no site
- Base `rem` 16→14px e rótulos de seção padronizados — textos ~12% menores
- Mapa sempre aberto (sem recolher/expandir)
- IntroGate: aviso de lentidão após 15s não diz mais "muitos logins" (era falso positivo)

### Corrigido
- Popup de rolê de usuário na home agora usa o mesmo layout do popup de evento: conteúdo dentro de `ScrollBody`, meta info em `<small>` e botões na fileira `.ev-popup-actions` ("Entrar no rolê" + "Maps" lado a lado)
- Tour: spotlight do card era cortado na borda inferior da tela em elementos colados no pé (composer do chat) — retângulo grampeado na viewport e o elemento ganha margem temporária durante o passo pra ser circundado inteiro (fora do alcance da barra de navegação do Android)
- Tour: card do passo do campo de mensagem caía sempre embaixo da tela cobrindo o input (`rectOf` não retornava `right`/`bottom` → cálculo de espaço livre virava `NaN`)
- Tour: passos opcionais esperavam ~1s com a tela escura parada (sensação de "delay" antes de algumas seções) — agora desistem em ~450ms; transições entre passos/seções ~2× mais rápidas
- Tour: barra de progresso "Atualizando eventos" e lock do mapa não aparecem durante o tour (dados são fake)
- Tour: seção "Bate-papos de previsão pra hoje" não aparece durante o tour (nem fake nem real)
- Bilheteria Digital: eventos sem horário de fim vinham com `ends_at = início + 12h` (evento das 19h "terminava" às 7h) — agora `ends_at` vai `null` e o app aplica o padrão de +6h
- Sair do chat não readicionava mais o participante (túmulo `party_leaves`)
- Live: botão de parar mostra texto "Parar live"
- Alerta "muitos logins" na tela de entrada era o **rate limit do próprio poll** `/api/auth/pending` (~24 req/min compartilhando balde de 40/min com login, somando NATs de operadora): `/pending` ganhou balde próprio de 240/min e o client ignora 429
- `openTab` chamava `setMapOpen` inexistente → trocar de aba lançava ReferenceError em produção
- Deploy com build quebrado servia bundle antigo com `app:200` (health check não detectava); fluxo passou a verificar conteúdo do bundle servido

### Removido
- Site: seção "O app em ação" com GIFs e celular/iPhone flutuante (adicionado e iterado, depois descartado a pedido)
- Tour: passo "Não se interessou?" (seção continua no app, só saiu do roteiro)
- `ROTEIRO-LANCAMENTO.md`, `ROTEIRO-VIDEO.md`, endpoint `/api/waitlist` + tabela `waitlist`, `ROLEBOM_CITIES` (dead code), `scripts/apk-build.log`
- `client/public/privacidade.html` (duplicata velha — a política viva é `site/privacidade.html`) e `subscribePush()` do `api.js` (substituída por `requestNotifPermissionOnly` + `ensurePushSubscription`)

---

## [1.0.0] — 11/12/2026

Primeiro release estável. Home em 2 abas, ciclo de vida dos bate-papos definido, login Google funcionando nas 3 plataformas.

### Adicionado
- Home em 2 abas: **"🎉 Seu rolê"** (criar rolê + mapa dos próprios + Bate-Papo do seu rolê) e **"🧭 Encontrar rolês"** (mapa de eventos + Bate-Papo dos eventos rolando)
- Bate-papo de evento (`event_id`) expira na virada do dia (0h, horário de Brasília)
- Encerrar rolê expulsa **todos** os participantes pra home na hora
- Login Google no Android via **polling** (`pendingLogins` por `device_id`, uso único, TTL 10min) — contorna bloqueio de deep link `agita://` pelo Chrome
- Telinha `/auth-app-done` com `peek` no pending + botão "Voltar pro app" + fallback web
- Permissões de localização e notificação pedidas na IntroGate, **antes do login**
- Aviso "muitos logins agora" na tela de entrada após 15s
- Link de bate-papo morto/encerrado → home + toast "já foi encerrado" (Arquivo abre recap via `?resumo=1`)
- App Links verificados restritos aos paths do app — `agitaweb.tech` e `/site` abrem no navegador sem login

### Corrigido
- Engine: `minsSinceSignal` media último sinal só na janela de 45min → rolê encerrava ~1min após esfriar; agora respeita os 120min de `ENDED_MIN`
- Engine não emitia `party:update` nas transições — auto-end não expulsava ninguém do chat
- Login social no navegador podia reabrir popup / perder token entre abas (BroadcastChannel + marcação por aba)

### Removido
- Modo anônimo na entrada (login obrigatório)
- Modal de configuração manual de App Links (verificação automática dispensa)
- Mock de celular redundante no site institucional
