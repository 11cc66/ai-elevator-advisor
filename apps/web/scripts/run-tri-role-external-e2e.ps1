param(
  [Parameter(Mandatory = $true)]
  [string]$EnvFile,

  [Parameter(Mandatory = $true)]
  [string]$OwnerDatabaseUrl,

  [string]$BaseUrl = "http://localhost:3433",

  [string]$ScreenshotDir = "test-results/tri-role-integration"
)

$ErrorActionPreference = "Stop"
$resolvedEnvFile = (Resolve-Path -LiteralPath $EnvFile).Path
$webRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot "..")).Path

Get-Content -LiteralPath $resolvedEnvFile | ForEach-Object {
  if ($_ -match '^([A-Za-z_][A-Za-z0-9_]*)=(.*)$') {
    Set-Item -Path ("Env:" + $matches[1]) -Value $matches[2]
  }
}

foreach ($name in @(
  "DEMO_CUSTOMER_USERNAME",
  "DEMO_CUSTOMER_PASSWORD",
  "DEV_ADMIN_USERNAME",
  "DEV_ADMIN_PASSWORD",
  "DEMO_SALES_USERNAME",
  "DEMO_SALES_PASSWORD",
  "DEMO_SALES_OTHER_USERNAME",
  "DEMO_SALES_OTHER_PASSWORD"
)) {
  if (-not (Get-Item -Path ("Env:" + $name) -ErrorAction SilentlyContinue)) {
    throw "Missing $name in $resolvedEnvFile"
  }
}

$env:E2E_EXTERNAL_BASE_URL = $BaseUrl
$env:E2E_CUSTOMER_USERNAME = $env:DEMO_CUSTOMER_USERNAME
$env:E2E_CUSTOMER_PASSWORD = $env:DEMO_CUSTOMER_PASSWORD
$env:E2E_ADMIN_USERNAME = $env:DEV_ADMIN_USERNAME
$env:E2E_ADMIN_PASSWORD = $env:DEV_ADMIN_PASSWORD
$env:E2E_SALES_USERNAME = $env:DEMO_SALES_USERNAME
$env:E2E_SALES_PASSWORD = $env:DEMO_SALES_PASSWORD
$env:E2E_SALES_OTHER_USERNAME = $env:DEMO_SALES_OTHER_USERNAME
$env:E2E_SALES_OTHER_PASSWORD = $env:DEMO_SALES_OTHER_PASSWORD
$env:E2E_DATABASE_OWNER_URL = $OwnerDatabaseUrl
$env:E2E_SCREENSHOT_DIR = $ScreenshotDir
$env:TZ = "UTC"

$health = Invoke-WebRequest `
  -UseBasicParsing `
  -Uri "$BaseUrl/api/health" `
  -TimeoutSec 20
if ($health.StatusCode -ne 200) {
  throw "External Web health check failed: $($health.StatusCode)"
}

Push-Location $webRoot
try {
  pnpm exec playwright test `
    --config playwright.external.config.ts `
    tests/e2e/tri-role-integration.spec.ts
  exit $LASTEXITCODE
} finally {
  Pop-Location
}
