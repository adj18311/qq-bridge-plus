@echo off
setlocal
node "%~dp0scripts\restart-bridge.mjs" %*
set "code=%errorlevel%"
if "%~1"=="" pause
endlocal & exit /b %code%
