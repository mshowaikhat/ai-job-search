<#
.SYNOPSIS
Installs AI Job Search on Windows, ready for /setup.

.DESCRIPTION
Installs whatever is missing among Git, Python and Bun (with winget, for this user only, no admin rights)
and the pypdf package, clones the repo, installs its privacy git hook and builds the app. Last come
agent-browser and the browser it downloads, the slowest step; if they fail, the rest is still set up and
the script says how to add them later. It says whether LaTeX is here, which /apply needs for PDFs, and
ends by saying how to run /setup, which asks what jobs you want, offers a desktop shortcut and opens the app.
Running it again changes nothing that is already set up. It stops at once inside a packaged app such as
the Claude desktop app, and says what to run in Windows PowerShell instead.

.EXAMPLE
powershell -NoProfile -ExecutionPolicy Bypass -File install.ps1
#>
param(
  [string]$RepoUrl = 'https://github.com/mshowaikhat/ai-job-search.git',
  # Where the repo lives. Default: this script's folder when it is already a clone, else ~\ai-job-search.
  [string]$Path
)

$ErrorActionPreference = 'Stop'
# A slow step says it is still working this often, and is stopped after this long.
$HeartbeatSeconds = 60
$StepTimeoutMinutes = 30
# A download that fails is tried again after each of these waits, in seconds (a dropped connection often works the next time).
$RetryDelaysSeconds = @(5, 15, 45)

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

function ConvertTo-Argument([string]$value) {
  if ($value -and $value -notmatch '[\s"]') { return $value }
  '"' + (($value -replace '(\\*)"', '$1$1\"') -replace '(\\+)$', '$1$1') + '"'
}

# For a step that can take minutes: prints a line every $HeartbeatSeconds so the window never looks stuck,
# and stops the step (with everything it started) after $StepTimeoutMinutes.
# -Show lets the program write to this window itself, for a download that draws its own progress; its output
# is then not kept, so the result's Last is empty.
function Invoke-Slow([string]$step, [string]$doing, [string]$exe, [string[]]$arguments, [string]$whenStuck, [switch]$Show) {
  $info = New-Object Diagnostics.ProcessStartInfo $exe
  $info.Arguments = ($arguments | ForEach-Object { ConvertTo-Argument $_ }) -join ' '
  $info.UseShellExecute = $false
  $info.RedirectStandardOutput = -not $Show
  $info.RedirectStandardError = -not $Show
  $info.CreateNoWindow = -not $Show
  $process = [Diagnostics.Process]::Start($info)
  if (-not $Show) {
    $stdout = $process.StandardOutput.ReadToEndAsync()
    $stderr = $process.StandardError.ReadToEndAsync()
  }
  $started = Get-Date
  $next = $HeartbeatSeconds
  while (-not $process.WaitForExit(250)) {
    $elapsed = ((Get-Date) - $started).TotalSeconds
    if ($elapsed -ge $StepTimeoutMinutes * 60) {
      & taskkill.exe /PID $process.Id /T /F 2>&1 | Out-Null
      Stop-Install "$step was still $doing after $StepTimeoutMinutes minutes, so this script stopped it. $whenStuck"
    }
    if (-not $Show -and $elapsed -ge $next) {
      if ($script:lineOpen) { Write-Host ''; $script:lineOpen = $false }
      Write-Host ('{0}: still {1}, {2} min {3:d2} s so far' -f $step, $doing, [int][math]::Floor($elapsed / 60), [int][math]::Floor($elapsed % 60))
      $next += $HeartbeatSeconds
    }
  }
  $process.WaitForExit()
  $out = @(if (-not $Show) { "$($stdout.Result)`n$($stderr.Result)" -split '\r?\n|\r' | Where-Object { $_.Trim() } })
  [pscustomobject]@{ Code = $process.ExitCode; Output = $out; Last = ($out | Select-Object -Last 1) }
}

