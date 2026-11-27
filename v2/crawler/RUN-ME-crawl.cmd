@echo off
cd /d "%~dp0"
powershell -ExecutionPolicy Bypass -File "%~dp0RUN-ME-crawl.ps1"
echo.
pause
