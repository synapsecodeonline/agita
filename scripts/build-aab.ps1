$env:JAVA_HOME = 'C:\Program Files\Microsoft\jdk-21.0.13.102-hotspot'
$env:ANDROID_HOME = 'C:\Android\Sdk'
$env:ANDROID_SDK_ROOT = 'C:\Android\Sdk'
$env:Path = "$env:JAVA_HOME\bin;$env:ANDROID_HOME\platform-tools;$env:Path"
Set-Location 'C:\Users\tisom\agita-app\client\android'
.\gradlew.bat bundleRelease 2>&1 | Out-File 'C:\Users\tisom\aab-build.log' -Encoding utf8
Write-Output "EXIT:$LASTEXITCODE"
