# MiniBrowser 0.1.150 密码保险库自动保存/填充/查看 打包验证报告

日期：2026-12-08
版本：0.1.150（buildSeq=150）
产物：`release/MiniBrowser-0.1.150-20261208123424-nsis.exe`，150.0 MB
SHA-256：`ddb3f10bff3c6f90330e33d4713e96f07d33b89057f0160acd9242b0ee4329fb`

## 本版内容

承接 0.1.149（语音识别对照与模型回退），本版把已完成的**密码保险库网页账号密码增强**打包安装到本机：

1. **自动保存**：提交登录表单时，主进程 submit 捕获阶段（单用户名+单密码、同站、2 秒去重）暂存候选，明文只留主进程 Map（TTL 5 分钟），UI 只见站点/用户名 token；用户确认后才加密落盘。
2. **再次进入自动填充**：单条凭据 + 输入框为空 + 30 秒 SPA 去重时，经站点/信誉闸判定后 `onlyEmpty=true` 注入；多条凭据不猜。
3. **直接查看密码**：仅解锁态可 `reveal`，UI 默认遮盖、30 秒自动隐藏。
4. 默认设置 `autoSave/autoFill=true`、`saveMode=ask`（每次提交都询问）；询问条走现有模态层，避免被 BrowserView 盖住。

## 改动文件（本轮打包对应源码）

- 新增 `electron/vault/autofill.mjs`、`test/vaultAutofill.test.ts`
- 改 `electron/vault/engine.mjs`（settings / upsert / reveal / `buildFillScript`）
- 改 `electron/grabber/content-preload.cjs`、`electron/p1/register.mjs`、`electron/p1/main-wire.mjs`、`electron/preload.cjs`
- 改 `app.js` / `app.css`、`scripts/check-p1.mjs`、`docs/MSIX-隐私政策.md` 与生成的 `docs/privacy/index.html`
- `electron/main.mjs` 零改动（行数棘轮未触发）

## 验证结果

| 项目 | 结果 |
|---|---|
| 完整快速门禁 `verify:all:fast` | 60/60 ALL_GREEN |
| 包内哈希 `package:hash` | 208/208 与源码一致 |
| 更新通道 `update:check` | 9/9 闭环自洽（buildSeq=150）|
| 安装版 `installed:check` | PASS |
| 安装版 `installed:desktop` | PASS |
| 安装版 `installed:mcp` | PASS |
| 注册表卸载项 | omnibox-queryparser 0.1.150 |
| 安装目录回读 | `resources/app/electron/vault/{autofill,engine}.mjs` 齐全；5 个 `vault:*` IPC + `buildFillScript` 落地；app.js 含自动保存/填充/查看 UI 符号 |
| 真机冒烟 | 主窗口「迷你浏览器 · Mini Browser」启动；引擎日志 `version=0.1.150 mode=packaged` 正常，无报错 |
| 前置安全门禁 | 14 PASS · 1 WARN（上游 Electron 45.3.2→45.6.1 补丁落后，仅提示）· 0 FAIL |

## 交付与前提

- 已静默安装 0.1.150（`installer.exe /S`），安装位置 `C:\Users\谭向晨\AppData\Local\Programs\omnibox-queryparser`。
- 自动化保存默认开启但 `saveMode=ask`，首次登录仍会弹确认条；不点确认不落盘。
- 自动填充只在"单条凭据 + 输入框为空"时发生，多条不会猜。
- 未签名（本机自用已知取舍；对外分发需 OV/EV 证书）。
- 本轮未提交、未 push、未对外发布。
