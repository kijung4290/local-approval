@echo off
setlocal
cd /d "%~dp0"
node --no-warnings server.mjs --demo --open
if errorlevel 1 pause
