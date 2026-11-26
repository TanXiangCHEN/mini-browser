# 启动埋点与预算红线 · 执行报告（2026-11-25）

> 对应《MiniBrowser 再优化规划（2026-11-25）》的 **④  P1-D**。
> 性质：**已实现并实测**。基线为本机真实数据，换机需重测。
> 基线口径不变：`源码存在 ≠ 历史通过 ≠ 本轮通过 ≠ 已打包 ≠ 已安装验证`。

---

## 1. 一句话结论

给启动加了**三段埋点**（app ready / 窗口创建 / UI 首帧），并在真实连测 5 次后建立预算基线：

| 段 | p50 |
|---|---|
| 进程 → app ready | **96 ms** |
| 本进程启动工作量（ready → 窗口创建） | **98 ms** |
| 窗口创建 → UI 首帧 | **268 ms** |
| **总启动** | **466 ms** |

红线 = 基线 p50 × 1.2 = **559 ms**。注入 300ms 延迟可被稳定捕获（FAIL + 退出码 1）。

---

## 2. 为什么这件事值得做

改造前项目已有的测量体系其实相当成熟：`perf/collector.mjs` 记导航耗时（wall/ttfb/dcl/load）、
`perf/stats.mjs` 有 `summarize` 与 `compareNoise` 噪声判定。**但唯独没有启动。**

而启动有个特点：**退化是无声的**。

- 导航慢了，用户打开某个页面时会察觉；
- 启动慢了，只是"点开多等一下"，没人会报 bug，也没人会去看；
- 每加一个 `await` 就慢一点，代码评审也看不出来。

0.1.48 的部署记录里只有一句「启动 6 秒进程存活」——那只证明**能起**，不证明**起得快**。
6 秒是个很宽的窗口，慢 3 秒也照样"通过"。

---

## 3. 三段怎么切，为什么这么切

```
进程启动 --(A)--> app ready --(B)--> 窗口创建 --(C)--> UI 首帧
```

| 段 | 含义 | 谁来负责 |
|---|---|---|
| **A** | Electron 自身初始化 + 主进程静态代码 | 基本不可控，只能观测 |
| **B** | `whenReady` 里串行 await 的启动工作量 | **我们自己的代码**，最容易悄悄变长 |
| **C** | 窗口创建到首帧真正画出 | UI 渲染，可通过减少首屏工作优化 |

**B 段是重点**：`whenReady` 里串行 await 了这些——

```js
translateEndpoint = await createTranslateServer(...)   // 内置翻译端点
mediaRelay = await createMediaRelay(...)               // 本地媒体中继
await configureDns();                                  // DNS
configureSession(); configureSession(INCOGNITO_PARTITION);
await privacy?.ready;                                  // 隐私「退出后清空」
```

每一个都是「顺手加的」，也没有任何一个测过耗时。B 段现在只有 98ms，说明目前都很快——
但**正因为没有度量，下一次加一个 200ms 的超时等待也不会有任何人发现**。

---

## 4. 实现要点

| 文件 | 作用 |
|---|---|
| `electron/perf/startup.mjs` | 三段打点 + 落盘 `perf/startup.jsonl`；未开 `OMNIBOX_PERF` 时**零开销** |
| `electron/perf/startup.d.mts` | 类型声明（tsconfig strict 覆盖 test/，测试要真正调用函数） |
| `scripts/startup-budget.mjs` | 连测 N 次真实启动、算分布、比对红线；`--update` 写基线 |
| `package.json` | `startup:baseline`（连测并写基线） / `startup:check`（只判定） |
| `scripts/verify-all.mjs` | `startup:check` 纳入 **slow 档**（总数 55 → **56**，fast 仍 39） |

### 四个不显眼但容易做错的地方

**① 首帧不能用 `did-finish-load` 判定**

`did-finish-load` 只表示「HTML 解析完」，此时首帧可能还没画。用它在页面里回调
`requestAnimationFrame` 等**两帧**，才代表浏览器真的准备好绘制：

```js
"new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))"
```

**② 缺段必须写 `null`，不能写 `0`**

若拿 `0` 冒充「没测到」，缺失样本会混进基线，而 0 会把中位数拉低——
结果就是**测量系统自己制造了一次"变快了"的假象**。这类错误比不测更危险。

**③ `ready` 打点必须在 `whenReady` 回调内**

模块顶层执行时 `app` 还没 ready，那一刻的时间是错的。这是个很容易顺手写错的位置，
已在测试里用正则锁住。

**④ 探针模式不能抢单实例锁**

