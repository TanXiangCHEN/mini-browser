/**
 * 去重（SimHash 近似合并）的成对标注评估。
 *
 * 标注口径：
 * - 同一 `sameContent` 组内的两篇文档 = 真重复（多语言版本 / 移动端镜像）
 * - 跨组（含任一篇 `sameContent === null`）的两篇文档 = 非重复
 *
 * 指标按「文档对」计算：
 * - TP = 被判为同内容、且标注为同组的对
 * - FP = 被判为同内容、但跨组的对（误合并）
 * - FN = 标注同组、但没有被判为同内容的对（漏合并）
 *
 * 判定来自真实落盘索引：把语料按顺序灌进 PersistentStore，再取每篇文档的
 * 「内容组」——docId、URL 结构镜像与 hreflang 跨语言关联共同决定（不同语言的正文
 * 并不合并，但同一 hreflang 内容组的多语言版本归为同一内容组；同语言镜像按
 * host 前缀 / path / 跟踪参数三条 URL 信号归并，不依赖 SimHash 距离）。
 * 同时提供一个参数化的去重模拟器，用同一标注集做阈值 / 第二判据的网格对比；
 * 模拟器与真实存储在默认参数下的分簇必须完全一致（脚本内自动校验）。
 *
 * 用法：
 *   npm run eval:dedup                  # 当前策略 + 候选策略网格
 *   npm run eval:dedup -- --detail      # 额外打印每一对真重复的 hash 距离
 *   npm run eval:dedup -- --update-baseline  # 重新确认并写入 eval/dedupBaseline.json
 *
 * 退出码（硬门禁）：
 * - 误合并对数 > 0 → FAIL（无容差）；
 * - 真重复召回率 < 95% → FAIL（不得靠放松判据换召回）；
 * - 模拟器与真实存储分簇不一致 → FAIL（测量已与实现脱节）；
 * - 标注集（语料行数 / 指纹）与 eval/dedupBaseline.json 不一致 → FAIL 并提示重新确认基准；
 * - 标注集未变但 TP/FP/FN 与基准不一致 → FAIL 并提示重新确认基准。
 */
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CORPUS_VERSION, buildCorpusPages, type CorpusPage } from "./buildCorpus";
import { ftsIndexText } from "../src/recall/fts";
import { mirrorKeyOf } from "../src/recall/mirrorUrl";
import { PersistentStore } from "../src/recall/persistentStore";
import { simhash64, simhashDistance } from "../src/recall/simhash";
import { canonicalUrl } from "../src/recall/types";

const NOW = Date.UTC(2026, 0, 1);

interface DedupConfig {
  label: string;
  /** 汉明距离上限（存储层当前为 3） */
  maxDistance: number;
  /** 标题规范化后的 Jaccard 下限；undefined = 不加第二判据 */
  titleMinJaccard?: number;
  /** 计算 SimHash 前丢掉文档频率 > maxDf 的 token；undefined = 不过滤 */
  maxDf?: number;
}

interface SimDoc {
  cluster: number;
  hash: string;
  /** 创建该内容行的页面下标（标题 / 正文比对只针对这一篇） */
  titleIndex: number;
  body: string;
  visits: number;
  /** 内容行自身语言（与存储层 documents.lang 同口径） */
  lang: string;
  /** 归入该内容行的全部 URL 镜像键（镜像合并的传递性） */
  mirrorKeys: Set<string>;
}

interface PairStats {
  truthPairs: number;
  predictedPairs: number;
  tp: number;
  fp: number;
  fn: number;
  precision: number;
  recall: number;
}

function pairKey(i: number, j: number): string {
  return i < j ? `${i}-${j}` : `${j}-${i}`;
}

