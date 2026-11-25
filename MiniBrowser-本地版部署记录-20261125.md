# 本地版部署记录（2026-11-25）

> 操作：重新打包并安装覆盖本机已装版本。
> 结果：**0.1.41 → 0.1.48 覆盖成功**，应用可真实启动，三项安装版验收在**真实安装目录**全部通过。
> 证据：`release/deploy-evidence/baseline.json`、`deployed.json`

---

## 1. 结论先行

| 项 | 结果 |
|---|---|
| 新包版本 | **0.1.48 / buildSeq 48** |
| 安装包 | `MiniBrowser-0.1.48-20261125045647-nsis.exe`（116.3 MB） |
| 包 sha256 | `5cda469d2abb13738fe40048049a880a9dae49bae1a061cb19ed471aa1d229a5` |
| 覆盖前版本 | **0.1.41** |
| 安装目录 | `%LOCALAPPDATA%\Programs\omnibox-queryparser` |
| 注册表版本 | `omnibox-queryparser 0.1.48` ✅ 已同步 |
| 静默安装 | `ExitCode=0`，耗时 11 秒 |
| 启动验证 | **进程存活**（启动 6 秒无崩溃/白屏，随后主动关闭） |
| userData | **完整保留**（9932 个文件，含 `agent-bridge.json`、`roundtable-groups.json`） |
| 桌面快捷方式 | 已创建 |

---

## 2. 为什么必须重新打包（而不是直接装 0.1.47）

打包前做了一次哈希比对，发现**已存的 0.1.47 与当前源码不一致**：

| 文件 | 源码 | 0.1.47 包内 | 结论 |
|---|---|---|---|
| `electron/desktop/explorer.mjs` | `0c6c69b324` | `c894e7526e` | DIFF |
| `electron/grabber/stream.mjs` | `bb83e8d287` | `a2ac3db1f4` | DIFF |
| `electron/roundtable/hub.mjs` | `4a07983b1f` | `5614de13d7` | DIFF |
| `electron/roundtable/engine.mjs` | `afcb1cc737` | `275a2e2363` | DIFF |
| `electron/roundtable/mcp-server.mjs` | `dd86f03139` | `54c55827a4` | DIFF |

原因：0.1.47 构建于 14:17，之后完成了全仓 Prettier 格式化（提交 `75f7b65`），这 5 个文件被重排。
**直接装 0.1.47 等于装一份与源码不符的产物。**

### 一个必须指出的门禁盲区

`npm run security:check` 当时报 **「包内文件哈希 · 7/7 全部与源码一致」PASS**，
但我直接比对 5 个被格式化的文件**全部 DIFF**。

查 `check-security.mjs` 后确认：它只抽查 **7 个固定文件**（`content-preload.cjs`、`privacy/*` 等），
**不覆盖** `desktop/`、`grabber/`、`roundtable/` 这些高频改动区。

所以那条 PASS 是**真的**（那 7 个我没改过），但它给的“包与源码一致”印象**超出了它的实际覆盖范围**。
这次靠手工哈希比对才发现。**建议后续把被改动的模块纳入该检查，或改成按清单全量比对。**

---

## 3. 部署后核验（在真实安装目录，不是 `release/win-unpacked`）

用 `CHECK_INSTALL_APP_DIR` / `CHECK_INSTALL_ELECTRON` 指向已装目录跑验收：

| 检查 | 结果 | 关键结论 |
|---|---|---|
| `installed:check` | **PASS** | 零 `node_modules`；SQLite 后端 = `node:sqlite`；首启落库、重开回读一致、令牌按会话重签 |
| `installed:desktop` | **PASS** | 8 个桌面模块 + 4 个 agent 模块齐全；8 条 `desktop:*` IPC 全走 `registerUiHandler`；preload 暴露 8 方法与状态订阅；UI 含确认点/允许清单/结果回显；适配器无 `enable/confirm/stop`；写操作只回 `pending` |
| `installed:mcp` | **PASS** | 包内 MCP 服务可拉起，`tools/list` 恰好三工具（`desktop_notepad`/`desktop_result`/`desktop_status`），只读调用成功且不含令牌 |

### 逐字节比对（已装 vs 打包产物）

10 个关键文件 **全部 YES**，含此前 DIFF 的 5 个，以及 `uia-bridge.ps1`、`app.js`、`app.css`、`index.html`、`main.mjs`。

---

## 4. 关键设计点：userData 未被清空

`electron-builder.yml` 里 `deleteAppDataOnUninstall: false`，所以覆盖安装不影响用户数据。

部署前后对比：

| 项 | 部署前 | 部署后 |
|---|---|---|
| userData 目录 | 存在 | 存在 |
| 文件数 | 9926 | **9932**（+6，为启动产生的缓存/日志，非重置） |
| 关键文件 | `agent-bridge.json`、`roundtable-groups.json`、`grabber.json`、`proxy.json` 等 | 同上，均在 |

**含义**：你的圆桌群、接入信息、代理设置、信誉名单等历史配置**没有丢**。

---

## 5. 回滚方式（如需退回）

旧版 0.1.41 的安装包仍在 `release/` 内（构建脚本保留最近 5 个版本），且 userData 未被清：

```text
1) 关闭应用
2) 直接运行 release/ 下任意旧版 nsis exe（oneClick 静默装，会覆盖当前版本）
   如需指名版本：npm run rollback -- --to 0.1.47   （预演，不实际执行）
3) userData 保持不变，历史群与设置随旧版继续可用
```

注意：回滚到 **0.1.44 / 0.1.45 / 0.1.46** 会带回已知缺陷
（0.1.44 确认点显示错误；0.1.45–46 急停后残留「正在操作」）。可用旧版为 **0.1.43** 或 **0.1.47**。

---

## 6. 本次部署的边界

1. **未签名**：`security:check` 仍报 `[WARN] 安装包签名 · 未签名`。本机自用属既定取舍，首次装若遇 SmartScreen 需人工放行；本次静默安装成功，未触发拦截。
2. **只装了本机**：没有发布、没有上传更新通道给他人、没有在第二台机器验证。
3. **未做长时间使用验证**：启动 6 秒存活只证明"能起"，不等于"跑一天不出问题"。
4. **未跑完整 `verify:all`**：本次只跑了三项 `installed:*` 与启动冒烟；完整门禁在打包前已跑过 55/55（源码态）。
5. **`exeSize=250056704`** 是安装后的主程序大小，安装包是 116.3 MB（压缩后），两者不同属正常。

---

## 7. 现在可以直接做的验证

```text
1) 点桌面「Mini Browser」图标启动
2) 设置 → 关于，确认版本显示 0.1.48
3) 工具栏 🖥 打开「桌面操作」面板：开启 → 提交记事本演示 → 面板点「确认执行」
   → 观察动作真实执行；再点「急停」应显示「当前空闲 · 队列 0」
4) 工具栏 🗣 打开「AI 工作项目群」→ 开启协作 → 复制接入信息
5) 若接 MCP Agent：把「复制接入信息」里的 mcpServers 片段粘到 Agent 配置即可
```

若第 3 步出现「确认后开关变灰 / 允许清单消失」，或急停后仍显示「正在操作」，说明装到的不是含契约修复的版本——请回报，我核对包哈希。

---

**边界说明**：本记录只证明「本机覆盖安装成功、产物与源码逐字节一致、三项安装版验收通过、应用能启动」。
不代表"已发布"或"外部可分发"；对外分发仍需签名与更广的机器验证。
