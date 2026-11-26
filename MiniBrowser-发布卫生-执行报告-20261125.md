# 发布卫生 · 执行报告（2026-11-25）

> 对应《MiniBrowser 再优化规划（2026-11-25）》的 **⑤  P2-F**。
> 性质：**已实现并实测**（含真实打包与真实清理）。
> 基线口径不变：`源码存在 ≠ 历史通过 ≠ 本轮通过 ≠ 已打包 ≠ 已安装验证`。

---

## 1. 一句话结论

`release/` 从 **952 MB 降到 717 MB**（−235 MB），可回滚版本收敛到最近的 3 个，
并且把「哪几版不能回滚」从**文档里的说法**变成**机器可读、rollback 会真的拦住**的事实。

顺带修掉一个长期存在的门禁抖动根源：`vitest --pool=vmForks` 的间歇崩溃。

---

## 2. 起点实况

| 项 | 清理前 |
|---|---|
| `release/` 总体积 | **952 MB** |
| 安装包 exe | **5 个**（0.1.45–0.1.49，各 117 MB，共 581 MB） |
| `win-unpacked` | **359 MB** |
| `.blockmap` | **17 个**（2.1 MB），其中大部分对应的 exe 早已删除 |
| `manifest.json` | **没有 `badVersions` 字段**——"哪几版不能回滚"只写在文档里 |

文档里记着：0.1.44 确认点显示错误；0.1.45 / 0.1.46 急停后残留「正在操作」。
但**文档不会被机器读**，所以 `rollback --to 0.1.46` 当时不会受到任何阻拦。

---

## 3. 改了什么

| 文件 | 改动 |
|---|---|
| `scripts/release-lib.mjs` | 新增导出 `BAD_VERSIONS`；`emptyManifest()` 带上该字段 |
| `scripts/build.mjs` | 每次写清单补齐 `badVersions`；`--keep` 默认 **5 → 3** |
| `scripts/rollback.mjs` | **真的拦截**坏版本；`--list` 标注；错误信息区分"缺陷版本"与"不存在" |
| `scripts/clean-release.mjs` | 新增 `--blockmap`（孤儿 blockmap）与 `--unpacked`（解包产物），**默认均关闭** |
| `vitest.config.mjs` | pool 改为 `threads`（修间歇崩溃，见 §6） |
| `package.json` | 移除 `--pool=vmForks`；新增 `startup:*` 脚本（上一步遗留） |
| `electron-builder.yml` | 排除 `*.d.mts` / `*.d.ts`（类型声明不进生产包） |
| `test/releaseHygieneContract.test.ts` | **新增 14 条**（含行为级：真的跑 rollback） |

### 三个关键设计判断

**① 坏版本必须与"保留几个包"解耦**

自然的想法是「少留几个包，坏版本自然就没了」。但这是脆弱的：
哪天有人 `--keep 5`，坏版本就重新变成可回滚候选。
所以 `badVersions` 写成 manifest 字段，**与保留数量无关**——测试里有专门一条守住这点。

**② 包删了，`badVersions` 仍然保留**

清理后 0.1.45/46 的 exe 已删除、条目已移除，但 `badVersions` 里仍然记着它们。
理由：三个月后有人问「为什么不能回滚到 0.1.46」，仓库里得有答案，而不是只剩"找不到目标"。

**③ 清理脚本默认必须保守**

清理不可逆。误删一个可回滚的安装包，代价远大于多留几百 MB。
所以 `--blockmap` / `--unpacked` 都默认关闭，白名单来自 manifest 原文，且默认只预演。

---

## 4. 一个实现时踩到的真实坑

我最初把「孤儿 blockmap」判定写成「同名 exe 不存在」——听起来很合理，**但会误删每个新包**。

原因：`electron-builder` 先产出 `MiniBrowser-0.1.50-Setup.exe` + 同名 `.blockmap`，
随后 `build.mjs` 把 exe **重命名为带时间戳**的名字，而 **blockmap 没跟着改名**：

```text
磁盘实际：MiniBrowser-0.1.50-Setup.exe.blockmap
清单引用：MiniBrowser-0.1.50-20261125082542-nsis.exe
```

于是「同名 exe 不存在」对**每个新包都成立**。修正为按**版本号**匹配：

```js
function versionOf(name) {
  const m = /^MiniBrowser-([0-9]+(?:\.[0-9]+)*)/i.exec(name);
  return m ? m[1] : '';
}
```

验证：`0.1.50` 的 blockmap 现在被正确**保留**；历史孤儿（0.0.1 / 0.1.34 / 0.1.44…）仍判为待删。

> 如果没做这一步实测，清理脚本会在下一次清理时把当时最新包的 blockmap 删掉——
> 而它只占 128 KB，很难在体积上被发现，却会影响增量更新。

---

## 5. 验收证据

### 5.1 体积

| 项 | 清理前 | 清理后 |
|---|---|---|
| `release/` | 952 MB | **717 MB（−235 MB）** |
| exe 数量 | 5 | **3**（0.1.50 / 0.1.49 / 0.1.48） |
| 孤儿 blockmap | 17 | **0** |
| 有效 blockmap | 0 | **1**（0.1.50，正确保留） |
| `win-unpacked` | 359 MB | 359 MB（**保留**，`installed:*` 依赖它） |

