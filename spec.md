# v3 语料：恢复评估集区分度（Spec）

## 1. 目标与不可违反的约束

**目标**：重建 v3 合成语料与查询集，让「系统还不会的能力」显形；不是把所有变体弄难。

**硬约束**（每条都要在测试或构造里落实）：

1. 不制造标注歧义：每条正向查询的答案由构造保证唯一（`candidateCount === 1`，`countHits(uniquenessProbe) === 1` 并断言）。`acceptableApplied` 必须为 0。
2. 已饱和变体（titlePrefix / titleSubstr / urlPrefix / fullwidth / mixedCase / pinyinInitials / pinyinFull）**构造方式不变**，在 v3 中作为回归哨兵，必须仍为 100%。跌破要如实报告并解释。
3. 新变体（typoFuzzy / naturalQuery / mixedLang / stale）的分数**如实报告，包括 0%**；不得为了让分数好看而反复改构造。
4. 门禁阈值不下调（`eval/gate.ts` 不动）。
5. 语料/查询集指纹会变，`baseline.json` 与 `dedupBaseline.json` 重建；报告开头声明 v2 数字作废、v2 与 v3 不可比。
6. 不修改 `src/` 下的检索实现来「救分」。本任务只改评估数据与评估口径。

## 2. 现有代码事实（已核对）

- `eval/buildCorpus.ts`：20 主题 × 12 类目 = 240 单元；每单元 primary +（每 5 个）translated +（每 20 个）mirror + forum = 540 页；`CORPUS_VERSION = "corpus-v2-selfconsistent-2026-11-09"`；`pinyinOfPage` 只按主题/类目词序生成；`anchorOfPage` 是正文唯一锚点。
- `eval/buildQueries.ts`：`createCorpusMatcher` 用「标题 + 正文 + URL + 镜像别名 + 拼音」做整串或全 token 包含判定，`canonical = kind !== "mirror"`；`push` 用 `countHits(query) === 1` 把关；负例不足时用「（第N版）」凑数，本次要删掉这个行为。
- `eval/runEval.ts`：`corpusToDocs` 用 URL 哈希合成 `visits` / `lastVisitMs`；`canonicalPages = pages.filter(kind !== "mirror")`；`retrievalDocs` 只排除 mirror；`buildSiblingGroups(canonicalPages)`；`BASELINE_NOTE` 当前写的是 NFKC 构成；只有非 `--compare` 才写 `baseline.json`。
- `eval/corpusQuality.ts`：标题统计、sameContent、queryCandidates（用 matcher）、extraChars；smoke 集不适用。
- `eval/dedupEval.ts`：直接用 `buildCorpusPages()` 建库，truth 来自 `sameContent` 组。
- `eval/gate.ts`：延迟门禁为「相对劣化 >2% 且绝对 >1ms」；零结果/误召回非零基线用相对阈值。**不改。**
- 测试：`test/corpusQuality.test.ts` 断言版本 `/^corpus-v2/`、正向查询 `hitUrls(query)[0] === expectedUrl`；`test/dedupGate.test.ts` 用本地常量基线，不受影响。

## 3. 语料 v3 设计（`eval/buildCorpus.ts`）

### 3.1 版本与数据模型

- `CORPUS_VERSION = "corpus-v3-difficulty-2026-11-09"`。
- `CorpusPage.kind` 扩展为 `"primary" | "translated" | "mirror" | "forum" | "archive"`。
- 新增字段：
  - `updatedAt: string`：ISO UTC 时间，评估用它合成 `lastVisitMs`，供 freshness 实验；
  - `archivedFrom: string | null`：归档页对应的现行页 URL；非归档页为 `null`。
- `pinyinOfPage` 对 `mirror` / `archive` 返回 `null`（它们不是独立检索目标，title 也不由其主题/类目词序构成）。

### 3.2 页数与结构

