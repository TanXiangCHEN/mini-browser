# MiniBrowser 0.1.151 密码保险库「直接保存账号」快捷入口 打包验证报告

日期：2026-12-08
版本：0.1.151（buildSeq=151）
产物：`release/MiniBrowser-0.1.151-20261208125733-nsis.exe`，150.0 MB
SHA-256：`64ec17956cba0eee48e27b116d599caba1076cccb0e8e1cac9bed57f56da604f`

## 本版内容

承接 0.1.150（密码保险库自动保存/填充/查看），本版在上栏密码保险库增加**直接保存账号的快捷方式**：

- 上栏 🔑 按钮点击后，在"当前站点可填充账号"弹窗的列表上方新增 primary 按钮「保存当前站点账号」，点开即录入表单，保存成功自动重开列表并刷新账号宫格角标。
- 录入表单（网址预填当前站点、用户名、密码、备注、生成强密码）抽成共用函数 `openVaultAddModal(onSaved)`：上栏快捷入口与设置抽屉「新增登录」复用同一份表单，消除重复代码。
- 纯渲染层 UI 改动，只动 `app.js`；主进程/IPC/引擎零改动，不引入新的数据采集或外发。

## 改动文件

- `app.js`：`openVaultModal()` 解锁态加快捷按钮；新增 `openVaultAddModal(onSaved)`；设置抽屉 `vaultAdd` 改为复用该函数并注入 `refreshVault` 回调。

## 验证结果

| 项目 | 结果 |
|---|---|
| 完整快速门禁 `verify:all:fast` | 60/60 ALL_GREEN |
| P1 门禁 `p1:check` | 33/33 |
| UI 令牌 `ui:tokens:check` | 53/53 |
| TypeScript 类型检查 | 0 error |
| 静态接线自检 | 6/6（按钮文案/样式/回调、复用函数定义、两处入口复用、保存后刷新角标）|
| 包内哈希 `package:hash` | 208/208 与源码一致 |
| 更新通道 `update:check` | 9/9 闭环自洽（buildSeq=151）|
| 安装版 `installed:check` / `installed:desktop` / `installed:mcp` | 全 PASS |
| 安装目录回读 | `version-meta.json`=0.1.151；`app.js` 含「保存当前站点账号」按钮、`openVaultAddModal` 定义与设置入口复用 |
| 真机冒烟 | 5 进程、主窗口「迷你浏览器 · Mini Browser」正常启动 |
| 前置安全门禁 | 14 PASS · 1 WARN（npm 源不可达，改跑本地 security:check 确认）· 0 FAIL |

## 交付与前提

- 已静默安装 0.1.151（`installer.exe /S`），安装位置 `C:\Users\谭向晨\AppData\Local\Programs\omnibox-queryparser`；冒烟后应用保持开启。
- 快捷按钮仅在保险库**已建立且已解锁**时出现；未建立/已锁定态仍是建立/解锁弹窗（沿用既有流程）。
- 未签名（本机自用已知取舍；对外分发需 OV/EV 证书）。
- 真机未做 DOM 级点击验证：按钮依赖保险库解锁态，前置状态不稳定，未做无把握断言；静态接线 + 冒烟已覆盖。
- 本轮未提交、未 push、未对外发布。