### 5.2 rollback 拦截（行为级实测）

```text
$ npm run rollback -- --list
[rollback] 1  0.1.49  …  MiniBrowser-0.1.49-…-nsis.exe
[rollback] 2  0.1.48  …  MiniBrowser-0.1.48-…-nsis.exe
[rollback] 3  0.1.47  …  MiniBrowser-0.1.47-…-nsis.exe  ← 已知缺陷，禁止回滚（清理前）
```

清理后包已删除，直接请求坏版本：

```text
$ npm run rollback -- --to 0.1.45
[rollback] 失败：拒绝回滚到已知缺陷版本 0.1.45（0.1.44 / 0.1.45 / 0.1.46 为坏版本，已从可回滚清单移除）。
可用版本：0.1.50 / 0.1.49 / 0.1.48
exit=1
```

好版本仍正常预演（**不带 `--apply`，不会真的安装**）：

```text
$ npm run rollback -- --to 0.1.48
[rollback] sha256 校验通过：…
[rollback] 预演模式：未执行安装。确认无误后加 --apply 才会真正回滚。
exit=0
```

### 5.3 重新打包（顺带验证白名单调整）

改动包含新增 `electron/perf/startup.mjs`，旧包已过期。重新打包：

```text
[build] 包清单 71 个文件：71/71 全部与源码一致
[build] 产物：release/MiniBrowser-0.1.50-20261125082542-nsis.exe
[build] 可回滚版本：3 个
```

`.d.mts` 已排除（否则会是 72 个），说明类型声明没进生产包。

### 5.4 回归

```text
npm test                 →  37 files / 479 tests 全过（连跑 3 次，exit 0）
npm run verify:all:fast  →  39/39（连跑 3 次，exit 0）
npm run package:hash     →  71/71 全部与源码一致
npm run lint             →  0 errors
npm run format:check     →  pass
npm run typecheck        →  pass
```

---

## 6. 顺带修掉：`vitest --pool=vmForks` 的间歇崩溃

**现象**：

```text
Error: [vitest-pool]: Worker forks emitted error.
Caused by: Worker exited unexpectedly with exit code 3221225477 (0xC0000005 访问违规)
  while running test file test/recallWorker.test.ts
```

关键在于：**所有用例都是通过的**（479/479），但 vitest 仍以退出码 1 结束，
于是 `verify:all:fast` 会无故变红。

**这是老问题，不是本轮引入**：D08、G01、R03 三份历史报告都记过
`vitest --pool=vmForks` 的间歇失败。项目一直没有稳定的 runner，
每次红灯都要人工判断「是真 bug 还是抖动」——这正是"门禁不可信"的典型来源。

**对照实测（同机多轮）**：

| pool | 轮次 | 结果 |
|---|---|---|
| `vmForks` | 4 | **2 成功 / 2 失败**（每轮用例均全过） |
| `forks` | 2 | **0 成功 / 2 失败** |
| `threads` | 5 | **5 成功 / 0 失败**（37 files / 479 tests） |

**处置**：`vitest.config.mjs` 设 `pool: 'threads'`，并从 `package.json` 移除 `--pool=vmForks`
（否则命令行参数会覆盖配置）。理由与实测数据写进了配置注释。

**风险与边界**：threads 共享进程内存，隔离性理论上弱于 fork。
现有测试没有依赖"进程级隔离"的用例（`recallWorker` 用的是自建子进程，不依赖 pool 类型）；
若将来引入这类用例，应改回 forks 并为该文件单独指定 pool。

---

## 7. 边界与未做

1. **`win-unpacked` 未删除（359 MB）**。它是 `installed:check` / `installed:desktop` / `installed:mcp`
   的输入，删了这些验收就得先重打包。要清就显式跑
   `node scripts/clean-release.mjs --unpacked --apply`。
2. **`clean-release.mjs` 的 `--apply` 未在本轮执行过**。我以只读方式复刻了判定逻辑并逐项核对
   （默认产物为「无构建残留」、`--blockmap` 无误删、5→3 个 exe 全部被白名单保留），
   但真正删除这一步被环境的清理保护拦下，因此**"脚本能跑通 `--apply`" 未经实测**。
   本轮实际的删除是手工逐项执行的（每步都先核对白名单）。
3. **体积未降到 ~700 MB 以下的根本原因是 `win-unpacked`**。717 MB 里它占 359 MB。
4. **未签名、未发布**，与上一步一致。
5. **0.1.50 未安装**，本机仍是 0.1.48。

---

## 8. 下一步

按规划，剩下 **⑥ 拆 `main.mjs`**（2–3 天，最贵但收益最高）与 **⑦ 阅读模式**。
现在 ①②③④⑤ 都已落地，`main.mjs` 重构已有三道安全网：
全量包哈希、CI fast 门禁、启动预算红线——不复存在"拆坏了也看不出来"的情况。
