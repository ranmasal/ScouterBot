# ScouterBot v2 - one-shot Worker setup. Run from the v2\worker folder in PowerShell:
#   cd C:\Users\ranma\OneDrive\Documents\ScouterBot\ScouterBot\v2\worker
#   powershell -ExecutionPolicy Bypass -File .\deploy.ps1
# The D1 database (scouterbot) and its tables already exist and its id is already in wrangler.toml.
$ErrorActionPreference = "Continue"
# Everything printed below is also saved here so Claude can read the exact errors.
Start-Transcript -Path (Join-Path $PSScriptRoot "deploy-log.txt") -Force | Out-Null

npm install
Write-Host "`n== Checking Cloudflare login =="
$who = (npx wrangler whoami 2>&1 | Out-String)
if ($who -match "You are logged in") { Write-Host "Already logged in - skipping the browser step." }
else {
  Write-Host "Not logged in. A browser window opens; approve it."
  npx wrangler login
}

Write-Host "`n== Vectorize index + metadata index (errors saying 'already exists' are fine) =="
npx wrangler vectorize create scouterbot-v2 --dimensions=768 --metric=cosine
npx wrangler vectorize create-metadata-index scouterbot-v2 --property-name=secnum --type=string

# Secrets: generated randomly, saved to a local file only you can read. Existing ones are kept.
$secretFile = Join-Path $PSScriptRoot ".scouterbot-secrets.txt"
function New-Secret { -join ((48..57)+(97..122) | Get-Random -Count 40 | ForEach-Object {[char]$_}) }
if (-not (Test-Path $secretFile)) {
  $admin = New-Secret; $salt = New-Secret
  "ADMIN_TOKEN=$admin`nIP_SALT=$salt" | Set-Content $secretFile
  $admin | npx wrangler secret put ADMIN_TOKEN
  $salt  | npx wrangler secret put IP_SALT
  Write-Host "Secrets created. Admin token saved in $secretFile (do NOT share or commit it)."
} else { Write-Host "Secrets file already exists; leaving secrets unchanged." }

Write-Host "`n== Deploy =="
npx wrangler deploy
Write-Host "`nCopy the https://scouterbot.<something>.workers.dev address printed above - that is your backend URL."
Stop-Transcript | Out-Null
