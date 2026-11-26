# CI 纳入 fast 门禁 · 执行报告（2026-11-25）

> 对应《MiniBrowser 再优化规划（2026-11-25）》的 **②  P0-B**（B1 + B2，B3 未做）。
> 性质：**已实现并实测**，但**未推送、未在 GitHub Actions 上真实跑过**。
> 基线口径不变：`源码存在 ≠ 历史通过 ≠ 本轮通过 ≠ 已打包 ≠ 已安装验证`。

---

## 1. 一句话结论

CI 从"只验证能编译（lint/单测/dry-run 打包）"扩展为**真的跑 39 项功能门禁**，
覆盖 AI 驾驶桥、MCP 工具、多 AI 圆桌、桌面控制器契约这些此前完全在 CI 之外的能力。

同时引入了**门禁三态**（PASS / SKIP / FAIL），让"缺产物"既不误红、也不伪装成绿。

**在真实干净 clone 上实测 39/39 全绿**，并且负例能被拦下。

---

## 2. 为什么这件事必须做

改造前 CI 只跑 `lint` / `format:check` / `typecheck` / `vitest` / `security:check` / `build:check`。

问题在于：**`build:check` 是 dry-run**，它只验证打包配置能拼对命令，不验证产品行为。
于是出现这种局面——一个能让桌面控制器或圆桌调度崩掉的改动，CI 依然全绿。
真正能发现问题的 39 项 fast 门禁，只存在于"谁记得在本地跑"。

---

## 3. 为什么之前加不进去（两个真实障碍）

### 3.1 `installed:*` 硬断言产物存在

三个脚本开头都是：

```js
assert.ok(existsSync(appDir), '安装产物目录不存在：' + appDir);
```

而 `release/` **不被 git 跟踪**（已核实：`git ls-files | grep -c '^release/'` = 0）。
干净 clone 上必然没有 `release/win-unpacked`，所以这三项**必然失败**。

### 3.2 `desktop:uia` 在干净 clone 上假红（本轮新发现）

这个障碍**原计划里没有预见到**，是靠真实干净 clone 跑出来的。

`.gitattributes` 只给 `.bat` / `.cmd` 声明了 CRLF：

```gitattributes
*.bat text eol=crlf
*.cmd text eol=crlf
```

**漏了 `.ps1`**。而干净的 LF 检出交给 PowerShell 5.1 会直接抛解析错误：

```text
At ...\electron\desktop\uia-bridge.ps1:163 char:1
+ }
+ ~
Unexpected token '}' in expression or statement.
```

根因是 **PowerShell 5.1 解析「LF 换行 + 含中文」的 .ps1**。本机工作区是 CRLF（636 行 CRLF、0 LF），
所以本地永远看不出这个问题——**典型的「本地绿、CI 红」**。

修复：

```gitattributes
*.ps1 text eol=crlf
*.psm1 text eol=crlf
```

> 注意这不是风格偏好。换成 LF 后，`desktop:uia` 在干净 clone 上 100% 复现失败。

### 3.3 `update:channel:check` 无条件读 `release/latest.json`

```js
const realLatest = readFileSync(join(ROOT, 'release', CHANNEL_FILE), 'utf8');
```

干净 clone 上没有该文件 → `ENOENT` → 整条门禁假红。
它想验证的是「不污染真实 release」，没有产物时本就无从污染。

改为「有基线就严格比对，无基线则要求运行时确实没写真实目录」。

---

## 4. 改了什么

| 文件 | 改动 |
|---|---|
| `scripts/installed-guard.mjs` | **新增**。`requireArtifacts()` + `SKIP_EXIT = 78` + `CHECK_INSTALL_REQUIRE` 强制档 |
| `scripts/check-installed-{package,desktop,mcp}.mjs` | 硬断言 → `requireArtifacts()` |
| `scripts/verify-all.mjs` | 三态判定；`[SKIP]` 输出；有跳过时结论为 `ALL_PASS_WITH_SKIPS` |
| `scripts/check-update-channel.mjs` | 缺产物不再假红 |
| `.github/workflows/ci.yml` | 新增 `verify-fast` job（windows-latest，跑 `verify:all:fast`） |
| `.gitattributes` | `*.ps1 / *.psm1` → `eol=crlf` |
| `README.md` | 门禁三态说明；job 数从 4 改为 5 |
| `test/ciFastGateContract.test.ts` | **新增 15 条**用例 |

### 为什么退出码用 78

`78` 取自 sysexits 的 `EX_CONFIG`。关键性质是**它不是 0**：
任何不解析该约定的消费方都不会把它误认成"成功"，但 `verify:all` 会显式识别为跳过。

---

## 5. 三态语义（本次最重要的设计）

