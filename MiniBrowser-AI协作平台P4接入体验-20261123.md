# MiniBrowser · 本地 AI 协作平台 P4 交付说明（2026-11-23）

> 范围：P4「接入体验」——端口自动发现、envAllowlist UI 入口、多 Agent 长稳联调。
> 状态：源码已实施并全部自检通过，**未打包、未部署、未签名**。

---

## 1. 端口自动发现（补齐 P2 欠账）

### 之前的问题

桥写死 `127.0.0.1:17861`。这个端口被别的实例占住时（上次没退干净、用户开了第二个窗口），
`listen` 直接抛 `EADDRINUSE`，「开启协作」失败；同时 MCP 侧把 `URL_BASE` 定义为 `const`，
只在启动那一次读连接信息文件，浏览器换端口后整条 MCP 通道静默失效——表现为「工具能调，但全失败」。

### 现在的行为

| 层 | 行为 |
|---|---|
| 桥 `hub.mjs` | 17861 被占（仅 `EADDRINUSE`）时退回系统分配的空闲端口；`portFallback:true` 标记，`port` 写实际端口 |
| 连接信息文件 | 新增 `port` / `defaultPort` / `portFallback` 字段，`baseUrl` 始终是实际地址 |
| UI 状态卡 | 回退时显示「默认端口 17861 已被占用，本次改用 54321；外部 Agent 会自动从连接信息文件读到新端口」 |
| 「复制接入信息」 | 服务地址行下方追加一行回退说明，提醒不要写死端口 |
| MCP `mcp-server.mjs` | `URL_BASE` 改为可变；请求连接层失败时重读连接信息文件、改连新端口并重试一次；SSE `/events` 同规则 |
| 地址发现规则 | 抽到 `electron/roundtable/discovery.mjs`，mcp-server 与自检共用；多目录都有文件时取 `updatedAt` 最新那份 |

两个刻意的边界：

- **显式配了 `MB_RT_URL` 就不自动改**。用户明确指定地址时静默改连会让问题更难查。
- **端口能自动重连，令牌不能**。桥重新开启会重新签发令牌；换端口后如果拿到 401，如实报给调用方，不反复重试。
- `fallbackPort:false` 可关掉回退，供「端口必须确定」的自动化环境使用。

---

## 2. envAllowlist UI 入口

### 之前的问题

P0 把 CLI 子进程的环境变量收窄成白名单，但配置只能手改存档：用户在 UI 里加一个「命令行智能体」，
它读不到自己的 `ANTHROPIC_API_KEY`，也没有任何地方能补。

### 现在

CLI 嘉宾卡新增一行：

```
额外环境变量（空格或逗号分隔）
[例如：ANTHROPIC_API_KEY OPENAI_BASE_URL]
子进程只继承系统基础变量（PATH / HOME / TEMP 等）。要让它读到你自己的 Key 或代理设置，
必须在这里显式列出变量名；NODE_OPTIONS 这类能改变启动行为的变量会被忽略。
```

- 只出现在 `adapter === 'cli'` 的卡片上，mock / 模型 / 桥接嘉宾不显示（避免误以为通用）。
- 输入框走既有的 `data-field` + `onchange` 保存链路，空格或逗号分词后写回配置。
- 内核侧 `cleanEnvAllowlist()` 统一清洗：大写归一、去重、只留 `^[A-Z_][A-Z0-9_]*$`、上限 32 项；
  `NODE_OPTIONS` / `NODE_REPL_EXTERNAL_MODULE` / `ELECTRON_RUN_AS_NODE` / `LD_PRELOAD` /
  `LD_LIBRARY_PATH` / `DYLD_INSERT_LIBRARIES` / `PYTHONSTARTUP` / `PYTHONPATH` / `BASH_ENV` 一律丢弃。

---

## 3. 多 Agent 长稳联调

新增 `npm run roundtable:long`（`scripts/check-roundtable-long.mjs`），默认 6 Agent × 20 秒，
`RT_LONG_SECONDS` / `RT_LONG_AGENTS` 可调。与 `roundtable:e2e` 的分工：e2e 走通一遍业务链路，
long 压「并发 + 时间」下的稳定性。

| 组 | 断言 |
|---|---|
| ① 并发入群 | N 个 Agent 同时 `/join`，成员表一个都不能少 |
| ② 并发汇报 × 幂等 | 每批 N 条 `/report` + 同键重试，逐 Agent 对账「应答数 == 落库数」，重试必须全部 `duplicate` |
| ③ 暂停恢复 × 轮次 | Agent 从 SSE 收到 `turn` 自行应答；中途 pause/resume，暂停期连读 10 次状态稳定，结束零「等待超时」 |
| ④ SSE 长连 | 整场只开一条流，断言断线 0 次，且收到 `turn` 等事件 |
| ⑤ 停桥重开 | 关桥换端口重开，消息数与成员数不丢 |
| ⑥ 资源边界 | 存档 < 40 MB、状态快照 < 2 MB、快照消息 ≤ 200 条 |

实测一次结果：

```
✓ ① 并发入群 6 个 Agent 全部在位
✓ ② 并发汇报 198 条 · 幂等重试全部判重 · 失败 0（33 批 × 6 Agent）
✓ ③ 暂停 / 恢复 × 轮次：暂停期 10 次读状态稳定，13 次轮次通知全部应答，落库 12 条、零超时
✓ ④ SSE 长连 20 秒不断线 · 231 个事件 · 7 种
✓ ⑤ 停桥重开：15 条消息 / 6 位成员完整保留
✓ ⑥ 资源边界：存档 116 KB · 状态快照 6 KB · 快照消息 15 条
```

