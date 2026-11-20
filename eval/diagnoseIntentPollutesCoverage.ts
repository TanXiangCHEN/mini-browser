/**
 * 阶段③验证：意图词是否污染了排序层的「标题覆盖度」。
 *
 * 假设：ranker 用**带意图词的原查询**算 titleCoverage，而意图词（api / 用法）
 * 几乎不出现在目标页标题里，于是
 *   ① 正确页的 titleCoverage 直接返回 -1 → match 掉到 0.2 地板；
 *   ② 噪声页同样掉到地板 → 两者只剩 BM25 微弱差异，正确的那个被挤下去。
 *
 * 验证方法：对 Top-1 未中的样本，分别算
 *   - covFull = titleCoverage(原查询, 标题)
 *   - covStrip = titleCoverage(剥掉意图词的实体部分, 标题)
 * 看「用实体部分的覆盖度」是否能把正确页重新拉到噪声页之上。
 *
 * ## 修复后的现状（2026-11-10）
 * 排序层已改为同时用「实体部分」重算覆盖度并取两者更高（ranker.ts 的
 * titleCoverageOf），因此本脚本现在**同时报告修复前后的两种口径**：
 *   - 旧口径：covFull（会误判为标题不匹配）
 *   - 新口径：max(covFull, covStrip)（排序层实际采用）
 * 若「旧口径为 -1 而新口径 ≥ 0」的样本数 > 0，说明排序层修复仍有价值；
 * 若为 0，说明该问题已被其他改动消除。
 *
 * 用法：
 *   npx tsx eval/diagnoseIntentPollutesCoverage.ts
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { canonicalUrl, titleCoverage } from "../src/recall";
import { stripIntentModifiers } from "../src/recall/fts";

const EVAL_DIR = dirname(fileURLToPath(import.meta.url));
const CORPUS_PATH = join(EVAL_DIR, "corpus.real.jsonl");
const QUERIES_PATH = join(EVAL_DIR, "queries.addressbar.jsonl");

interface CorpusPage {
  url: string;
  title: string;
  body: string;
  lang?: string;
}

interface AddressBarQuery {
  query: string;
  expectedUrl: string | null;
  variant: string;
  subset?: string;
  anchor?: string;
}

function loadJsonl<T>(path: string): T[] {
  return readFileSync(path, "utf8")
    .split(/\r?\n/)
    .filter((l) => l.trim() !== "")
    .map((l) => JSON.parse(l) as T);
}

/** match 质量：与 ranker.matchQualityOf 的 coverage 分支同口径 */
function matchOf(cov: number): number {
  return cov >= 0 ? 0.55 + 0.45 * cov : 0.2;
}

function main(): void {
  if (!existsSync(CORPUS_PATH) || !existsSync(QUERIES_PATH)) {
    console.error("缺少语料或查询集");
    process.exit(1);
  }
  const pages = loadJsonl<CorpusPage>(CORPUS_PATH);
  const queries = loadJsonl<AddressBarQuery>(QUERIES_PATH);
  const byUrl = new Map(pages.map((p) => [canonicalUrl(p.url) || p.url, p]));

  // 手工挑出已知的 Top-1 未中样本（来自 --debug-top1 实测）
  const suspects = queries.filter(
    (q) =>
      q.expectedUrl !== null &&
      ["Árbol de api", "font - CSS api", "Grid Column"].includes(q.query),
  );

  console.log("== 意图词对标题覆盖度的影响（Top-1 未中样本）==\n");
  for (const q of suspects) {
    const expected = byUrl.get(canonicalUrl(q.expectedUrl!) || q.expectedUrl!);
    const strip = stripIntentModifiers(q.query);
    const entity = strip?.text ?? q.query;

    console.log(`查询「${q.query}」  实体部分「${entity}」`);
    if (!expected) {
      console.log("  期望页不在语料里");
      continue;
    }
    const covFull = titleCoverage(q.query, expected.title);
    const covStrip = titleCoverage(entity, expected.title);
    console.log(`  期望页标题：${expected.title}`);
    console.log(
      `  cov(原查询)=${covFull.toFixed(4)} → match=${matchOf(covFull).toFixed(4)}`,
    );
    console.log(
      `  cov(实体部分)=${covStrip.toFixed(4)} → match=${matchOf(covStrip).toFixed(4)}`,
    );
    console.log(
      `  结论：${covStrip > covFull ? "实体部分的覆盖度更高，可用" : "实体部分没有改善"}`,
    );
    console.log();
  }

  // 全量体检：地址栏集里所有正向查询，统计「意图词让正确页掉到 -1」的比例
  let withIntent = 0;
  let fullNegative = 0;
  let stripPositive = 0;
  const samples: string[] = [];
  for (const q of queries) {
    if (q.expectedUrl === null) continue;
    const page = byUrl.get(canonicalUrl(q.expectedUrl) || q.expectedUrl);
    if (!page) continue;
    const strip = stripIntentModifiers(q.query);
    if (!strip) continue;
    withIntent += 1;
    const covFull = titleCoverage(q.query, page.title);
    const covStrip = titleCoverage(strip.text, page.title);
    if (covFull < 0) fullNegative += 1;
    if (covFull < 0 && covStrip >= 0) {
      stripPositive += 1;
      if (samples.length < 8) {
        samples.push(`    ${JSON.stringify(q.query)} → cov ${covFull} ⇒ ${covStrip.toFixed(3)}`);
      }
    }
  }
  console.log("== 全量体检：地址栏集正向查询 ==");
  console.log(`  含意图词的查询：${withIntent} 条`);
  console.log(`  旧口径 cov(原查询) = -1（正确页被判定为标题不匹配）：${fullNegative} 条`);
  console.log(`  新口径（实体部分）能救回（cov ≥ 0）：${stripPositive} 条`);
  if (samples.length > 0) {
    console.log("  样例：");
    for (const s of samples) console.log(s);
  }
  console.log(
    `  结论：排序层修复后，这 ${stripPositive} 条正确页不再掉到 0.2 地板，`,
  );
  console.log(
    `        与「URL 路径含意图词的噪声页」按标题覆盖度拉开差距（ranker.ts 的 titleCoverageOf）。`,
  );
}

main();
