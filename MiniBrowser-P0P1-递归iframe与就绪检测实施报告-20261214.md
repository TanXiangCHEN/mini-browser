# MiniBrowser P0 + P1 实施报告 · 递归 iframe 与条件式就绪检测

日期：2026-12-14
范围：**只改 agent 模块（10 个文件），main.mjs 零改动，未打包、未安装、未提交**。
背景：评教系统截图里 AI 读到空壳。用户决定 P0 一起纳入、探针一次做成递归版本；P2 冻结不实施。

---

## 1. 做了什么

### P0 · 页面助手一次递归同源 iframe（`electron/agent/page.mjs`，v1 → v2）

| 能力 | 实现 |
|---|---|
| 帧枚举 | `collectFrames()` DFS 递归，深度上限 6、帧上限 24、节点上限 3000；只对 `tagName === 'IFRAME'` 且 `contentDocument` 可读的同源帧下钻，跨域帧计数跳过不静默 |
| ref 编码 | 主帧元素仍是纯数字 `1/2/3`（旧调用零改动）；帧内元素 `f1:2`、`f1.f2:3`，字符串形态不被 `Number()` 吃掉 |
| 全通道穿透 | `snapshot/observe/read/probe/find/highlight/click/type/clearMarks` 全部遍历所有帧；`read` 帧内文本带 `[f1]` 前缀；`resolve` 按数字 / `fN:M` / selector / text 路由 |
| 视觉回读 | `vision.mjs` 的 `HIT_SCRIPT` 命中 `<iframe>` 后按 rect 换算到 `contentDocument` 再 `elementFromPoint`；`PROBE_SCRIPT` 纳入帧内文本指纹 |
| 失效防护 | `actions.mjs` 的 `inject()` 与 `page.mjs` 幂等判定同步升 v2（不升会让旧页面的新函数变 `undefined`）；`hud.mjs` 另一命名空间不动 |

### P1 · 条件式就绪检测（`wait until`）

- `wait` 新增 `until: {nodes:N, text:'关键字', selector:'..', stable:K, networkIdle:true}`，AND 关系；纯函数 `readyReason()` / `isStable()` 便于单测。
- 判定快照带正文指纹 `probe.h`（url+title+节点数+各帧正文前 200 字 hash），解决"元素数不变但文字异步填充"的误判；错误文案 `err` 不进指纹，单独作 `blocked` 返回（避免倒计时类错误永远不稳定）。
- `networkIdle` 走注入脚本 hook 的 `fetch` / `XMLHttpRequest` 在途计数器，**不碰 CDP Network 域**（该通道已被 AX 与隐私反指纹共用，抢它会打断对方）。
- 返回结构化现状：`{ok, ready, n, waited, why, probe, blocked, frames, crossOrigin}`。**超时是 `ok:true` + `ready:false`**，AI 看 `ready` 而不是 `ok`。
- `NOT_READY` 的 hint 从盲目 `wait 1200ms` 升级为 `{action:'wait', ms:5000, until:{nodes:5,stable:2}}`。
- `IN_FRAME` hint 从"停手"改为 `observe` 重取；`retry:false` 硬断言保持。

### 文档与策略

- `AGENTS.md`：能力清单补帧内 ref / read 帧前缀 / wait until；标准工作流插入"异步渲染先 wait ready"；常见陷阱表把 iframe 从"停手"改为"同源直接点 fN:M"；失败码表 hint 同步；**四个实测数字 1982/1504/6558/2345 原样保留**。
- `language.mjs`：`ACTION_SIGS.wait` 从 `wait([ms|selector])` 改为 `wait([ms|selector|until])`（**+6 字节，compact 608 → 614 < 620 上限**）；补 wait 的 params/note 与人话分支。
- compact 规则**一条未加**——12 字节余量经不起新增规则。

---

## 2. 验证结果（严格区分实测与未测）

### 已实测通过