/** 真重复对的集合（同组内所有两两组合） */
function truthPairSet(pages: readonly CorpusPage[]): Set<string> {
  const groups = new Map<string, number[]>();
  pages.forEach((p, i) => {
    if (!p.sameContent) return;
    const list = groups.get(p.sameContent) ?? [];
    list.push(i);
    groups.set(p.sameContent, list);
  });
  const out = new Set<string>();
  for (const list of groups.values()) {
    for (let a = 0; a < list.length; a += 1) {
      for (let b = a + 1; b < list.length; b += 1) {
        out.add(pairKey(list[a], list[b]));
      }
    }
  }
  return out;
}

/**
 * 页面 hreflang 互指得到的内容组键（与存储层 langGroupKeyOf 同口径）：
 * 自身 URL 与声明的所有 href 取字典序最小 canonical URL；没有互指则为空串。
 */
function pageLangGroup(page: CorpusPage): string {
  const urls = new Set<string>([canonicalUrl(page.url) || page.url]);
  for (const alt of page.hreflang) {
    const href = alt.href.trim();
    if (href !== "") urls.add(canonicalUrl(href) || href);
  }
  if (urls.size <= 1) return "";
  return [...urls].sort()[0];
}

/** 真实落盘索引的内容组：hreflang 组键优先，否则退回 docId（正文仍是各存各的） */
function storeClusters(pages: readonly CorpusPage[]): string[] {
  const dir = mkdtempSync(join(tmpdir(), "dedup-eval-"));
  const store = new PersistentStore(join(dir, "dedup.db"), { now: () => NOW });
  try {
    store.upsert(
      pages.map((p, i) => ({
        id: `d${i}`,
        url: p.url,
        title: p.title,
        body: p.body,
        lang: p.lang,
        htmlLang: p.htmlLang,
        hreflang: p.hreflang,
        visits: 1,
        firstVisit: NOW,
        lastVisit: NOW,
      })),
    );
    store.flush();
    return pages.map((p) => {
      const view = store.debugGetDocument(p.url);
      if (!view) return "<missing>";
      return view.langGroup !== "" ? `g:${view.langGroup}` : `d:${view.docId}`;
    });
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

/** 把同一 hreflang 内容组的页面归到同一个簇（只归组，不合并正文） */
function unionByLangGroup(
  pages: readonly CorpusPage[],
  clusters: readonly number[],
): number[] {
  const groupOf = pages.map(pageLangGroup);
  const parent = clusters.map((_, i) => i);
  const find = (x: number): number => {
    let cur = x;
    while (parent[cur] !== cur) {
      parent[cur] = parent[parent[cur]];
      cur = parent[cur];
    }
    return cur;
  };
  const unite = (a: number, b: number): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };
  // 同一 hreflang 组的页面归到一起；同一物理簇内的页面也归到一起
  const groupFirst = new Map<string, number>();
  pages.forEach((_, i) => {
    const g = groupOf[i];
    if (g === "") return;
    const first = groupFirst.get(g);
    if (first === undefined) groupFirst.set(g, i);
    else unite(first, i);
  });
  const physicalFirst = new Map<number, number>();
  clusters.forEach((c, i) => {
    const first = physicalFirst.get(c);
    if (first === undefined) physicalFirst.set(c, i);
    else unite(first, i);
  });
  return pages.map((_, i) => find(i));
}

function titleTokens(title: string): Set<string> {
  return new Set(ftsIndexText(title).split(/\s+/).filter(Boolean));
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const t of a) if (b.has(t)) inter += 1;
  return inter / (a.size + b.size - inter);
}

/** 每篇文档的 token 词频（用于按文档频率剥离模板） */
function tokenDf(pages: readonly CorpusPage[]): Map<string, number> {
  const df = new Map<string, number>();
  for (const page of pages) {
    for (const token of new Set(ftsIndexText(page.body).split(/\s+/).filter(Boolean))) {
      df.set(token, (df.get(token) ?? 0) + 1);
    }
  }
  return df;
}

function hashOf(page: CorpusPage, df?: Map<string, number>, maxDf?: number): string | null {
  if (page.body.trim() === "") return null;
  if (!df || maxDf === undefined) return simhash64(page.body);
  const kept = ftsIndexText(page.body)
    .split(/\s+/)
    .filter((t) => (df.get(t) ?? 0) <= maxDf);
  if (kept.length === 0) return null;
  return simhash64(kept.join(" "));
}

