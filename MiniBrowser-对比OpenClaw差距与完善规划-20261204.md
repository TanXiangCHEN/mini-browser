# MiniBrowser 对比 OpenClaw 差距与完善规划

> 日期：2026-12-04
> 基线：源码 HEAD `13a62ea` / 安装版 **0.1.120**（P1 AX + P2 视觉已进包，**P3 只读 Shell 未打包**）
> 对比对象：本机 `openclaw@2026.3.13`（`E:\OpenClaw\npm_packages\node_modules\openclaw`）+ 官方文档
> 方式：只读核对双方源码与文档清单，未改任何产品代码、未打包、未推送
> 口径纪律：**源码存在 ≠ 已接线 ≠ 用户可用 ≠ 已验收**（沿用 12-02 规划）

---

## 0. 结论先行

两者不是同类产品的直接竞品。OpenClaw 是「常驻网关 + 多入口渠道的个人 AI 助手」，MiniBrowser 是「local-first 桌面浏览器 + AI 驾驶工作台」。渲染内核同源 Chromium，**真正的差距在 Chromium 之上的 Agent 能力层和工程化**，不在网页渲染。

差距分三类，不要混为一谈：

| 类别 | 项数 | 典型项 | 态度 |
|---|---|---|---|
| **已领先 / 持平** | 4 | 浏览器工具链、审批安全、学术工作台、隐私防护 | 产品叙事主轴，别重做 |
| **真差距** | 4 | 技能执行、模型 failover、长期记忆、自动化/远程 | 按阶段补，选性价比高的 |
| **结构性取舍** | 4 | 多渠道网关、云同步账号、扩展/DRM、Canvas/语音 | 定位不同，不建议正面追 |

**一句话判断**：最该做的不是"补齐 OpenClaw 的功能表"，而是 **① 把已做的 P3 打进安装版并推送代码；② 补技能执行、模型 failover、轻量长期记忆这三项能力**。这三项都在现有安全边界内、有现成底座可复用、可真机验收；多渠道/云同步/扩展生态是另一个量级的工程，追平等于换产品。

---

## 1. 差距分层总表（取证版）

### 1.1 已领先 / 持平 —— 不要重做

| 维度 | OpenClaw | MiniBrowser 现状（证据） | 判定 |
|---|---|---|---|
| 浏览器自动化 | Playwright + CDP + aria snapshot（`pw-ai-*.js`） | 自研 CDP AX 快照 `ax.mjs` + 视觉兜底 `vision.mjs`，零 Playwright 依赖；真机 9/9、安装版 11/11 | **持平且更轻** |
| 操作安全 | `exec-approvals.json` + 节点命令白名单 | `cli/gate.mjs` 确认闸 + 能力五级矩阵 + 桌面 `DESKTOP_ACTIONS` 白名单 + 急停审计 + 令牌只监听回环 | **领先**：边界更严 |
| 学术工作流 | 无对应物 | `electron/scholar/` 检索/馆藏/引文/轨迹/知网伴随三态全落地 | **领先**（差异化） |
| 隐私防护 | 无对应物 | 四档防护 + 反指纹 + 诱饵记录（`electron/privacy/`） | **领先** |
| 上下文压缩 | `concepts/compaction.md` | `session.mjs:33` 阈值 16 / 保留 8 / 摘要上限 1800，失败有兜底裁剪 | **持平** |
| 多 Agent | `multi-agent` / `subagents` / `agent-send` | `electron/roundtable/` 多 AI 圆桌 + MCP 接入 + SSE 订阅 | **形态不同**，协作可视化更强 |

### 1.2 真差距 —— 值得按阶段补

| 维度 | OpenClaw | MiniBrowser 现状 | 差距性质 |
|---|---|---|---|
| **技能生态** | 52 个 skills + `skill-creator` + ClawHub 分发，`SKILL.md` 可注入系统提示并调用工具 | `cli/bundled.mjs:123` 只**只读扫描** `SKILL.md` 的 name/description（标题截断），**不执行、不动态加载** | 有入口无执行，最小可补 |
| **模型 failover** | `concepts/model-failover.md`：多 provider、auth profile 轮换、失败回退 | `aichat/client.mjs` 单 endpoint 单 model，POST `/chat/completions`；无轮换无回退 | 单点故障，补成本中等 |
| **长期记忆** | `memory-core` + `memory-lancedb` 向量记忆，`concepts/memory.md` | 只有学术文献库 + 圆桌 SQLite 历史；**无通用跨会话记忆沉淀** | 会话压缩只保短期，真正差距 |
| **自动化** | `automation/cron-jobs.md` + heartbeat + hooks + webhook + gmail-pubsub | 无 cron、无定时触发、无 webhook（仅圆桌 SSE 心跳，非任务调度） | 毕设非必需，可选 |
| **远程/节点** | `nodes/` + `node.invoke` + Gateway WebSocket + Tailscale | 单实例本地；桥接只监听 `127.0.0.1:17860`；MCP 是 stdio 不是远程节点 | 安全取舍，暂不建议 |
| **发布卫生** | npm 发布 + CI + Docker + 多平台 | 未签名（既定决策）；`origin/main..HEAD` = **2 提交未推送**；P3 未进安装版 | **立即可做** |

### 1.3 结构性取舍 —— 不建议正面追

| 维度 | 说明 |
|---|---|
| 多渠道网关 | OpenClaw 接 20+ 渠道（WhatsApp/Telegram/Slack/飞书等）且 Gateway 常驻；MiniBrowser 的定位就是"浏览器即 AI 入口"，另起网关等于换产品 |
| 云同步与账号 | OpenClaw 多设备始终在线；MiniBrowser 是 local-first，同步后端默认 offline 是刻意设计，不是缺失 |
| 扩展生态 / DRM | Chrome 扩展与 Widevine CDM 受 Electron 官方二进制限制，需换 castlabs 构建；既有差距分析已定性为取舍 |
| Canvas / 语音 | OpenClaw 有实时 Canvas 与说话/聆听；MiniBrowser 是桌面浏览器形态，另有 Android 承载实验，形态不同 |