- 保留 240 单元与原有 primary / translated / mirror / forum 生成规则（title 文本不变）。
- 对 `unit % 8 === 0 || unit % 8 === 3` 的 60 个单元，追加 1 篇 `archive` 页（旧版），合计 **600 页**。
  - 归档页 URL：`https://<原 host>/archive/2023/<slug>-<cat>`（与现行页 URL 不同）。
  - 归档页标题（两页必须可区分、互不为前缀）：
    - zh：`${subj.zh.text} 的 ${cat.zh.text} 旧版存档（2023 第 ${unit} 号）`（「的」把两段汉字隔开，避免归档页的拼音首字母序列与现行页相邻相同）
    - en：`${subj.en} ${cat.en} — Archived 2023 (Rev ${unit})`
  - 归档页不含 `" · "` 分隔符，避免标题类哨兵查询把它当作同标题页。
  - 归档页 `sameContent = null`、`mirrorOf = null`、`archivedFrom = 现行页 URL`。
- `updatedAt`：
  - primary / translated / forum：`2026-09-01T00:00:00.000Z` 起按 `unit` 偏移（近期）；
  - mirror：与其源页一致；
  - archive：`2023-06-01T00:00:00.000Z` 起按 `unit` 偏移（旧）。
- `main()` 的统计行补 `归档 N 篇（折叠后 M 个独立目标）`。

### 3.3 正文改为「接近真实网页」的渲染（只影响体感与噪声，不改变唯一锚点）

替换 `zhBody` / `enBody` 为分段渲染，同时保留原有自然句（含 `anchorOfPage` 锚点句）：

- 页首：站点导航 + 面包屑（只含当前主题/类目，**不列出其他类目**，避免制造非预期命中）。
- 4 个 `##` 小节（标题层级），每节 200–300 字，使 `chunkBody` 至少产出 4 块：
  1. 背景（含 anchors 句子）
  2. 实践要点（含类目 focus、关键字句、代码块）
  3. 上线与回滚（含主题共享句）
  4. 延伸阅读 / 页脚（版权、备案号、隐私政策等噪声）
- 同主题多页共享模板句（例如「本文属于『主题』系列」），制造真实的模板重合；锚点句仍然单元唯一。
- 归档页正文：旧模板 + 过时结论（旧版本号、旧建议），并**逐字包含 stale 共享句**：
  - zh：`本文讨论${subj.zh.text}中的${cat.zh.text}问题，重点看${subj.zhKeywords[0]}。`
  - en：`This article discusses ${subj.en} ${cat.en.toLowerCase()} and focuses on ${subj.enKeywords[1]}.`
- 现行页正文也必须逐字包含同一句（供 stale 查询）。
- 归档页正文与现行页正文要有实质差异（simhash 距离 > 3），且标题 token Jaccard < 0.8，避免落盘索引把它们物理合并。

### 3.4 锚点/术语 API 不变

`anchorOfPage`、`termsOfPage`、`pinyinOfPage` 的签名保持；新增导出：

```ts
export function staleSentenceOf(page: CorpusPage): string | null; // archive/非归档都返回共享句（按 lang）
export function archiveOf(pages: readonly CorpusPage[], page: CorpusPage): CorpusPage | null;
```

## 4. 查询集 v3 设计（`eval/buildQueries.ts`）

### 4.1 唯一性口径扩展

- `EvalQuery` 新增：
  - `uniquenessProbe?: string`：用于判定唯一答案的锚点/原文（可能不出现在 query 里，如错拼纠正前的原文）；
  - `blockGap?: number`：crossBlock 两词所在块的下标差，测试断言 `>= 2`。
- `push` 统一用 `probe = item.probe ?? rawQuery` 调 `matcher.countHits(probe)`，仍要求 `=== 1`；写入 `uniquenessProbe`（仅当 probe 与 query 不同）。
- 文档注释说明：typo/natural/mixedLang 的答案唯一性由 probe 保证；stale 的答案唯一性由「归档页折叠」保证（与 mirror 同一规则）。
- **删除负例的「（第N版）」凑数逻辑**；改从候选池筛选 `countHits === 0` 的前 150 条。