# Invoke-Slow, tried again after each wait in $RetryDelaysSeconds while it fails. Returns the last result.
# A refusal a second try cannot change (pip on a Python another tool manages) is returned at once.
function Invoke-SlowWithRetry([string]$step, [string]$doing, [string]$exe, [string[]]$arguments, [string]$whenStuck, [switch]$Show) {
  $tries = $RetryDelaysSeconds.Count + 1
  for ($try = 1; ; $try++) {
    $result = Invoke-Slow $step $doing $exe $arguments $whenStuck -Show:$Show
    if ($result.Code -eq 0 -or $try -ge $tries -or ($result.Output -join ' ') -match 'externally-managed') { return $result }
    $wait = $RetryDelaysSeconds[$try - 1]
    if ($script:lineOpen) { Write-Host ''; $script:lineOpen = $false }
    $why = if ($result.Last) { " ($($result.Last))" } else { '' }
    Write-Host ("{0}: failed{1}. Trying again in {2} s, try {3} of {4}." -f $step, $why, $wait, ($try + 1), $tries)
    Start-Sleep -Milliseconds ([int]($wait * 1000))
    if (-not $Show) { Start-Step $step $doing }
  }
}

# The PATH saved in the registry, for 'User' or 'Machine'. The tests replace these two with a file.
function Get-SavedPath([string]$scope) { [Environment]::GetEnvironmentVariable('Path', $scope) }
function Set-UserPath([string]$value) { [Environment]::SetEnvironmentVariable('Path', $value, 'User') }

# A winget install updates PATH in the registry, not in this window, so read it back.
function Update-SessionPath {
  $dirs = @($env:Path -split ';') + @((Get-SavedPath 'User') -split ';') + @((Get-SavedPath 'Machine') -split ';')
  $env:Path = ($dirs | Where-Object { $_ } | Select-Object -Unique) -join ';'
}

# -First puts the folder ahead of the rest, so it wins over the Microsoft Store's python alias.
# A folder that is not there is refused: on PATH it would only hide that the tool is missing.
function Add-UserPath([string]$dir, [switch]$First) {
  if (-not (Test-Path -LiteralPath $dir -PathType Container)) {
    Stop-Install "$dir does not exist, so it was not added to PATH. Run this script again; if it stops here again, send this line to whoever shared the app with you."
  }
  $user = Get-SavedPath 'User'
  $others = @($user -split ';' | Where-Object { $_ -and $_ -ne $dir })
  $wanted = $(if ($First) { @($dir) + $others } else { $others + @($dir) }) -join ';'
  if ($wanted -ne $user) { Set-UserPath $wanted }
  Update-SessionPath
  if ($First) { $env:Path = (@($dir) + @($env:Path -split ';' | Where-Object { $_ -and $_ -ne $dir })) -join ';' }
}

function Find-Command([string]$name) {
  $found = Get-Command $name -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($found) { $found.Source }
}

# Usual install folders, for a tool that is installed but not on PATH: pairs of base folder and pattern.
# A base that is not set is skipped.
function Get-Places([string[]]$pairs) {
  for ($i = 0; $i -lt $pairs.Count; $i += 2) {
    if ($pairs[$i]) {
      Get-Item (Join-Path $pairs[$i] $pairs[$i + 1]) -ErrorAction SilentlyContinue |
        Sort-Object FullName -Descending | ForEach-Object FullName
    }
  }
}

function Find-Exe([string]$name, [string[]]$places) {
  $found = Find-Command $name
  if (-not $found) { $found = $places | Select-Object -First 1 }
  $found
}

function Find-Git {
  Find-Exe git (Get-Places @($env:ProgramFiles, 'Git\cmd\git.exe', $env:LOCALAPPDATA, 'Programs\Git\cmd\git.exe'))
}

function Find-Bun {
  Find-Exe bun (Get-Places @($env:USERPROFILE, '.bun\bin\bun.exe', $env:LOCALAPPDATA, 'Microsoft\WinGet\Links\bun.exe',
    $env:LOCALAPPDATA, 'Microsoft\WinGet\Packages\Oven-sh.Bun_*\bun-windows-x64\bun.exe'))
}

# uv puts the Python it installs here (python.exe and python3.exe), and Bun its global commands, agent-browser among them.
# Built from the user folder, not read from `uv python dir --bin` or `bun pm bin -g`: Windows PowerShell can decode
# their output in the console's code page, which garbles a user folder name in, say, Arabic letters.
$UvBin = Join-Path $env:USERPROFILE '.local\bin'
$BunBin = Join-Path $env:USERPROFILE '.bun\bin'

