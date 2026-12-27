@echo off
setlocal
cd /d "%~dp0"
node tools/run-horizon.mjs library .local/horizon %*
if "%errorlevel%"=="130" goto stopped
if errorlevel 1 goto failed
if "%~1"=="" pause
exit /b 0
:stopped
echo Stopped. Run the same command again to continue.
exit /b 130
:failed
echo Check the error above.
if "%~1"=="" pause
exit /b 1