/** 与 PersistentStore.sameLangOnly 同口径：任一语言未知则允许合并 */
function sameLang(a: string, b: string): boolean {
  const cut = (s: string): string => (s.trim().toLowerCase().split(/[-_]/)[0] ?? "");
  const la = cut(a);
  const lb = cut(b);
  if (la === "" || lb === "") return true;
  return la === lb;
}

/** 与 PersistentStore.upsertOne + findMirror + findSimilar 等价的参数化模拟器 */
function simulate(pages: readonly CorpusPage[], cfg: DedupConfig): number[] {
  const df = cfg.maxDf === undefined ? undefined : tokenDf(pages);
  const titles = pages.map((p) => titleTokens(p.title));
  const clusters: number[] = [];
  const docs: SimDoc[] = [];

  for (let i = 0; i < pages.length; i += 1) {
    const hash = hashOf(pages[i], df, cfg.maxDf);
    const mirrorKey = mirrorKeyOf(pages[i].url) ?? "";
    let best: SimDoc | null = null;

    // 1) URL 结构镜像优先（与存储层 findMirror 一致，不依赖正文相似度）
    if (mirrorKey !== "") {
      for (const doc of docs) {
        if (!doc.mirrorKeys.has(mirrorKey)) continue;
        if (!sameLang(doc.lang, pages[i].lang)) continue;
        if (doc.body.trim() === "" && pages[i].body.trim() !== "") continue;
        if (!best || doc.visits > best.visits) best = doc;
      }
    }

    // 2) 没命中镜像时才走正文近似（存储层是 mirror ?? findSimilar）
    if (!best && hash) {
      const seen = new Set<number>();
      // 与 PersistentStore.findSimilar 相同的分桶遍历顺序（band 0..3，桶内按创建顺序）
      for (let band = 0; band < 4; band += 1) {
        const prefix = hash.slice(band * 4, band * 4 + 4);
        for (let d = 0; d < docs.length; d += 1) {
          const doc = docs[d];
          if (!doc.hash) continue;
          if (doc.hash.slice(band * 4, band * 4 + 4) !== prefix) continue;
          if (seen.has(d)) continue;
          seen.add(d);
          // 跨语言版本永不物理合并（正文各存各的），只由 hreflang 内容组关联
          if (pages[i].lang !== pages[doc.titleIndex].lang) continue;
          if (simhashDistance(hash, doc.hash) > cfg.maxDistance) continue;
          // 正文完全一致时豁免标题判据（与存储层语义一致）
          if (doc.body !== pages[i].body && cfg.titleMinJaccard !== undefined) {
            if (jaccard(titles[i], titles[doc.titleIndex]) < cfg.titleMinJaccard) continue;
          }
          if (!best || doc.visits > best.visits) best = doc;
        }
      }
    }

    if (best) {
      best.visits += 1;
      if (mirrorKey !== "") best.mirrorKeys.add(mirrorKey);
      clusters.push(best.cluster);
    } else {
      docs.push({
        cluster: docs.length,
        hash: hash ?? "",
        titleIndex: i,
        body: pages[i].body,
        visits: 1,
        lang: pages[i].lang,
        mirrorKeys: new Set(mirrorKey === "" ? [] : [mirrorKey]),
      });
      clusters.push(docs.length - 1);
    }
  }
  return clusters.map((c) => c);
}

function pairStats(pages: readonly CorpusPage[], clusters: readonly (string | number)[]): PairStats {
  const truth = truthPairSet(pages);
  const byCluster = new Map<string, number[]>();
  clusters.forEach((c, i) => {
    const key = String(c);
    const list = byCluster.get(key) ?? [];
    list.push(i);
    byCluster.set(key, list);
  });

  let tp = 0;
  let fp = 0;
  for (const list of byCluster.values()) {
    for (let a = 0; a < list.length; a += 1) {
      for (let b = a + 1; b < list.length; b += 1) {
        if (truth.has(pairKey(list[a], list[b]))) tp += 1;
        else fp += 1;
      }
    }
  }
  const fn = truth.size - tp;
  const predictedPairs = tp + fp;
  return {
    truthPairs: truth.size,
    predictedPairs,
    tp,
    fp,
    fn,
    precision: predictedPairs === 0 ? 1 : tp / predictedPairs,
    recall: truth.size === 0 ? 1 : tp / truth.size,
  };
}

