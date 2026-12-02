# build-apk-full.ps1 — pipeline completo do APK Agita
# SEMPRE rodar este script inteiro quando mudar código nativo ou gerar APK.
# Faz: vite build → cap sync → gradle assembleDebug → copia p/ client/Agita.apk
# e C:\Users\tisom\Agita.apk → docker compose build+up (serve /Agita.apk novo).
$ErrorActionPreference = 'Stop'

$env:JAVA_HOME = 'C:\Program Files\Microsoft\jdk-21.0.13.102-hotspot'
$env:ANDROID_HOME = 'C:\Android\Sdk'
$env:ANDROID_SDK_ROOT = 'C:\Android\Sdk'
$node = 'C:\Program Files\nodejs\node.exe'
$env:Path = "$env:JAVA_HOME\bin;$env:ANDROID_HOME\platform-tools;C:\Program Files\nodejs;$env:Path"

Set-Location 'C:\Users\tisom\agita-app\client'
Write-Output '== 1/5 vite build =='
& $node node_modules\vite\bin\vite.js build
if ($LASTEXITCODE -ne 0) { throw 'vite build falhou' }

Write-Output '== 2/5 cap sync =='
& $node node_modules\@capacitor\cli\bin\capacitor sync android
if ($LASTEXITCODE -ne 0) { throw 'cap sync falhou' }

Write-Output '== 3/5 bump versionCode + gradle assembleDebug =='
# Android só instala por cima se versionCode for MAIOR — sem isso dá
# "App não instalado". Incrementa a cada build = sempre instala limpo.
$gradleFile = 'C:\Users\tisom\agita-app\client\android\app\build.gradle'
$gradle = Get-Content $gradleFile -Raw
if ($gradle -match 'versionCode (\d+)') {
  $newCode = [int]$Matches[1] + 1
  $gradle = $gradle -replace 'versionCode \d+', "versionCode $newCode"
  $gradle = $gradle -replace 'versionName "[^"]*"', ('versionName "1.0.' + $newCode + '"')
  Set-Content $gradleFile $gradle -NoNewline
  Write-Output "versionCode -> $newCode"
}
Set-Location 'C:\Users\tisom\agita-app\client\android'
.\gradlew.bat assembleDebug 2>&1 | Out-File 'C:\Users\tisom\apk-build.log' -Encoding utf8
if ($LASTEXITCODE -ne 0) { throw 'gradle falhou — ver apk-build.log' }

Write-Output '== 4/5 copiando APK =='
$apk = 'C:\Users\tisom\agita-app\client\android\app\build\outputs\apk\debug\app-debug.apk'
Copy-Item $apk 'C:\Users\tisom\Agita.apk' -Force
Copy-Item $apk 'C:\Users\tisom\agita-app\client\Agita.apk' -Force

Write-Output '== 5/5 docker rebuild (serve /Agita.apk novo) =='
Set-Location 'C:\Users\tisom\agita-app'
docker compose build
if ($LASTEXITCODE -ne 0) { throw 'docker build falhou' }
docker compose up -d
if ($LASTEXITCODE -ne 0) { throw 'docker up falhou' }

Write-Output 'PRONTO — APK novo em C:\Users\tisom\Agita.apk e servido em /Agita.apk'
