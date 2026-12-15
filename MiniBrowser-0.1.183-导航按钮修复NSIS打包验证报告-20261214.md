# MiniBrowser 0.1.183 NSIS 打包验证报告（整页主题导航按钮修复版）

打包时间：2026-12-14 20:22 · 版本：0.1.183 · 通道：stable · 未签名（本机自用）

## 本次改动内容
修复 25 套整页主题（AURORA + 8 套设计风格 + 6 套二次元 + 10 套 UI10）缺失导航入口的问题：
- 给每套整页主题头部统一补三个胶囊按钮：**AI 模式 / 工作台 / 默认主页**
- AI 模式、工作台：先退出整页皮肤露出常规起始页，再切到对应模式
- 默认主页：退出整页主题、回到常规起始页，恢复模式切换条与深浅开关
- 仅改 `app.js` 一个文件，复用各主题现成胶囊样式，未改 CSS

## 交付物
| 项 | 值 |
|---|---|
| 安装包 | `release/MiniBrowser-0.1.183-20261214122217-nsis.exe` |
| 大小 | 150.2 MB（157,485,381 字节） |
| SHA-256 | `cb5abbad9d3056919972c2985e15c01eda96ad61eb02f8a7042c35ce4c78e8a9` |
| 类型 | NSIS oneClick / perMachine=false / x64 / asar=off |
| 签名 | 无（商店上架走 MSIX 时由微软重签） |

## 验证结果（全部通过）
| 检查项 | 结果 |
|---|---|
| 产物 sha256 与 build 报告一致 | ✓ |
| 包内 `app.js` 与工作区逐字节一致 | ✓ `f7d03ea6ada4c343…` |
| 三个导航按钮进包 | ✓ `data-ts-view` ai/workbench/home 各 1 处；`themeNavPills` 5 处 |
| 29 套主题齐全 | ✓ 28 data-skin + default |
| 去 AI 手绘 SVG | ✓ 3 个全部进包（magiclib-vine / pixelpub-mug / sakura-branch） |
| 版本全链路一致 | ✓ buildSeq / version-meta / manifest / 包内 package.json 均 0.1.183 |
| 包清单 | ✓ 231/231 全部与源码一致 |
| 前置安全门禁 | ✓ 14 PASS / 1 WARN / 0 FAIL（WARN 为上游 Electron 版本巡检，非阻断） |

## 打包过程（按项目已知惯例处理三个坑）
1. 同盘归档 `engine/` 与 `release/win-unpacked/` → 避开 build:engine 的 rmSync 批量删除保护、electron-builder 的 EXDEV 跨盘与 locales 清空保护
2. `npm run build:engine` 重建 engine（此时 engine 不存在，不触发保护），产物 77.5 MB
3. 直接 `node scripts/build.mjs`（跳过已完成的 omni/reputation/engine），用全新 staging 打包
4. `electron-builder.yml` 的 `assets/**/*` 白名单沿用上版修复，SVG 正常进包

## 备注 / 下一步
- `electron/version-meta.json` 已更新到 0.1.183 但未提交，建议随包 commit 以免 `update:check` 漂移。
- 安装：先结束运行中的旧版进程（`taskkill //PID <pid>`，不加 /F），再运行安装包 `/S` 静默安装，桌面快捷方式即指向 0.1.183。
- 旧 engine/win-unpacked 已同盘归档至 `D:\engine-backup-pre183-1797250871`、`D:\win-unpacked-backup-pre183-1797250871`（未删除，可回滚）。
