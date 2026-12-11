<#
.SYNOPSIS
Starts AI Job Search and opens it in the browser. The desktop shortcut and /setup run this.

.DESCRIPTION
Rebuilds the app first when the code changed since the last build (after an update), starts the
server behind a small "AI Job Search is running" window (server_window.ps1: close it or press Stop to
stop the app), waits until it answers, then opens the Inbox in the language setup saved. When the
app is already running it only opens the browser.
#>
param(
  # Print the address instead of opening the browser.
  [switch]$NoBrowser,
  # Only build the app when it is out of date; start nothing (install.ps1 does this).
  [switch]$BuildOnly,
  # The page language; without it, the one /setup saved in profile/setup.json.
  [ValidateSet('', 'en', 'ar')][string]$Lang = '',
  # Show a problem in a message box (the shortcut sets this, since its window is minimized).
  [switch]$PauseOnError
)

$ErrorActionPreference = 'Stop'
$ui = Split-Path $PSScriptRoot -Parent
$repo = Split-Path $ui -Parent
$port = if ($env:PORT) { $env:PORT } else { '5180' }
if (-not $Lang) {
  try { $Lang = "$((Get-Content (Join-Path $repo 'profile\setup.json') -Raw | ConvertFrom-Json).language)" } catch { }
  if ($Lang -notin 'en', 'ar') { $Lang = '' }
}
$url = if ($Lang) { "http://localhost:$port/?lang=$Lang" } else { "http://localhost:$port" }
$lineOpen = $false

# Explorer can hold a PATH from before install.ps1 added Bun, so read the saved one too.
$env:Path = (@($env:Path -split ';') +
  @([Environment]::GetEnvironmentVariable('Path', 'User') -split ';') +
  @([Environment]::GetEnvironmentVariable('Path', 'Machine') -split ';') |
  Where-Object { $_ } | Select-Object -Unique) -join ';'

# The app answering on the port, or nothing. Bun.serve listens on IPv4 only, and Windows tries ::1 first for
# "localhost", so ask 127.0.0.1.
function Get-Running {
  try { $health = Invoke-RestMethod "http://127.0.0.1:$port/api/health" -UseBasicParsing -TimeoutSec 2 } catch { return }
  if ($health.ok -eq $true) { $health }
}
function Test-Running { [bool](Get-Running) }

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

# UTF-8 for whoever reads this window's output (setup_apply.ts, install.ps1), so a folder name in, say, Arabic letters
# arrives whole. The console's own setting comes back at the end.
$consoleEncoding = [Console]::OutputEncoding
try {
  [Console]::OutputEncoding = New-Object Text.UTF8Encoding $false
  $running = if (-not $BuildOnly) { Get-Running }
  if ($running) {
    # Another copy of the app on this port would open with its own jobs and settings. A copy from before health
    # named its folder is another copy too: this one always names it.
    $same = $running.copy -and ([IO.Path]::GetFullPath("$($running.copy)").TrimEnd('\') -eq [IO.Path]::GetFullPath($repo).TrimEnd('\'))
    if (-not $same) {
      $where = if ($running.copy) { " from $($running.copy)" } else { '' }
      throw "Another copy of AI Job Search is already running$where. Close its window (it says AI Job Search on the taskbar), then try again."
    }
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
    if ($BuildOnly) { exit 0 }

    if (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue) {
      throw "Another program is using port $port. Close it, or set the PORT environment variable to a free number, then try again."
    }
    if ($env:JOB_SEARCH_SERVER_WINDOW -eq 'Hidden') {
      # Tests: the server alone, with no window at all.
      Start-Process $bun -ArgumentList 'server\serve.ts' -WorkingDirectory $ui -WindowStyle Hidden
    } else {
      $window = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', "`"$(Join-Path $PSScriptRoot 'server_window.ps1')`"",
        '-Bun', "`"$bun`"", '-Port', $port, '-Lang', $(if ($Lang) { $Lang } else { 'en' }))
      Start-Process (Join-Path $PSHOME 'powershell.exe') -ArgumentList $window -WindowStyle Hidden
    }
    $deadline = (Get-Date).AddSeconds(30)
    while (-not (Test-Running)) {
      if ((Get-Date) -gt $deadline) {
        throw "The app did not answer within 30 seconds. The log in profile\server.log may say why."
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
  if ($PauseOnError) {
    Add-Type -AssemblyName System.Windows.Forms
    [Windows.Forms.MessageBox]::Show("AI Job Search could not start.`n`n$($_.Exception.Message)", 'AI Job Search', 'OK', 'Warning') | Out-Null
  }
  exit 1
} finally {
  [Console]::OutputEncoding = $consoleEncoding
}
