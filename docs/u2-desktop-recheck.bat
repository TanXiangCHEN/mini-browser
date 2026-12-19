@echo off
setlocal
REM ===========================================================================
REM U2 稳定桌面完整档门禁复测执行器（Windows / 便携版 0.1.217+）
REM
REM 用途：在【稳定桌面会话】（非自动化命令沙箱）里，用隔离 userData 依次拉起
REM       perf:e2e 与 perf:sample 采集，把 stdout / 退出码 / 样本落到 logs\。
REM       这些模式在 main.mjs 内自动使用 temp 下的隔离 userData，不读写真实
REM       会话/规则/设置；采集产物可用 startup-budget.mjs 判定。
REM
REM 用法：
REM   1) 把本文件放到便携包根目录（与 omnibox-queryparser.exe 同级）。
REM   2) 双击运行，或在桌面会话的 cmd 里执行：
REM        u2-desktop-recheck.bat
REM   3) 逐项按 logs\ 下的输出填写《MiniBrowser-U2-稳定桌面复测记录表》。
REM
REM 覆盖：perf:e2e、perf:sample（startup 采样）。
REM 不覆盖（需在完整仓库 npm scripts 层执行，便携包内无对应脚本）：
REM   frame:drag、startup:check、startup:check:installed、startup:real:installed。
REM ===========================================================================

set "EXE=%~dp0omnibox-queryparser.exe"
set "LOGDIR=%~dp0logs\u2"
if not exist "%LOGDIR%" mkdir "%LOGDIR%"

if not exist "%EXE%" (
  echo [ERROR] 未找到 %EXE%
  echo 请把本脚本放到便携包根目录（omnibox-queryparser.exe 同级）后重试。
  pause
  exit /b 1
)

echo ============================================================
echo U2 门禁复测采集  %DATE% %TIME%
echo 被测程序: %EXE%
echo 日志目录: %LOGDIR%
echo ============================================================

REM ---------------------------------------------------------------------------
REM 1) perf:e2e —— 验证起始页动画显隐 / 骨架复用 / nav.jsonl 落盘
REM    判定：日志出现 "结论：PASS" 且退出码 0；否则记 FAIL 并保留日志。
REM ---------------------------------------------------------------------------
echo.
echo [1/2] perf:e2e ...
set "OMNIBOX_PERF=1"
set "OMNIBOX_PERF_E2E=1"
set "OMNIBOX_PERF_DIR=%LOGDIR%\perf-e2e"
if not exist "%OMNIBOX_PERF_DIR%" mkdir "%OMNIBOX_PERF_DIR%"
"%EXE%" > "%LOGDIR%\perf-e2e.log" 2>&1
echo perf:e2e exit=%ERRORLEVEL% > "%LOGDIR%\perf-e2e.exit.txt"
set "OMNIBOX_PERF_E2E="
echo   日志: %LOGDIR%\perf-e2e.log

REM ---------------------------------------------------------------------------
REM 2) perf:sample —— 多轮导航采样（默认 20 轮），供启动性能判定使用
REM    可改：OMNIBOX_PERF_SAMPLE_N（轮数）、OMNIBOX_PERF_SAMPLE_URL（目标页）。
REM    判定：日志出现 "完成 N 轮"，nav.jsonl 行数≈N。
REM ---------------------------------------------------------------------------
echo.
echo [2/2] perf:sample ...
set "OMNIBOX_PERF=1"
set "OMNIBOX_PERF_SAMPLE=1"
set "OMNIBOX_PERF_SAMPLE_N=20"
set "OMNIBOX_PERF_LABEL=u2-after"
set "OMNIBOX_PERF_DIR=%LOGDIR%\perf-sample"
if not exist "%OMNIBOX_PERF_DIR%" mkdir "%OMNIBOX_PERF_DIR%"
"%EXE%" > "%LOGDIR%\perf-sample.log" 2>&1
echo perf:sample exit=%ERRORLEVEL% > "%LOGDIR%\perf-sample.exit.txt"
set "OMNIBOX_PERF_SAMPLE="
set "OMNIBOX_PERF_LABEL="
echo   日志: %LOGDIR%\perf-sample.log

echo.
echo ============================================================
echo 采集完成。下一步：
echo   1) 查看 logs\u2\perf-e2e.log 中的 "结论：PASS/FAIL"
echo   2) 用 startup-budget.mjs 分析 logs\u2\perf-sample\perf\nav.jsonl
echo   3) 把结果填入《MiniBrowser-U2-稳定桌面复测记录表》
echo   4) frame:drag / startup:check* / startup:real:installed 需在完整仓库
echo      的 npm scripts 层执行（见记录表“环境依赖”列）
echo ============================================================
pause
exit /b 0
