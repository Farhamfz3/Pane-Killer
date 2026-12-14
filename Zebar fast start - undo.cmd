@echo off
rem Puts Zebar back to starting the normal way.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\fast-start.ps1" -Undo
