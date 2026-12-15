@echo off
chcp 65001 >nul
cd /d "%~dp0"
title 拾途 · 旅行助手

powershell -NoProfile -Command "try { $r = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:1420/' -TimeoutSec 2; exit 0 } catch { exit 1 }"
if %errorlevel%==0 (
  start "" "http://127.0.0.1:1420/"
  exit /b 0
)

echo 正在启动 拾途 旅行助手，请稍候...
start "" cmd /c "timeout /t 3 /nobreak >nul && start http://127.0.0.1:1420/"
npm run dev
