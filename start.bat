@echo off
rem Starts the network test kit. Double-click this file.
setlocal
cd /d "%~dp0"
title UTrack server

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed.
  echo Install the LTS version from https://nodejs.org  or run:  winget install OpenJS.NodeJS.LTS
  echo Then close this window and start again.
  pause
  exit /b 1
)

node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=18)?0:1)"
if errorlevel 1 (
  echo Node.js 22.18 or newer is needed. You have:
  node --version
  echo Install the current LTS from https://nodejs.org
  pause
  exit /b 1
)

if not exist node_modules\ws (
  echo Installing dependencies, first start only...
  call npm install --omit=dev --no-audit --no-fund
  if errorlevel 1 (
    echo npm install failed.
    pause
    exit /b 1
  )
)

node --disable-warning=ExperimentalWarning src\server\main.ts --open %*
pause