### 4.2 变体清单与条数

| 变体 | 条数 | 构造 |
|---|---|---|
| titlePrefix / titleSubstr / bodyFragment / urlPrefix / fullwidth / mixedCase / pinyinInitials / pinyinFull / crossBlock | 150/150/150/100/90/90/80/70/120 | **与 v2 相同**（crossBlock 增加块距约束，见下） |
| typoFuzzy | 80 | 取唯一标题前缀，对最长拉丁词做相邻换位或对最长汉字段删 1 字；`probe = 原文` |
| naturalQuery | 80 | `关于${anchor}，实际项目里怎么做比较稳妥？` / `In practice, ${anchor} — what should I change first?`；`probe = anchor` |
| mixedLang | 60 | 仅中文页：`${唯一标题前缀} 到底怎么配置`；前缀必须含拉丁字母；`probe = 前缀` |
| stale | 60 | 60 篇现行 primary + 其 archive；`query = 共享句`，`probe = 共享句`；`subset = stale.zh / stale.en` |
| negative | 150 | 语料中 0 命中的候选；`candidateCount = 0` |

- 正向合计 1280，总计 1430。
- crossBlock 改为：`Math.abs(termChunk - anchorChunk) >= 2`（相隔 ≥2 块）；写入 `blockGap`。
- `TARGETS` 增加新变体；新变体生成不足时**抛错**（不能静默少条）。

### 4.3 负例扩充到 150

- `NEGATIVE_QUERIES` 扩为「手写 ~90 条 + 领域词 × 技术限定词生成池」；按顺序取 `countHits === 0 && !seen` 的前 150 条，不足则抛错。
- 手写重点：词面撞技术词汇但主题不同（零知识证明、图神经网络、时序数据库、虚拟线程等）。

## 5. 评估口径适配（`eval/runEval.ts`）

1. `canonicalPages = pages.filter(p => p.kind !== "mirror" && p.kind !== "archive")`。
2. `retrievalDocs` 仍只排除 mirror（归档页保留，参与竞争，用于 stale 实验）。
3. `corpusToDocs`：
   - `visits`：archive 固定为 `2`，其余仍 `6 + h % 40`；
   - `lastVisitMs`：优先用 `p.updatedAt`（`Date.parse`），解析失败才回退哈希；`constantHot` 分支保持。
4. `CorpusSummary` 增加 `archives: number`；smoke 分支写 0；输出语料行补「归档 60 篇（折叠，不参与唯一性判定）」。
5. `configNote` 的热表说明改为「visits 合成；lastVisit 来自语料 updatedAt（归档页更旧）」。
6. `BASELINE_NOTE` 改为 v3 构成说明：明确「v2 的 MRR 0.8582 与逐变体数字作废、跨版本不可比；本版提升/下降只用于定位能力缺口，不是调参」。
7. 语料质量打印块补一行 `acceptableApplied 合计 = 0`（来自 `corpusQuality.acceptableApplied`）。
8. `--compare` 仍只写 `latest.json`；重建基线用不带 `--compare` 的运行。

## 6. 语料质量口径（`eval/corpusQuality.ts`）

- `canonicalPages = pages.filter(kind !== "mirror" && kind !== "archive")`（唯一性/hittable 口径）。
- 标题统计（`titleUniqueness`、`prefixTwinGroups`）改为 `pages.filter(kind !== "mirror")`，把 archive 纳入「标题可区分」检查。
- `queryStats` 用 `q.uniquenessProbe ?? q.query`。
- 新增 `acceptableApplied: number`：用 `buildSiblingGroups(canonicalPages)` + `acceptableUrlsFor(probe, expectedUrl, groups)` 统计 `length >= 2` 的正向查询数；v3 必须为 0。
- `rawPages/mirrorPages` 之外新增 `archivePages`，并在 runEval 打印。

