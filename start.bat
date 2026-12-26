@echo off
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Subline needs Node.js. Install it from https://nodejs.org and run this again.
  pause
  exit /b 1
)
node scripts\start.mjs %*
if errorlevel 1 pause
