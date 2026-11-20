/**
 * 阶段③诊断：地址栏集 shortNL 变体在部分语种上分数偏低的原因归因。
 *
 * 要回答的问题（先出证据，不猜）：
 *   ① 期望页是「根本没进 FTS 的前 8 名」（召回不足），还是「进了但被别的候选挤掉」？
 *   ② 失败查询里的锚点词，是不是存在**在语料中几乎每篇都出现**的高频泛化词
 *      （如葡语冠词 à、西语 el/al、德语 alle、英语 to），把 AND 判定稀释成
 *      「匹配任意一篇」？
 *   ③ 这些词与阶段②修掉的「意图词」是不是同一类问题的两端
 *      （一个文档里没有 → 归零；一个文档里到处都是 → 候选爆炸）？
 *
 * 用法：
 *   npx tsx eval/diagnoseShortNL.ts
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PersistentIndex } from "../src/recall";
import { canonicalUrl } from "../src/recall";
import { ftsIndexText, stripIntentModifiers } from "../src/recall/fts";

const EVAL_DIR = dirname(fileURLToPath(import.meta.url));
const CORPUS_PATH = join(EVAL_DIR, "corpus.real.jsonl");
const QUERIES_PATH = join(EVAL_DIR, "queries.addressbar.jsonl");

interface CorpusPage {
  url: string;
  title: string;
  body: string;
  lang?: string;
  kind?: string;
  updatedAt?: string;
}

interface AddressBarQuery {
  query: string;
  expectedUrl: string | null;
  variant: string;
  subset?: string;
  anchor?: string;
  derivedFrom?: string;
}

function loadJsonl<T>(path: string): T[] {
  return readFileSync(path, "utf8")
    .split(/\r?\n/)
    .filter((l) => l.trim() !== "")
    .map((l) => JSON.parse(l) as T);
}

/** 查询侧的词元：与 ftsIndexText 同一套切分规则 */
function tokensOf(text: string): string[] {
  return ftsIndexText(text).split(/\s+/).filter(Boolean);
}

