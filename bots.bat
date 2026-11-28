@echo off
rem Starts simulated clients. Usage:  bots.bat 15   or   bots.bat 15 --lag 30 --jitter 20
setlocal
cd /d "%~dp0"
node --disable-warning=ExperimentalWarning src\bots\bots.ts %*
pause
