# ScouterBot crawler helper. Double-click RUN-ME-crawl.cmd (it runs this).
$ErrorActionPreference = "Continue"
. (Join-Path $PSScriptRoot "..\worker\secrets.ps1")   # keeps the working token in your user folder, off OneDrive
Repair-ScouterbotSecrets
$worker = $ScouterbotWorker
$secretFile = $ScouterbotSecretFile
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
