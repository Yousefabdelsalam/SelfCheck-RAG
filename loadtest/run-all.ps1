# Runs every test in a sensible order and stops at the first failure.
# The API must already be running (see README.md).
#   powershell -ExecutionPolicy Bypass -File .\run-all.ps1
param([string]$BaseUrl = "http://localhost:8000/api/v1")

Set-Location -Path $PSScriptRoot

foreach ($script in @("smoke.js", "upload.js", "chat.js", "stream.js", "conversation.js")) {
    Write-Host "`n=== $script ===" -ForegroundColor Cyan
    k6 run -e BASE_URL=$BaseUrl $script
    if ($LASTEXITCODE -ne 0) {
        Write-Host "$script failed (exit code $LASTEXITCODE). Stopping." -ForegroundColor Red
        exit $LASTEXITCODE
    }
}
Write-Host "`nAll k6 tests passed." -ForegroundColor Green
