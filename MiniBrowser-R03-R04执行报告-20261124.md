# 执行下一步 · R-03/R-04/E-02/R-05/P4-05 交付报告（2026-11-24）

> 依据：`MiniBrowser-下一步规划-20261124.md` 的 §3、§4 执行顺序。
> 结论一句话：**0.1.44 已打包，AI 接线与 MCP 桌面工具真正进入安装产物并通过安装版验收；完整门禁 54/54、fast 39/39 全绿；601 秒真实长稳通过。**
> 口径：本机当前工作树 + 隔离安装产物；**未签名、未做真实桌面静默安装、未提交、未推送**。

---

## 1. 一句话结论

上一轮规划指出的三处缺口已全部闭合：

| 缺口 | 状态 | 证据 |
|---|---|---|
| 0.1.43 不含 AI 接线与 MCP | **已修复** | 0.1.44 包内 4 个新模块 + 适配器接线 + 确认点面板均存在（§3） |
| `installed:*` 不在门禁 | **已修复** | 三项已进完整档（slow），fast 档数量不变（§5） |
| 材料口径过时（33/45） | **已修复** | 改为 39/54，并新增两行能力（§6） |

另外完成：**P4-05 延长长稳**（601 秒 / 8 Agent 真实通过，§7）。

---

## 2. 执行顺序与耗时

```text
预检（security:check 0 FAIL、build:check PASS）
   ↓
R-03 打包 0.1.44（116.3 MB，buildSeq 44）
   ↓
入包核验（4 模块 + 接线 + 面板）
   ↓
R-04 安装版断言补齐 → installed:desktop 命中 3 处真实缺口并修复
   ↓
E-02 三项 installed 进完整档 → 完整 54/54
   ↓
P4-05 601 秒长稳
   ↓
R-05 材料口径更新
```

---

## 3. R-03：新包内容核验（直接读包产物）

产物：`release/win-unpacked/resources/app`，版本 `0.1.44` / buildSeq 44 /
sha256 `758dde2a4c3c63b97997626c22bd4c4332d44bcc4b9eee2534a5b85633a2e66d` / 116.3 MB。

| 检查项 | 0.1.43 | 0.1.44 |
|---|---|---|
| `electron/desktop/agent-adapter.mjs` | MISSING | **IN（7540 B）** |
| `electron/desktop/agent-notepad-runner.mjs` | MISSING | **IN（5254 B）** |
| `electron/agent/mcp-server.mjs` | MISSING | **IN（9486 B）** |
| `electron/agent/discovery.mjs` | MISSING | **IN（3641 B）** |
| 包内 `main.mjs` 含 `createDesktopAgent` | false | **true** |
| 包内 `main.mjs` 含 `desktopAgentAdapter` | false | **true** |
| 包内 `app.js` 含 `ds-pending`（确认点） | false | **true** |
| 包内 `node_modules` | 无 | **无**（零 npm 运行依赖约束未破） |

---

## 4. R-04：安装版断言补齐（自检抓到的真实缺口）

补齐过程中，`installed:desktop` **三次真实失败**，每次都指向一个具体的入包缺口，不是脚本噪音：

| 失败断言 | 真实原因 | 处置 |
|---|---|---|
| 动作白名单 deepEqual 不符 | 包里已有 `notepad.demo`，断言仍写旧三项 | 断言同步为四项，并保留"不得含 shell:run" |
| 写操作 `pending` 为 undefined | 我在子进程里用了默认 `requireConfirm:false` 的控制器 | **不是产品缺陷**：另建 `requireConfirm:true` 实例复验（与主进程配置一致） |
| 同一句 PASS 打印两次 | 我编辑时重复粘贴了一行 `console.log` | 删除重复行 |

补齐后的覆盖（`installed:desktop`）：

- ① **8 个桌面模块 + 4 个 agent 模块**齐全（原为 6 个桌面模块）
- ② 主进程 **8 条** `desktop:*` IPC 全部走 `registerUiHandler`（新增 `confirm` / `reject`），且适配器已接线
- ③ preload 暴露 **8 个方法** + 状态订阅（新增 `desktopConfirm` / `desktopReject`）
- ④ UI 含面板 / 急停 / 审计 / **确认点** / **允许清单** / **结果回显**
- ⑤ 安装版运行时加载控制器：默认关闭、白名单、在途可见、急停中断、审计脱敏、恢复
- ⑥ 安装版运行时加载 **AI 适配器**：`enable`/`confirm`/`stop`/`resume` 均不存在；写操作**只回 pending**；拒绝后结算 `permission`

新增脚本 `scripts/check-installed-mcp.mjs`（`installed:mcp`）：在包内拉起 `mcp-server.mjs`，
断言 `tools/list` 恰好 `desktop_notepad` / `desktop_result` / `desktop_status`、只读调用成功、返回不含令牌。

---

## 5. E-02：门禁接入

| 档位 | 项数 | 变化 |
|---|---|---|
| `verify:all:fast` | **39** | 不变（安装类必须打包后才能跑，不进 fast） |
| `verify:all`（完整） | **54** | 新增 `installed:check`、`installed:desktop`、`installed:mcp`（均 `slow:true`） |

完整档本轮实测：

```text
[verify] 54/54 通过 · 总耗时 190.6s
[verify] ALL_GREEN · 源码与配置自检全通过（未打包、未安装）
```

其中包含真实窗口项：`desktop:notepad`（6.4s）、`desktop:explorer`（19.4s）、`roundtable:long`（25.5s）、`app:check`（13.7s）。

---

## 6. R-05：材料口径更新

