@echo off
echo === Step 1 of 2: deploying the Worker ===
cd /d "%~dp0worker"
powershell -ExecutionPolicy Bypass -File "%~dp0worker\deploy.ps1"
echo.
echo === Step 2 of 2: running the one test question ===
cd /d "%~dp0eval"
node run.mjs --base https://scouterbot.scouterbot.workers.dev --id gss-swim-8points --timeout 150000 --out report-swim.json
echo.
echo All done. Tell Claude. Nothing else to do.
pause
