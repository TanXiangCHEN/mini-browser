# MiniBrowser · 内置 AI 对话四缺口修复清单（2026-11-28）

## 背景与目标

2026-11-28 完成的内置 AI 对话侧栏（参考 Tabbit Chat）复用了驾驶模式的动作层、圆桌的密钥保险库和既有的侧栏让位协议。核对与旧功能的关系后发现四处未对齐项。本清单是这四项的修复依据；**四项已于 2026-11-28 全部修复，执行顺序 4 → 1 → 3 → 2**（结果见文末）。

优先级：P0 影响商店提交与隐私合规；P1 影响正确性；P2 是可维护性债。

| 编号 | 缺口 | 优先级 | 预估 | 主要文件 |
| --- | --- | --- | --- | --- |
| 1 | 隐私政策 / 商店元数据未覆盖新对话的数据口径 | P0 | 约 1 小时 | `docs/MSIX-隐私政策.md`、`docs/MSIX-提交元数据.md`、`docs/MSIX-外部依赖披露.md`、`scripts/check-store-metadata.mjs` |
| 2 | 多窗口共享同一会话，流式事件只回当前活动窗口 | P1 | 约 2–3 小时 | `electron/aichat/wire.mjs`、`electron/aichat/session.mjs`、`electron/main.mjs`、`app.js` |
| 3 | 聊天工作模式与 AI 驾驶模式可同时操作页面 | P1 | 约 1 小时 | `electron/aichat/wire.mjs`、`electron/aichat/session.mjs`、`app.js` |
| 4 | 页面上下文读取重复实现，1200 / 6000 字口径分叉 | P2 | 约 0.5 小时 | `electron/agent/context.mjs`、`electron/aichat/session.mjs` |

---

## 缺口 1 · 隐私政策与商店元数据未覆盖新对话（P0）

**现状证据**

- `docs/MSIX-隐私政策.md` 第 33、64、112、129 行仍写「AI 侧栏 / 圆桌上下文：≤1200 字正文摘要」，描述的是旧的 `agent/context` 读取器。
- `docs/MSIX-提交元数据.md` 第 30、53 行的功能描述只提「只读当前页标题、网址与正文摘要」。
- `scripts/check-store-metadata.mjs` 第 104–106、167–172 行只断言旧上下文的 `1200` 与只读边界；没有针对新对话的任何断言。
- `docs/privacy/index.html` 由 `scripts/build-privacy-site.mjs` 从政策 Markdown 唯一真相源生成，改完必须重新生成。

**修复步骤**

1. 在政策表格与中英第 3.6 节新增「内置 AI 对话」条目，如实写明：
   - 聊天记录只在会话内存，关闭浏览器即清空，不落盘、不进档案快照；
   - 勾选「引用当前页」时，标题、网址与最多 **6000 字**可见正文发往用户自行配置的模型端点；未勾选时不发送页面内容；
   - 端点 / 模型存在 `userData/aichat/config.json`，API Key 用 DPAPI / AES-256-GCM 加密，UI 只见脱敏值；
   - 公网端点必须 https，本机回环可 http；工作模式默认关闭、工具白名单 11 项、可随时停止。
2. 同步 `docs/MSIX-提交元数据.md` 的功能描述，并在 `docs/MSIX-外部依赖披露.md` 补一句「用户自行配置的 OpenAI 兼容端点 / 本机模型服务」。
3. 更新 `scripts/check-store-metadata.mjs`：**保留**对 `electron/agent/context.mjs` 的 `CONTEXT_TEXT_LIMIT = 1200` 断言（那是旧功能，不能被新数字覆盖），另加新断言：
   - 政策中英双语同时出现 `6000` / `6,000` 与「内存 / in-memory」语义；
   - `electron/aichat/session.mjs` 存在 `PAGE_TEXT_LIMIT = 6000`；
   - 政策不出现「聊天记录落盘 / 同步到云端」之类与实现相反的措辞。
4. 运行 `node scripts/build-privacy-site.mjs` 重新生成公开页，再跑 `node scripts/check-store-metadata.mjs --url https://tanxiangchen.github.io/mini-browser/privacy/`。

**验收**：政策中英双语、提交元数据、`check-store-metadata --url` 全部一致；公开页 SHA256 与本地生成物一致；`verify:all:fast` 仍全绿。

**注意**：这是 W10 Partner Center 提交的前置项。仓库已公开、Pages 已发布，改完可直接实测公开 URL。

---

