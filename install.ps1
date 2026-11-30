<#
.SYNOPSIS
Sets up the job search app on Windows and opens it.

.DESCRIPTION
Installs whatever is missing among Git, Python, Bun and agent-browser (with winget, for this user
only, no admin rights), clones the repo, installs its privacy git hook, puts a "Job Search"
shortcut on the desktop and opens the app. Running it again changes nothing that is already set up.

.EXAMPLE
powershell -NoProfile -ExecutionPolicy Bypass -File install.ps1
#>
param(
  [string]$RepoUrl = 'https://github.com/mshowaikhat/ai-job-search.git',
  # Where the repo lives. Default: this script's folder when it is already a clone, else ~\ai-job-search.
  [string]$Path,
  [string]$ShortcutFolder = [Environment]::GetFolderPath('Desktop'),
  # Print the app's address instead of opening the browser.
  [switch]$NoBrowser
)

$ErrorActionPreference = 'Stop'

# One line per step: a slow step prints "Git: installing... " first, and its result ends that line.
$script:lineOpen = $false
function Start-Step([string]$step, [string]$doing) { Write-Host "${step}: $doing... " -NoNewline; $script:lineOpen = $true }
function Say([string]$step, [string]$state) {
  if ($script:lineOpen) { Write-Host $state } else { Write-Host "${step}: $state" }
  $script:lineOpen = $false
}

function Stop-Install([string]$message) { throw "INSTALL:$message" }

function Invoke-Tool([string]$exe, [string[]]$arguments) {
  $old = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try { $out = @(& $exe @arguments 2>&1 | ForEach-Object { "$_" }) } finally { $ErrorActionPreference = $old }
  [pscustomobject]@{
    Code = $LASTEXITCODE
    Output = $out
    Last = ($out | Where-Object { $_.Trim() } | Select-Object -Last 1)
  }
}

# A winget install updates PATH in the registry, not in this window, so read it back.
function Update-SessionPath {
  $dirs = @($env:Path -split ';') +
    @([Environment]::GetEnvironmentVariable('Path', 'User') -split ';') +
    @([Environment]::GetEnvironmentVariable('Path', 'Machine') -split ';')
  $env:Path = ($dirs | Where-Object { $_ } | Select-Object -Unique) -join ';'
}

function Add-UserPath([string]$dir) {
  $user = [Environment]::GetEnvironmentVariable('Path', 'User')
  if (@($user -split ';') -notcontains $dir) {
    [Environment]::SetEnvironmentVariable('Path', (@($user, $dir) | Where-Object { $_ }) -join ';', 'User')
  }
  Update-SessionPath
}

function Find-Command([string]$name) {
  $found = Get-Command $name -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($found) { $found.Source }
}

# The Microsoft Store alias in WindowsApps is not a real Python, and the hook needs 3.10 or newer.
function Find-Python {
  $candidates = @(Get-Command python -All -ErrorAction SilentlyContinue | ForEach-Object Source) +
    @(Get-ChildItem "$env:LOCALAPPDATA\Programs\Python\Python3*\python.exe" -ErrorAction SilentlyContinue |
      Sort-Object FullName -Descending | ForEach-Object FullName)
  foreach ($exe in $candidates | Where-Object { $_ -notlike '*\WindowsApps\*' }) {
    if ((Invoke-Tool $exe @('-c', 'import sys; sys.exit(sys.version_info < (3, 10))')).Code -eq 0) { return $exe }
  }
}

$tools = @(
  @{ Name = 'Git'; Id = 'Git.Git'; Page = 'https://git-scm.com/download/win'; Find = { Find-Command git } },
  @{ Name = 'Python'; Id = 'Python.Python.3.13'; Page = 'https://www.python.org/downloads/windows/'; Find = { Find-Python } },
  @{ Name = 'Bun'; Id = 'Oven-sh.Bun'; Page = 'https://bun.sh'; Find = { Find-Command bun } }
)

# Returns $true when it installed the tool.
function Install-Tool($tool) {
  if (& $tool.Find) { Say $tool.Name 'already installed'; return $false }
  if (-not (Find-Command winget)) {
    Stop-Install ("$($tool.Name) is missing, and so is winget, the Windows tool this script installs it with. " +
      "Install 'App Installer' from the Microsoft Store (https://apps.microsoft.com/detail/9NBLGGH4NNS1), then run this script again.")
  }
  Start-Step $tool.Name 'installing'
  $result = Invoke-Tool winget @('install', '--id', $tool.Id, '--exact', '--source', 'winget', '--scope', 'user',
    '--silent', '--accept-package-agreements', '--accept-source-agreements', '--disable-interactivity')
  Update-SessionPath
  if (& $tool.Find) { Say $tool.Name 'done'; return $true }
  if ($result.Code -eq 0) {
    Stop-Install "$($tool.Name) was installed, but this window cannot see it yet. Open a new PowerShell window and run this script again."
  }
  Stop-Install "winget could not install $($tool.Name) ($($result.Last)). Install it from $($tool.Page), then run this script again."
}

