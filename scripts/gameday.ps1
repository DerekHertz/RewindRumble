<#
.SYNOPSIS
  One-command Game Day launcher for Rewind Rumble (TV + GM + Cloudflare Quick Tunnel).

.DESCRIPTION
  Fast-forwards master, builds the web app + Rust server, then runs rewind-rumble-server
  with the Game Day environment. -DryRun prints the resolved config and exits without
  pulling, building or starting anything.

  Pull step: only runs on a clean `master` checkout (git fetch origin master, then
  git merge --ff-only origin/master). It never switches branches for you: on any other
  branch it stops and asks you to `git checkout master` yourself or pass -NoPull, so an
  unexpected checkout can never clobber ignored local files; the fast-forward also uses
  --no-overwrite-ignore, so it aborts rather than overwrite an ignored file like
  local.env. Every git step is checked; any failure aborts before building or launching.

  -GmBind / -SubmitBind must be numeric socket addresses, ipv4:port or [ipv6]:port
  (no hostnames, port 1..65535, distinct ports), validated before anything else runs.
  -GmBind must be a wildcard or loopback address (0.0.0.0, 127.0.0.1, ::, ::1): the laptop
  opens the Game Master at http://localhost:<port>/gm, and a bind to one LAN address would
  leave nothing on localhost (DER-86). Printed URLs always use localhost. The script exits with
  the server's exit code so callers can detect startup failures.

  Fresh checkout (no node_modules yet): pnpm 12 verifies/auto-installs workspace deps
  before running ANY package script, so `pnpm gameday` would run a plain `pnpm install`
  before this script gets control. On a fresh checkout call the script directly instead;
  it installs with the right flags itself:
    powershell -NoProfile -ExecutionPolicy Bypass -File scripts/gameday.ps1

.EXAMPLE
  pnpm gameday
  pnpm gameday -SkipBuild
  pnpm gameday -LanOnly
  pnpm gameday -DryRun -GmBind 0.0.0.0:4001
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts/gameday.ps1 -Install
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
  [string]$SubmitBind = '127.0.0.1:3002',
  [string]$ServerExe = ''
)

$ErrorActionPreference = 'Stop'

function Stop-Gameday([string]$Message, [int]$Code = 1) {
  [Console]::Error.WriteLine("[gameday] ERROR: $Message")
  exit $Code
}

# Parses a numeric SocketAddr ("0.0.0.0:3001", "[::1]:3001") like the server does; no
# hostnames (localhost included). Stops on anything else.
function Read-Bind([string]$Name, [string]$Value) {
  $usage = "Invalid -$Name '$Value': expected ipv4:port or [ipv6]:port (e.g. 0.0.0.0:3001)."
  $octet = '(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])'
  $m = [regex]::Match($Value, "\A(?:(?<v4>$octet(?:\.$octet){3})|\[(?<v6>[0-9A-Fa-f:.]+)\]):(?<port>[0-9]{1,5})\z")
  if (-not $m.Success) { Stop-Gameday $usage }
  $ipText = if ($m.Groups['v4'].Success) { $m.Groups['v4'].Value } else { $m.Groups['v6'].Value }
  $family = if ($m.Groups['v4'].Success) { 'InterNetwork' } else { 'InterNetworkV6' }
  $ip = $null
  if (-not [System.Net.IPAddress]::TryParse($ipText, [ref]$ip) -or "$($ip.AddressFamily)" -ne $family) {
    Stop-Gameday $usage
  }
  $port = [int]$m.Groups['port'].Value
  if ($port -lt 1 -or $port -gt 65535) { Stop-Gameday "Invalid -$Name '$Value': port must be 1..65535." }
  [pscustomobject]@{ Host = $ipText; Port = $port }
}

# Runs git with the remaining args, returns stdout, stops on a non-zero exit.
function Invoke-Git([string]$Label) {
  $out = & git @args
  if ($LASTEXITCODE -ne 0) { Stop-Gameday "git $Label failed (exit $LASTEXITCODE)." }
  $out
}

$gm = Read-Bind 'GmBind' $GmBind
$submit = Read-Bind 'SubmitBind' $SubmitBind
if ($gm.Port -eq $submit.Port) {
  Stop-Gameday "Invalid binds: -GmBind and -SubmitBind must use different ports (both $($gm.Port))."
}

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Set-Location $repoRoot

