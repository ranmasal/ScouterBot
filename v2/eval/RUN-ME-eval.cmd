@echo off
cd /d "%~dp0"
node run.mjs --base https://scouterbot.scouterbot.workers.dev --id gss-swim-8points --timeout 150000 --out report-swim.json
echo.
echo Finished. Tell Claude it is done (results are in report-swim.json).
pause