function Invoke-Install {
  $started = Get-Date
  $changed = 0
  try {
    if ($env:OS -ne 'Windows_NT') { Stop-Install 'This script is for Windows. On other systems, follow SETUP.md.' }
    # A window opened before an earlier install may not see that tool yet.
    Update-SessionPath

    foreach ($tool in $tools) { if (Install-Tool $tool) { $changed++ } }
    $git = Find-Command git
    $bun = Find-Command bun
    $python = Find-Python

    if (Find-Command agent-browser) {
      Say 'agent-browser' 'already installed'
    } else {
      Start-Step 'agent-browser' 'installing'
      # Same rules as ui/bunfig.toml: no install scripts, nothing published in the last 7 days.
      $result = Invoke-Tool $bun @('add', '-g', 'agent-browser', '--ignore-scripts', '--minimum-release-age=604800')
      $bin = (Invoke-Tool $bun @('pm', 'bin', '-g')).Last
      if ($bin) { Add-UserPath $bin.Trim() }
      if (-not (Find-Command agent-browser)) {
        Stop-Install "Bun could not install agent-browser ($($result.Last)). Check your internet connection, then run this script again."
      }
      Say 'agent-browser' 'done'
      $changed++
    }

    $browsers = Join-Path $env:USERPROFILE '.agent-browser\browsers'
    if (Get-ChildItem $browsers -Filter chrome.exe -Recurse -Depth 2 -ErrorAction SilentlyContinue) {
      Say 'Browser for agent-browser' 'already downloaded'
    } else {
      Start-Step 'Browser for agent-browser' 'downloading'
      $result = Invoke-Tool (Find-Command agent-browser) @('install')
      if ($result.Code -ne 0) {
        Stop-Install "agent-browser could not download its browser ($($result.Last)). Check your internet connection, then run this script again."
      }
      Say 'Browser for agent-browser' 'done'
      $changed++
    }

    if (-not $Path) {
      $here = $PSScriptRoot
      $Path = if ((Test-Path "$here\.git") -and (Test-Path "$here\ui\package.json")) { $here } else { Join-Path $env:USERPROFILE 'ai-job-search' }
    }
    if ((Test-Path "$Path\.git") -and (Test-Path "$Path\ui\package.json")) {
      Say 'Repo' "already at $Path"
    } elseif ((Test-Path $Path) -and (Get-ChildItem $Path -Force | Select-Object -First 1)) {
      Stop-Install "$Path already exists and is not this app's folder. Move it, or run this script again with -Path and another folder."
    } else {
      Start-Step 'Repo' "cloning into $Path"
      $result = Invoke-Tool $git @('clone', $RepoUrl, $Path)
      if ($result.Code -ne 0) {
        Stop-Install "git could not clone $RepoUrl ($($result.Last)). Check your internet connection and the address, then run this script again."
      }
      Say 'Repo' 'done'
      $changed++
    }

    $privacy = Join-Path $Path 'ui\scripts\privacy.py'
    if (-not (Test-Path $privacy)) {
      Say 'Privacy hook' 'not part of this version, skipped'
    } else {
      Push-Location $Path
      try { $result = Invoke-Tool $python @($privacy, 'protect') } finally { Pop-Location }
      if ($result.Code -ne 0) {
        Say 'Privacy hook' "not installed. $($result.Last)"
      } elseif ($result.Output -match '^Already protected') {
        Say 'Privacy hook' 'already installed'
      } else {
        Say 'Privacy hook' 'installed'
        $changed++
      }
    }

    $launcher = Join-Path $Path 'ui\scripts\start.ps1'
    $powershell = Join-Path $PSHOME 'powershell.exe'
    $arguments = "-NoProfile -ExecutionPolicy Bypass -File `"$launcher`" -PauseOnError"
    $link = Join-Path $ShortcutFolder 'Job Search.lnk'
    $shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut($link)
    if ((Test-Path $link) -and $shortcut.TargetPath -eq $powershell -and $shortcut.Arguments -eq $arguments) {
      Say 'Desktop shortcut' "already there ($link)"
    } else {
      $shortcut.TargetPath = $powershell
      $shortcut.Arguments = $arguments
      $shortcut.WorkingDirectory = $Path
      $shortcut.Description = 'Start the job search app and open it in your browser'
      $shortcut.Save()
      Say 'Desktop shortcut' "created ($link)"
      $changed++
    }

    $launch = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $launcher)
    if ($NoBrowser) { $launch += '-NoBrowser' }
    & $powershell @launch
    if ($LASTEXITCODE -ne 0) { Stop-Install 'The app did not start. The line above says why.' }

    $took = (Get-Date) - $started
    $summary = if ($changed -eq 0) { ' Nothing changed: everything was already set up.' } else { '' }
    Write-Host ("Done in {0}m {1:d2}s.{2} Next time, open 'Job Search' on your desktop." -f [int][math]::Floor($took.TotalMinutes), $took.Seconds, $summary)
  } catch {
    if ($script:lineOpen) { Write-Host 'failed' }
    $message = "$($_.Exception.Message)"
    if ($message.StartsWith('INSTALL:')) {
      Write-Host "Stopped: $($message.Substring(8))"
    } else {
      Write-Host "Stopped: $message. Run this script again; if it stops at the same place, send this line to whoever shared the app with you."
    }
    exit 1
  }
}

# Dot-sourcing loads the functions without running the install (the tests do this).
if ($MyInvocation.InvocationName -ne '.') { Invoke-Install }
