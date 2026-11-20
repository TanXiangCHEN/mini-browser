@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

echo ==================================================
echo  Mini Browser  perf:e2e 本机复核
echo  目录: %CD%
echo ==================================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo [错误] 未找到 node，请先安装 Node 22 或把 node 加入 PATH。
  pause
  exit /b 1
)

for /f "tokens=*" %%v in ('node -v') do set NODEVER=%%v
echo [信息] Node 版本: %NODEVER%
echo [提示] better-sqlite3@13 要求 Node ^>= 22，若低于 v22 请先升级。
echo.

if not exist "node_modules\electron\dist\electron.exe" (
  echo [错误] 未找到 node_modules\electron\dist\electron.exe
  echo        请先在项目根目录执行:  npm install
  pause
  exit /b 1
)

set LOG=perf-e2e-本机复核.log
echo [执行] npm run perf:e2e  ^> %LOG%
echo.

call npm run perf:e2e > "%LOG%" 2>&1
set RC=%ERRORLEVEL%

echo ---------------- 关键输出 ----------------
findstr /C:"perf-e2e" /C:"停转" /C:"恢复" /C:"起始页可见" /C:"复用" /C:"FAIL" /C:"PASS" /C:"结论" "%LOG%"
echo ----------------------------------------
echo.

if "%RC%"=="0" (
  echo [结果] 通过  ^(exit code = 0^)
) else (
  echo [结果] 未通过或异常退出  ^(exit code = %RC%^)
)

echo.
echo 完整日志已保存: %CD%\%LOG%
echo 请把这个日志文件发回给我，我可以据此给出最终结论。
echo.
pause
endlocal
