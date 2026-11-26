# main.mjs 按域拆分 · 执行报告（2026-11-25）

> 对应《MiniBrowser 再优化规划（2026-11-25）》的 **⑥  P1-C**。
> 性质：**已实现并实测**（含真 Chromium 端到端复验）。
> 基线口径不变：`源码存在 ≠ 历史通过 ≠ 本轮通过 ≠ 已打包 ≠ 已安装验证`。

---

## 1. 一句话结论

`electron/main.mjs` 从 **8,748 行降到 6,069 行（−31%）**，
把**占比 31% 的自检代码**（`selfTest` 1,483 行 + `grabberE2E` 719 行 + 6 个独立 e2e）
整体迁到 `electron/selftest/` 下的 7 个模块，**行为零变化**：
`app:check`、`grabber:e2e`、`agent:e2e`、`adblock:check`、`perf:e2e`、`translate:e2e`、`download:cleanup:e2e` 全部复验通过。

---

## 2. 为什么这么切，而不是按「功能域」切

原计划写的是「按域拆：`window.mjs` / `tabs.mjs` / `downloads.mjs` / `privacy.mjs`」。
动手前先量化了一下，结论是**这条路代价远高于收益**：

| 指标 | 实测 |
|---|---|
| 顶层函数 | 101 个 |
| 顶层声明（全局状态） | 93 个 |
| 这些状态的**总引用次数** | 1,064 次 |
| 被引用最多的单个符号 | `win`（152 次） |
| 完全无状态依赖的纯函数 | **30 个，合计 453 行（占全文 5%）** |

也就是说：**8,748 行里 95% 是与可变全局状态强耦合的命令式编排**。
强行按域切开，每个模块都要注入十几个状态引用，边界一改就全线出问题；
而真正能安全移动的纯函数只有 453 行——收益不成比例。

**所以切了另一块：自检代码。**

它有四个「天生适合搬走」的性质：
1. 占 31%（2,735 行），是最大的独立可拆块；
2. **只在特定环境变量下执行**，日常启动一行都不跑；
3. 天然是「测试代码」，与业务实现混在同一文件里本来就别扭；
4. 它对主模块的依赖是**单向的**（自检依赖业务，业务不依赖自检）。

---

## 3. 拆分结果

| 文件 | 行数 | 职责 |
|---|---|---|
| `electron/main.mjs` | **6,069**（原 8,748） | 业务实现 + 装配 |
| `electron/selftest/self-test.mjs` | 1,558 | 主自检（12 阶段） |
| `electron/selftest/grabber-e2e.mjs` | 757 | 资源拷贝 e2e |
| `electron/selftest/agent-e2e.mjs` | 196 | AI 驾驶 e2e |
| `electron/selftest/perf-e2e.mjs` | 141 | 性能 e2e + 采样 |
| `electron/selftest/adblock-e2e.mjs` | 123 | 去广告 e2e |
| `electron/selftest/translate-e2e.mjs` | 91 | 翻译 e2e |
| `electron/selftest/download-cleanup-e2e.mjs` | 75 | 下载清理 e2e |
| `electron/selftest/common.mjs` | 53 | 共用检查器 |

### 依赖注入的边界（关键设计）

不做依赖注入容器，而是让每个 runner 接收一个明确的 deps 对象。**签名里写清谁依赖谁**，
而不是藏在模块级作用域里。集中在 `main.mjs` 的两个工厂里构造：

- `grabberDeps()`：20 项，含 5 个可变集合（`streamGroups` / `streamTasks` / `mediaSightings` 等）。
  这些是 `Map` / `Array`，**传的是同一个引用**，所以在模块内读写与原实现等价。
- `selfTestDeps()`：21 项。

**四个必须走 getter/setter 的符号**（这是整个拆分里最容易埋雷的地方）：

| 符号 | 类型 | 为什么不能用解构 |
|---|---|---|
| `win` | 会被替换 | 多窗口下是另一个 `BrowserWindow`；解构会锁死启动那一刻的引用 |
| `activeCtx` | 会被替换 | 同上 |
| `proxySplitState` | 布尔原始值 | 会被 `= smart` 改写，解构拿不到新值 |
| `activeTabId` | 字符串原始值 | 自检里要 `= "selftest-tab"`，必须能回写 → 用 `setActiveTabId` 回调 |

同理 `mirrorSuccesses` 用 getter，`grabSeq` 用 `nextGrabSeq: () => ++grabSeq` 回调。

---

## 4. 过程中真实踩到的坑（都已修）

拆分不是「剪切粘贴」，以下 5 类问题都是在**真跑**中暴露的：

| # | 现象 | 根因 |
|---|---|---|
| 1 | `readdirSync is not defined` | `grabberE2E` 用了 node 内置，我漏注入了 |
| 2 | `win is not defined` | 同上是可变全局，且**必须 getter** |
| 3 | `basename is not defined` | `node:path` 的另一成员 |
| 4 | `Cannot find module '.../selftest/print/engine.mjs'` | 动态 `import("./print/...")` 的相对基准变了，应为 `../print/...` |
| 5 | `mergeHosts / toPacUrl / buildPac / sourceCandidates is not defined` | PAC 与更新通道的纯函数，静态分析漏了 |

