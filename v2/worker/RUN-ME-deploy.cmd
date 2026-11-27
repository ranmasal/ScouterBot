@echo off
cd /d "%~dp0"
powershell -ExecutionPolicy Bypass -File "%~dp0deploy.ps1"
echo.
echo Done. Copy the workers.dev address printed above and send it to Claude.
pause
