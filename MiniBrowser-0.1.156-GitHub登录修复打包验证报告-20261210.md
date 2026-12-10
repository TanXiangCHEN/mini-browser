# MiniBrowser 0.1.156 · GitHub 登录修复打包验证报告

日期：2026-12-10
基线：源码修复提交 `cb490c2`（github.com 纳入验证友好站点，修复 GitHub 登录 422）已推送，打包前门禁复核全绿
本轮授权：用户「打包吧，打 0.1.156 后让已安装的默认生效」；沿用惯例——先复核门禁 → 归档构建 → 安装态验证 → 版本元数据随包提交

---

## 1. 交付物

| 项 | 值 |
|---|---|
| 安装包 | `release/MiniBrowser-0.1.156-20261210144132-nsis.exe` |
| 版本 / buildSeq | 0.1.156 / 156 |
| 大小 | 150.1 MB（157,376,359 字节） |
| sha256（实测=latest=manifest） | `2243a53eb0610f15be51b0be96d44c199d6bf5f79e301150235c441714745271` |
| 包清单 | **224/224** 全部与源码一致（与上版 155 持平，本轮为纯逻辑修复、无新增文件） |
| configDrift / package:hash | 224/224，`package:hash` 224/224 一致（15 PASS · 2 WARN · 0 FAIL） |
| 回滚版本 | 3 个：`0.1.156`(224) / `0.1.155`(224) / `0.1.154`(222) |
| Electron | 45.3.2（上游巡检 npm 源不可达，改跑本地 `security:check`，14 PASS+1 WARN+0 FAIL） |

---

## 2. 本轮随包交付：GitHub 登录修复

**根因**：截图里 `github.com/session` 返回的 "What? Your browser did something unexpected" 是 GitHub 对登录 POST 的 **422 风控拒绝**。原隐私档位 `hardened` 下，`github.com` 不在「验证友好站点」名单里，被完整注入反指纹（canvas/音频加噪、随机化 CPU/内存/屏幕画像）并强改请求头（DNT / Sec-GPC / Accept-Language / Sec-CH-UA / Referer 伪造），与 GitHub 登录要求的「真实一致设备信号」冲突。已排除「密码跨站提交」误伤（GitHub 登录为同源）。

| 修复点 | 内容 | 门禁 |
|---|---|---|
| `electron/privacy/policy.mjs` | `github.com` 加入 `DEFAULT_VERIFICATION_FRIENDLY_HOSTS`，走温和模式：只补齐原生 API，不加噪、不改硬件画像、不改请求头；子域自动覆盖 `www./gist./raw.` | `github:login:check` 7/7 |
| `scripts/check-github-login.mjs`（新增） | 7 项断言：友好站点识别、仿冒域名不误判、注入脚本 FRIENDLY_HOSTS、请求头不被强改、非友好站点防护不削弱、登录 POST 同源判定 | 已接入 `verify:all:fast` |
| `package.json` / `scripts/verify-all.mjs` | 注册 `github:login:check`，纳入全量快门禁 | 62/62（上版 61） |

**立即生效方式**：安装 0.1.156 后无需改任何设置，默认即走温和模式。旧版 0.1.155 的临时绕过法仍有效——设置 → 隐私防护把档位从「强化」降到「标准」，或关闭「干扰浏览器指纹采集」。

---

## 3. 验收结果

### 3.1 打包前源码门禁（当前 HEAD `cb490c2` 重跑）

| 项目 | 结果 |
|---|---|
| `verify:all:fast` | **62/62 ALL_GREEN**（新增 GitHub 登录门禁已进清单） |
| `github:login:check` | **7/7** |
| `privacy:test` | 33/33 |
| `clienthints:check` / `privacy:trail:check` | ALL_PASS / ALL_PASS（真机 Electron） |
| `aichat:check` | 227/227 |
| `typecheck` / `main-line-budget` | 0 error / EXIT=0 |
| `npm test` | 954 vitest（100 文件）+ 109 node 全过 |

### 3.2 打包过程

| 项目 | 结果 |
|---|---|
| 前置安全门禁 | 14 PASS · 1 WARN（上游版本巡检 npm 源不可达）· 0 FAIL |
| 版本推导 | `release/buildSeq.json` 155 → 156，版本 0.1.156 |
| 漂移告警实测 | 打包日志出现「⚠ 版本元数据已随本次出包更新但尚未提交」，防复发机制生效 |
| NSIS 生成 | 成功，`oneClick=true / perMachine=false`，无签名证书（跳过签名，与历版一致） |
| 归档 | 同盘 mv 旧 `engine/` 与 `release/win-unpacked/` 到 `_archive/build-20261210/engine-0.1.155` / `win-unpacked-0.1.155`，零删除；累计 152–155 四版归档齐全 |
| sha256 / 包清单 | 实测与 latest.json / manifest 完全一致；224/224 与源码一致 |

### 3.3 安装态与更新闭环

| 项目 | 结果 |
|---|---|
| 静默安装 | `installer.exe /S` exit=0（安装前关闭 7 个在跑 app 进程，主进程退出后子进程级联关闭） |
| 安装版版本元数据 | `0.1.156` / buildSeq `156`，与源码一致 |
| `installed:check` | **PASS**：主进程零 node_modules、node:sqlite 后端、首启/重开回读一致、令牌会话重签 |
| `installed:desktop` | **PASS**：8 桌面模块 + 4 agent 模块、8 条 IPC 全走闸、写操作只 pending、审计脱敏 |
| `installed:mcp` | **PASS**：3 工具可发现（desktop_notepad/result/status），只读调用不含令牌 |
| `update:check` | **9/9**：buildSeq、latest、sha256、稳定副本、双通道版本标记全自洽 |
| **安装态 GitHub 修复实证** | 对**真正安装目录** `%LOCALAPPDATA%/Programs/omnibox-queryparser/resources/app` 的 `policy.mjs` / `inject.cjs` 直接跑同一套 7 项断言，**7/7 通过**：默认名单含 github.com、登录/session/子域识别、仿冒域名不误判、注入脚本 FRIENDLY_HOSTS 含 github.com、友好站点请求头不被强改、非友好站点防护未削弱、登录 POST 同源不误拦 |

---

## 4. 提交与推送

- 源码修复：`cb490c2`（已在打包前推送）
- 打包批：版本元数据 `electron/version-meta.json` + `electron/reputation/blocklist.json` + 本报告，随本批提交并推送到 `origin/main`

---

## 5. 边界与已知取舍（如实标注）

1. **未做真人登录实测**：没有你的 GitHub 账号 / 2FA / 代理环境，无法验证「点登录真的进去」。本轮修复是确定性的——消除了已知的 422 触发条件，但最终效果仍受账号安全状态、代理 IP 是否异常影响。若安装后仍被拒，请先按临时绕过法降档，并把当时的网络环境（是否代理）作为下一轮线索。
2. **签名**：安装包未签名（本机自用为已知取舍），分发前需 OV 证书；MSIX 上架仍卡在 W1 身份四项（Publisher ID / Identity name 待你从 Partner Center 获取后用 `npm run store:identity` 回填）。
3. **上游版本巡检 WARN**：npm 源不可达时 build 自动改跑本地 `security:check`，14 PASS 0 FAIL，不影响出包。

---

## 6. 结论

0.1.156 已构建、安装并验证：安装版默认对 github.com 走温和隐私模式，不再触发导致登录 422 的反指纹与请求头改写；全量门禁、安装态门禁与更新闭环均通过。本批随包提交推送后，本地与远端同步。
