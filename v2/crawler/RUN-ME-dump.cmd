@echo off
cd /d "%~dp0"
node crawl.mjs --only gss --out chunks-gss.json
echo.
echo Finished. Tell Claude it is done (chunks are in chunks-gss.json). Nothing was uploaded.
pause
