@echo off
rem Makes Zebar start the moment you sign in. Asks for admin once.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\fast-start.ps1"