**教训**：不能只靠「正则找标识符」判断依赖——字符串里的同名词、模板字符串、
动态 import 的相对路径都会骗过它。**最终判据只能是真跑**。

> 我第一版用「正则提取标识符 + 对照 main.mjs 顶层符号」来找缺失依赖，
> 结果漏了 9 项；后来改为逐个跑 e2e、按实际报错修，才收敛。
> 这本身就是「静态断言不如行为验证」的又一个实例。

---

## 5. 最大的连带影响：20 多个门禁在 main.mjs 里查字符串

这是本次最需要判断处置的地方。

**现象**：拆完后 `verify:all:fast` 从 39/39 掉到 **31/39**，8 项失败：
`p1:check`、`stream:check`、`failed:check`、`crypto:check`、`fresh:check`、`cache:check`、`long:check`、`test`。

**根因**：这些脚本对 `electron/main.mjs` 做**源码文本匹配**
（如 `s.includes('P2d 停滞看门狗')`）。标记本身没消失，只是换了文件。

**处置**：我**没有**去改这 20 多个脚本的每一条断言（那会把一次重构摊成几十处改动，
而且下次再拆还要再改一遍）。而是提供 `scripts/main-source.mjs`：

```js
readMainSource(ROOT) // = main.mjs + electron/selftest/*.mjs 拼合文本
```

这与项目已有的 `scripts/ui-source.mjs` 是**同一个模式**（阶段 2 拆 `index.html` 时就用过）。
7 个受影响脚本改为读合并源码，断言语义不变。

> 我必须指出这仍是**权宜之计**：源码字符串断言本质上是把「实现文本」当契约，
> 重构即误报。理想做法是把这些断言升级为行为断言（直接 import 模块调用）。
> 但在本轮范围内，保持语义等价、不扩散改动面是更稳的选择。

**新增守护**：`test/mainSplitContract.test.ts`（12 条）锁定拆分契约——
不只锁「搬走了」，也锁「文案/退出码没变」「getter 没被改成解构」「合并读取器真的两边都能看到」。

---

## 6. 验收证据

### 6.1 规模

```text
electron/main.mjs        8748 行  →  6069 行   (−2679，−31%)
electron/selftest/       新增 7 个模块，合计 3001 行
```

### 6.2 真 Chromium 端到端（逐一复验，全部 PASS）

| 命令 | 结果 |
|---|---|
| `npm run app:check`（12 阶段主自检） | **PASS** |
| `npm run grabber:e2e`（可拖性 + P1/P2/P2a–P2e 共 12 类） | **PASS** |
| `npm run agent:e2e`（鉴权/批量动作/HUD/暂停/停服） | **PASS**（13 条断言） |
| `npm run adblock:check`（L1/L2/动态清理/误伤自救/规则回退） | **PASS** |
| `npm run perf:e2e`（动画停起/骨架复用/落盘） | **PASS** |
| `npm run translate:e2e`（离线/启用/整页翻译/还原） | **PASS** |
| `npm run download:cleanup:e2e`（删除/护栏/保护） | **PASS** |

主自检里还带出了本轮新做的**标签固定真实像素断言**：
`pinWidthBefore:186 → pinWidthAfter:40`、`pinTitleHidden:true`、`pinAriaLabel:"已固定：…"`。

### 6.3 静态与门禁

```text
npm run verify:all:fast   →  39/39（ALL_GREEN）
npx vitest run            →  38 files / 491 tests passed
npm run security:check    →  0 FAIL · 相对 import 85 处全部可解析
npm run lint              →  0 errors
npm run format:check      →  pass
npm run typecheck         →  pass
```

---

## 7. 边界与未做

1. **未达成原定「降到 2,500 行以内」**。评估后判定那个目标不现实：
   剩余 6,069 行里 95% 是与 93 个全局状态强耦合的编排，再拆需要先重构状态管理
   （引入显式状态对象/上下文），那是另一个量级的工程，且收益不确定。
2. **业务实现（window / tabs / downloads / privacy）未拆**。这是原计划的下一步，
   但它的前提是先把全局状态收口——建议作为独立任务，不要和自检拆分混在一起。
3. **20 多个门禁的源码字符串断言仍是脆弱写法**，本轮只是让它「不失配」，没有升级为行为断言。
4. **`main.mjs` 里仍有 60 条 lint 警告量级的代码**（迁移前后一致，未清理）。
5. **未打包、未安装**：本轮只到源码态与真 Chromium 复验。

---

## 8. 下一步建议

现在 ①②③④⑤⑥ 都已落地，规划里只剩 **⑦ 阅读模式**。

若继续动 `main.mjs` 的结构，正确的顺序是：
**先收口全局状态**（把 93 个顶层声明归拢成 2–3 个显式状态对象），**再按域拆函数**。
跳过第一步直接拆，就会不断遇到本轮这种「每个模块注入十几个引用」的局面。