function relation(i: number, j: number, pages: readonly CorpusPage[]): string {
  const a = pages[i];
  const b = pages[j];
  const sameSubj = a.subject === b.subject;
  const sameCat = a.category === b.category;
  const sameLang = a.lang === b.lang;
  if (sameSubj && sameCat) return "同主题·同类目";
  if (sameSubj) return sameLang ? "同主题·跨类目·同语言" : "同主题·跨类目·跨语言";
  if (sameCat) return sameLang ? "跨主题·同类目·同语言" : "跨主题·同类目·跨语言";
  return sameLang ? "跨主题·跨类目·同语言" : "跨主题·跨类目·跨语言";
}

function printStats(name: string, s: PairStats): void {
  console.log(`\n== ${name} ==`);
  console.log(`真重复对         ${s.truthPairs}`);
  console.log(`实际合并对       ${s.predictedPairs}`);
  console.log(`TP / FP / FN     ${s.tp} / ${s.fp} / ${s.fn}`);
  console.log(`精确率           ${(s.precision * 100).toFixed(2)}%`);
  console.log(`召回率           ${(s.recall * 100).toFixed(2)}%`);
  console.log(`误合并（FP）     ${s.fp} 对不同文档`);
  console.log(`漏合并（FN）     ${s.fn} 对同组文档`);
}

/** 去重基准文件：把「期望的标注集与结果」落盘，避免每次按新分母静默重算 */
export const DEDUP_BASELINE_PATH = join(
  dirname(fileURLToPath(import.meta.url)),
  "dedupBaseline.json",
);

/**
 * 真重复召回率下限：95%。
 *
 * 当前真实值 100%（TP 72 / 真重复对 72）：同语言镜像由 URL 结构规则
 * （站点前缀 + 同 path + 仅跟踪参数差异）归并，跨语言镜像随内容组传递成立。
 * 取 95% 只是给标注集扩充留余量，仍能拦住「放松判据换召回」。
 */
export const MIN_DEDUP_RECALL = 0.95;

export interface DedupBaselineFile {
  generatedAt: string;
  /** 生成基准时的语料版本（旧基准没有；语料一变指标不可比） */
  corpusVersion?: string;
  /** 标注集身份：语料行数 + 指纹（同下 annotationDigest） */
  corpus: { pages: number; annotationSha256: string };
  truthPairs: number;
  result: { tp: number; fp: number; fn: number; recall: number; precision: number };
  /** 写入基准时的召回下限，便于发现阈值被改动 */
  minRecall: number;
  /** 不可达样本说明 */
  note: string;
}

/**
 * 标注集指纹：页面顺序 + URL + 同组标记 + 语言/类型 + hreflang 互指。
 * 语料生成逻辑一变（增删页、改分组、改镜像关系），指纹就会变化。
 */
export function annotationDigest(pages: readonly CorpusPage[]): string {
  const text = pages
    .map((p) =>
      [
        p.url,
        p.sameContent ?? "",
        p.lang,
        p.kind,
        p.hreflang.map((h) => `${h.hreflang}:${h.href}`).join(","),
      ].join("\u0001"),
    )
    .join("\u0002");
  return createHash("sha256").update(text).digest("hex");
}

