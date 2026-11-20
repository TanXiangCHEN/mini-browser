# v3 语料实施任务

- [x] T1 `eval/buildCorpus.ts`：版本号 v3；`kind` 增加 `archive`；新增 `updatedAt` / `archivedFrom`；60 篇归档页（`unit % 8 === 0 || unit % 8 === 3`）；正文改为噪声化分段渲染；新增 `staleSentenceOf` / `archiveOf`；`pinyinOfPage` 对 mirror/archive 返回 null；`main()` 统计归档数。
- [x] T2 `eval/buildCorpus.ts` 构建自检：600 页 / 60 归档 / 标题唯一 / 归档与现行页标题互不为前缀 / 正文含锚点与 stale 共享句。
- [x] T3 `eval/buildQueries.ts`：`EvalQuery` 增加 `uniquenessProbe` / `blockGap`；`push` 用 probe 判定唯一性；删除负例「（第N版）」凑数；新增 typoFuzzy 80 / naturalQuery 80 / mixedLang 60 / stale 60；crossBlock 块距 ≥2 并记录 `blockGap`；负例池扩到 150。
- [x] T4 `npm run eval:build`：确认 1430 条（1280 正 + 150 负），所有正向 `candidateCount === 1`，无变体条数不足。
- [x] T5 `eval/corpusQuality.ts`：canonical 排除 archive；标题统计含 archive；queryStats 用 probe；新增 `acceptableApplied` 与 `archivePages`。
- [x] T6 `eval/runEval.ts`：canonical 排除 archive；retrieval 保留 archive；`corpusToDocs` 用 `updatedAt` 合成 lastVisit、archive visits=2；`CorpusSummary.archives`；更新 `BASELINE_NOTE` 与 `configNote`；打印 `acceptableApplied`。
- [x] T7 `eval/dedupEval.ts`：建库过滤 archive，输出说明；门禁逻辑不动。
- [x] T8 `test/corpusQuality.test.ts`：版本 v3、probe 唯一性、`acceptableApplied=0`、新变体条数、typo 编辑距离、crossBlock blockGap、stale 归档对、饱和变体构造未变、负例 150 条零命中。
- [x] T9 `npx tsc --noEmit` 与 `npx vitest run` 全绿。
- [x] T10 `npm run eval` 重建 `eval/baseline.json`（v3，五次延迟采样，baselineNote）。
- [x] T11 `npm run eval -- --compare` 复跑，记录零差异输出。
- [x] T12 `npm run eval:dedup -- --update-baseline` 重建 `eval/dedupBaseline.json`；`npm run eval:dedup` 退出码 0。
- [x] T13 汇报：旧数字作废声明、质量指标全套、逐变体指标表（含 4 个新变体如实分数）、7 个哨兵确认、门禁退出码。
