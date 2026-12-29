@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo Запускаю игру "ТапКапи" для игры на компьютере...

rem Если сервер уже запущен — просто открываем игру в браузере
powershell -NoProfile -Command "try { $r = Invoke-WebRequest -Uri 'http://localhost:3000/api/health' -UseBasicParsing -TimeoutSec 2; if ($r.StatusCode -eq 200) { Start-Process 'http://localhost:3000'; exit 0 } } catch {}; exit 1"
if %errorlevel%==0 exit /b 0

start "" cmd /c "timeout /t 2 /nobreak >nul & start http://localhost:3000"
node server.js
echo.
echo Сервер остановлен.
pause
