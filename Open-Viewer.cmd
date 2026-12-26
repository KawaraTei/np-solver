@echo off
setlocal
cd /d "%~dp0"
if not exist "library\data\index.json" (
  echo Run Solve-NL50.cmd first.
  pause
  exit /b 1
)
echo Keep this window open while using the viewer. Press Ctrl+C to stop.
node tools/viewer.mjs serve library 7361 --open
if errorlevel 1 pause
