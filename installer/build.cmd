@echo off
rem Builds Setup.exe (installer\out\Setup.exe) with the C# compiler that
rem comes with Windows (.NET Framework 4). Errors go to out\build.txt.
setlocal
cd /d "%~dp0"
set "CSC=%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if not exist "%CSC%" set "CSC=%WINDIR%\Microsoft.NET\Framework\v4.0.30319\csc.exe"
if not exist "%CSC%" (
  echo Can't find the .NET Framework C# compiler.
  pause
  exit /b 1
)
if not exist out mkdir out
"%CSC%" /nologo /target:winexe /optimize+ /platform:anycpu /out:out\Setup.exe /win32icon:icon.ico /win32manifest:setup.manifest /r:System.dll /r:System.Core.dll /r:System.Drawing.dll /r:System.Windows.Forms.dll /r:System.Management.dll /r:System.Web.Extensions.dll /r:System.IO.Compression.dll /r:System.IO.Compression.FileSystem.dll Setup.cs > out\build.txt 2>&1
if errorlevel 1 (
  echo Build failed:
  type out\build.txt
  pause
  exit /b 1
)
echo ok> out\build.txt
echo Built out\Setup.exe
endlocal