async function main(): Promise<void> {
  if (!existsSync(CORPUS_PATH) || !existsSync(QUERIES_PATH)) {
    console.error("缺少语料或查询集，请先运行 npm run eval:build:addressbar 与 corpus:real");
    process.exit(1);
  }
  const pages = loadJsonl<CorpusPage>(CORPUS_PATH);
  const queries = loadJsonl<AddressBarQuery>(QUERIES_PATH);

  // ---- 词级文档频率：DF 占比越高，该词越没有区分度 ----
  const df = new Map<string, number>();
  for (const p of pages) {
    for (const t of new Set(tokensOf(`${p.title ?? ""} ${p.body ?? ""}`))) {
      df.set(t, (df.get(t) ?? 0) + 1);
    }
  }
  const total = pages.length;

  const byUrl = new Map(pages.map((p) => [canonicalUrl(p.url) || p.url, p]));
  const dbDir = mkdtempSync(join(tmpdir(), "omnibox-diag-"));
  const index = new PersistentIndex({
    dbPath: join(dbDir, "index.db"),
    maxAliasesPerDoc: 3,
  });

  const snl = queries.filter((q) => q.variant === "shortNL" && q.expectedUrl !== null);

  const rows: Array<{
    subset: string;
    query: string;
    anchor: string;
    expectedUrl: string;
    expectedTitle: string;
    ftsRank: number;
    relaxedRank: number;
    tokens: Array<{ t: string; df: number; ratio: number }>;
    top: string[];
  }> = [];

  try {
    await index.ready();
    await index.upsertDocuments(
      pages.map((p, i) => ({
        id: `c${i}`,
        url: p.url,
        title: p.title,
        body: p.body,
        lang: p.lang,
        visits: 6,
        firstVisit: Date.now() - 86400000,
        lastVisit: Date.now(),
      })),
    );
    await index.flush();

    for (const q of snl) {
      const ctx = {
        signal: new AbortController().signal,
        limit: 8,
        locale: "zh-CN",
      };
      const strict = await index.fts.search(q.query, ctx);
      const strip = stripIntentModifiers(q.query);
      const relaxed = strip ? await index.fts.search(strip.text, ctx) : [];
      const expectedKey = canonicalUrl(q.expectedUrl!) || q.expectedUrl!;
      const rankOf = (list: readonly { url: string }[]): number => {
        const i = list.findIndex((c) => (canonicalUrl(c.url) || c.url) === expectedKey);
        return i < 0 ? 0 : i + 1;
      };
      const anchorText = q.anchor ?? q.query;
      rows.push({
        subset: q.subset ?? "shortNL",
        query: q.query,
        anchor: anchorText,
        expectedUrl: expectedKey,
        expectedTitle: byUrl.get(expectedKey)?.title ?? "（不在语料里）",
        ftsRank: rankOf(strict),
        relaxedRank: rankOf(relaxed),
        tokens: tokensOf(anchorText).map((t) => ({
          t,
          df: df.get(t) ?? 0,
          ratio: (df.get(t) ?? 0) / total,
        })),
        top: strict.slice(0, 3).map((c) => c.url),
      });
    }
  } finally {
    await index.close();
    try {
      rmSync(dbDir, { recursive: true, force: true });
    } catch {
      /* Windows 文件占用，留在 temp 不影响结果 */
    }
  }

  // ---- 按语种汇总 ----
  const bySubset = new Map<string, typeof rows>();
  for (const r of rows) {
    if (!bySubset.has(r.subset)) bySubset.set(r.subset, []);
    bySubset.get(r.subset)!.push(r);
  }

  console.log(`== shortNL 分语种 · FTS 通道单独归因（语料 ${total} 篇）==`);
  console.log(
    "语种     n   FTS命中  FTS-MRR  放宽命中  含高DF泛化词的条数  最常见泛化词",
  );
  for (const [subset, list] of [...bySubset.entries()].sort()) {
    const hits = list.filter((r) => r.ftsRank > 0);
    const mrr =
      hits.length === 0
        ? 0
        : hits.reduce((s, r) => s + 1 / r.ftsRank, 0) / list.length;
    const relaxedHits = list.filter((r) => r.relaxedRank > 0).length;
    // 泛化词：DF 占比 ≥ 30%
    const generic = list.filter((r) => r.tokens.some((t) => t.ratio >= 0.3));
    const freq = new Map<string, number>();
    for (const r of list) {
      for (const t of r.tokens) {
        if (t.ratio >= 0.3) freq.set(t.t, (freq.get(t.t) ?? 0) + 1);
      }
    }
    const topGeneric = [...freq.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4)
      .map(([t, n]) => `${t}(${n})`)
      .join(" ");
    console.log(
      `${subset.padEnd(9)} ${String(list.length).padStart(2)}   ${String(hits.length).padStart(4)}   ${mrr.toFixed(4)}   ${String(relaxedHits).padStart(6)}      ${String(generic.length).padStart(4)}              ${topGeneric}`,
    );
  }

  console.log(`\n== 逐条明细（仅列 FTS 未命中的）==`);
  for (const r of rows.filter((x) => x.ftsRank === 0)) {
    console.log(`\n[${r.subset}] ${JSON.stringify(r.query)}  anchor=${JSON.stringify(r.anchor)}`);
    console.log(`  期望页标题：${r.expectedTitle}`);
    console.log(`  放宽档名次：${r.relaxedRank === 0 ? "未命中" : r.relaxedRank}`);
    console.log(
      `  锚点词 DF：${r.tokens
        .map((t) => `${t.t}=${t.df}/${total}(${(t.ratio * 100).toFixed(0)}%)`)
        .join("  ")}`,
    );
    console.log(`  FTS top3：${r.top.join(" | ")}`);
  }

  // ---- 关键统计：泛化词与失败的相关性 ----
  const failed = rows.filter((r) => r.ftsRank === 0);
  const failedGeneric = failed.filter((r) => r.tokens.some((t) => t.ratio >= 0.3));
  const okGeneric = rows.filter(
    (r) => r.ftsRank > 0 && r.tokens.some((t) => t.ratio >= 0.3),
  );
  console.log(`\n== 相关性检查 ==`);
  console.log(
    `FTS 未命中 ${failed.length} 条，其中含 DF≥30% 泛化词 ${failedGeneric.length} 条`,
  );
  console.log(
    `FTS 命中 ${rows.length - failed.length} 条，其中含 DF≥30% 泛化词 ${okGeneric.length} 条`,
  );
  console.log(
    `→ 若「含泛化词」几乎只出现在失败样本里，说明泛化词是主因；若两边都有，说明是别的原因。`,
  );
}

void main();