已接入 `verify-all.mjs`，标 `slow:true`（`verify:all:fast` 跳过，全量 `verify:all` 会跑）。

---

## 4. 顺带修掉的交付缺陷：安装版打开项目群会崩

### 根因

`electron/roundtable/store.mjs` 在运行期 `import Database from "better-sqlite3"`，
而 `electron-builder.yml` 用 `!node_modules/**` 排除了整个 node_modules（主进程是按
「零 npm 运行依赖」设计的，`check-security.mjs` 也把这条当成硬门禁）。

结果：源码模式正常（node_modules 在），**安装版一打开项目群就 `ERR_MODULE_NOT_FOUND`**。
门禁没拦住是因为那条断言只扫 `electron/main.mjs` 一个文件。

### 修法

新增 `electron/roundtable/sqlite.mjs` 适配层：

- 优先用 Electron 45 / Node 24 自带的 `node:sqlite`（`DatabaseSync`）；
- 缺失时才通过 `createRequire` 回退到 `better-sqlite3`（浏览器模式下开发机）；
- 统一 `pragma / exec / prepare / close` 与手写 `transaction`，`store.mjs` 只改导入一行。

用 `createRequire` 而不是静态 import，是为了不把原生模块写进依赖图——否则打包扫描仍会判缺失。

### 门禁扩面

`check-security.mjs` 的「主进程零 npm 运行依赖」改为递归扫 `electron/**`，报错时列出「文件 → 模块」。
**反向验证**：往 store.mjs 注入 `import Database from "better-sqlite3"`，门禁立刻 FAIL；还原后 PASS。

---

## 5. 验证清单

| 项 | 结果 |
|---|---|
| `npm run roundtable:check` | 全绿（15 个测试组 / 17 条 ✓，含 P4 组 5 项新断言） |
| `npm run roundtable:e2e` | 全绿（8 步全链路） |
| `npm run roundtable:long` | 全绿（6 Agent · 20s · 198 汇报 · SSE 零断线） |
| `npm run app:check` | PASS；圆桌面板渲染 OK，新增 4 项 P4 断言 |
| `npm run security:check` | 14 PASS / 3 WARN / 0 FAIL |
| `npm run build:check` | 0 FAIL（仅有上游 Electron 可升级的既有 WARN） |
| Electron 运行时取证 | `node:sqlite` 打开 WAL、写消息、幂等读写、投影自检全 OK |
| `npm run verify:all:fast` | 19/32；失败 13 项与 P0–P3 基线完全一致，圆桌三项全 PASS |

`app:check` 里另修了一处**过时断言**：面板标签数原本写死 `tabs === 2`，但 P2 已经加了
「任务看板」成为第三个标签，这条断言只是在 P2 之后没被跑到。现改为 3。

---

## 6. 已知边界

1. 端口回退后旧端口的连接会断。MCP 会自动重读连接信息文件；**自己写 HTTP 脚本的 Agent 要自己读** `roundtable-hub.json` 的 `baseUrl`。
2. 令牌不随端口迁移：桥每次重新开启都会换令牌，需要用户重新「复制接入信息」。
3. `node:sqlite` 与 `better-sqlite3` 在极端并发下的锁行为未做对比压测；当前 WAL + `busy_timeout=5000` 在 6 Agent 压测下无失败。
4. `envAllowlist` 的拒绝名单是「已知危险键」而非完备集合；放行任意自定义键仍存在环境注入面，属显式授权行为。
5. 长稳压测默认 20 秒，不覆盖小时级 soak；需要时可调 `RT_LONG_SECONDS`。
6. 本轮未打包、未部署、未签名。`electron/version-meta.json` 仍是 buildSeq 41（0.1.41）。

---

## 7. 改动文件

| 文件 | 类型 | 说明 |
|---|---|---|
| `electron/roundtable/discovery.mjs` | 新增 | 连接信息发现（目录优先级 / 最新写入 / 关闭即退回默认） |
| `electron/roundtable/sqlite.mjs` | 新增 | SQLite 后端适配（node:sqlite 优先，better-sqlite3 兜底） |
| `scripts/check-roundtable-long.mjs` | 新增 | 多 Agent 长稳压测门禁 |
| `electron/roundtable/hub.mjs` | 改 | 端口回退、`port/defaultPort/portFallback` 快照与落盘 |
| `electron/roundtable/store.mjs` | 改 | 改用 `openDatabase()`，去掉原生模块静态依赖 |
| `electron/roundtable/mcp-server.mjs` | 改 | 可变 `URL_BASE` + `hubFetch()` 重新发现 |
| `electron/roundtable/engine.mjs` | 改 | `cleanEnvAllowlist()`，hub 端口字段进快照，接入信息带回退说明 |
| `app.js` | 改 | CLI 嘉宾卡 envAllowlist 输入框与分词保存，状态卡端口回退提示 |
| `electron/main.mjs` | 改 | `app:check` 新增 4 项 P4 UI 断言，修正过时的 tabs 断言 |
| `scripts/check-roundtable.mjs` | 改 | 新增 `testP4AccessExperience` 组 |
| `scripts/check-security.mjs` | 改 | 零 npm 依赖门禁从单文件扩到 `electron/**` |
| `scripts/verify-all.mjs` | 改 | 纳入 `roundtable:long` |
| `package.json` | 改 | 新增 `roundtable:long` 脚本 |
| `electron/README.md`、`AI工作项目群-接入说明（发给AI）.md`（两份）、`MCP协议规范.md` | 改 | 端口不固定、令牌不随端口迁移、envAllowlist、长稳门禁 |
