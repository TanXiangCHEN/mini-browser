# MiniBrowser AI 驾驶端真机对照验收报告（P0 递归 iframe + P1 就绪检测）

日期：2026-12-14
版本：安装版 **0.1.184**（`release/MiniBrowser-0.1.184-20261214123658-nsis.exe`）
结论：**10/10 PASS**，真机 Electron 确认 P0/P1 全部生效。

## 1. 目的

0.1.184 已装入 P0（页面助手 v2 递归同源 iframe）与 P1（`wait until` 条件式就绪检测），但此前只有 vm/mock 级自检，真机 `capturePage` + CDP 链路未验证。本次在真机 Electron 里跑「同页对照」，证明修复确实生效，**不回退版本、不改运行时源码**。

## 2. 对照设计

脚本自建本地 HTTP 服务（随机端口、同源），提供 fixture：

- 顶层 `index.html`：外壳，课程信息 + 右侧 `<iframe src="survey.html">`，本身不含题目。
- 帧内 `survey.html`：题目写在 `<script>` 数组里，**延迟 2500ms** 才 `innerHTML` 渲染成 5 道单选题（21 个可点元素）。模拟评教系统「外壳先到、题目异步填充」。

四组对照（关键设计：用**可点元素数 n**而非正文关键字做就绪信号——关键字会提前命中 `<script>` 源码，不可靠）：

| 组 | 验证点 | 对照方式 |
|---|---|---|
| 0 | 就绪信号 | goto 后 n=0；`wait until {nodes:15}` 等到 n=21 |
| 1 | P0 读取 | AX 模式（仅主帧）看不到 iframe 单选框；默认数字 ref 递归 → `f1:N` + `read` 带 `[f1]` |
| 2 | P1 就绪 | 固定 sleep 600ms → n=0 读不到；`wait until` → ready=true 读得到 |
| 3 | P0 点击 | 按 `f1:1` ref 点帧内单选框 → 命中 `frame=f1` |

前置条件：浏览器工具栏点 🤖 开启 AI 驾驶模式（安全红线，只能人点）；脚本读 `%APPDATA%/omnibox-queryparser/agent-bridge.json` 的令牌，走 `POST /act?verbose=1`。

## 3. 实测结果（全部真机）

```
[对照 0] 刚 goto：n=0 frames=2  ✓
          wait until {nodes:15}：ready=true n=21 waited=2495ms  ✓
[对照 1] AX 模式：节点=2，看不到单选框  ✓
          observe：n=21 frames=2 含 f1:=true  ✓
          read：frames=2 长度=396，带 [f1] 且含题目文本  ✓
[对照 2] 固定等 600ms：n=0，读不到题目  ✓
          wait until：ready=true n=21 waited=2577ms  ✓
          就绪后 read：含题目  ✓
[对照 3] observe 给出 ref=f1:1  ✓
          click 帧内 ref：frame=f1 name=a  ✓
===== 10/10 PASS =====
```

结果落盘：`.tmp/agent-drive-contrast.json`。

## 4. 排查记录（第一版 4/9 → 修正后 10/10）

第一版对照脚本自身有两处断言缺陷，**不是产品 bug**：

1. 就绪关键字用了正文里的「老师讲解」，但该短语写在 `survey.html` 的 `<script>` 源码数组中，`body.innerText` 会包含 script 文本 → `hasText` 在题目渲染前就命中，`wait until` 假就绪。改用 `nodes` 数量作为确定性信号后消失。
2. `wait until` 传了 `stable:2`，但 HUD 每步把「第 N 步」文本 `appendChild` 到顶层 body（`hud.mjs:69`），落在 `probe` 指纹 `bodyText().slice(0,200)` 范围内 → 指纹每步都变，`stable(37/2)` 永远不满足（第一版 `why=timeout:stable(37/2)`）。改用默认 `stable=1` 后 422ms 就绪。

这两条已写进对照脚本头部注释，作为「信号选取」的拦网经验。

## 5. 边界与已知取舍（如实说明）

- **`mode:'ax'` 仍只覆盖主帧**：AX 走共用 CDP 通道，本次递归只在数字 ref 通道。评教场景用默认 `observe` 即可拿到帧内题目，无需 AX。
- **`stable>=2` 在真机不可靠**：HUD 步骤号污染指纹，属既有设计取舍，不在本次修复范围；AI 高置信就绪判定应优先用 `nodes` / `text` / `selector` 条件，`stable` 仅作辅助。
- **跨域 iframe 不穿透**：`collectFrames` 遇 `contentDocument` 不可读会计数跳过（`crossOrigin`），不静默当空页。
- 本次未改运行时源码（`app.js`/`electron/**` 零改动），只新增测试资产：`scripts/agent-drive-contrast.mjs`、`demo/agent-contrast/{index,survey}.html`、`package.json` 加脚本入口 `agent:drive:contrast`（**不进** `verify:all:fast`，因需真机 + 人工开桥）。

## 6. 复现

1. 浏览器工具栏点 🤖 开启 AI 驾驶模式；
2. `npm run agent:drive:contrast`（或 `node scripts/agent-drive-contrast.mjs`）；
3. 看控制台对照表，结果写 `.tmp/agent-drive-contrast.json`；脚本自建/关闭 fixture 服务，不改用户当前浏览状态之外的设置（会导航当前标签页到 fixture）。

## 7. 交付清单

- 新增 `scripts/agent-drive-contrast.mjs`（对照脚本，含本地 fixture server + 桥客户端 + 10 组断言）
- 新增 `demo/agent-contrast/index.html`、`demo/agent-contrast/survey.html`（同源异步 iframe fixture）
- 改 `package.json`（+1 脚本入口，不进门禁）
- 未提交、未打包、未安装（本轮为验证资产，运行时源码零改动）