# Any Python 3.10 or newer: on PATH, through the py launcher or python3, or in uv's, python.org's or Conda's usual
# folder. The Microsoft Store alias in WindowsApps is not a real Python. Returns sys.executable.
$PythonCheck = @('-c', 'import sys; print(sys.executable); sys.exit(sys.version_info < (3, 10))')
function Find-Python {
  $places = Get-Places @(
    $UvBin, 'python.exe',
    $env:LOCALAPPDATA, 'Programs\Python\Python3*\python.exe', $env:ProgramFiles, 'Python3*\python.exe',
    $env:CONDA_PREFIX, 'python.exe',
    $env:USERPROFILE, 'miniconda3\python.exe', $env:USERPROFILE, 'anaconda3\python.exe', $env:USERPROFILE, 'miniforge3\python.exe',
    $env:LOCALAPPDATA, 'miniconda3\python.exe', $env:LOCALAPPDATA, 'anaconda3\python.exe',
    $env:ProgramData, 'miniconda3\python.exe', $env:ProgramData, 'anaconda3\python.exe', $env:ProgramData, 'miniforge3\python.exe')
  $candidates = @(Get-Command python -All -ErrorAction SilentlyContinue | ForEach-Object { @{ Exe = $_.Source; Args = @() } }) +
    @(Get-Command py -All -ErrorAction SilentlyContinue | ForEach-Object { @{ Exe = $_.Source; Args = @('-3') } }) +
    @(Get-Command python3 -All -ErrorAction SilentlyContinue | ForEach-Object { @{ Exe = $_.Source; Args = @() } }) +
    @($places | ForEach-Object { @{ Exe = $_; Args = @() } })
  foreach ($candidate in $candidates) {
    if ($candidate.Exe -like '*\WindowsApps\*') { continue }
    $result = Invoke-Tool $candidate.Exe ($candidate.Args + $PythonCheck)
    if ($result.Code -ne 0) { continue }
    $exe = $result.Output | ForEach-Object { $_.Trim() } |
      Where-Object { $_ -and (Test-Path -LiteralPath $_ -PathType Leaf) } | Select-Object -Last 1
    if ($exe -and $exe -notlike '*\WindowsApps\*') { return $exe }
    if (-not $candidate.Args) { return $candidate.Exe }
  }
}

# The app and its shortcut run git, bun and python by name, so a tool found anywhere else goes first on
# PATH, unless what PATH already runs works (a pyenv or scoop shim, say). Returns the folder it added.
function Use-OnPath($tool, [string]$exe) {
  $first = Get-Command $tool.Command -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($first -and $first.Source -notlike '*\WindowsApps\*' -and
      ($first.Source -eq $exe -or (Invoke-Tool $first.Source $tool.Probe).Code -eq 0)) { return }
  $dir = Split-Path $exe
  Add-UserPath $dir -First
  $dir
}

function Invoke-Winget([string]$name, [string]$id, [string]$page, [string[]]$more = @()) {
  Invoke-Slow $name 'installing' (Find-Command winget) (@('install', '--id', $id, '--exact', '--source', 'winget',
    '--scope', 'user', '--silent', '--accept-package-agreements', '--accept-source-agreements', '--disable-interactivity') + $more) (
    "Restart the PC, then run this script again. If it stops here again, install $name from $page.")
}

function Find-Uv {
  Find-Exe uv (Get-Places @($env:USERPROFILE, '.local\bin\uv.exe', $env:LOCALAPPDATA, 'Microsoft\WinGet\Links\uv.exe',
    $env:USERPROFILE, '.cargo\bin\uv.exe'))
}

# Python comes from uv, not python.org's installer: that runs ten MSI packages, and each one can wait two minutes
# on a signature check (20 minutes in all in Windows Sandbox), while uv unpacks one Python in seconds.
# --default adds python.exe and python3.exe to uv's bin folder, which goes first on PATH, ahead of the Store alias.
function Install-Python {
  $page = 'https://www.python.org/downloads/windows/'
  $uv = Find-Uv
  if (-not $uv) {
    # uv's package lists the VC++ runtime, which has no per-user installer, so winget refuses uv for one user.
    # uv does not need it: uv is built with the runtime inside, and its Pythons carry their own.
    $result = Invoke-Winget 'Python' 'astral-sh.uv' $page @('--skip-dependencies')
    Update-SessionPath
    $uv = Find-Uv
    if (-not $uv) { Stop-Install "winget could not install uv, which installs Python ($($result.Last)). Install Python from $page, then run this script again." }
  }
  $result = Invoke-Slow 'Python' 'installing' $uv @('python', 'install', '3.13', '--default') (
    "Check your internet connection, then run this script again. If it stops here again, install Python from $page.")
  if ($result.Code -ne 0) {
    Stop-Install "uv could not install Python ($($result.Last)). Check your internet connection, then run this script again. If it stops here again, install Python from $page."
  }
  Add-UserPath $UvBin -First
  $result
}

