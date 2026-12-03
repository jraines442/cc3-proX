@echo off
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo Node.js is not installed or not on your PATH.
  echo Download the LTS version from https://nodejs.org , install it, then run this file again.
  echo.
  pause
  exit /b 1
)

echo.
echo Starting CC3 demo...
echo Open http://localhost:3000 in your browser.
echo Close this window (or press Ctrl+C) to stop the demo.
echo.
node --disable-warning=ExperimentalWarning server.js
echo.
echo The demo has stopped.
pause
