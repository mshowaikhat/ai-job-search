@echo off
rem bunrun.cmd <bun arguments>
rem Runs Bun from the ui folder, so `bunrun.cmd scripts/setup_apply.ts` is `cd ui && bun scripts/setup_apply.ts`
rem from any folder. It finds Bun the way Find-Bun in install.ps1 does: on PATH, then in Bun's own folder, then in
rem the WinGet folders. That matters in a window opened before install.ps1 ran, where PATH has no Bun yet.
rem It is a plain .cmd file, so PowerShell, Git Bash and cmd all run it by the same path.
rem A test (tests/test_bunrun.py) holds these folders to the ones install.ps1 looks in.
setlocal EnableExtensions
set "BUN="
for %%B in (bun.exe) do set "BUN=%%~$PATH:B"
if not defined BUN if exist "%USERPROFILE%\.bun\bin\bun.exe" set "BUN=%USERPROFILE%\.bun\bin\bun.exe"
if not defined BUN if exist "%LOCALAPPDATA%\Microsoft\WinGet\Links\bun.exe" set "BUN=%LOCALAPPDATA%\Microsoft\WinGet\Links\bun.exe"
if not defined BUN for /d %%D in ("%LOCALAPPDATA%\Microsoft\WinGet\Packages\Oven-sh.Bun_*") do if exist "%%D\bun-windows-x64\bun.exe" set "BUN=%%D\bun-windows-x64\bun.exe"
if not defined BUN (
  echo Bun was not found on this computer. Run install.ps1 again, which installs it, then run this command again. 1>&2
  exit /b 9
)
cd /d "%~dp0.."
"%BUN%" %*
exit /b %ERRORLEVEL%