$tools = @(
  @{ Name = 'Git'; Command = 'git'; Probe = @('--version'); Id = 'Git.Git'; Page = 'https://git-scm.com/download/win'; Find = { Find-Git } },
  @{ Name = 'Python'; Command = 'python'; Probe = $PythonCheck; Page = 'https://www.python.org/downloads/windows/'; Find = { Find-Python };
     Install = { Install-Python } },
  @{ Name = 'Bun'; Command = 'bun'; Probe = @('--version'); Id = 'Oven-sh.Bun'; Page = 'https://bun.sh'; Find = { Find-Bun } }
)

# Returns $true when it installed the tool.
function Install-Tool($tool) {
  $exe = & $tool.Find
  if ($exe) {
    $added = Use-OnPath $tool $exe
    Say $tool.Name $(if ($added) { "already installed, added $added to PATH" } else { 'already installed' })
    return $false
  }
  if (-not (Find-Command winget)) {
    Stop-Install ("$($tool.Name) is missing, and so is winget, the Windows tool this script installs it with. " +
      "Install 'App Installer' from the Microsoft Store (https://apps.microsoft.com/detail/9NBLGGH4NNS1), then run this script again.")
  }
  Start-Step $tool.Name 'installing'
  $result = if ($tool.Install) { & $tool.Install } else { Invoke-Winget $tool.Name $tool.Id $tool.Page }
  Update-SessionPath
  $exe = & $tool.Find
  if ($exe) { Use-OnPath $tool $exe | Out-Null; Say $tool.Name 'done'; return $true }
  if ($result.Code -eq 0) {
    Stop-Install "$($tool.Name) was installed, but this window cannot see it yet. Open a new PowerShell window and run this script again."
  }
  Stop-Install "winget could not install $($tool.Name) ($($result.Last)). Install it from $($tool.Page), then run this script again."
}

# /apply reads the text of a compiled CV with pypdf first (tools/verify_pdf.py), so it goes into the Python the app runs.
# A failure here is not fatal: verify_pdf.py falls back to pdftotext, and /apply to a visual check. Returns $true when it installed it.
function Install-Pypdf([string]$python) {
  if ((Invoke-Tool $python @('-c', 'import pypdf')).Code -eq 0) { Say 'pypdf' 'already installed'; return $false }
  Start-Step 'pypdf' 'installing'
  $pip = @('-m', 'pip', 'install', '--disable-pip-version-check', '--quiet', 'pypdf')
  $stuck = 'Check your internet connection, then run this script again.'
  $result = Invoke-SlowWithRetry 'pypdf' 'installing' $python $pip $stuck
  # A Python marked as managed by another tool refuses pip; this one belongs to the user running the script.
  if ($result.Code -ne 0 -and ($result.Output -join ' ') -match 'externally-managed') {
    $result = Invoke-SlowWithRetry 'pypdf' 'installing' $python ($pip + '--break-system-packages') $stuck
  }
  if ($result.Code -eq 0) { Say 'pypdf' 'done'; return $true }
  Say 'pypdf' "not installed ($($result.Last)). /apply checks a CV's text with pdftotext instead when it can, or by eye. To add it later, run: python -m pip install pypdf"
  $false
}

# LaTeX makes /apply's PDFs: the CV with lualatex, the cover letter with xelatex. Looked for on PATH and in the folders
# TinyTeX and MiKTeX use. ui/scripts/setup_checks.ts looks in the same places (a test holds the two to each other).
function Find-Latex([string]$engine) {
  Find-Exe $engine (Get-Places @($env:APPDATA, "TinyTeX\bin\windows\$engine.exe", $env:ProgramData, "TinyTeX\bin\windows\$engine.exe",
    $env:LOCALAPPDATA, "Programs\MiKTeX\miktex\bin\x64\$engine.exe", $env:ProgramFiles, "MiKTeX\miktex\bin\x64\$engine.exe"))
}

