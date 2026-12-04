# MiniBrowser 阶段2 · 技能受控执行实施说明

> 日期：2026-12-04
> 基线：`0e3bcab`（阶段1 模型 failover 已提交）
> 对应规划：《MiniBrowser-对比OpenClaw差距与完善规划-20261204.md》阶段2
> 原则：**复用已验证的闸、零新执行入口、不放宽安全边界**；源码存在 ≠ 用户可用，打包/安装另行验收。

---

## 0. 结论先行

阶段2把「技能」从*只读发现*升级为*受控可执行*，但**不改变执行入口**：技能被包装成一条 `bundled` 命令（`exec:"runner"`），直接复用 CLI-Anything 已验证的完整链路：

```
cli_run("sys-check system")
  → executor.parseCommand / router.resolve(kind=bundled)
  → capabilityFor(target=runner 模板 key)     ← 实际能力来自已注册模板
  → security.classify(声明 vs 实际，升级留痕)
  → gate.submit(只读直跑 / 写操作 pending)    ← 人工确认闸，模型无法自确认
  → gate.run → bundled.run → runner.run(固定 exe + 固定 args)
```

与 OpenClaw「SKILL.md 可注入提示并调用工具」的关键差别：**我们不执行 SKILL.md 的任何正文**。技能能做什么只由代码常量绑定表决定，SKILL.md 只回答「本机装了什么技能」。这是刻意的安全取舍——用户目录里的 SKILL.md 是不可信输入，里面的 `allowed-tools: Bash(...)` 绝不能变成执行权限。

---

## 1. 改动文件

| 文件 | 改动 | 性质 |
|---|---|---|
| `electron/cli/skills.mjs` | **新增**：代码常量绑定表 `SKILL_BINDINGS` + 构造期 fail-closed 校验 + 参数白名单 | 纯模块，不 import electron、不碰进程 |
| `electron/cli/bundled.mjs` | `appById/list/snapshot/catalog` 合并技能；`run` 的 runner 分支加技能参数白名单与来源标记 | 复用现有 bundled 执行面 |
| `electron/aichat/wire.mjs` | 构造 `createSkillBindings({allowedTargets: cliRunner.templates})` 并注入 bundled | 接线，2 处 |
| `scripts/check-cli-anything.mjs` | 新增 6 块阶段2自检（绑定 fail-closed / 参数白名单 / SKILL.md 只读 / 模板转接 / 闸不可绕过 / 接线一致） | 自检扩展 |

**未改**：`executor.mjs`、`gate.mjs`、`runner.mjs`、`registry.mjs`、`sources.mjs`、主进程 `main.mjs`。技能走的是这些模块既有的 bundled 分支，无需改动——这正是「零新执行入口」的体现，也保住了主进程行数棘轮契约。

---

## 2. 安全模型（四条不可放宽的不变量）

### 2.1 可执行声明只来自代码常量

`SKILL_BINDINGS` 是一张静态表，形如：

```
"doc-tools".pdf → target: libreoffice.convert, preset: ["--to","pdf"], mutating: true, allowRef: true
"sys-check".system → target: shell.info, preset: [], mutating: false
```

- 每条命令只能指向 `runner.TEMPLATES` 里**已注册**的模板 key（构造期注入 `allowedTargets` 校验）。
- 没有注入 `allowedTargets` → 一条技能命令都不暴露（fail-closed）。
- target 未注册 / preset 含 shell 元字符 / mutating 非布尔 → 该命令在构造期被丢弃，永不进入清单。

### 2.2 SKILL.md 只读发现，绝不执行

`bundled.catalog()` 仍只从 SKILL.md 的 frontmatter 读 `name` / `description`（截断 120 字），用于 `skill-scanner scan` / `find-skills find` 的纯文本输出。

