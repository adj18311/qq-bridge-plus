@echo off
setlocal
cd /d "%~dp0"
node "%~dp0scripts\switch-model.mjs" %* --to deepseek
set "code=%errorlevel%"
if "%~1"=="" pause
endlocal & exit /b %code%
