<#
.SYNOPSIS
Starts the job search app and opens it in the browser. The desktop shortcut runs this.

.DESCRIPTION
Rebuilds the app first when the code changed since the last build (after an update), starts the
server in its own minimized window (close that window to stop it), waits until it answers, then
opens it. When the app is already running it only opens the browser.
#>
param(
  # Print the address instead of opening the browser.
  [switch]$NoBrowser,
  # Keep the window open on an error so the message can be read (the shortcut sets this).
  [switch]$PauseOnError
)

$ErrorActionPreference = 'Stop'
$ui = Split-Path $PSScriptRoot -Parent
$repo = Split-Path $ui -Parent
$port = if ($env:PORT) { $env:PORT } else { '5180' }
$url = "http://localhost:$port"
$lineOpen = $false

# Explorer can hold a PATH from before install.ps1 added Bun, so read the saved one too.
$env:Path = (@($env:Path -split ';') +
  @([Environment]::GetEnvironmentVariable('Path', 'User') -split ';') +
  @([Environment]::GetEnvironmentVariable('Path', 'Machine') -split ';') |
  Where-Object { $_ } | Select-Object -Unique) -join ';'

# Bun.serve listens on IPv4 only, and Windows tries ::1 first for "localhost", so ask 127.0.0.1.
function Test-Running {
  try { (Invoke-RestMethod "http://127.0.0.1:$port/api/health" -UseBasicParsing -TimeoutSec 2).ok -eq $true } catch { $false }
}

function Invoke-Quiet([string]$exe, [string[]]$arguments) {
  $old = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try { $out = @(& $exe @arguments 2>&1 | ForEach-Object { "$_" }) } finally { $ErrorActionPreference = $old }
  if ($LASTEXITCODE -ne 0) {
    $last = $out | Where-Object { $_.Trim() } | Select-Object -Last 1
    throw "'$(Split-Path $exe -Leaf) $($arguments -join ' ')' failed: $last"
  }
  $out
}

function Find-Exe([string]$name) {
  $found = Get-Command $name -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $found) { throw "$name is missing. Run install.ps1 again to put it back." }
  $found.Source
}

try {
  if (Test-Running) {
    Write-Host 'App: already running'
  } else {
    $bun = Find-Exe 'bun'
    $head = (Invoke-Quiet (Find-Exe 'git') @('-C', $repo, 'rev-parse', 'HEAD') | Select-Object -Last 1).Trim()
    $stamp = Join-Path $ui 'dist\.built-from'
    $built = if (Test-Path $stamp) { (Get-Content $stamp -Raw).Trim() } else { '' }
    if ($built -eq $head -and (Test-Path (Join-Path $ui 'dist\index.html'))) {
      Write-Host 'App: up to date'
    } else {
      Write-Host 'App: building, about a minute... ' -NoNewline
      $lineOpen = $true
      Push-Location $ui
      try {
        Invoke-Quiet $bun @('install', '--frozen-lockfile', '--ignore-scripts') | Out-Null
        Invoke-Quiet $bun @('run', 'build') | Out-Null
      } finally { Pop-Location }
      Set-Content -Path $stamp -Value $head -Encoding ascii
      Write-Host 'done'
      $lineOpen = $false
    }

    if (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue) {
      throw "Another program is using port $port. Close it, or set the PORT environment variable to a free number, then try again."
    }
    $command = "title Job Search server - close this window to stop && `"$bun`" server\serve.ts"
    # A person gets a minimized window to close; tests set JOB_SEARCH_SERVER_WINDOW=Hidden so none appears.
    $style = if ($env:JOB_SEARCH_SERVER_WINDOW -eq 'Hidden') { 'Hidden' } else { 'Minimized' }
    Start-Process cmd.exe -ArgumentList '/c', $command -WorkingDirectory $ui -WindowStyle $style
    $deadline = (Get-Date).AddSeconds(30)
    while (-not (Test-Running)) {
      if ((Get-Date) -gt $deadline) {
        throw "The app did not answer within 30 seconds. Open the 'Job Search server' window on the taskbar to see why."
      }
      Start-Sleep -Milliseconds 500
    }
    Write-Host 'App: started'
  }

  if ($NoBrowser) {
    Write-Host "App: running at $url"
  } else {
    Start-Process $url
    Write-Host "App: opened $url"
  }
} catch {
  if ($lineOpen) { Write-Host 'failed' }
  Write-Host "Stopped: $($_.Exception.Message)"
  if ($PauseOnError) { Read-Host 'Press Enter to close' | Out-Null }
  exit 1
}
