@echo off
REM Libera a porta 3100 no firewall do Windows pro Agita funcionar no celular
netsh advfirewall firewall add rule name="Agita Dev 3100" dir=in protocol=TCP localport=3100 action=allow
pause