`MiniBrowser-R01-参赛材料包-20261124.md` 已更新：

| 项 | 原 | 现 |
|---|---|---|
| 门禁数字 | fast 33/33、完整 45/45 | **fast 39/39、完整 54/54** |
| 安装版验收基准 | 0.1.43 | **0.1.44**（`758dde2a…a2e66d`） |
| 桌面记事本行 | "安装版接线 + 源码实机" | **安装版验收（0.1.44）** |
| 新增行 | — | **桌面 AI 动作路径**、**桌面 MCP 工具**（均标安装版验收） |
| 演示脚本 | 0.1.43 / buildSeq 43 | **0.1.44 / buildSeq 44** |

历史报告（`R-02`、`D1 收尾`、`E-01` 等）里记录的 0.1.43 是**当时的事实**，按"报告不追改"原则保留原样；
本轮口径以本报告与更新后的 R-01 为准。

---

## 7. P4-05：延长长稳（601 秒真实通过）

命令（`RT_LONG_SECONDS=600 RT_LONG_AGENTS=8`）：

```text
[roundtable:long] 多 Agent 长稳压测 · 8 个 Agent · 600 秒
  ✓ ① 并发入群 8 个 Agent 全部在位
  ✓ ② 并发汇报 200 条 · 幂等重试全部判重 · 失败 0（25 批 × 8 Agent）
  ✓ ③ 暂停 / 恢复 × 轮次：暂停期 10 次读状态稳定，17 次轮次通知全部应答，落库 16 条、零超时
  ✓ 时长 soak：真实经过 601 秒 / 591 次存活探测 · SSE 断线 0
  ✓ ④ SSE 长连 601 秒不断线 · 241 个事件 · 7 种
  ✓ ⑤ 停桥重开：19 条消息 / 8 位成员完整保留
  ✓ ⑥ 资源边界：存档 116 KB · 状态快照 8 KB · 快照消息 19 条
[roundtable:long] 全部通过 — 8 Agent / 真实 601s 并发下：入群不丢 / 幂等生效 / 暂停恢复稳定 / SSE 不断 / 重启可恢复
```

**口径**：这是**10 分钟级**，比原 60 秒强一档，但**仍不是小时级 soak**。材料中不得写成"小时级稳定"。

---

## 8. 本轮改动文件

| 文件 | 类型 | 说明 |
|---|---|---|
| `release/MiniBrowser-0.1.44-20261124121841-nsis.exe` | 产物 | 新安装包（116.3 MB） |
| `release/win-unpacked/**` | 产物 | 新解包产物（替换 0.1.43） |
| `release/manifest.json`、`electron/version-meta.json` | 改 | 0.1.44 / buildSeq 44（构建脚本写入） |
| `scripts/check-installed-desktop.mjs` | 改 | 断言从 6 模块扩到 12 模块；新增接线/确认点/适配器/拒结算断言 |
| `scripts/check-installed-mcp.mjs` | 新增 | 包内 MCP 服务可发现性 |
| `scripts/verify-all.mjs` | 改 | 三项 installed 进完整档 |
| `package.json` | 改 | 新增 `installed:mcp` |
| `MiniBrowser-R01-参赛材料包-20261124.md` | 改 | 门禁数字、版本基准、两行新能力、演示脚本版本 |

---

## 9. 门禁间歇失败观察（未复现，如实记录）

本轮 `verify:all:fast` 出现过 **1 次 `test` 失败**（38/39），随后用 `tail` 读取输出时已滚动，**未捕获到失败断言原文**。

为判断它是不是本轮改动引入，做了两组重复：

| 重复项 | 结果 |
|---|---|
| 单独 `verify-all --only test` ×3 | 3/3 通过（28.6s / 28.2s / 与 security:check 交错） |
| 直接 `vitest run --pool=vmForks` ×3 | 3/3 通过，**405/405** |
| 整套 `verify:all:fast` ×3 | 3/3 通过（39/39，76.9s / 72.6s / 75.9s） |

**结论**：本轮无法复现，且现有记录显示 `vitest --pool=vmForks` 历史上就出现过间歇失败（见 `浏览器评估与优化规划.md`、`README.md` 的"间歇"条目）。
**因此不计为"已修复"，只记为"已知间歇、需观察"**；若后续再出现，必须先抓完整输出再归因，不能以重跑转绿收尾。

---

## 10. 已知边界

1. **未签名**：`security:check` 仍报 `[WARN] 安装包签名 · 未签名`，这是既定取舍（见 `签名决策-待确认.md`）。
2. **未做真实桌面静默安装**：本轮验收是"安装产物目录 + 安装版自带 Electron"，不是 NSIS 装到另一台机器的桌面；后者需 D-05/D-06。
3. **`installed:*` 依赖已打包**：在干净 clone 或 CI 上未先跑 `npm run build` 时，这三项会因找不到产物而失败——这是**预期行为**，不是门禁缺陷，但需要在 CI 里明确排序或跳过。
4. **MCP 需目标机有 node**：`mcpServers.command: "node"` 依赖 PATH；分发环境无 Node 时需改随包运行时。
5. **长稳是 10 分钟级**：601 秒通过不等于小时级；内存/DB 增长曲线只覆盖该窗口。
6. **未在英文系统 / DPI / 多屏验证**：与既有 D1 边界一致，D-05 需在答辩机复验。

---

**边界说明**：本报告记录的"通过"均指本机可复现的命令输出与包产物核对，不含"已部署""已分发""已获认证"。
对外陈述时请按 `MiniBrowser-R01-参赛材料包-20261124.md` 的能力矩阵逐条对应证据。
