<#
.SYNOPSIS
  One-command Game Day launcher for Rewind Rumble (TV + GM + Cloudflare Quick Tunnel).

.DESCRIPTION
  Fast-forwards master, builds the web app + Rust server, then runs rewind-rumble-server
  with the Game Day environment. -DryRun prints the resolved config and exits without
  pulling, building or starting anything.

.EXAMPLE
  pnpm gameday
  pnpm gameday -SkipBuild
  pnpm gameday -LanOnly
  pnpm gameday -DryRun -GmBind 0.0.0.0:4001
#>
[CmdletBinding()]
param(
  [switch]$LanOnly,
  [switch]$SkipBuild,
  [switch]$Install,
  [switch]$NoPull,
  [switch]$NoFetch,
  [switch]$DryRun,
  [string]$GmBind = '0.0.0.0:3001',
  [string]$SubmitBind = '127.0.0.1:3002'
)

$ErrorActionPreference = 'Stop'

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Set-Location $repoRoot

$cargoBin = Join-Path $env:USERPROFILE '.cargo\bin'
if ((Test-Path $cargoBin) -and ($env:PATH -notlike "*$cargoBin*")) {
  $env:PATH = "$cargoBin;$env:PATH"
}

$gmPort = ($GmBind -split ':')[-1]
$gmBase = "http://localhost:$gmPort"
$serverExe = Join-Path $repoRoot 'target\debug\rewind-rumble-server.exe'

$env:RR_WEB_DIST = 'apps\web\dist'
$env:RR_GM_BIND = $GmBind
$env:RR_SUBMIT_BIND = $SubmitBind

if ($LanOnly) {
  Remove-Item Env:RR_QUICK_TUNNEL -ErrorAction SilentlyContinue
  $modeLabel = 'Wi-Fi / LAN only'
} else {
  $env:RR_QUICK_TUNNEL = '1'
  if (-not $env:RR_CLOUDFLARED_BIN) {
    $cf = Get-Command cloudflared -ErrorAction SilentlyContinue
    if ($cf) {
      $env:RR_CLOUDFLARED_BIN = $cf.Source
    } elseif (Test-Path 'C:\Program Files (x86)\cloudflared\cloudflared.exe') {
      $env:RR_CLOUDFLARED_BIN = 'C:\Program Files (x86)\cloudflared\cloudflared.exe'
    } elseif (-not $DryRun) {
      throw "cloudflared not found on PATH. Install it or pass -LanOnly."
    }
  }
  $modeLabel = "Quick Tunnel ($env:RR_CLOUDFLARED_BIN)"
}

if ($DryRun) {
  Write-Output "[gameday] DRY RUN: no pull, no build, no server"
  Write-Output "repo=$repoRoot"
  Write-Output "mode=$modeLabel"
  Write-Output "pull=$(if ($NoPull) { 'skip' } elseif ($NoFetch) { 'no-fetch' } else { 'fetch+ff' })"
  Write-Output "build=$(if ($SkipBuild) { 'skip' } elseif ($Install) { 'install+build' } else { 'build' })"
  Write-Output "server=$serverExe"
  foreach ($k in 'RR_WEB_DIST', 'RR_GM_BIND', 'RR_SUBMIT_BIND', 'RR_QUICK_TUNNEL', 'RR_CLOUDFLARED_BIN') {
    Write-Output "env:$k=$([Environment]::GetEnvironmentVariable($k))"
  }
  Write-Output "url:studio=$gmBase/gm/studio"
  Write-Output "url:tv=$gmBase/tv"
  Write-Output "url:remote=$gmBase/gm"
  exit 0
}

if (-not $NoPull) {
  $dirty = git status --porcelain
  if ($dirty) {
    Write-Warning "Working tree has local changes; skipping branch switch/pull and launching current checkout."
  } else {
    $branch = (git rev-parse --abbrev-ref HEAD).Trim()
    if (-not $NoFetch) {
      Write-Host "[gameday] Fetching origin/master..." -ForegroundColor Cyan
      git fetch origin master
    }
    if ($branch -ne 'master') {
      Write-Host "[gameday] Switching $branch -> master..." -ForegroundColor Cyan
      git checkout master
    }
    Write-Host "[gameday] Fast-forwarding master to origin/master..." -ForegroundColor Cyan
    git merge --ff-only origin/master
  }
}

$headSha = (git rev-parse --short HEAD).Trim()
Write-Host "[gameday] Repo: $repoRoot (HEAD $headSha)" -ForegroundColor Cyan

if (-not $SkipBuild) {
  if ($Install -or -not (Test-Path (Join-Path $repoRoot 'node_modules'))) {
    Write-Host "[gameday] Installing JS deps..." -ForegroundColor Cyan
    pnpm install --config.strict-dep-builds=false
    if ($LASTEXITCODE -ne 0) { throw "pnpm install failed (exit $LASTEXITCODE)" }
  }
  Write-Host "[gameday] Building web app..." -ForegroundColor Cyan
  pnpm build
  if ($LASTEXITCODE -ne 0) { throw "pnpm build failed (exit $LASTEXITCODE)" }

  Write-Host "[gameday] Building Rust server..." -ForegroundColor Cyan
  cargo build -p rewind-rumble-server
  if ($LASTEXITCODE -ne 0) { throw "cargo build failed (exit $LASTEXITCODE)" }
}

if (-not (Test-Path $serverExe)) {
  throw "Server binary not found at $serverExe. Run without -SkipBuild."
}

Write-Host ""
Write-Host "============================================================" -ForegroundColor Green
Write-Host "  Rewind Rumble - Game Day Server ($headSha)" -ForegroundColor Green
Write-Host "  Mode      : $modeLabel" -ForegroundColor Green
Write-Host "  GM Studio : $gmBase/gm/studio  (Load Demo Family)" -ForegroundColor Yellow
Write-Host "  TV Screen : $gmBase/tv         (click once for audio)" -ForegroundColor Yellow
Write-Host "  GM Remote : $gmBase/gm         (public link + join code)" -ForegroundColor Yellow
Write-Host "  Bots (opt): pnpm playtest:bots -- --url http://127.0.0.1:$gmPort --live" -ForegroundColor DarkGray
Write-Host "  Stop      : Ctrl+C (cleanly stops server + its cloudflared child)" -ForegroundColor DarkGray
Write-Host "============================================================" -ForegroundColor Green
Write-Host ""

& $serverExe
