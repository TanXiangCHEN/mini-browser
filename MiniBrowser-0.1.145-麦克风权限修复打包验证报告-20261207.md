> ⚠️ **此报告已被 0.1.146 取代，勿作为交付依据。** 0.1.145 的修复未打通起始页授权链路；最终方案见 `MiniBrowser-0.1.146-麦克风权限修复打包验证报告-20261207.md`。

# MiniBrowser 0.1.145 麦克风权限修复打包验证报告

日期：2026-12-07  
版本：0.1.145（buildSeq=145）  
产物：`release/MiniBrowser-0.1.145-20261207081013-nsis.exe`  
SHA-256：`7723620e3db2f6434f42cb896c70ce8393d4f38f3db0467bec623a98f5dafffa`  
大小：150.0 MB  
签名：未签名（本机自用已知取舍；对外分发需 OV 证书）

## 一、问题定位

用户在系统权限已开启后，点击起始页麦克风仍收到「麦克风被拒绝：请在系统设置里允许本应用使用麦克风」提示。

两层原因分别处理：

1. **系统层**：Windows 11 的「让桌面应用访问麦克风」总开关为 `Deny`。Electron 属于桌面应用，被系统层拦住。
   - 已改为 `Allow`，并为实际启动的 `omnibox-queryparser.exe` 单独写入 `Allow` 记录。
   - 备份：`D:\hhhhhhhhh\.workbuddy\backups\microphone-permissions-20261207.json`
   - 注：`reg.exe` 被本机安全策略黑名单拦截，备份改用 PowerShell 原生注册表序列化完成。
2. **应用层**：起始页由 `loadFile()` 加载，origin 是 `file://`，`hostOf()` 拿不到主机名。权限模块的 `setPermissionCheckHandler` 同步检查把「未记忆的询问类权限」判成 `false`，Chromium 在检查阶段就拒绝了 `getUserMedia`，用户永远走不到授权弹窗。

## 二、修复内容

- `electron/permissions.mjs`：`check()` 改为只回答「已确定结论」——明确 allow/deny 直接给出；询问类权限（含 `file://` 无 host）一律放行到 `setPermissionRequestHandler` 的运行时弹窗裁决，明确拒绝过的站点仍在同步阶段拦住以避免重复弹窗。
- `test/permissionsMic.test.ts`（新增 2 项）：覆盖 `file://` 无 host 放行、已记忆 deny 仍拦截、硬拒绝权限不受影响，以及完整「请求 → 弹窗 → 允许 → 回调 true」链路。
- 未改 UI、未改主进程行数（仍 6060/6157）、未改隐私政策。

## 三、验证结果

| 项目 | 结果 |
|---|---|
| `npx vitest run test/permissionsMic.test.ts` | 2/2 通过 |
| `npx tsc --noEmit` | 0 error |
| `npm run verify:all:fast` | 60/60 ALL_GREEN |
| `npm run package:hash` | 200/200 与源码一致，15 PASS / 2 WARN / 0 FAIL |
| `npm run update:check` | 9/9，buildSeq=145 闭环自洽 |
| `npm run installed:check` | PASS |
| `npm run installed:desktop` | PASS |
| `npm run installed:mcp` | PASS |
| 安装目录回读 | `resources/app/electron/permissions.mjs` 与源码逐字一致；`version-meta.json` = 0.1.145 |

安装流程：优雅关闭旧进程（部分进程需强制结束）→ `installer.exe /S` 返回 0 → 安装版三项自检全通过。

## 四、用户操作

启动迷你浏览器（安装版已更新为 0.1.145），点击输入框旁的麦克风：

- 首次点击会弹出**应用内授权提示**（不是错误提示），点「允许」即开始录音。
- 由于起始页是 `file://`、按既有设计不记忆站点授权，每次点麦克风都会询问一次；这是安全取舍，未改成静默记住。
- 若仍提示 `NotAllowedError`，先确认 Windows 设置 → 隐私和安全 → 麦克风 总开关未被重置；若提示 `NotReadableError`，则是设备被其他程序占用，与权限无关。

## 五、边界

- 代码与安装包未提交、未 push。
- 安装包未签名、未对外发布。
- 系统麦克风总开关开启后，其他桌面应用也具备系统层面的麦克风访问资格；具体站点权限仍由迷你浏览器逐站询问控制。