- `allowed-tools: Bash(...)`、正文里的命令、`---` 之后的脚本一律不解析。
- 受控技能先入 catalog，同名 SKILL.md 扫描项被去重跳过——保证「可执行声明」不会被用户目录里的文件覆盖。
- 自检验证了带 `allowed-tools: Bash(powershell ...)` 的恶意 SKILL.md 只被列为发现项、不可调用、不触发任何执行。

### 2.3 参数白名单

技能命令只接受 `@引用令牌`（`[A-Za-z0-9_-]{1,64}`），拒绝：

- 位置字面量（防任意路径 / 任意参数）
- 额外 `--flag`（防覆盖 preset 的转换目标与输出目录）
- shell 元字符、`$(...)`、`${...}`
- 超过 12 个参数（封顶）

preset 由代码常量决定且始终排在用户参数之前，`doc-tools pdf @doc` 只能转成 PDF，用户无法把它变成 `--to exe` 或其他目标。`@` 引用仍要过 runner 原有的白名单解析器（`resolveRef`），解析不到就 `REF_NOT_ALLOWED`。

### 2.4 全部经闸，模型无法自确认

- 只读技能（`sys-check.*`）：`capabilityFor` 从模板取到 `read`，`security.classify` 判定不进闸，gate 内直跑。
- 写技能（`doc-tools.*`）：模板能力 `write-sandbox`，`mutating:true` → `gate.submit` 返回 pending，**命令不会执行**；只有 UI 的可信 `cli:confirm`（`approve === true`）才放行。
- 会话授权 / 急停 / 一次性 token / 错 id 留痕等 P3 闸能力对技能同样生效（同一份 gate 实例）。
- 自检验证了：写技能进 pending 前 runner 零调用、`approve:false` 不执行、确认后才执行、白名单外 `@` 引用确认后被 runner 拒绝且不触发进程。

---

## 3. 当前内置的两个受控技能

| 技能 id | 命令 | 目标模板 | 能力 | mutating |
|---|---|---|---|---|
| `sys-check` | `system` | `shell.info` | read | 否 |
| `sys-check` | `version` | `shell.version` | read | 否 |
| `sys-check` | `files` | `shell.list` | read（需 `@引用`） | 否 |
| `doc-tools` | `pdf` | `libreoffice.convert` | write-sandbox（preset `--to pdf`） | 是 |
| `doc-tools` | `docx` | `libreoffice.convert` | write-sandbox（preset `--to docx`） | 是 |

调用方式（模型侧）：`cli_run({cmd:"sys-check system"})`、`cli_run({cmd:"doc-tools pdf @doc"})`。
写技能依赖 LibreOffice，未探测到时不适用（与 office-suite 同一套依赖探测）。

---

## 4. 验收结果

| 项 | 口径 | 结果 |
|---|---|---|
| 源码自检 | `npm run cli:check` | **83/83 通过**（含 6 块阶段2） |
| 类型检查 | `npm run typecheck` | 通过 |
| 完整门禁 | `npm run verify:all:fast` | **57/57 通过 · ALL_GREEN**，无回归 |
| 安全边界 | 确认闸 / 白名单 / 参数封顶 / SKILL.md 只读 / 来源标记 | 逐项自检覆盖，见 §2 |
| 主进程行数棘轮 | `cli:check` 内置断言 | 未破坏（未改 `main.mjs`） |

**明确未做**（与规划 §3 一致）：本轮不打包、不安装、不推送。安装版仍是 0.1.122；阶段2代码需用户确认后再按既有流程打包进安装版并真机复验。

---

## 5. 与差距规划其他项的关系

- 阶段1 模型 failover 已提交（`0e3bcab`）；阶段2 本轮提交。
- 阶段3 轻量长期记忆、阶段4 自动化与远程尚未开始。
- `shell:run` 任意命令仍维持不开放决策；阶段2的技能绑定表是「受控白名单」路径，与该决策不冲突——技能只能调用已注册模板，不能注册任意命令字符串。

---

*本轮改的是源码与自检，未打包、未安装、未推送；安装版可用性以用户确认后的打包复验为准。*