`isTestEnv` 原本只认 `HEADLESS` / `SELFTEST` / `ADBLOCK_TEST`。
启动探针要反复拉起/退出，若不加入，会与用户正在用的实例互斥，导致"测不到"或"测的不是新实例"。
同理，探针用**隔离 userData**，避免历史会话影响测量。

---

## 5. 基线是怎么建立的（不是拍数字）

```bash
npm run startup:baseline        # 连测 5 次（+1 次预热丢弃）
```

**为什么要丢弃预热**：第一次启动文件缓存是空的，会明显偏慢，混进基线会把红线放宽。

本机实测（两次独立连测，结果一致）：

| 次 | 样本（ms） | p50 | p95 |
|---|---|---|---|
| 第 1 次 | 503 / 459 / 482 / 459 / 466 | **466** | 499 |
| 第 2 次 | 501 / 523 / 487 / 488 / 472 | **488** | 519 |

波动范围 459–523ms，σ 很小。取第 1 次建立基线（`perf/startup-budget.json`）：

```json
{ "baselineP50": 466, "baselineP95": 499, "redlineP50": 559, "tolerance": 0.2,
  "runs": 5, "segments": { "toReadyP50": 96, "toWindowP50": 98, "toFirstPaintP50": 268 } }
```

**为什么用中位数而非均值**：启动会偶发离群（杀毒扫描、磁盘抖动），均值会被一两次
异常值拉高，进而把红线放宽到失去意义。中位数对离群更稳健。

**为什么是 +20%**：太松（+50%）抓不到渐进退化；太紧（+5%）会被正常抖动误报，
误报多了人就开始忽略——那正是本项目在 `stream:check` 上付过的代价。

---

## 6. 验收证据

### 6.1 正常启动 → PASS

```text
[startup] 判定：p50=488ms vs 红线 559ms（基线 466ms +20%）→ PASS
```

### 6.2 负例：注入 300ms 延迟 → FAIL

在 `createWindow()` 前插入 `await new Promise(r => setTimeout(r, 300))`：

```text
app ready→            p50=102
本进程启动工作量        p50=408     ← 从 98 变成 408（+310ms）
窗口→首帧              p50=309
[startup] 判定：p50=806ms vs 红线 559ms（基线 466ms +20%）→ FAIL 超出预算
exit=1
```

**分段定位有效**：`B 段`从 98 → 408ms，能直接看出「是哪一段变慢」，而不是只知道总数变大。

### 6.3 恢复后 → PASS

```text
[startup] 判定：p50=503ms vs 红线 559ms → PASS
```

### 6.4 接入门禁

```text
npm run verify:all -- --only startup:check
  [PASS] 启动耗时未超预算  startup:check  7.4s
```

### 6.5 回归

```text
npx vitest run           →  36 files / 465 tests passed
npm run app:check        →  PASS（启动埋点未影响功能）
npm run verify:all:fast  →  39/39
npm run lint             →  0 errors
npm run format:check     →  pass
npm run typecheck        →  pass
```

新增 `test/startupBudgetContract.test.ts`（**13 条**）：零开销（未开开关不建目录不写盘）、
缺段为 null、同名打点只记第一次、红线口径、样本不足不建基线、以及三处接线位置。

---

## 7. 边界与未做

1. **基线是本机数据**：466ms 换一台机器不成立。换机 / 换 Electron 版本后应重新跑
   `npm run startup:baseline` 覆盖。`perf/startup-budget.json` 已入仓，属**本机基线**，
   不应被当作跨机器标准。
2. **只测冷启动到首帧**，不测：二次启动、窗口恢复（`saved.maximized`）、新开窗口耗时、
   以及首帧之后的「可用时间」（起始页动画起来的时刻）。
3. **`startup:check` 在 slow 档**，不随 fast 门禁跑；CI 目前也不跑 slow 档，所以
   启动仍不是"每次提交都拦"。这是刻意的——每次 7 秒 × N 次拉起 Electron 成本偏高。
4. **未做优化本身**：本轮只建立"能发现退化"的能力，**没有**去改 B 段（98ms 已很小）。
   真正的优化（首帧 268ms）需要先有基线才谈得上，现在才有依据。
5. **未打包未安装**：以上均为源码态测量。

---

## 8. 后续可做的（基于现有数据）

首帧 268ms 占了总启动的 **57%**，是最大头。若要继续优化，应从这里入手：
起始页骨架渲染、`liquid-start.js` 的首帧动画、以及首屏 CSS 的关键路径。
但按规划，⑥ 拆 `main.mjs` 优先级更高（它决定后续每次改动的成本）。
