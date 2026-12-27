@echo off
setlocal
cd /d "%~dp0"
set "subjects=%*"
set "cb="
if /i "%~1"=="--sizes" (
  set "cb=--sizes"
  set "subjects=%subjects:~8%"
)
if not defined subjects set "subjects=k-nine a-high"
if /i "%subjects%"=="--all" (
  set "subjects="
  for /f "delims=" %%i in ('node tools/horizon.mjs --ids') do set "subjects=%%i"
  if not defined subjects goto failed
)
set "points=120,240,480,720,960"
node tools/horizon.mjs --check library %cb% %subjects%
if errorlevel 1 goto failed
dotnet build -c Release src/NpSolver -p:UseSharedCompilation=false
if errorlevel 1 goto failed
for %%b in (%subjects%) do (
  for %%m in (turn river) do (
    dotnet run -c Release --no-build --project src/NpSolver -- horizon viewer/boards-btn-bb.json library .local/horizon %%m %%b %points% %cb%
    if errorlevel 130 goto stopped
    if errorlevel 1 goto failed
  )
  node tools/horizon.mjs .local/horizon library %cb% %%b
  if errorlevel 1 goto failed
)
node tools/horizon-study.mjs library .local/horizon/report%cb%.json %cb%
if errorlevel 1 goto failed
echo.
echo Comparison is ready. Open the board list in Open-Viewer.cmd.
pause
exit /b 0
:stopped
echo Stopped. Run the same command again to continue.
exit /b 130
:failed
echo.
echo Check the error above. Run Solve-Boards.cmd for the selected boards first.
pause
exit /b 1
