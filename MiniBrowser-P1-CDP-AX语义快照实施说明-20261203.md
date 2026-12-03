# P1 · CDP AX 语义快照实施说明（2026-12-03）

## 一句话结论

把 AI 驾驶模式的 `observe`/`snapshot` 升级为「数字 ref + 角色 ref」双模式：`mode:"ax"` 走 `Accessibility.getFullAXTree` 生成 `e1/e2` 角色编号，`eN` 的点击/输入经 CDP `DOM.resolveNode` + `Runtime.callFunctionOn` 落到真实 DOM。数字 ref 路径一行未改，完全兼容。**主进程 `main.mjs` 零新增，行数保持 6057/6157。**

## 为什么通道选 `wc.debugger`，不是 `kernelServer`

复刻分析里写的是「在 kernelServer.mjs 现有 CDP 连接上调用 getFullAXTree」。核对后发现这是通道错位：

- AI 驾驶模式操作的是 Electron `WebContentsView`（`actions.mjs` 的 `activeWc()` → `wc.executeJavaScript` 注入页面助手），不是 headless 内核子进程的页面；
- 因此 AX 树必须来自**同一个 `wc` 的 `debugger`**；
- 隐私反指纹模块（`electron/privacy/engine.mjs:603,620`）也 attach 了这条通道。AX 层先 `isAttached()` 再决定 attach，**绝不 detach**——谁 detach 谁就打断对方的注入。

## 改动清单

| 文件 | 改动 |
|---|---|
| `electron/agent/ax.mjs`（新增） | AX 解析 `parseAxTree`、紧凑格式 `formatAxObserve`、会话 `createAxSession`、真机接线 `createAxFromWc`。零 Electron import，可纯 Node 自检。 |
| `electron/agent/actions.mjs` | `targetOf` 保留 `eN` 字符串；`snapshot`/`observe` 的 `mode:"ax"` 分流；`click`/`type` 按 ref 类型分流到 AX 会话；按 `wc` 缓存会话，支持 `deps.axSession` 注入假会话。 |
| `electron/agent/failure.mjs` | 新增 `AX_UNAVAILABLE`（retry=false，hint 退回数字 `observe`）、`AX_STALE`（retry=true，hint `observe(mode=ax)`）。后续 P2 统一分类时，`AX_STALE` 与 `PICK_OCCLUDED` / `VIEW_CHANGED` 一并纳入 `RESNAPSHOT_CODES` 语义族，`recoverFrom()` 输出 `resnapshot:true`。 |
| `electron/agent/language.mjs` | 动作字典补 `mode` 参数、compact 签名、人话描述；`ACTION_NAMES` 不变（没有新增顶层动作）。 |
| `test/agentAx.test.ts`（新增） | 11 个 vitest 用例：解析过滤、密码脱敏（含真机形态）、limit/more、isAxRef、targetOf 兼容、导航失效、点击/输入命令链、失败分类、动作层双模式分流。 |
| `scripts/check-agent.mjs` | 4 项门禁断言（目标解析含 AX、解析层、失败分类、会话层闭环）。 |
| `scripts/agent-ax-e2e-child.mjs`（新增） | 真机 Electron 子进程：真实 `wc.debugger` → `getFullAXTree` → `eN` click/type → `executeJavaScript` 回读 → 导航 stale → 新页恢复。页面为隔离临时 file:// 页，不加载项目 main.mjs、不开启 agent bridge。 |
| `scripts/check-agent-ax-e2e.mjs`（新增） | 真机冒烟驱动 + 9 项判据；npm script `agent:ax:e2e`。刻意不进 `verify:all:fast`（那条链无 GUI）。 |

## 调用示例

```jsonc
// 1) 语义快照（紧凑）
{"action":"observe","mode":"ax","limit":30}
// → {"mode":"ax","n":3,"i":"e1 button 登录|e2 textbox 搜索|e3 textbox 密码框 !","items":[...]}

// 2) 用角色 ref 点击 / 输入
{"action":"click","ref":"e1"}
{"action":"type","ref":"e2","value":"关键词"}

// 3) 旧用法零改动
{"action":"observe","limit":30}   // 数字 ref
{"action":"click","ref":3}        // 仍走页面助手
```

