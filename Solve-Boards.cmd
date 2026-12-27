@echo off
setlocal
cd /d "%~dp0"
dotnet run -c Release --project src/NpSolver -p:UseSharedCompilation=false -- solve config/nl50.json library .local/cache 100-BTN.SB.BB.joint
if errorlevel 1 goto failed
dotnet run -c Release --no-build --project src/NpSolver -- boards viewer/boards-btn-bb.json library .local/postflop %*
if errorlevel 1 goto failed
node tools/boards.mjs .local/postflop library %*
if errorlevel 1 goto failed
node tools/viewer.mjs check library
if errorlevel 1 goto failed
echo.
echo Board results are ready. Use Open-Viewer.cmd and select the board tab.
pause
exit /b 0
:failed
echo.
echo Calculation or verification stopped. Check the message above.
pause
exit /b 1
