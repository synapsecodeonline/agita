$env:PATH = "C:\Program Files\nodejs;" + $env:PATH
Set-Location C:\Users\tisom\agita-app\client
npm run build
npx cap sync android
$env:JAVA_HOME = 'C:\Program Files\Microsoft\jdk-21.0.13.102-hotspot'
$env:ANDROID_HOME = 'C:\Android\Sdk'
$env:ANDROID_SDK_ROOT = 'C:\Android\Sdk'
$env:Path = "$env:JAVA_HOME\bin;$env:ANDROID_HOME\platform-tools;$env:Path"
Set-Location C:\Users\tisom\agita-app\client\android
.\gradlew.bat assembleDebug 2>&1 | Select-Object -Last 8
Copy-Item 'C:\Users\tisom\agita-app\client\android\app\build\outputs\apk\debug\app-debug.apk' 'C:\Users\tisom\agita-app\client\Agita.apk' -Force
