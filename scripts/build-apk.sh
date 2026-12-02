#!/usr/bin/env bash
# build-apk.sh — pipeline completo do APK Agita (WSL)
# SEMPRE rodar este script inteiro quando mudar código nativo ou gerar APK.
# Faz: vite build → cap sync → gradle assembleDebug → copia p/ client/Agita.apk
# e ~/Agita.apk → docker compose build+up (serve /Agita.apk novo).
set -euo pipefail

export JAVA_HOME="$HOME/tools/jdk"
export ANDROID_HOME="$HOME/Android/Sdk"
export ANDROID_SDK_ROOT="$HOME/Android/Sdk"
export PATH="$JAVA_HOME/bin:$ANDROID_HOME/platform-tools:$HOME/tools/node/bin:$PATH"

ROOT="$HOME/agita-app"
cd "$ROOT/client"

echo "== 1/5 vite build =="
node node_modules/vite/bin/vite.js build

echo "== 2/5 cap sync =="
node node_modules/@capacitor/cli/bin/capacitor sync android

echo "== 3/5 bump versionCode + gradle assembleDebug =="
# Android só instala por cima se versionCode for MAIOR — sem isso dá
# "App não instalado". Incrementa a cada build = sempre instala limpo.
GRADLE_FILE="$ROOT/client/android/app/build.gradle"
NEW_CODE=$(sed -n 's/.*versionCode \([0-9]*\).*/\1/p' "$GRADLE_FILE" | head -1)
NEW_CODE=$((NEW_CODE + 1))
sed -i "s/versionCode [0-9]*/versionCode $NEW_CODE/" "$GRADLE_FILE"
sed -i "s/versionName \"[^\"]*\"/versionName \"1.0.$NEW_CODE\"/" "$GRADLE_FILE"
echo "versionCode -> $NEW_CODE"

cd "$ROOT/client/android"
./gradlew assembleDebug 2>&1 | tee "$ROOT/apk-build.log" | tail -15

echo "== 4/5 copiando APK =="
APK="$ROOT/client/android/app/build/outputs/apk/debug/app-debug.apk"
cp "$APK" "$HOME/Agita.apk"
cp "$APK" "$ROOT/client/Agita.apk"

echo "== 5/5 docker rebuild (serve /Agita.apk novo) =="
cd "$ROOT"
docker compose build
docker compose up -d

echo "PRONTO — APK novo em ~/Agita.apk e servido em /Agita.apk"