---

## 2. 完善规划（按优先级）

> 原则：每项都落在现有底座上，不新开执行入口、不放宽安全边界；每项都有真机验收口径。

### 阶段 0｜发布卫生（最优先，成本最低，今天就能做）

1. **推送 2 个未提交到远端的提交**
   - `origin/main..HEAD` = 2；常规 `git push` 在 `github.com:443` 常不通，用既有的 Git Database API 兜底方案
   - 验收：远端 HEAD 与本地一致，`git rev-list --count origin/main..HEAD` = 0
   - 属写操作，需用户明确授权
2. **打包 P3 进安装版**
   - 当前安装版 0.1.120 只含 P1/P2；P3（`13a62ea`）未打包
   - 按 0.1.120 的流程：`build:check` → 归档旧产物 → `npm run build` → 静默安装 → `installed:check` + `package:hash` + 真机 `cli:shell:e2e`
   - 验收：安装版 `version-meta.json` 回读新版本，包内 `runner.mjs` 含 `shell.*` 模板
3. **清理既存未提交改动**：MSIX 手册、`blocklist.json`、`version-meta.json`、`build-store.mjs`、验证报告等，逐项决定纳入或归档

### 阶段 1｜模型 failover（性价比最高的能力项）

- **落点**：`electron/aichat/client.mjs`（单 endpoint 请求）+ `aichat/config.mjs`（配置）+ `aichat/session.mjs`（调用点）
- **做法**：endpoint 从单值改为有序列表；网络错 / 5xx / 超时按序切换，成功即锁定当前档并记录到会话；auth 轮换参考 `roundtable/secrets.mjs` 的令牌处理方式
- **安全**：配置里 key 不回显、不写审计；切换事件只记 provider 名与原因
- **验收**：新增自检脚本模拟首个 endpoint 5xx → 自动切到备用并拿到回复；单 endpoint 配置行为完全不变（回归）
- **风险**：低，纯客户端改造；不改变 UI 与工具层

### 阶段 2｜技能系统（受控执行，复用 gate）

- **现状**：`cli/bundled.mjs` 只读扫描 `SKILL.md`，无执行
- **落点**：`electron/cli/bundled.mjs` + `registry.mjs` + `runner.mjs` + `gate.mjs`
- **做法**：把 `SKILL.md` 声明的技能映射到**固定模板 + 参数白名单**，走 CLI-Anything 现有的 `capabilityFor` → `security.classify` → `gate.submit` 链路；技能不能注册任意命令字符串，不执行 SKILL.md 里的脚本正文
- **边界**：与 P3 一致——技能只能调用已注册只读/受控模板；写操作逐次人工确认；这与 `shell:run` 任意命令不开放的决策不冲突
- **验收**：自检覆盖"技能可调用已注册模板"、未知技能拒绝、技能不得绕过 gate；`cli:check` 门禁扩展
- **风险**：中，但完全复用已验证的闸，不新增执行入口

### 阶段 3｜轻量长期记忆（local-first）

- **现状**：会话压缩只保短期，跨会话无沉淀
- **落点**：新建 `electron/memory/`（SQLite 复用 `roundtable/sqlite.mjs` 的模式），在 `aichat/session.mjs` 组装 system prompt 时注入
- **做法**：三类记忆——用户稳定偏好、项目事实、任务摘要；写入带来源与时间戳，可从 UI 审阅/删除；检索走本地关键词或已有向量能力，**零外发**
- **安全**：记忆不自动记录正文/Cookie/令牌；写入需标记来源，敏感字段沿用现有脱敏
- **验收**：跨会话注入自检 + 用户可删除验证；主进程行数棘轮契约注意——记忆模块独立成文件，不往 `main.mjs` 加行
- **风险**：中；毕设叙事价值高（"长期陪伴的本地助手"）

### 阶段 4（可选，视毕设时间）｜自动化与远程

- **cron/heartbeat**：若要做，做成"本地定时触发已注册受控动作"，不是任意命令调度；需 time budget 与防重复执行
- **远程节点**：当前桥接刻意只监听回环；若要跨设备，必须重做认证/配对/加密，属于另一个安全设计，**不建议在毕设阶段开**
- 依总规划的"赛后范围切线"：时间不足时保留前 3 阶段即可

---

## 3. 明确不做（维持既定口径）

| 项 | 理由 |
|---|---|
| `shell:run` 任意命令 | D0-03 已决策撤下；探针证明拆四道闸会让 mutating 判定崩塌，确认闸形同虚设；参赛材料不得称"三应用闭环" |
| 多渠道网关 / 云同步 | 产品定位不同，追平等于换产品 |
| Chrome 扩展 / Widevine DRM | Electron 官方二进制限制，需换构建，收益低 |
| 未签名分发 | 既定决策 A，维持内测；对外分发时再评估 OV/EV 或 MSIX |

---

## 4. 验收总口径

任一阶段完成后，必须同时满足：

1. **源码自检绿**：`typecheck` / `verify:all:fast` 全绿，主进程行数棘轮契约不破坏
2. **真机可复现**：不只看 `ok:true`，要看"快照 → 操作 → 回读验证"闭环
3. **安装版复验**：源码能力必须进安装包并回读版本/文件，才算用户可用
4. **安全边界不退化**：确认闸、白名单、令牌回环、审计脱敏逐项核对

---

*本轮只做只读核对与规划，未改产品代码、未打包、未推送。*
