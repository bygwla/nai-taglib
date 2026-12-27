@echo off
chcp 65001 >nul
setlocal enabledelayedexpansion
cd /d "%~dp0"

set "FOUND="
for %%N in (node.exe) do if not defined FOUND if exist "%%~$PATH:N" set "FOUND=%%~$PATH:N"

if not defined FOUND (
  if exist "%LOCALAPPDATA%\Programs\nodejs\node.exe" set "FOUND=%LOCALAPPDATA%\Programs\nodejs\node.exe"
)
if not defined FOUND (
  if exist "C:\Program Files\nodejs\node.exe" set "FOUND=C:\Program Files\nodejs\node.exe"
)
if not defined FOUND (
  if exist "C:\Users\%USERNAME%\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe" (
    set "FOUND=C:\Users\%USERNAME%\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe"
  )
)

if not defined FOUND (
  echo.
  echo   没找到 Node.js。请安装 Node 22.5 或更高版本，或把 node 加进 PATH。
  echo.
  pause
  exit /b 1
)

echo   使用 Node: "!FOUND!"
"!FOUND!" server.mjs %*
if errorlevel 1 pause