export interface DedupGateInput {
  /** 误合并对：跨组却被判为同一内容。> 0 即 FAIL，不给容差 */
  fp: number;
  /** 真重复召回率：< MIN_DEDUP_RECALL 即 FAIL */
  recall: number;
  /** 精确率：FP=0 时等价于 100%，不单独设阈值 */
  precision: number;
  /** 模拟器分簇与真实落盘索引的分簇是否完全一致 */
  consistencyOk: boolean;
  /** 本次标注集身份（与基准比对，发现标注集变化） */
  annotation?: { pages: number; digest: string };
  /** 本次 TP/FP/FN（与基准钉住值比对） */
  counts?: { tp: number; fp: number; fn: number };
  /** 已确认基准：null = 基准文件缺失（判 FAIL）；undefined = 不做基准校验（单测用） */
  baseline?: DedupBaselineFile | null;
}

export interface DedupGateDecision {
  ok: boolean;
  failures: string[];
  /** 标注集或合并结果与已确认基准不一致，需要人工重新确认基准 */
  needsRebaseline: boolean;
}

/** 去重硬门禁：误合并对数、真重复召回率、模拟器一致性、基准一致性 */
export function evaluateDedupGate(input: DedupGateInput): DedupGateDecision {
  const failures: string[] = [];
  let needsRebaseline = false;

  if (input.baseline === null) {
    failures.push(
      "缺少去重基准文件 eval/dedupBaseline.json（运行 npm run eval:dedup -- --update-baseline 建立基准）",
    );
  }
  if (input.baseline && input.annotation) {
    const b = input.baseline;
    if (
      b.corpus.pages !== input.annotation.pages ||
      b.corpus.annotationSha256 !== input.annotation.digest
    ) {
      needsRebaseline = true;
      failures.push(
        `标注集已变化（语料 ${b.corpus.pages} → ${input.annotation.pages} 篇，指纹 ${b.corpus.annotationSha256.slice(0, 12)} → ${input.annotation.digest.slice(0, 12)}）：需要重新确认基准，请运行 npm run eval:dedup -- --update-baseline`,
      );
    } else if (input.counts) {
      const c = input.counts;
      if (
        b.result.tp !== c.tp ||
        b.result.fp !== c.fp ||
        b.result.fn !== c.fn
      ) {
        needsRebaseline = true;
        failures.push(
          `合并结果与基准不一致（基准 TP/FP/FN = ${b.result.tp}/${b.result.fp}/${b.result.fn}，本次 = ${c.tp}/${c.fp}/${c.fn}）：如为预期变化，请运行 npm run eval:dedup -- --update-baseline 重新确认基准`,
        );
      }
    }
  }

  if (input.fp > 0) {
    failures.push(`误合并 ${input.fp} 对（规则：> 0 即 FAIL，无容差）`);
  }
  if (input.recall < MIN_DEDUP_RECALL) {
    failures.push(
      `真重复召回率 ${(input.recall * 100).toFixed(2)}% < ${(MIN_DEDUP_RECALL * 100).toFixed(0)}%（不得放松判据换召回）`,
    );
  }
  if (!input.consistencyOk) {
    failures.push("模拟器与真实存储分簇不一致（测量与实现已脱节）");
  }
  return { ok: failures.length === 0, failures, needsRebaseline };
}

/** 两组分簇标签是否等价（同一划分，标签本身可以不同） */
function samePartition(
  a: readonly (string | number)[],
  b: readonly (string | number)[],
): boolean {
  if (a.length !== b.length) return false;
  const forward = new Map<string, string>();
  const backward = new Map<string, string>();
  for (let i = 0; i < a.length; i += 1) {
    const x = String(a[i]);
    const y = String(b[i]);
    const mapped = forward.get(x);
    if (mapped !== undefined && mapped !== y) return false;
    forward.set(x, y);
    const reverse = backward.get(y);
    if (reverse !== undefined && reverse !== x) return false;
    backward.set(y, x);
  }
  return true;
}

/** 读取已确认的去重基准；缺失或损坏返回 null（由门禁判 FAIL 并提示重建） */
function loadDedupBaseline(): DedupBaselineFile | null {
  if (!existsSync(DEDUP_BASELINE_PATH)) return null;
  try {
    return JSON.parse(readFileSync(DEDUP_BASELINE_PATH, "utf8")) as DedupBaselineFile;
  } catch {
    return null;
  }
}