## 7. 去重评估（`eval/dedupEval.ts`）

- 建库语料改为 `buildCorpusPages().filter(p => p.kind !== "archive")`：归档页是「过时版本」，不是同内容重复，纳入会污染 TP/FP 口径。
- 相应输出说明「已排除 archive」。门禁逻辑不动。
- `npm run eval:dedup -- --update-baseline` 重建 `eval/dedupBaseline.json`。

## 8. 测试（`test/corpusQuality.test.ts` 等）

更新/新增断言：

1. `CORPUS_VERSION` 匹配 `/^corpus-v3/`，页面数 600，`archivePages === 60`。
2. 每条正向查询 `hitUrls(probe).length === 1` 且 `[0] === expectedUrl`；`candidateCount === 1`。
3. `corpusQuality.acceptableApplied === 0`；`prefixTwinGroups === 0`；`exactDuplicatePages === 0`。
4. 新变体各条数达标：typoFuzzy 80、naturalQuery 80、mixedLang 60、stale 60、negative 150。
5. typoFuzzy：`query !== probe`，且 query 与 probe 的编辑距离为 1（换位算 1 次）。
6. crossBlock：`blockGap >= 2`，且 `literalUnreachable === true`。
7. stale：每个 stale 查询的期望页有对应 archive；两页标题不同且互不为前缀；archive 的 `updatedAt <` 现行页。
8. 饱和变体：7 个变体条数与 v2 相同（150/150/100/90/90/80/70），且每条仍 `candidateCount === 1`（构造未变）。
9. 负例：150 条且全部 `hitUrls === []`。

## 9. 执行步骤（顺序固定）

1. 改 `eval/buildCorpus.ts` → `npm run eval:build` 生成新 corpus/queries，检查构建自检全部通过。
2. 改 `eval/buildQueries.ts` → 再跑 `npm run eval:build`，确认条数与候选数。
3. 改 `eval/corpusQuality.ts` / `eval/runEval.ts` / `eval/dedupEval.ts`。
4. 更新测试并跑 `npx tsc --noEmit`、`npx vitest run`。
5. `npm run eval` 重建 `eval/baseline.json`（写 v3 基线 + baselineNote + 五次延迟采样）。
6. `npm run eval -- --compare` 复跑同口径对比（应零差异，仅延迟抖动）。
7. `npm run eval:dedup -- --update-baseline` 重建去重基线；再 `npm run eval:dedup` 复跑（退出码 0）。
8. 汇报：旧数字作废声明、全套质量指标、逐变体 MRR/Recall@10/Top-1/零结果率、哨兵 7 项、新变体如实分数、门禁退出码。

## 10. 验收标准

- `tsc --noEmit` 退出码 0；`vitest run` 全绿。
- `queries.jsonl`：1430 条（1280 正 + 150 负）；所有正向 `candidateCount === 1`；`acceptableApplied === 0`。
- 7 个饱和变体仍为 100%（Top-1 / Recall@10），若跌破需给出解释且不得通过放宽阈值修复。
- `eval/baseline.json` 的 `corpusVersion` 为 `corpus-v3-difficulty-2026-11-09`，`dataset.corpus.sha256` / `dataset.queries.sha256` 为新指纹，含 `baselineNote` 与 `latencySamplesMs`（5 个）。
- `npm run eval -- --compare`、`npm run eval:dedup` 退出码均为 0。
- 报告开头明确「v2 数字作废，v2 与 v3 不可比」。

## 11. 明确不做

- 不实现拼写容错 / 查询理解 / freshness 排序改进（本轮只测量缺口）。
- 不改 `src/` 召回与排序代码。
- 不调低任何门禁阈值。
- 不为提升新变体分数而反复调整语料构造。