## 缺口 2 · 多窗口共享会话与事件路由（P1）

**现状证据**

- `electron/aichat/wire.mjs` 只创建一个 `config` 和一个 `session`，`messages` 在 `session.mjs` 内是模块实例级数组。
- `electron/main.mjs` 的 `sendToUI()` 只发给全局变量 `win`，而 `win` 是「当前活动窗口」的代理量（见 298–311 行 `syncActiveProxy`）。
- 渲染层 `aiChatLog` 是每个窗口各自的，但事件从主进程只推给一个窗口：切窗后流式增量会去另一个窗口；两个窗口看到同一段对话。
- 项目已有窗口归属辅助 `ctxForWebContents(target)`（`electron/main.mjs:287`），站点权限提示已用它把事件送回发起窗口，可直接照搬。

**修复步骤**

1. `wire.mjs` 把 session 改成 `Map<windowId, session>`：key 取 `ctxForWebContents(event.sender)` 对应上下文的窗口 id，取不到再回退活动窗口；`config` 仍保持设备级单实例（与档案隔离无关，文档里明确写出）。
2. 注入 `sendToWindow(windowId, channel, payload)` 替代 `sendToUI`，按 id 找 `windowContexts` 中的 `win.webContents`；窗口已销毁就跳过，不广播。
3. `aichat:send / stop / clear / set-work / state` 全部按同一 key 取 session；`onEvent` 事件携带 `windowId`，`app.js` 渲染层可用窗口 id 过滤。
4. 监听窗口 `closed`，删除对应 session，避免长会话内存泄漏。
5. 自检：
   - `scripts/check-aichat.mjs` 加静态断言：存在 session Map、事件路由带 window id、无直接 `sendToUI` 调用；
   - `electron/selftest/self-test.mjs` 仿照现有「阶段 2b 多窗口」用例，开两个窗口各发一条消息，断言两边日志互不串台、停止只停本窗口。

**验收**：`aichat:check` 全过；`app:check` 新增多窗口用例 PASS；`verify:all:fast` 全绿。

**明确不做**：配置不按窗口拆分；档案切换仍不影响 AI 对话配置。

---

## 缺口 3 · 聊天工作模式与驾驶模式需要互斥（P1）

**现状证据**

- 两条路径都调用 `agentActions.run`：驾驶模式经 `createAgentBridge`，聊天工作模式经 `aichat/wire.mjs` 注入的 `runAction`。
- 驾驶模式有令牌、用户接管暂停、页面 HUD 与动作时间线；聊天工作模式只把动作插进聊天流，没有这些保护。
- 两个 UI 入口（`btnAgent`、`btnAiChat`）都靠 `ag-on` 表示活动，但状态互不相通，可以同时打开并同时操作页面。
- 已有现成状态查询：`agent.isEnabled()`（`electron/agent/bridge.mjs:759`），`electron/main.mjs:624` 也封装了同款判断。

**修复步骤**

1. 给 `registerAiChat` 注入 `agentEnabled: () => !!agent?.isEnabled?.()`；`setWorkEnabled(true)` 时若驾驶模式已开，返回 `{ ok:false, error:'先关闭 AI 驾驶模式，再开启聊天工作模式' }`，并推一条 `notice`。
2. 反向保护：驾驶模式被开启时，如果聊天工作模式已开，调用 session 的 `setWorkEnabled(false)`，复用已实现的 `{type:'work', workEnabled:false}` 事件让侧栏开关回位。
3. UI：`initAiChatUI` 订阅 `omnibox:agent-state`，驾驶模式开启时禁用「工作模式」按钮并改 title 说明；对话模式不受影响。
4. 自检：`scripts/check-aichat.mjs` 新增 mock 场景（`agentEnabled: () => true` 时 `set-work` 被拒）；真机自检点两个按钮验证互斥与开关回位。

**验收**：两种顺序（先开驾驶 / 先开聊天工作模式）都被挡住；对话模式在两种模式下都可用；门禁全绿。

**取舍**：本轮只做硬互斥，不实现排队或暂停令牌，避免扩大改动面。

---

## 缺口 4 · 页面上下文读取去重并统一上限（P2）

**现状证据**

- `electron/aichat/session.mjs:227–251` 的 `readActivePage()` 与 `electron/agent/context.mjs` 的 `readPageContext()` 逻辑几乎相同，都是「标题 + URL + innerText 去空白 + 截断」，但上限分别是 6000 / 1200。
- **关键坑**：`readPageContext()` 虽然接受 `textLimit`，返回处仍写死 `text: String(text || "").slice(0, CONTEXT_TEXT_LIMIT)`，所以直接传 `{ textLimit: 6000 }` 不会生效。必须先修这一行，否则会话仍只拿到 1200 字。