$cargoBin = Join-Path $env:USERPROFILE '.cargo\bin'
if ((Test-Path $cargoBin) -and ($env:PATH -notlike "*$cargoBin*")) {
  $env:PATH = "$cargoBin;$env:PATH"
}

$gmPort = $gm.Port
# DER-86: only the laptop's own localhost is the Game Master without pairing; a GM bind to
# one LAN address leaves nothing on localhost (the server refuses it too).
if (-not (@('0.0.0.0', '127.0.0.1', '::', '::1') -contains $gm.Host)) {
  Stop-Gameday "-GmBind $GmBind would lock this laptop out of /gm (it must open http://localhost:$gmPort/gm). Use -GmBind 0.0.0.0:$gmPort; Wi-Fi devices still reach http://<lan-ip>:$gmPort."
}
$gmHost = 'localhost'
$botHost = '127.0.0.1'
$gmBase = "http://${gmHost}:$gmPort"
$serverExe = if ($ServerExe) { $ServerExe } else { Join-Path $repoRoot 'target\debug\rewind-rumble-server.exe' }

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
      Stop-Gameday "cloudflared not found on PATH. Install it or pass -LanOnly."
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
  $dirty = Invoke-Git 'status' status --porcelain
  if ($dirty) {
    Write-Warning "Working tree has local changes; skipping pull and launching current checkout."
  } else {
    $branch = "$(Invoke-Git 'rev-parse' rev-parse --abbrev-ref HEAD)".Trim()
    if ($branch -ne 'master') {
      Stop-Gameday "Currently on '$branch'; run 'git checkout master' or pass -NoPull to launch this checkout as-is."
    }
    if (-not $NoFetch) {
      Write-Host "[gameday] Fetching origin/master..." -ForegroundColor Cyan
      Invoke-Git 'fetch' fetch origin master | Out-Host
    }
    Write-Host "[gameday] Fast-forwarding master to origin/master..." -ForegroundColor Cyan
    Invoke-Git 'merge --ff-only' merge --ff-only --no-overwrite-ignore origin/master | Out-Host
  }
}

$headSha = "$(Invoke-Git 'rev-parse' rev-parse --short HEAD)".Trim()
Write-Host "[gameday] Repo: $repoRoot (HEAD $headSha)" -ForegroundColor Cyan

if (-not $SkipBuild) {
  if ($Install -or -not (Test-Path (Join-Path $repoRoot 'node_modules'))) {
    Write-Host "[gameday] Installing JS deps..." -ForegroundColor Cyan
    pnpm install --config.strict-dep-builds=false
    if ($LASTEXITCODE -ne 0) { Stop-Gameday "pnpm install failed (exit $LASTEXITCODE)" }
  }
  Write-Host "[gameday] Building web app..." -ForegroundColor Cyan
  pnpm build
  if ($LASTEXITCODE -ne 0) { Stop-Gameday "pnpm build failed (exit $LASTEXITCODE)" }

  Write-Host "[gameday] Building Rust server..." -ForegroundColor Cyan
  cargo build -p rewind-rumble-server
  if ($LASTEXITCODE -ne 0) { Stop-Gameday "cargo build failed (exit $LASTEXITCODE)" }
}

if (-not (Test-Path $serverExe)) {
  Stop-Gameday "Server binary not found at $serverExe. Run without -SkipBuild."
}

Write-Host ""
Write-Host "============================================================" -ForegroundColor Green
Write-Host "  Rewind Rumble - Game Day Server ($headSha)" -ForegroundColor Green
Write-Host "  Mode      : $modeLabel" -ForegroundColor Green
Write-Host "  GM Studio : $gmBase/gm/studio  (Load Demo Family)" -ForegroundColor Yellow
Write-Host "  TV Screen : $gmBase/tv         (click once for audio)" -ForegroundColor Yellow
Write-Host "  GM Remote : $gmBase/gm         (public link + join code)" -ForegroundColor Yellow
Write-Host "  Bots (opt): pnpm playtest:bots -- --url http://${botHost}:$gmPort --live" -ForegroundColor DarkGray
Write-Host "  Stop      : Ctrl+C (cleanly stops server + its cloudflared child)" -ForegroundColor DarkGray
Write-Host "============================================================" -ForegroundColor Green
Write-Host ""

& $serverExe
$serverExit = $LASTEXITCODE
if ($serverExit -ne 0) {
  [Console]::Error.WriteLine("[gameday] Server exited with code $serverExit.")
  exit $serverExit
}
exit 0