| 验证 | 结果 |
|---|---|
| `agent:check`（含新增 4 条断言） | **72/72 ALL_GREEN** |
| 递归 iframe vm 断言 | 帧内 ref / read / probe / click 穿透通过；跨域帧正确计数跳过 |
| `p1:check` 接线 | 37/37 通过 |
| `typecheck` | 0 error（补了 `actions.d.mts` 新方法声明与 `page.d.mts`） |
| 相关单测 4 文件 | **38/38**（agentReady 11 + 既有 agent 27） |
| compact 字节 | 614 / 620，动作名全覆盖断言通过 |
| 全量 vitest | 983/984（唯一失败与本改动无关，见下） |

### 未验证（如实说明）

- **真机 Electron 端到端未做**：agent bridge 的 AI 驾驶模式只能由人在工具栏点 🤖 开启（安全红线，AI 不能自开），本次未做真机 iframe 页面点击与异步渲染对照。vm 级闭环已覆盖，但真机 `capturePage` + CDP 坐标点击链路未跑。
- 未打包、未安装、未提交、未 push。

### 与本改动无关的既有红灯（工作区并行改动）

`verify:all:fast` 65/70，5 项失败均非本次引入：

| 失败项 | 根因 | 与本次关系 |
|---|---|---|
| `test`（983/984） | `mainSplitContract.test.ts` 读不到 `MiniBrowser-方向决策-主进程行数契约S0-1-20261201.md`（该文档已被删除） | 无关，未碰 main.mjs / 该文档 |
| `ui:tokens:check`（169/172） | 207 处硬编码字号、151 处圆角、backdrop-filter 违规——29 主题视觉并行改动 | 无关，未碰 app.css/index.html |
| `aichat:check`（240/241） | 起始页模式切换淡出 opacity 清理 | 无关，未碰 aichat |
| `cli:check`（105/106） | CLI-Anything 并行改动 | 无关 |
| 由以上派生的 typecheck 显示 | 我首次新增测试时确实引入过 TS 错误，**已通过补 `.d.mts` 修复，现在 typecheck 0 error** | 已解决 |

---

## 3. 改动文件清单（10 个）

```
electron/agent/page.mjs          v2 递归 iframe + 就绪探针（核心）
electron/agent/actions.mjs       inject 升 v2 / 帧内 ref / wait until
electron/agent/vision.mjs        HIT_SCRIPT 帧内下钻 + PROBE 帧文本
electron/agent/failure.mjs       NOT_READY / IN_FRAME 语义
electron/agent/language.mjs      wait 签名 + 人话 + params
electron/agent/AGENTS.md         文档策略同步
scripts/check-agent.mjs          +4 断言
test/agentReady.test.ts          新增 11 测试
electron/agent/actions.d.mts     +2 方法声明
electron/agent/page.d.mts        新增类型声明
```

`electron/main.mjs` 零改动，符合行数棘轮契约。

---

## 4. 边界与风险

- **跨域 iframe 仍不可读**：浏览器同源策略，`contentDocument` 抛 SecurityError，助手明确计数为 `crossOrigin`，AI 应 `say` 请人工处理。评教系统若是同域 iframe（常见），本次即可读到题目。
- **AX 语义模式（`mode:'ax'`）仍只覆盖主帧**：本次递归做在数字 ref 通道（页面助手），AX 通道走 `getFullAXTree` 的 CDP 路径未改——它已是共用通道，新增帧路由会引入 sessionId 复杂度。评教场景用默认 `observe`（数字 ref）即可拿到帧内题目。
- **助手升级需要页面刷新**：v1 页面里 `v === 2` 检查不通过会重新注入 v2，无需手动刷新；旧 `data-mb-agent-ref` 标记会在下次 `snapshot` 覆盖。

---

## 5. 下一步

1. 若要真机验收：请本人在浏览器工具栏点 🤖 开启 AI 驾驶模式，我可跑 fixture 对照（空壳 → `wait until` → 帧内题目 → `click('f1:2')`）。
2. 若要交付：按既有流程打包安装（当前安装版 0.1.182，本次改动尚未打包）。
3. P2 保持冻结，等 P0/P1 真机通过后另评估 compact 预算重构。