**修复步骤**

1. 修 `electron/agent/context.mjs`：返回处的上限改为已钳制后的 `limit`（默认仍为 1200），保持旧调用方行为不变。
2. 加断言：在 `scripts/check-agent.mjs` 或 `scripts/check-aichat.mjs` 里用假的 `wc.executeJavaScript` 验证 `textLimit = 6000` 真正返回 6000 字，且默认调用仍是 1200。
3. `session.mjs` 直接复用 `readPageContext`（它是纯函数模块，可 import 或经 deps 注入），删除 `readActivePage` 内的 `executeJavaScript` 复制代码；把 `{ ok, title, url, text }` 映射回现有消息拼装逻辑。
4. 保持「无活动页 / 空白页」语义：读取失败仍走现有的「当前没有打开的网页」提示分支，不要变成空字符串硬发。
5. 把 `PAGE_TEXT_LIMIT` 作为唯一常量导出，供 `check-store-metadata.mjs` 与政策文案对齐（与缺口 1 联动）。

**验收**：`agent:check`、`aichat:check`、`npm test` 全过；真实 mock 页读取长度符合上限。

---

## 实施顺序

1. **缺口 4**（统一口径与上限）— 先做，避免政策写错数字。
2. **缺口 1**（按最终口径改政策 / 元数据 / 门禁 / 公开页）— 与 4 同批完成，解除商店提交阻塞。
3. **缺口 3**（模式互斥）— 独立小改动。
4. **缺口 2**（多窗口隔离）— 最后一个做，改动面最大，需要真机两窗口验证。

## 总验收命令

```bash
npm run aichat:check
npm run agent:check
npm run store:meta:check
node scripts/build-privacy-site.mjs --check
npm run verify:all:fast
npm run app:check
node scripts/check-store-metadata.mjs --url https://tanxiangchen.github.io/mini-browser/privacy/
```

## 完成定义（DoD）

- [x] 政策中英双语、提交元数据、公开页与代码实际数据行为一致，`--url` 实测 0 WARN（本地产物一致；**线上 Pages 仍是旧版，需提交并推送后复验**）。
- [x] 两个窗口的 AI 对话互不串台，事件回发起窗口，关窗即清理会话。
- [x] 驾驶模式与聊天工作模式互斥，状态双向同步，对话模式不受影响。
- [x] 页面上下文只有一个读取实现，默认 1200 / 聊天 6000 的上限都有测试覆盖。
- [x] 上述六条验收命令全部通过，`main.mjs` 仍保持 `< 6400` 行（现有 6396 行；新增逻辑继续拆模块，未调高阈值）。

## 执行结果（2026-11-28）

| 缺口 | 实际改动 | 验收 |
|---|---|---|
| 4 | `readPageContext()` 返回处改用钳制后的 `limit`；`session.mjs` 删除重复读取并复用共享读取器，`PAGE_TEXT_LIMIT=6000` 唯一导出 | `agent:check` 59/59、`aichat:check` 新增上限测试 |
| 1 | 中英政策表格与 3.6 节新增「内置 AI 对话」；元数据 / 外部依赖披露同步；`check-store-metadata` 保留旧 1200 断言并新增 6000 / 内存态断言；重建公开页 | `store:meta:check` 30/30；`--url` 31/31，新增「线上与本地生成物不一致」WARN |
| 3 | `setWorkEnabled(true)` 检查 `agentEnabled` 并推 `notice`；驾驶模式状态事件触发 `disableActiveWork()`；UI 禁用工作模式按钮并订阅 `onAgentState` | 真机两种顺序均被挡住，反向自动关闭：`agentOn/blocked/autoOff=true` |
| 2 | 新增 `electron/aichat/windows.mjs`；session 改 `Map<windowNo>`；事件只回发起窗口；关窗清理；`assertTrustedSender` 改为信任任一已登记 UI 窗口（仍校验帧 URL） | 真机两窗口 `ids=1/2`、B 未收到 A 事件、`countAfter=countBefore` |

**剩余动作（需用户确认）**：改动未提交、未推送；提交推送后重跑 `node scripts/check-store-metadata.mjs --url https://tanxiangchen.github.io/mini-browser/privacy/` 应回到 0 WARN。