function main(): void {
  const argv = process.argv.slice(2);
  const detail = argv.includes("--detail");
  const updateBaseline = argv.includes("--update-baseline");
  // 归档页是同一主题的「过时版本」，不是同内容重复；纳入会污染去重 TP/FP 口径
  const pages = buildCorpusPages().filter((p) => p.kind !== "archive");
  const truth = truthPairSet(pages);
  const nonDupPairs = (pages.length * (pages.length - 1)) / 2 - truth.size;
  /** 本次标注集身份：与基准比对，变化时显式提示重新确认 */
  const annotation = { pages: pages.length, digest: annotationDigest(pages) };
  let baseline = loadDedupBaseline();

  console.log("== 标注集 ==");
  console.log(`语料版本        ${CORPUS_VERSION}`);
  console.log(`语料            ${pages.length} 篇（已排除 archive：过时版本不是同内容重复）`);
  console.log(`真重复对        ${truth.size}`);
  console.log(`跨组非重复对    ${nonDupPairs}`);

  // 1) 当前策略（真实落盘索引：物理合并 + hreflang 内容组）
  const clusters = storeClusters(pages);
  const current = pairStats(pages, clusters);
  printStats("当前策略（真实落盘索引：d≤3 + 标题J≥0.8 + URL镜像 + hreflang 内容组）", current);

  // 1.1) 基准：钉住标注集与期望结果，语料变化时必须显式重新确认
  if (updateBaseline) {
    const file: DedupBaselineFile = {
      generatedAt: new Date().toISOString(),
      corpusVersion: CORPUS_VERSION,
      corpus: { pages: annotation.pages, annotationSha256: annotation.digest },
      truthPairs: current.truthPairs,
      result: {
        tp: current.tp,
        fp: current.fp,
        fn: current.fn,
        recall: current.recall,
        precision: current.precision,
      },
      minRecall: MIN_DEDUP_RECALL,
      note: `同 sameContent 组内两两为真重复；URL 结构镜像（站点前缀 / 跟踪参数）归并后 ${current.truthPairs} 对全部可达`,
    };
    writeFileSync(
      DEDUP_BASELINE_PATH,
      `${JSON.stringify(file, null, 2)}\n`,
      "utf8",
    );
    baseline = file;
    console.log(`\n已写入去重基准：${DEDUP_BASELINE_PATH}`);
  }

  // 分簇里有多少是「多篇不同内容被并到一起」的误合并簇
  const clusterLists = new Map<string, number[]>();
  clusters.forEach((c, i) => {
    const list = clusterLists.get(c) ?? [];
    list.push(i);
    clusterLists.set(c, list);
  });
  const badClusters = [...clusterLists.entries()]
    .filter(([, list]) => {
      if (list.length < 2) return false;
      const group = pages[list[0]].sameContent;
      return group === null || list.some((i) => pages[i].sameContent !== group);
    })
    .sort((a, b) => b[1].length - a[1].length);

  const fpByRelation = new Map<string, number>();
  const fpExamples: string[] = [];
  for (const [, list] of badClusters) {
    for (let a = 0; a < list.length; a += 1) {
      for (let b = a + 1; b < list.length; b += 1) {
        if (truth.has(pairKey(list[a], list[b]))) continue;
        const rel = relation(list[a], list[b], pages);
        fpByRelation.set(rel, (fpByRelation.get(rel) ?? 0) + 1);
        if (fpExamples.length < 3 && list.length >= 2) {
          fpExamples.push(
            `  - [${rel}] ${pages[list[a]].url} ↔ ${pages[list[b]].url}`,
          );
        }
      }
    }
  }
  console.log(`\n误合并簇         ${badClusters.length} 个（每簇 ≥2 篇）`);
  console.log("误合并对的构成：");
  for (const [rel, n] of [...fpByRelation.entries()].sort((a, b) => b[1] - a[1])) {
    console.log(`  ${rel.padEnd(24)} ${n} 对`);
  }
  if (fpExamples.length > 0) {
    console.log("示例：");
    for (const line of fpExamples) console.log(line);
  }

  // 2) 真重复对的 hash 距离与合并结果
  console.log("\n真重复对明细：");
  const merged = new Map<string, string>();
  for (const key of truth) {
    const [a, b] = key.split("-").map(Number);
    merged.set(key, clusters[a] === clusters[b] ? "合并" : "未合并");
  }
  let crossLangPairs = 0;
  let crossLangMerged = 0;
  for (const key of truth) {
    const [a, b] = key.split("-").map(Number);
    if (pages[a].lang === pages[b].lang) continue;
    crossLangPairs += 1;
    if (clusters[a] === clusters[b]) crossLangMerged += 1;
  }
  let maxMerged = 0;
  let minUnmerged = Number.POSITIVE_INFINITY;
  let maxUnmerged = 0;
  const fnByKind = new Map<string, number>();
  for (const key of [...truth].sort()) {
    const [a, b] = key.split("-").map(Number);
    const ha = hashOf(pages[a]);
    const hb = hashOf(pages[b]);
    const dist = ha && hb ? simhashDistance(ha, hb) : 64;
    const state = merged.get(key);
    if (state === "合并") maxMerged = Math.max(maxMerged, dist);
    else {
      minUnmerged = Math.min(minUnmerged, dist);
      maxUnmerged = Math.max(maxUnmerged, dist);
      const kind =
        pages[a].lang !== pages[b].lang
          ? "多语言版本（含跨语言镜像）"
          : [pages[a].kind, pages[b].kind].includes("mirror")
            ? "同语言镜像"
            : "同语言兄弟页";
      fnByKind.set(kind, (fnByKind.get(kind) ?? 0) + 1);
    }
    if (detail) {
      console.log(
        `  ${state} 距离=${String(dist).padStart(2)}  ${pages[a].kind}/${pages[b].kind}  ${pages[a].url} ↔ ${pages[b].url}`,
      );
    }
  }
  console.log(`  合并对的最大距离 = ${maxMerged}`);
  console.log(`  未合并对的最小距离 = ${minUnmerged === Number.POSITIVE_INFINITY ? "n/a" : minUnmerged}`);
  console.log("漏合并构成：");
  for (const [kind, n] of fnByKind) console.log(`  ${kind.padEnd(12)} ${n} 对`);
  console.log(
    `跨语言真重复对  ${crossLangPairs} 对，已归入同一内容组 ${crossLangMerged} 对（正文各自独立存储）`,
  );

  // 3) 候选策略网格（模拟器）
  const configs: DedupConfig[] = [
    { label: "d≤3（无标题判据 = 修复前）", maxDistance: 3 },
    { label: "d≤3 + 标题J≥0.8（修复后，正文一致豁免）", maxDistance: 3, titleMinJaccard: 0.8 },
    { label: "d≤2", maxDistance: 2 },
    { label: "d≤1", maxDistance: 1 },
    { label: "d≤0", maxDistance: 0 },
    { label: "d≤3 + 标题J≥0.6", maxDistance: 3, titleMinJaccard: 0.6 },
    { label: "d≤3 + DF≤120", maxDistance: 3, maxDf: 120 },
    { label: "d≤3 + DF≤60", maxDistance: 3, maxDf: 60 },
    { label: "d≤3 + DF≤30", maxDistance: 3, maxDf: 30 },
    { label: "d≤2 + 标题J≥0.8", maxDistance: 2, titleMinJaccard: 0.8 },
  ];

  console.log("\n== 候选策略（同一标注集） ==");
  console.log("策略".padEnd(30) + "TP / FP / FN".padEnd(18) + "精确率   召回率");
  const implemented: DedupConfig = {
    label: "d≤3 + 标题J≥0.8（修复后，正文一致豁免）",
    maxDistance: 3,
    titleMinJaccard: 0.8,
  };
  // 一致性校验：模拟器（当前实现参数 + hreflang 内容组）与真实落盘索引必须是同一划分
  const implementedClusters = unionByLangGroup(pages, simulate(pages, implemented));
  const consistencyOk = samePartition(clusters, implementedClusters);

  for (const cfg of configs) {
    const sim =
      cfg.label === implemented.label
        ? implementedClusters
        : unionByLangGroup(pages, simulate(pages, cfg));
    const s = pairStats(pages, sim);
    console.log(
      cfg.label.padEnd(30) +
        `${s.tp} / ${s.fp} / ${s.fn}`.padEnd(18) +
        `${(s.precision * 100).toFixed(2)}%`.padEnd(9) +
        `${(s.recall * 100).toFixed(2)}%`,
    );
  }
  console.log(
    consistencyOk
      ? "一致性校验：模拟器与真实存储在修复后参数下分簇完全一致"
      : "一致性校验：模拟器与真实存储分簇不一致（判 FAIL）",
  );

  // 4) 基准与硬门禁判定
  const gate = evaluateDedupGate({
    fp: current.fp,
    recall: current.recall,
    precision: current.precision,
    consistencyOk,
    annotation,
    counts: { tp: current.tp, fp: current.fp, fn: current.fn },
    baseline,
  });
  console.log("\n== 基准（钉住的期望值） ==");
  if (baseline) {
    console.log(`基准生成时间    ${baseline.generatedAt}`);
    console.log(`基准语料版本    ${baseline.corpusVersion ?? "（旧基准未记录）"}`);
    console.log(
      `基准语料 / 真重复对 ${baseline.corpus.pages} 篇 / ${baseline.truthPairs} 对（指纹 ${baseline.corpus.annotationSha256.slice(0, 12)}）`,
    );
    console.log(
      `基准 TP/FP/FN   ${baseline.result.tp} / ${baseline.result.fp} / ${baseline.result.fn}`,
    );
    console.log(
      `基准召回下限    ${(baseline.minRecall * 100).toFixed(0)}%（当前代码常量 ${(MIN_DEDUP_RECALL * 100).toFixed(0)}%）`,
    );
    const same =
      baseline.corpus.pages === annotation.pages &&
      baseline.corpus.annotationSha256 === annotation.digest;
    console.log(
      `标注集校验      ${same ? "与基准一致" : "已变化（需重新确认基准）"}`,
    );
  } else {
    console.log(
      "未找到 eval/dedupBaseline.json：首次运行请加 --update-baseline 建立基准",
    );
  }
  console.log("\n== 门禁判定 ==");
  console.log(
    `误合并对数      ${current.fp} 对（门禁：> 0 即 FAIL，无容差）  ${current.fp > 0 ? "FAIL" : "ok"}`,
  );
  console.log(
    `精确率          ${(current.precision * 100).toFixed(2)}%（不单独设阈值；FP=0 已等价于 100%）`,
  );
  console.log(
    `真重复召回率    ${(current.recall * 100).toFixed(2)}%（门禁：≥ ${(MIN_DEDUP_RECALL * 100).toFixed(0)}%）  ${current.recall >= MIN_DEDUP_RECALL ? "ok" : "FAIL"}`,
  );
  console.log(
    `  跨语言对      ${crossLangMerged} / ${crossLangPairs} 已归入同一内容组（正文各自独立存储）`,
  );
  console.log(`一致性校验      ${consistencyOk ? "ok" : "FAIL（测量与实现已脱节）"}`);
  if (gate.ok) {
    console.log("结论            PASS");
  } else {
    console.log("结论            FAIL");
    for (const failure of gate.failures) console.log(`  - ${failure}`);
  }
  if (gate.needsRebaseline) {
    console.log(
      "提示            标注集或合并结果已变化，需要重新确认基准后才能继续使用本门禁",
    );
  }
  process.exitCode = gate.ok ? 0 : 1;
}

if (process.argv[1] && /dedupEval\.[tj]s$/.test(process.argv[1])) {
  main();
}
