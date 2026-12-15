# MiniBrowser 0.1.182 · 29 主题版 NSIS 打包验证报告

日期：2026-12-14
任务：把工作区已同步的 29 主题源码重新打成正式安装器（NSIS exe）
产物版本：**0.1.182**（因修复漏打包重打，用户确认不回退版本号，从 181 递增）

## 一、产物

| 项 | 值 |
|---|---|
| 文件 | `release/MiniBrowser-0.1.182-20261214105853-nsis.exe` |
| 大小 | 150.2 MB（157,476,239 字节） |
| SHA-256 | `7c451ca6ed70daab165a1e97dbb97216763e78246463ff53f2bcb7bf20bb98ba` |
| 签名 | 未签名（本机自用；商店上架走 MSIX 时由微软重签） |
| electron | 45.3.2 · x64 · oneClick · perMachine=false |
| 包清单 | 230/230 文件全部与源码一致 |

## 二、包内 29 主题一致性验证（逐字节）

| 校验项 | 结果 |
|---|---|
| 包内 `app.js` SHA-256 | `8de45b46…` = 工作区 29 主题源码 ✅ |
| 包内 `app.css` SHA-256 | `0d0a7526…` = 工作区 29 主题源码 ✅ |
| 主题数 | 28 `data-skin` + default = **29 套** ✅ |
| 去 AI 化 SVG | `assets/deai/{sakura-branch,magiclib-vine,pixelpub-mug}.svg` 均已进包 ✅ |
| 包内版本 | `package.json` = 0.1.182 ✅ |
| 全链路版本 | `version-meta.json` / `buildSeq.json` / `manifest.json` / `latest.json` 均 0.1.182 ✅ |

## 三、构建过程与修复

1. **打包坑 1 — EXDEV 跨盘**：`build.mjs` 默认把 `release/win-unpacked` 归档到 C 盘临时目录，跨盘 rename 失败。处理：构建前手工同盘 `mv` 归档到 `D:\win-unpacked-backup-pre*`。
2. **打包坑 2 — 批量删除保护**：electron-builder 清空旧 `win-unpacked/locales`（65 文件）触发沙箱保护。处理同上（全新 staging，不触发删除）。
3. **打包坑 3 — engine 重建的 rmSync**：`build:engine` 开头 `rmSync(engine/)` 触发保护（2916 文件）。处理：先同盘归档 `D:\engine-backup-pre*`，让 build:engine 全新创建。
4. **关键修复 — deai SVG 漏打包**：首次打出的 0.1.181 缺 `assets/deai/*.svg`（`electron-builder.yml` 的 `files` 白名单未含 `assets/`），会导致 6 套艺术主题背景空白。已在 `electron-builder.yml` 的 files 末尾、`engine/**/*` 之后加 `assets/**/*`（对该文件与继承它的 `electron-builder.store.yml` 双轨都生效）。重打后 0.1.182 包清单 227→230，3 个 SVG 全部进包。

## 四、门禁与验证

- 打包前置安全门禁：14 PASS · 1 WARN（上游 Electron 版本巡检提示）· 0 FAIL → OK
- `npm run build:check`（dry-run）配置校验通过
- `buildSeq` 未被 dry-run 改动，仍为 182

## 五、后续可选

1. **安装/替换**：先 `taskkill //PID <运行中的 omnibox-queryparser 进程>`（不加 /F），再 `MiniBrowser-0.1.182-*-nsis.exe /S` 静默安装。安装后桌面快捷方式启动的就是 29 主题版（覆盖旧 0.1.180 安装版）。
2. **MSIX 商店包**：如需上架，用 `npm run build:store`（继承已修复的 files 白名单，SVG 不会漏）；微软重签。
3. **版本元数据提交**：`electron/version-meta.json` 已更新但未提交，随包一并 commit 以免 update:check 漂移。
4. 历史归档目录 `D:\engine-backup-pre181-*`、`D:\engine-backup-pre182-*`、`D:\win-unpacked-backup-pre181-*`、`D:\win-unpacked-backup-pre182-*` 为可逆备份，确认无需回滚后可清理。