# Says whether /apply can make PDFs here. Not an install: a TeX system is hundreds of MB, and /apply offers TinyTeX when it first needs one.
function Show-Latex {
  $missing = @('lualatex', 'xelatex' | Where-Object { -not (Find-Latex $_) })
  if (-not $missing) { Say 'LaTeX' 'found (lualatex and xelatex)'; return }
  Say 'LaTeX' "not found (missing: $($missing -join ', '))"
  Write-Host '  /apply needs lualatex (for the CV) and xelatex (for the cover letter) to make PDFs. Everything else works without them.'
  Write-Host '  To add them, install TinyTeX (https://yihui.org/tinytex/) or Basic MiKTeX (https://miktex.org/download), then run: lualatex --version'
  Write-Host '  /apply also offers to install TinyTeX the first time it needs LaTeX.'
}

# Inside a packaged (MSIX) app, such as the Claude desktop app, Windows keeps what is written under AppData in the
# app's private folder. uv's Python and Bun's tools would land there, out of reach of the app started from its shortcut.
# A window that cannot ask (Constrained Language Mode refuses Add-Type) is taken as no packaged app, and the install
# goes on: stopping there would install nothing for anyone whose computer locks PowerShell down.
function Test-PackagedApp {
  try {
    if (-not ('AiJobSearch.AppModel' -as [type])) {
      Add-Type -Namespace AiJobSearch -Name AppModel -MemberDefinition (
        '[DllImport("kernel32.dll")] public static extern int GetCurrentPackageFullName(ref uint length, System.Text.StringBuilder name);')
    }
    $length = [uint32]0
    # 15700 is APPMODEL_ERROR_NO_PACKAGE: this window belongs to no packaged app.
    [AiJobSearch.AppModel]::GetCurrentPackageFullName([ref]$length, $null) -ne 15700
  } catch {
    $false
  }
}
$InstallCommand = 'irm https://raw.githubusercontent.com/mshowaikhat/ai-job-search/master/install.ps1 -OutFile "$env:TEMP\install.ps1"; powershell -NoProfile -ExecutionPolicy Bypass -File "$env:TEMP\install.ps1"'

# agent-browser reads the careers pages that show their jobs only to a real browser. It comes last, and a failure
# stops only this step: nothing else needs it, and its browser is the biggest download. Returns how many parts it added.
$WithoutBrowser = 'Without it, the app skips company careers pages that show their jobs only to a real browser. Everything else works.'
function Install-AgentBrowser([string]$bun) {
  $added = 0
  if (Find-Command agent-browser) {
    Say 'agent-browser' 'already installed'
  } else {
    Start-Step 'agent-browser' 'installing'
    # Same rules as ui/bunfig.toml: no install scripts, nothing published in the last 7 days.
    $result = Invoke-Slow 'agent-browser' 'installing' $bun @('add', '-g', 'agent-browser', '--ignore-scripts',
      '--minimum-release-age=604800') "$WithoutBrowser To add it later, run this script again."
    if ($result.Code -eq 0 -and (Test-Path -LiteralPath $BunBin)) { Add-UserPath $BunBin }
    if (-not (Find-Command agent-browser)) {
      Stop-Install "Bun could not install agent-browser ($($result.Last)). $WithoutBrowser To add it later, run this script again."
    }
    Say 'agent-browser' 'done'
    $added++
  }

  $browsers = Join-Path $env:USERPROFILE '.agent-browser\browsers'
  if (Get-ChildItem $browsers -Filter chrome.exe -Recurse -Depth 2 -ErrorAction SilentlyContinue) {
    Say 'Browser for agent-browser' 'already downloaded'
    return $added
  }
  $later = "$WithoutBrowser To download it later, run: agent-browser install"
  Write-Host 'Browser for agent-browser: downloading, about 300 MB, which can take a while on a slow connection.'
  Write-Host '  Do not close this window or press Ctrl+C: a failed download is tried again by itself.'
  # The download server drops connections now and then; a plain second try usually works, so the script makes it.
  $result = Invoke-SlowWithRetry 'Browser for agent-browser' 'downloading' (Find-Command agent-browser) @('install') $later -Show
  if ($result.Code -ne 0) {
    Stop-Install "agent-browser could not download its browser after $($RetryDelaysSeconds.Count + 1) tries. $later"
  }
  Say 'Browser for agent-browser' 'done'
  $added + 1
}