| 状态 | 含义 | 计入 |
|---|---|---|
| `PASS` | 真跑过并通过 | 通过 |
| `SKIP`（78） | 环境前提缺失（如无打包产物） | **单独计数**，既不算通过也不算失败 |
| `FAIL` | 真跑过且失败 | 失败，退出码 1 |

汇总输出示例（干净 clone 上只跑 installed 项）：

```text
[verify] 0/1 通过 · 1 跳过（缺产物） · 总耗时 0.3s
[verify] 跳过项：installed:check（需先 npm run build）
[verify] ALL_PASS_WITH_SKIPS · 在场项全通过；跳过项未被验证（未打包或产物缺失）
```

**为什么不用"缺产物 → PASS"**：那就回到本项目反复修过的老毛病——「绿了但根本没验」。
**为什么不用"缺产物 → FAIL"**：CI 会因此永远红，人开始忽略门禁（`stream:check` 假失败的教训）。

---

## 6. 验收证据（真实干净 clone）

方法：`git worktree add` 建一个与 HEAD 一致、且**不含 `release/`** 的检出（等价 CI 环境），
`npm ci --ignore-scripts` 后按 CI 同样的方式跑。

### 6.1 修复前：2 项真实失败

```text
[verify] 37/39 通过
[verify] 失败项：update:channel:check, desktop:uia
```

### 6.2 修复后：39/39 全绿

```text
[verify] 39/39 通过 · 总耗时 72.3s
[verify] ALL_GREEN · 源码与配置自检全通过（未打包、未安装）
```

### 6.3 SKIP 行为

| 命令 | 退出码 | verify-all 显示 |
|---|---|---|
| `installed:check`（无产物） | **78** | `[SKIP]` |
| `installed:desktop`（无产物） | **78** | `[SKIP]` |
| `installed:mcp`（无产物） | **78** | `[SKIP]` |
| `CHECK_INSTALL_REQUIRE=1 installed:check` | **1** | 失败 |

### 6.4 负例（证明 CI 有拦截力）

在干净 clone 里删掉 `controller.mjs` 的 `stop()` 中 `current = null`（0.1.45/46 真实缺陷）：

```text
FAIL  ③a stop 立即熔断在途 · stop() 返回后 current 必须立即为 null
exit code: 1
```

恢复后转绿。**这条负例说明 CI 能抓到那类"急停后残留正在操作"的真实回归。**

> 一个必须记下的坑：我第一次改的是 `runTask` 的 `finally` 里那行 `current = null`（第 457 行），
> 门禁**没抓到**——真正防线在 `stop()` 内（第 231 行）。**验证负例本身也要核对改的位置**，
> 否则"门禁绿"可能只是因为改错了地方。

### 6.5 本地回归

```text
npm run verify:all:fast  →  39/39
npm run lint             →  0 errors
npm run format:check     →  pass
npm run typecheck        →  pass
npx vitest run test/ciFastGateContract.test.ts  →  15 passed
```

---

## 7. CI job 配置

```yaml
verify-fast:
  name: fast 门禁（39 项）
  runs-on: windows-latest
  steps:
    - checkout
    - setup-node (22)
    - npm ci --ignore-scripts   # ELECTRON_SKIP_BINARY_DOWNLOAD=1
    - npm run verify:all:fast
```

**为什么 windows-latest**：这套自检含大量路径分隔符、PowerShell、UIA 断言，在 Ubuntu 上会因平台差异误红。

**为什么不下载 Electron 二进制**：fast 39 项均不拉起 Electron 进程
（真实浏览器类 `app:check` / `agent:e2e` / `perf:e2e` 都在 slow 档）。
`check-security` 在缺二进制时降级为 WARN（有 `ciSecurityGate.test.ts` 守住），不会误红。
因此省下约 250 MB 下载。

---

## 8. 边界与未做（如实标注）

1. **未推送、未在真实 GitHub Actions 上执行过**。本文的"39/39 全绿"是本机用 `git worktree` 模拟干净 clone 得到的，
   不等价于 Actions 上跑过。首次推送后需看一次真实结果。
2. **B3 未做**：发版前 `workflow_dispatch` 手动触发 `build` → `installed:*` 尚未配置。
   目前 `installed:*` 仍只在本地手工跑（带产物时）。
3. **`d06:gui` 仍未纳入 CI**：它需要 ffmpeg 拼视频，属 slow 档，且依赖真实窗口。
4. **CI 的 fast job 约 4–7 分钟**（本机 72–88 秒，GitHub runner 通常更慢），未做缓存优化。
5. **未安装 0.1.49 包**（上一步产物）；本机仍装 0.1.48。

---

## 9. 后续起点

规划中 ③（标签固定 + 数量提示）成本最低、体感最直接；
④（启动埋点 + 预算红线）需要先建立基线；
⑥（拆 `main.mjs`）建议放在 ① ② 都落地之后——现在已有全量包哈希与 CI fast 两道网。