批量 `steps[]` 同样可用；`mode:"ax"` 的结果因 `observe`/`snapshot` 在 `DATA_ACTIONS` 里，会原样回给 AI（不只是一句摘要）。

## 安全边界（沿用既有，不放宽）

1. AX 点击/输入仍走动作层同一条审计链，没有新增独立执行入口；
2. 密码框只标 `sensitive`，`type` 回显固定为 `••••••`，CDP 命令参数里的原文不进时间线。**真机补强**：Chromium CDP 的 AX 节点对 `<input type=password>` 并不暴露 `password` 属性（Electron 45 实测 properties 只有 focusable/editable/settable/…），因此再加「节点 HTML `type=password` + 可见名称密码关键词」双兜底——宁可多掩码，不可回显；
3. 导航后缓存按 URL 失效，旧 `eN` 报 `AX_STALE` 并给出可执行的下一步（`observe(mode:'ax')`），绝不静默点错元素；它与 P2 的 `PICK_OCCLUDED` / `VIEW_CHANGED` 同属「重新取快照即可恢复」语义族；
4. `AX_UNAVAILABLE` 时退回数字 ref 路径，不阻塞驾驶模式；
5. 不碰 `shell:run`、不碰桌面能力、不碰确认闸。

## 验证结果

- `npx vitest run test/agentAx.test.ts`：**11/11 PASS**
- `npm run agent:check`：**64/64 PASS**（含本轮 4 项新断言）
- `npx eslint`：0 error（6 warning 均为既有）
- `npx prettier --check`：改动文件全部通过
- `npm run verify:all:fast`：**57/57 ALL_GREEN**（首轮 56/57 因缺 `electron/agent/*.d.mts` 触发 TS7016，补齐声明后复跑转绿；真机补强后再次复跑仍全绿）

### 真机 CDP 冒烟（2026-12-03 · Electron 45.3.2 / Chromium）

`npm run agent:ax:e2e` → **9/9 PASS**，子进程 rc=0。实测记录：

```
AX 紧凑快照：e1 button 登录|e2 textbox 搜索|e3 textbox 密码框 !（共 3 项）
click(e1) → 回读 out=clicked:登录
type(e2) → 回读 value=关键词
导航后 resolve(e1) → AX_STALE
页面 2 AX 快照：e1 button 第二页按钮|e2 textbox 搜索|e3 textbox 密码框 !
debugger：attachedBefore=false → attachedAfter=true（懒 attach，复用后不 detach）
```

判据：`axTreeReadable / roleRefGenerated / compactHasRoleName / passwordMasked / clickRoundTrip / typeRoundTrip / staleAfterNavigation / sessionRecovered / debuggerReused` 全 true。

**冒烟中发现并修掉的真机缺陷**：Chromium AX 不暴露密码属性，密码框首轮输出为 `textbox 密码框`（缺 `!`）。已在 `ax.mjs` 的 `isPassword` 加 HTML type + 名称关键词兜底，并补单测；复跑转绿。`debuggerReused=false` 那次是验收脚本断言时序写错（懒 attach 前取值），不是产品缺陷。

**未做 / 边界（必须如实声明）**：

- 真机闭环在隔离的 `file://` 测试页上验收，**跨域 iframe / 复杂站点（需登录、动态 SPA）未测**；
- 真机跑的是独立 Electron 子进程，未加载项目 `main.mjs`、未开启 agent bridge——所以「桥 → 动作层 → AX」整链的真机联调尚未做；
- 安装版仍是 0.1.119，本轮未打包、未发布；
- P2 视觉兜底（截图标注 → 模型选点 → 坐标点击）尚未开始。

## 下一步（P2 预备）

真机 CDP 验收已通过，P2 可启动。取帧通道以 P2 真机验证结论为准：**真实驾驶模式用 `wc.capturePage()`，`Page.screencastFrame` 是 headless 内核通道、此处不可用**；坐标点击走 `wc.debugger` 的 `Input.dispatchMouseEvent`，失败分类沿用现有 `err` 码体系；验收口径仍是完整闭环而非只看 `ok:true`。