function Invoke-Install {
  $started = Get-Date
  $changed = 0
  $skipped = $false
  $consoleEncoding = [Console]::OutputEncoding
  $pythonEncoding = $env:PYTHONIOENCODING
  try {
    # Git, uv, Bun and Python (told so here) write UTF-8, and Windows PowerShell reads a program's output in the
    # console's code page unless told otherwise, which garbles a user folder name in, say, Arabic letters.
    [Console]::OutputEncoding = New-Object Text.UTF8Encoding $false
    $env:PYTHONIOENCODING = 'utf-8'
    if ($env:OS -ne 'Windows_NT') { Stop-Install 'This script is for Windows. On other systems, follow SETUP.md.' }
    if (Test-PackagedApp) {
      Stop-Install "This window runs inside an app (such as the Claude desktop app), and Windows keeps what is installed from there in that app's own folder, where AI Job Search cannot use it. Open Windows PowerShell from the Start menu and run: $InstallCommand"
    }
    # A window opened before an earlier install may not see that tool yet.
    Update-SessionPath

    foreach ($tool in $tools) { if (Install-Tool $tool) { $changed++ } }
    $git = Find-Git
    $bun = Find-Bun
    $python = Find-Python

    if (Install-Pypdf $python) { $changed++ }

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
      $result = Invoke-Slow 'Repo' 'cloning' $git @('clone', $RepoUrl, $Path) (
        "Check your internet connection, delete $Path if it is there, then run this script again.")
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
    # Built now so the first start after /setup is quick. The app itself opens when /setup ends: before that it
    # has no profile to show.
    $built = @(& (Join-Path $PSHOME 'powershell.exe') -NoProfile -ExecutionPolicy Bypass -File $launcher -BuildOnly)
    $built | ForEach-Object { Write-Host $_ }
    if ($LASTEXITCODE -ne 0) { Stop-Install 'The app could not be built. The line above says why.' }
    if ($built -match 'building') { $changed++ }

    try { $changed += Install-AgentBrowser $bun } catch {
      $message = "$($_.Exception.Message)"
      if (-not $message.StartsWith('INSTALL:')) { throw }
      if ($script:lineOpen) { Write-Host 'failed'; $script:lineOpen = $false }
      Write-Host "Not done: $($message.Substring(8))"
      $skipped = $true
    }

    $took = (Get-Date) - $started
    $summary = if ($changed -eq 0 -and -not $skipped) { ' Nothing changed: everything was already set up.' } else { '' }
    Write-Host ("Done in {0}m {1:d2}s.{2}" -f [int][math]::Floor($took.TotalMinutes), $took.Seconds, $summary)
    # /setup and scoring run in an AI agent this script does not install, so say which one is here, or that none is.
    $agents = @(@{ Name = 'Claude Code'; Command = 'claude' }, @{ Name = 'OpenCode'; Command = 'opencode' } |
      Where-Object { Find-Command $_.Command } | ForEach-Object { $_.Name })
    Show-Latex
    Write-Host ''
    if ($agents) {
      Write-Host 'Next: set up AI Job Search with your AI agent. It asks what jobs you want, then opens the app.'
      Write-Host "  1. Open $($agents -join ' or ') in this folder: $Path"
    } else {
      Write-Host 'Next: AI Job Search is set up, and its jobs are scored, by an AI agent. None was found on this computer.'
      Write-Host "  1. Install Claude Code (https://claude.com/claude-code) or OpenCode (https://opencode.ai), then open it in this folder: $Path"
    }
    Write-Host '  2. Type /setup and press Enter.'
  } catch {
    if ($script:lineOpen) { Write-Host 'failed' }
    $message = "$($_.Exception.Message)"
    if ($message.StartsWith('INSTALL:')) {
      Write-Host "Stopped: $($message.Substring(8))"
    } else {
      Write-Host "Stopped: $message. Run this script again; if it stops at the same place, send this line to whoever shared the app with you."
    }
    exit 1
  } finally {
    [Console]::OutputEncoding = $consoleEncoding
    $env:PYTHONIOENCODING = $pythonEncoding
  }
}

# Dot-sourcing loads the functions without running the install (the tests do this).
if ($MyInvocation.InvocationName -ne '.') { Invoke-Install }
