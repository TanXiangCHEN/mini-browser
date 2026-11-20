@echo off
setlocal
cd /d "%~dp0"

echo ==================================================
echo  Mini Browser  perf:e2e local recheck
echo  Dir: %CD%
echo ==================================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] node not found. Install Node 22 or add node to PATH.
  pause
  exit /b 1
)

for /f "tokens=*" %%v in ('node -v') do set NODEVER=%%v
echo [INFO] Node version: %NODEVER%
echo [NOTE] better-sqlite3@13 needs Node ^>= 22.
echo.

if not exist "node_modules\electron\dist\electron.exe" (
  echo [ERROR] node_modules\electron\dist\electron.exe missing.
  echo         Run: npm install
  pause
  exit /b 1
)

set LOG=perf-e2e-recheck.log
echo [RUN] npm run perf:e2e  ^> %LOG%
echo.

call npm run perf:e2e > "%LOG%" 2>&1
set RC=%ERRORLEVEL%

echo ------------- key output -------------
findstr /C:"perf-e2e" /C:"running=" /C:"FAIL" /C:"PASS" /C:"ok " "%LOG%"
echo --------------------------------------
echo.

if "%RC%"=="0" (
  echo [RESULT] PASS  ^(exit code = 0^)
) else (
  echo [RESULT] FAIL or error  ^(exit code = %RC%^)
)

echo.
echo Full log: %CD%\%LOG%
echo Send this log back for final analysis.
echo.
pause
endlocal
