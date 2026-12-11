<#
.SYNOPSIS
Puts an "AI Job Search" shortcut on the desktop, or takes it away.

.DESCRIPTION
install: creates the shortcut, or fixes one that points elsewhere; one already right is left alone.
remove: deletes it when it opens this copy of the app; no shortcut, or another copy's, is not an error.
The shortcut runs ui/scripts/start.ps1, which starts the app if needed and opens it, and shows ui/public/icon.ico.
/setup runs this when the user says yes to a desktop shortcut.
The app used to be called "Job Search", and its shortcut "Job Search.lnk". Both actions delete that old shortcut when it
opens this copy (its arguments name this copy's start.ps1), so an upgraded copy ends with one shortcut under the new
name; an old one that opens another copy, or anything else, is never touched.
#>
param(
  [Parameter(Mandatory = $true, Position = 0)][ValidateSet('install', 'remove')][string]$Action,
  [string]$Folder = [Environment]::GetFolderPath('Desktop')
)

$ErrorActionPreference = 'Stop'
$ui = Split-Path $PSScriptRoot -Parent
$repo = Split-Path $ui -Parent
$link = Join-Path $Folder 'AI Job Search.lnk'
$oldLink = Join-Path $Folder 'Job Search.lnk'

# UTF-8 for setup_apply.ts, which reads this output, so a desktop path in, say, Arabic letters arrives whole.
# The console's own setting comes back at the end.
$consoleEncoding = [Console]::OutputEncoding
try {
  [Console]::OutputEncoding = New-Object Text.UTF8Encoding $false
  $powershell = Join-Path $PSHOME 'powershell.exe'
  $start = Join-Path $PSScriptRoot 'start.ps1'
  $arguments = "-NoProfile -ExecutionPolicy Bypass -File `"$start`" -PauseOnError"
  $description = 'Open AI Job Search'
  $shell = New-Object -ComObject WScript.Shell
  $shortcut = $shell.CreateShortcut($link)

  # The shortcut from before the rename: removed only when it runs this copy's start.ps1.
  $replacedOld = $false
  if (Test-Path $oldLink) {
    $oldArguments = "$($shell.CreateShortcut($oldLink).Arguments)"
    if ($oldArguments.IndexOf("`"$start`"", [StringComparison]::OrdinalIgnoreCase) -ge 0) {
      Remove-Item $oldLink -Force
      $replacedOld = $true
    }
  }
  $oldNote = "Desktop shortcut: the old 'Job Search' shortcut of this copy was removed ($oldLink)"

  if ($Action -eq 'remove') {
    # A shortcut that opens another copy of AI Job Search is that copy's, so saying no here leaves it alone.
    if (-not (Test-Path $link)) { Write-Host $(if ($replacedOld) { "Desktop shortcut: removed ($oldLink)" } else { 'Desktop shortcut: none to remove' }) }
    elseif ($shortcut.Arguments -ne $arguments) { Write-Host "Desktop shortcut: left as it is, it opens another copy of AI Job Search ($link)" }
    else { Remove-Item $link -Force; Write-Host "Desktop shortcut: removed ($link)"; if ($replacedOld) { Write-Host $oldNote } }
    exit 0
  }

  $icon = "$(Join-Path $ui 'public\icon.ico'),0"
  if ((Test-Path $link) -and $shortcut.TargetPath -eq $powershell -and $shortcut.Arguments -eq $arguments -and $shortcut.IconLocation -eq $icon -and $shortcut.Description -eq $description) {
    Write-Host "Desktop shortcut: already there ($link)"
    if ($replacedOld) { Write-Host $oldNote }
    exit 0
  }
  $shortcut.TargetPath = $powershell
  $shortcut.Arguments = $arguments
  $shortcut.WorkingDirectory = $repo
  $shortcut.IconLocation = $icon
  # Minimized: the launcher's console only says it is building; a problem shows in a message box.
  $shortcut.WindowStyle = 7
  $shortcut.Description = $description
  $shortcut.Save()
  Write-Host "Desktop shortcut: created ($link)"
  if ($replacedOld) { Write-Host $oldNote }
} catch {
  Write-Host "Desktop shortcut: could not be made. $($_.Exception.Message)"
  exit 1
} finally {
  [Console]::OutputEncoding = $consoleEncoding
}
