#!/usr/bin/env bash
# build-apk.sh — pipeline completo do APK Agita (WSL)
# SEMPRE rodar este script inteiro quando mudar código nativo ou gerar APK.
# Faz: vite build → cap sync → gradle assembleDebug → copia p/ client/Agita.apk
# → docker compose build+up (serve /Agita.apk novo).
set -euo pipefail

export JAVA_HOME="$HOME/tools/jdk"
export ANDROID_HOME="$HOME/Android/Sdk"
export ANDROID_SDK_ROOT="$HOME/Android/Sdk"
export PATH="$JAVA_HOME/bin:$ANDROID_HOME/platform-tools:$HOME/tools/node/bin:$PATH"

ROOT="$HOME/agita"
cd "$ROOT/client"

echo "== 1/5 vite build =="
node node_modules/vite/bin/vite.js build

echo "== 2/5 cap sync =="
node node_modules/@capacitor/cli/bin/capacitor sync android

echo "== 3/5 bump versionCode + gradle assembleRelease =="
# Android só instala por cima se versionCode for MAIOR — sem isso dá
# "App não instalado". Incrementa a cada build = sempre instala limpo.
GRADLE_FILE="$ROOT/client/android/app/build.gradle"
NEW_CODE=$(sed -n 's/.*versionCode \([0-9]*\).*/\1/p' "$GRADLE_FILE" | head -1)
NEW_CODE=$((NEW_CODE + 1))
sed -i "s/versionCode [0-9]*/versionCode $NEW_CODE/" "$GRADLE_FILE"
# versionName = semver do produto (client/package.json); versionCode segue
# auto-incrementando — é ele que o Android exige crescente pra update
VER_NAME=$(node -p "require('$ROOT/client/package.json').version" 2>/dev/null || echo "1.0.0")
# versionName com o build no fim ("1.0.0 (42)") — APK é sideload, sem loja
# pra mostrar versão; sem isso todo APK instalado parece "1.0.0" igual
VER_NAME="$VER_NAME ($NEW_CODE)"
sed -i "s/versionName \"[^\"]*\"/versionName \"$VER_NAME\"/" "$GRADLE_FILE"
echo "versionCode -> $NEW_CODE (versionName $VER_NAME)"

# versão publicada pro banner de update in-app (/api/app-version lê do dist;
# public/ garante que o vite do docker rebuild copia pro dist também)
echo "{\"versionCode\":$NEW_CODE,\"versionName\":\"$VER_NAME\"}" \
  > "$ROOT/client/public/app-version.json"
cp "$ROOT/client/public/app-version.json" "$ROOT/client/dist/app-version.json" 2>/dev/null || true

cd "$ROOT/client/android"
# DEBUG (não release): a assinatura TEM que ser a mesma dos APKs já
# instalados — todos foram feitos com assembleDebug + o debug.keystore
# desta máquina. Um APK release (agita-upload.keystore) tem assinatura
# diferente e o Android recusa o update com "Aplicativo não instalado".
# Estabilidade do debug.keystore: ele só é regerado se ~/.android for
# apagado — risco baixo e já custou um ciclo de reinstalação.
./gradlew assembleDebug 2>&1 | tee "$ROOT/scripts/apk-build.log" | tail -15

echo "== 4/5 copiando APK =="
APK="$ROOT/client/android/app/build/outputs/apk/debug/app-debug.apk"
cp "$APK" "$ROOT/client/Agita.apk"

echo "== 5/5 docker rebuild (serve /Agita.apk novo) =="
cd "$ROOT"
docker compose build
docker compose up -d

echo "PRONTO — APK novo em client/Agita.apk e servido em /Agita.apk"
