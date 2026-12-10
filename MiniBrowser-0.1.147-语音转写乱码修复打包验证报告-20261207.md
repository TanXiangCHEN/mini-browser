# MiniBrowser 0.1.147 语音转写乱码修复打包验证报告

> **已被 0.1.148 取代**：本版修复了 UTF-8 编码乱码，但后续实测发现 `initial_prompt` 幻觉提示词问题且升级 small 模型无效。0.1.148 已移除幻觉提示词、回退 small 模型链，并保留本版的编码修复。请以 `MiniBrowser-0.1.148-语音识别对照与模型回退打包验证报告-20261207.md` 为准。

日期：2026-12-07  
版本：0.1.147（buildSeq=147）  
产物：`release/MiniBrowser-0.1.147-20261207085313-nsis.exe`  
SHA-256：`c57285d488bd87ba929bff65daddd63ddc66a3d76432bc330eab7e2547920574`  
大小：150.0 MB  
签名：未签名（本机自用已知取舍；对外分发需 OV 证书）  
状态：**本机已静默安装，安装目录代码回读确认，三项安装版自检全 PASS**

## 一、问题现象与根因

现象：用户在 Windows「隐私和安全 → 麦克风」里打开「让桌面应用访问麦克风」后，语音输入已经能拿到音频（不再报 `NotAllowedError`），但输入框出现成串菱形问号乱码（如 `◆?õü◆?…`），提示「识别失败」。

根因是 **Python stdout 编码与 Node 解码不一致**，与语音识别模型无关：

1. WorkBuddy 的命令通道环境预设了 `PYTHONUTF8=1` / `PYTHONIOENCODING=utf-8`，所以此前在工具环境里做的编码实验都正常，掩盖了问题。
2. 用户从开始菜单手动启动应用时没有这些变量；Windows 上隔离 venv 的 Python stdout 默认编码回退为 **GBK**（实测 `sys.stdout.encoding=gbk`、`utf8_mode=0`）。
3. 常驻 worker 用 `json.dumps(..., ensure_ascii=False)` 直接输出中文，写进管道的是 GBK 字节；`electron/aichat/voice-worker.mjs` 用 `chunk.toString("utf8")` 读取，于是中文变成乱码。
4. 冷启动回退路径 `TRANSCRIBE_CODE` 的 `print(text)` 同理会输出 GBK 字节。

最小复现（剥掉 `PYTHON*` / `LANG` / `LC_*` 后）：Python 输出的 `你好世界，语音测试` 原始字节为 `c4e3bac3...`（GBK），Node 按 UTF-8 读得到 `%%%%`。

## 二、修复内容（最小改动，主进程零增长）

| 文件 | 改动 |
| --- | --- |
| `electron/cli/deps.mjs` | `VOICE_WORKER_CODE` 与 `TRANSCRIBE_CODE` 均在开头加 `sys.stdout.reconfigure(encoding='utf-8')`；worker 的 `ok:true/error` 两条 JSON 输出改为默认 `ensure_ascii=True`（ASCII 转义兜底，即使 stdout 编码异常也能安全往返） |
| `electron/aichat/voice-worker.mjs` | spawn 环境锁定 `PYTHONUTF8=1` + `PYTHONIOENCODING=utf-8` |
| `electron/aichat/wire.mjs` | 冷启动 `execFile` 环境同样锁定 `PYTHONUTF8=1` + `PYTHONIOENCODING=utf-8` |
| `test/voiceWorker.test.ts` | 新增源码契约断言（两条 Python 路径必须锁 UTF-8、worker 不得再出现 `ensure_ascii=False`）与真实子进程回归：在无 `PYTHONUTF8` 的 GBK 默认环境下，worker 协议行输出能被 Node 解析成正确中文 |

`electron/main.mjs` 仍为 **6060 / 6157** 行，未新增主进程逻辑。

## 三、验证结果

- 针对性单测：`test/voiceWorker.test.ts` + `test/voiceEnhancements.test.ts` **10/10 通过**
- 真实 worker 端到端（无 `PYTHONUTF8` 环境 + 假模型，完整跑 `VOICE_WORKER_CODE`）：输出 `{"ok": true, "text": "\u4f60\u597d..."}`，Node 解析得到 **你好世界，语音测试**
- `npm run verify:all:fast`：**60/60 ALL_GREEN**
- `npx tsc --noEmit`：**0 error**
- `npm run package:hash`：包内文件 **200/200** 与源码一致；`npm run update:check`：**9/9**，更新通道自洽（buildSeq=147）
- 静默安装：安装程序 `installer_exit=0`；安装目录 `electron/cli/deps.mjs` 与 `electron/aichat/voice-worker.mjs` 回读确认修复落地
- `installed:check` / `installed:desktop` / `installed:mcp`：**全部 PASS**
- 构建告警为已知取舍：未签名（本机自用）、Electron 上游落后 2 个补丁、跨盘 staging 归档 EXDEV（不影响产物）

## 四、收尾

- 已停止临时麦克风测试 HTTP 服务，并删除排查期创建的 8 个临时诊断脚本（`diagnose-mic.mjs`、`mic-min.html`、`mic-min-test*.cjs/mjs`、`mic-min-default.cjs`、`mic-server.mjs`、`chrome-mic-test.mjs`）。
- 0.1.145 / 0.1.146 的报告已标注被后续版本取代；本机最终有效版本为 **0.1.147**（同时包含麦克风权限修复与转写编码修复）。
- 用户侧使用前提：Windows「让桌面应用访问麦克风」需保持「开」（截图已确认用户打开）；重启迷你浏览器后点麦克风说话，停顿约 2 秒自动转写，输出应为正确简体中文。
