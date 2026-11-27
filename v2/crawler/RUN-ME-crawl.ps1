# ScouterBot crawler helper. Double-click RUN-ME-crawl.cmd (it runs this).
$ErrorActionPreference = "Continue"
$worker = "https://scouterbot.scouterbot.workers.dev"
$secretFile = Join-Path $env:USERPROFILE ".scouterbot-secrets.txt"
$oldFile = Join-Path $PSScriptRoot "..\worker\.scouterbot-secrets.txt"
if (-not (Test-Path $secretFile) -and (Test-Path $oldFile)) {
  Move-Item $oldFile $secretFile
  Write-Host "Moved your secrets file out of OneDrive to $secretFile"
}
if (-not (Test-Path $secretFile)) { Write-Host "Missing $secretFile - run the worker deploy first."; exit 1 }
$tok = ((Get-Content $secretFile) | Where-Object { $_ -like "ADMIN_TOKEN=*" }) -replace "^ADMIN_TOKEN=", ""
npm install
Write-Host "`n== DRY RUN (downloads and parses the guides, uploads nothing) =="
node crawl.mjs --dry-run 2>&1 | Tee-Object -FilePath (Join-Path $PSScriptRoot "dry-run-output.txt")
Write-Host "`nDry-run output was also saved to dry-run-output.txt"
$a = Read-Host "`nLooks fine? Type Y to upload to the Worker for real (anything else stops)"
if ($a -match '^[Yy]') {
  $env:ADMIN_TOKEN = $tok
  node crawl.mjs --worker $worker 2>&1 | Tee-Object -FilePath (Join-Path $PSScriptRoot "crawl-output.txt")
  Write-Host "`nUpload finished. Output saved to crawl-output.txt"
}
