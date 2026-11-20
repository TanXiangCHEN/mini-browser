/**
 * 阶段②诊断：意图词（api / docs / 用法 / 怎么用）是否拖垮了 FTS 的 AND 语义。
 *
 * 背景：`src/recall/persistentStore.ts` 的整篇级 FTS 用 `buildFtsMatchQuery`
 * （FTS5 并列短语＝AND），块级"逐词 OR 聚合"又被覆盖率下限
 * （`coverage < MIN_TERM_COVERAGE` 直接 continue）抵消——于是「文档里有实体词、
 * 但没有意图词」的查询会整条归零（binascii api / smtplib api / 500 Internal 用法）。
 *
 * 本脚本从正式查询集派生一份**只留锚点**的对照集（去掉合成上去的意图词），
 * 预期与期望 URL 完全一致。若对照集分数显著高于正式集，即证实问题出在
 * "意图词 + AND 语义"，而不是实体词本身召不回。
 *
 * 用法：
 *   npx tsx eval/buildIntentWordAblation.ts
 *   npx tsx eval/runEval.ts --corpus-file eval/corpus.real.jsonl \
 *     --queries eval/queries.addressbar.anchoronly.jsonl --no-write
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AddressBarQuery } from './buildAddressBarQueries';

const EVAL_DIR = dirname(fileURLToPath(import.meta.url));
const SRC_PATH = join(EVAL_DIR, 'queries.addressbar.jsonl');
const OUT_PATH = join(EVAL_DIR, 'queries.addressbar.anchoronly.jsonl');

interface Row extends AddressBarQuery {
  anchor?: string;
}

function main(): void {
  if (!existsSync(SRC_PATH)) {
    console.error(`找不到 ${SRC_PATH}，请先运行 npm run eval:build:addressbar`);
    process.exit(1);
  }
  const rows = readFileSync(SRC_PATH, 'utf8')
    .split(/\r?\n/)
    .filter((l) => l.trim() !== '')
    .map((l) => JSON.parse(l) as Row);

  const out: Row[] = [];
  const samples: Array<{ from: string; to: string }> = [];
  let stripped = 0;
  let kept = 0;
  for (const r of rows) {
    const isIntent = r.variant === 'shortNL' || r.variant === 'mixedLang';
    if (isIntent && r.anchor && r.anchor !== r.query) {
      // query 被覆写成锚点；原查询另存一份，供日志展示"从 → 到"
      samples.push({ from: r.query, to: r.anchor });
      out.push({ ...r, query: r.anchor, derivedFrom: `${r.derivedFrom}|anchoronly` });
      stripped += 1;
    } else {
      out.push(r);
      kept += 1;
    }
  }

  writeFileSync(OUT_PATH, `${out.map((r) => JSON.stringify(r)).join('\n')}\n`, 'utf8');

  console.log(`== 意图词消融集 ==`);
  console.log(`去掉意图词（只留锚点）：${stripped} 条；原样保留：${kept} 条`);
  console.log(`对照集：${OUT_PATH}`);
  console.log(`\n示例（正式集 → 对照集）：`);
  for (const s of samples.slice(0, 8)) {
    console.log(`  ${JSON.stringify(s.from)} → ${JSON.stringify(s.to)}`);
  }
  console.log(
    `\n跑法：npx tsx eval/runEval.ts --corpus-file eval/corpus.real.jsonl --queries ${OUT_PATH} --no-write`,
  );
}

main();
