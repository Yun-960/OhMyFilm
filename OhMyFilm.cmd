@echo off
setlocal EnableExtensions
pushd "%~dp0" || exit /b 1
set "ELECTRON_RUN_AS_NODE="

if exist ".runtime\node\node.exe" set "PATH=%CD%\.runtime\node;%PATH%"
if exist ".runtime\toolchain\bun-windows-x64\bun.exe" set "PATH=%CD%\.runtime\toolchain\bun-windows-x64;%PATH%"

where node >nul 2>&1
if errorlevel 1 (
  echo Node.js 22.19 or later is required. See README.md.
  goto :failure
)
where bun >nul 2>&1
if errorlevel 1 (
  echo Bun 1.4.5 or later is required. See README.md.
  goto :failure
)
if not exist "node_modules\electron\cli.js" (
  echo Project dependencies are missing. Run bun install --frozen-lockfile in this folder.
  goto :failure
)

bun run start:desktop
if errorlevel 1 goto :failure
popd
exit /b 0

:failure
echo OhMyFilm could not start.
popd
pause
exit /b 1
