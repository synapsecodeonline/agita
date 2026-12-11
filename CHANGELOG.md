# Changelog

Formato: [Keep a Changelog](https://keepachangelog.com/pt-BR/1.1.0/) · versionamento [SemVer](https://semver.org/lang/pt-BR/).

**Como lançar uma versão estável:**
1. bump `version` em `client/package.json` e `server/package.json`
2. entrada neste CHANGELOG
3. commit + `git tag -a vX.Y.Z -m "..."` + `git push origin vX.Y.Z`
4. APK novo (se houver mudança nativa): `./scripts/build-apk.sh` — versionCode sobe sozinho, versionName segue o package.json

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
