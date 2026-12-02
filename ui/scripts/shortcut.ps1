<#
.SYNOPSIS
Puts a "Job Search" shortcut on the desktop, or takes it away.

.DESCRIPTION
install: creates the shortcut, or fixes one that points elsewhere; one already right is left alone.
remove: deletes it when it opens this copy of the app; no shortcut, or another copy's, is not an error.
The shortcut runs ui/scripts/start.ps1, which starts the app if needed and opens it, and shows ui/public/icon.ico.
/setup runs this when the user says yes to a desktop shortcut.
#>
param(
  [Parameter(Mandatory = $true, Position = 0)][ValidateSet('install', 'remove')][string]$Action,
  [string]$Folder = [Environment]::GetFolderPath('Desktop')
)

$ErrorActionPreference = 'Stop'
$ui = Split-Path $PSScriptRoot -Parent
$repo = Split-Path $ui -Parent
$link = Join-Path $Folder 'Job Search.lnk'

try {
  $powershell = Join-Path $PSHOME 'powershell.exe'
  $arguments = "-NoProfile -ExecutionPolicy Bypass -File `"$(Join-Path $PSScriptRoot 'start.ps1')`" -PauseOnError"
  $shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut($link)

  if ($Action -eq 'remove') {
    # A shortcut that opens another copy of Job Search is that copy's, so saying no here leaves it alone.
    if (-not (Test-Path $link)) { Write-Host 'Desktop shortcut: none to remove' }
    elseif ($shortcut.Arguments -ne $arguments) { Write-Host "Desktop shortcut: left as it is, it opens another copy of Job Search ($link)" }
    else { Remove-Item $link -Force; Write-Host "Desktop shortcut: removed ($link)" }
    exit 0
  }

  $icon = "$(Join-Path $ui 'public\icon.ico'),0"
  if ((Test-Path $link) -and $shortcut.TargetPath -eq $powershell -and $shortcut.Arguments -eq $arguments -and $shortcut.IconLocation -eq $icon) {
    Write-Host "Desktop shortcut: already there ($link)"
    exit 0
  }
  $shortcut.TargetPath = $powershell
  $shortcut.Arguments = $arguments
  $shortcut.WorkingDirectory = $repo
  $shortcut.IconLocation = $icon
  # Minimized: the launcher's console only says it is building; a problem shows in a message box.
  $shortcut.WindowStyle = 7
  $shortcut.Description = 'Open Job Search'
  $shortcut.Save()
  Write-Host "Desktop shortcut: created ($link)"
} catch {
  Write-Host "Desktop shortcut: could not be made. $($_.Exception.Message)"
  exit 1
}
