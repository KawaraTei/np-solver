@echo off
setlocal
cd /d "%~dp0"
dotnet run -c Release --project src/NpSolver -p:UseSharedCompilation=false -- solve config/nl50.json library .local/cache
if errorlevel 1 goto failed
node tools/viewer.mjs check library
if errorlevel 1 goto failed
echo.
echo Results are ready. Open the viewer with Open-Viewer.cmd.
pause
exit /b 0
:failed
echo.
echo Calculation or verification stopped. Check the message above.
pause
exit /b 1
