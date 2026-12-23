@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is required. Please install Node.js 22 or newer.
  pause
  exit /b 1
)
echo Yangmao Radar: http://127.0.0.1:4318/
echo Keep this window open. Press Ctrl+C to stop the server.
node server.mjs
if errorlevel 1 pause
