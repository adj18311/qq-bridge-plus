@echo off
setlocal
chcp 65001 >nul
pushd "%~dp0" || exit /b 1
if not "%~2"=="" goto usage
if "%~1"=="" goto install
if not "%~1"=="--verify" goto usage
node ".\scripts\install-bundle.mjs" --verify
goto done
:install
node ".\scripts\install-bundle.mjs"
:done
set "rc=%errorlevel%"
popd
exit /b %rc%
:usage
echo Usage: install-offline.cmd [--verify]
popd
exit /b 2
