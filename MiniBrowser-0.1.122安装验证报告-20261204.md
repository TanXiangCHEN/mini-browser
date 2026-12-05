# MiniBrowser 0.1.122 安装验证报告（2026-12-04）

> 目的：修复 0.1.121 遗留的 `shell.info` 中文标题乱码，重新打包安装并真机复验。
> 关键：0.1.121 的 P3 功能正确但中文系统名呈乱码；本版修复解码后中文回读正常。
> 口径：只写有证据的事实。未跑的慢档门禁、未签名单独声明，不合并宣称通过。
> 关联：P3 冒烟 `.tmp/verify-installed-0122.mjs`（安装版 CLI 模块 + 真实 PowerShell + 中文断言）；P1/P2 回归 `.tmp/verify-installed-0122-p1p2.mjs`。

## 1. 根因与修复

| 项 | 内容 |
|---|---|
| 现象 | 0.1.121 的 `shell.info` 回读 `Microsoft Windows 11 <乱码>`，P3 其他命令正常 |
| 根因 | `electron/cli/runner.mjs` 的 `capture()` 用 `exec` 默认 UTF-8 解码；中文 Windows 下 PS 5.1 输出系统 ANSI（GBK），按 UTF-8 解码即乱码 |
| 修复 | 新增纯函数 `decodeOutput()`：UTF-8 **严格**解码优先（合法 UTF-8 输出行为完全不变），含非法字节序列时回退 GBK；`capture()` 改 `encoding:"buffer"` 取原始字节，stdout/stderr 合并后一次解码，避免多字节字符跨流边界被切断 |
| 依赖 | 两个解码器均为 Node 内置 `TextDecoder`，零新增依赖；模板/exe/白名单/确认闸均未改动 |
| 提交 | `a0c691d fix(cli): 子进程输出按 UTF-8/GBK 自适应解码，修复中文系统标题乱码` |

## 2. 环境与产物

| 项 | 值 |
|---|---|
| 版本 / buildSeq | 0.1.122 / 122 |
| 安装包 | `release/MiniBrowser-0.1.122-20261204050712-nsis.exe` |
| sha256 | `1f80bdcce4b017cfa5a5e632430d565cda21111b04ec24e9d280309b16de8090` |
| 大小 | 149.8 MB |
| Electron | 45.3.2（构建时安全门禁 14 PASS / 1 WARN：npm 源不可达） |
| 包清单 | 163/163 与源码一致（修复为既有文件内容更新，文件数不变） |

## 3. 打包与安装步骤

1. 同盘 `mv` 归档 `engine/` 与 `release/win-unpacked/`（后缀 `20261204T130620`，零删除）。
2. `npm run build` → `BUILD_EXIT=0`，产物与哈希如上。
3. 打包前检测到 4 个运行实例（安装后自动拉起那批）。经用户再次授权「由你关闭并安装」后 `Stop-Process -Force`（`REMAIN=0`），`/S` 静默安装 **EXIT=0**。
4. 注册表回读 `DisplayName/DisplayVersion = omnibox-queryparser 0.1.122`；`version-meta.json` 回读 `version=0.1.122`、`buildSeq=122`、`builtAt=2026-12-04T05:06:38.940Z`。

## 4. 验证结果

| 检查 | 结果 | 说明 |
|---|---|---|
| `cli:check` | **77/77**（+1 新断言） | 含 `decodeOutput()` 纯函数断言：UTF-8 原样 / GBK 回退 / 空串 / 字符串入参兼容 |
| `cli:shell:e2e` | **真机 PASS** | 真机 `shell.info` 不含 U+FFFD，回读 `Microsoft Windows 11 家庭版 中文版` |
| `typecheck` / prettier / eslint | 全绿 | eslint 0 error、3 warning（既有未使用导入） |
| `vitest` | **791/791** | 全量单测 |
| `agent:check` | **68/68 ALL_GREEN** | — |
| `verify:all:fast` | **57/57 ALL_GREEN** | `VERIFY_EXIT=0` |
| `installed:check` | 五项 PASS | 零 `node_modules`、`node:sqlite`、首启→关闭→重开回读一致 |
| `package:hash` | **163/163** | 15 PASS / 2 WARN（未签名 + 版本语义校验）/ 0 FAIL |
| **安装版 P3 冒烟** | **8/8 PASS** | `shell.info` 中文正确、三条只读命令、`@evil`/未知命令拒绝、只读直跑无 pending |
| **安装版 P1/P2 回归** | **11/11 PASS** | AX `e1`→点击生效；视觉 `see()`→`clickAt` 命中、`verified=true`；空点不误报 |

安装版 P3 中文回读证据：`⑤ shell.info → Microsoft Windows 11 家庭版 中文版 | 5.1.26100.9444`（0.1.121 同项为乱码）。

## 5. 边界与未收口

- 安装包**未签名**：维持既定取舍；正式分发需 OV/EV 或 MSIX。
- 安装前的用户浏览器实例按授权已关闭；安装后系统自动拉起的 4 个实例为默认 userData 正常运行实例。冒烟端口 17860 已释放（9346 仅 `TimeWait`，无持有进程）。
- 两个冒烟脚本在 `.tmp/`，未纳入版本库；既存未提交改动（MSIX 手册、blocklist.json、version-meta.json、build-store.mjs、历次验证报告、差距分析文档、归档 `_engine-backup` 目录）均未触碰。
- 未打包 MSIX / 便携版，只做 NSIS 安装版。完整 `verify:all` 慢档未实测，不以静态排步数充当通过结论。
- 三个提交（`2fe72c5` P1/P2、`13a62ea` P3、`a0c691d` 解码修复）仍未推送。

**结论**：中文乱码已修复并随 0.1.122 安装版真机复验通过。P3 8/8、P1/P2 回归 11/11、全部门禁与完整性校验全绿。
