# MiniBrowser D1 收尾验收：允许清单 / 逐次确认点 / 失败原因回显（2026-11-24）

> 结论口径：**通过 = 本机源码工作树 + 真实 Electron 启动的自检证据**。D1 改动**尚未打包**，
> 0.1.43 安装包是 D1 之前的产物，不含本轮确认点/失败分类。未安装新机、未签名、未部署、未提交。

---

## 0. 一句话结论

D1 收尾把桌面面板从「开发者演示」升级为**带允许清单、写操作逐次确认、失败可读回显**的最小可用控制面：
控制器自检 **24/24**、快检 **33/33**、完整门禁 **45/45**、`app:check` 真实 Electron 冒烟 PASS、
Prettier 全合规。D0-04 原有行为（默认关闭、白名单、审计脱敏、串行、可验证急停）逐条保持不改。

---

## 1. 本轮做了什么

### 1.1 允许清单可视化

- `controller.snapshot()` 新增 `actionList`：逐条给出 `action / app / label / mutating`，UI 照此渲染，**未列举的动作无法提交**。
- 面板新增「允许清单」区块：`notepad.roundtrip`（写操作·需确认）、`explorer.list`（只读）、`windows.snapshot`（只读）；`shell:run` 仍不在清单内。

### 1.2 逐次确认点

- 控制器新增 `requireConfirm`（主进程显式开启，默认 false 以兼容 D0-04 自检）。
- 写操作（`mutating:true`，即记事本闭环）提交后先进入 `pending`，**不直接执行**；只有 `confirm({id, approve:true})` 才入队。
- 安全细节：
  - `approve` 必须严格为 `true`（`!!approve` 在 preload 侧强制布尔）；`id` 必须精确匹配当前 pending，否则整项丢弃。
  - pending 的 `target` 只保留脱敏形态（`<N字符:…>`），**原始正文/路径绝不进 snapshot**。
  - 已有 pending 时再提交写操作直接拒绝（防堆叠确认）。
  - 急停 / 关闭开关都会清空 pending，恢复后须**重新提交并重新确认**。
  - 确认 id 与执行 id 保持一致，审计可追「用户确认的那一条 = 实际执行的那一条」。
- 主进程新增 2 条受守卫 IPC：`desktop:confirm` / `desktop:reject`，均走 `registerUiHandler`（可信帧守卫），
  加上原有 6 条共 **8 条**；preload 暴露 `desktopConfirm` / `desktopReject`。
- 只读动作（窗口快照、资源管理器列表）**免确认**直接执行，但同样逐步写审计。

### 1.3 失败原因回显

- 新增 `classifyFailure()`：把错误归为固定枚举
  `window-not-found / stale-handle / permission / timeout / aborted / unknown`，附可读中文文案 `FAILURE_KINDS`。
- 执行失败时：`snapshot().lastResult` 带 `kind + message` 供面板显示；审计 `result` 写 `fail:CODE`，**字段数不变（仍 9 个键）**，原始正文仅经既有 `redact()` 处理后落盘。
- 面板新增结果条：成功/失败 + 动作 + 分类文案，只显示分类，不回显原始正文。

### 1.4 面板定位

标题由「桌面操作 · 开发者演示」改为「桌面操作 · 受控执行」，提示语说明允许清单、写操作确认、只读留审计、无任意命令执行。

---

## 2. 验证证据

| 命令 | 结果 | 说明 |
|---|---|---|
| `npm run desktop:controller` | **24/24 PASS** | D0-04 原 11 项 + D1 允许清单/确认/拒绝/失败分类/源码接线共 13 项 |
| `npm run verify:all:fast` | **33/33 PASS** | 快检全绿，无回归 |
| `npm run verify:all` | **45/45 PASS** | 完整门禁（含真实窗口桌面闭环）全绿 |
| `npm run app:check` | **PASS** | 真实 Electron 启动 + UI/主进程安全对抗测试 |
| `npx prettier --check`（6 个改动文件） | PASS | app.js/app.css/main.mjs/preload.cjs/controller.mjs/自检脚本 |
| `node --check`（3 个 JS/MJS + preload CJS） | PASS | 语法 |

### 2.1 关键负例（自检逐条覆盖）

- 未确认前不执行（⑥b）；错误 id / `approve` 非 true 一律拒绝并丢弃（⑥c）。
- 被拒动作不执行（⑥f）；有待确认项时第二个写操作被拒（⑥g）。
- 急停丢弃 pending、恢复后须重新确认（⑥h）。
- 失败分类四类语法命中 + 审计写 `fail:window-not-found`（⑦ / ⑦b）。
- 源码接线：主进程 `requireConfirm` + 8 条受守卫 IPC、preload 强制布尔、UI 三区块（⑧a/b/c）。

---

## 3. 改动文件

- 修改：`electron/desktop/controller.mjs`、`electron/main.mjs`、`electron/preload.cjs`、`app.js`、`app.css`、`scripts/check-desktop-controller.mjs`。
- 新增验收文档：本文件。

---

## 4. 边界与未覆盖（如实说明）

- **D1 尚未打包**：0.1.43 安装包是 D1 前产物，`installed:desktop` 仍按旧包验证，本脚本的第 ⑧ 组只对源码静态核对，不对外谎称安装包具备确认点。要称「安装版可用」需重新打包（R-03 级动作，另做）。
- **确认点是"用户点按钮"级**：尚未接 AI/Agent 路径（模型输出→结构化动作意图→复用同一确认）。那一步是规划中「AI 接线」阶段，本轮未做。
- **未做 GUI 级急停录屏**：本轮仍以 AbortSignal 自检为可验证证据。
- **未做真实用户验证**：允许清单/确认文案是否易懂未做真人测试。
- 未安装新机、未签名、未部署、未提交；工作树里 R-01 两份文档与 README 修正仍保持原状，本轮未触碰。
