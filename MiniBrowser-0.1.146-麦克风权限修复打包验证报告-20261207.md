# MiniBrowser 0.1.146 麦克风权限修复打包验证报告

> 说明：本机安装版已由 **0.1.147** 取代（该版含本报告的麦克风权限修复 + 语音转写 UTF-8 编码修复）。本报告保留作为问题定位记录。

日期：2026-12-07  
版本：0.1.146（buildSeq=146）  
产物：`release/MiniBrowser-0.1.146-20261207081953-nsis.exe`  
SHA-256：`250e52b994819fa4ae8ca407134903ab60e64f572b3d04b3b8010ebc1d0a9fc7`  
大小：150.0 MB  
签名：未签名（本机自用已知取舍；对外分发需 OV 证书）  
状态：**本机已静默安装 0.1.145 → 0.1.146，并回读确认修复代码落地**

## 一、最终问题定位

用户开启系统麦克风权限后，起始页点麦克风仍立即提示 `NotAllowedError`，且没有出现应用内授权弹窗。逐层核对：

| 层级 | 状态 |
|---|---|
| Windows 11 全局麦克风 | Allow（HKCU / HKLM 均允许） |
| Windows「让桌面应用访问麦克风」 | Allow（已改，并为 `omnibox-queryparser.exe` 单独写入 Allow） |
| 麦克风设备 | OK（Realtek Microphone Array） |
| 应用内站点权限 | `localhost` / `127.0.0.1` 的 `media: allow` 已存在 |
| 应用内权限层 | **缺陷所在**：起始页走 `loadFile()`，origin 为 `file://`，拿不到 host |

应用内缺陷分两处：

1. `setPermissionCheckHandler` 的同步检查把「未记忆的询问类权限」判成 `false`，Chromium 在检查阶段就拒绝 `getUserMedia`，请求走不到弹窗层。
2. 即使放行到弹窗层，`file://` 没有可记忆的站点身份，弹窗裁决与上下文查找不稳定，仍会立即拒绝。

## 二、修复方案

`electron/permissions.mjs`：

- `check()` 只回答「已确定结论」：明确 allow/deny 直接给出；询问类权限（含 `file://` 无 host）放行到请求层；已明确拒绝的站点仍保持拒绝，避免重复弹窗。
- `authorize()` 对**无 host 且属于 media / microphone / camera** 的请求直接放行。起始页是应用自身 UI，用户主动点麦克风按钮本身就是明确授权，不再走弹窗链路。
- 有 host 的网页请求完全不变：依然逐站弹窗询问并记忆选择，安全边界未放宽。

`test/permissionsMic.test.ts`（新增 3 项）：`file://` 无 host 放行、已记忆 deny 仍拦截、硬拒绝权限不受影响、站点弹窗链路正常、起始页媒体请求静默放行且不进入弹窗队列。

未改 UI、未改主进程行数（仍 6060/6157）、未改隐私政策。

## 三、验证结果

| 项目 | 结果 |
|---|---|
| `npx vitest run test/permissionsMic.test.ts` | 3/3 通过 |
| `npm run verify:all:fast` | 60/60 ALL_GREEN（含 typecheck） |
| `npm run package:hash` | 200/200 与源码一致，15 PASS / 2 WARN / 0 FAIL |
| `npm run update:check` | 9/9，buildSeq=146 闭环自洽 |
| `npm run installed:check` | PASS |
| `npm run installed:desktop` | PASS |
| `npm run installed:mcp` | PASS |
| 安装目录回读 | `resources/app/electron/permissions.mjs` 含静默放行逻辑；`version-meta.json` = 0.1.146 |

安装流程：结束旧进程 → `installer.exe /S` 返回 0 → 三项安装版自检全部通过。

## 四、用户操作

启动迷你浏览器（安装版已更新为 0.1.146），点输入框旁的麦克风：

- **不再弹出授权窗**，点击后应直接进入录音状态（波形出现、按钮点亮），说完自动断句转写。
- 在真实网站上使用麦克风时，仍会逐站弹出授权提示，由用户决定。
- 若仍提示 `NotAllowedError`，请截图；若提示 `NotReadableError`，则是设备被其它程序占用，与权限无关。

## 五、边界与遗留

- `scripts/diagnose-mic.mjs` 为排查用脚本：本机打包版 exe 不接受 `--user-data-dir` / `--remote-debugging-port` 命令行参数（报 `bad option`），CDP 通道未能建立，故未作为验证依据。脚本保留但不影响产品。
- 代码与安装包未提交、未 push；安装包未签名、未对外发布。
- 0.1.145 报告已被本报告取代：`MiniBrowser-0.1.145-麦克风权限修复打包验证报告-20261207.md`。
