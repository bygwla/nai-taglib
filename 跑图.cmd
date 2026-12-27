@echo off
chcp 65001 >nul
setlocal enabledelayedexpansion
cd /d "%~dp0"

set "FOUND="
for %%N in (node.exe) do if not defined FOUND if exist "%%~$PATH:N" set "FOUND=%%~$PATH:N"
if not defined FOUND if exist "C:\Users\%USERNAME%\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe" set "FOUND=C:\Users\%USERNAME%\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe"
if not defined FOUND if exist "%LOCALAPPDATA%\Programs\nodejs\node.exe" set "FOUND=%LOCALAPPDATA%\Programs\nodejs\node.exe"
if not defined FOUND if exist "C:\Program Files\nodejs\node.exe" set "FOUND=C:\Program Files\nodejs\node.exe"

if not defined FOUND (
  echo 没找到 Node.js
  pause
  exit /b 1
)

echo ==========================================
echo   NovelAI 批量跑图
echo   配置: data\runner.json
echo ==========================================
echo.

"!FOUND!" tools\run-nai-batch.mjs %*

echo.
echo 出图目录: C:\nai\出图
pause
