/**
 * 阶段③诊断：放宽档把「URL 路径含泛化词的噪声页」顶到第一的精确归因。
 *
 * 要回答的问题（先出证据，不猜）：
 *   ① Top-1 未中的查询，正确页与噪声页分别来自哪条召回路径（严格档 / 放宽档 /
 *      别名 / 正文 / 分块）？两者在 byUrl 里的 tier 与原始分各是多少？
 *   ② 噪声页是不是**只靠被剥掉的意图词**（api / docs / 用法）才命中的？
 *      若把意图词从查询里去掉，噪声页是否就掉出候选池？
 *   ③ 正确页与噪声页的差别，是不是「噪声页只匹配了泛化词」这一条？
 *
 * ## 口径提醒（读结果前必看）
 * 本脚本**只看 FTS 通道**（index.fts.search），不经过 ranker 排序。因此它报告的
 * 「未进候选池 / 排名靠后」是**召回层**的口径，可能比真实表现悲观：
 * 排序层会把候选重新打分（标题覆盖度权重最高，match 3.0），
 * 实体词命中的正确页往往能反超 FTS 分更高的噪声页。
 * 判断真实表现请看 `npm run eval:addressbar -- --debug-top1`（完整链路口径）。
 *
 * 用法：
 *   npx tsx eval/diagnoseRelaxFalseRecall.ts
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PersistentIndex } from '../src/recall';
import { canonicalUrl } from '../src/recall';
import { ftsIndexText, stripIntentModifiers } from '../src/recall/fts';

const EVAL_DIR = dirname(fileURLToPath(import.meta.url));
const CORPUS_PATH = join(EVAL_DIR, 'corpus.real.jsonl');
const QUERIES_PATH = join(EVAL_DIR, 'queries.addressbar.jsonl');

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
}

function loadJsonl<T>(path: string): T[] {
  return readFileSync(path, 'utf8')
    .split(/\r?\n/)
    .filter((l) => l.trim() !== '')
    .map((l) => JSON.parse(l) as T);
}

/** 查询侧的词元：与 ftsIndexText 同一套切分规则 */
function tokensOf(text: string): string[] {
  return ftsIndexText(text).split(/\s+/).filter(Boolean);
}

/** 查询里出现、但目标页正文里没有的词元（= 意图词的判据） */
function missingFromBody(query: string, body: string): string[] {
  const bodyTokens = new Set(tokensOf(body));
  return tokensOf(query).filter((t) => !bodyTokens.has(t));
}

async function main(): Promise<void> {
  if (!existsSync(CORPUS_PATH) || !existsSync(QUERIES_PATH)) {
    console.error('缺少语料或查询集');
    process.exit(1);
  }
  const pages = loadJsonl<CorpusPage>(CORPUS_PATH);
  const queries = loadJsonl<AddressBarQuery>(QUERIES_PATH);
  const byUrl = new Map(pages.map((p) => [canonicalUrl(p.url) || p.url, p]));

  // ---- 词级文档频率 ----
  const df = new Map<string, number>();
  for (const p of pages) {
    for (const t of new Set(tokensOf(`${p.title ?? ''} ${p.body ?? ''}`))) {
      df.set(t, (df.get(t) ?? 0) + 1);
    }
  }
  const total = pages.length;

  const dbDir = mkdtempSync(join(tmpdir(), 'omnibox-relax-'));
  const index = new PersistentIndex({
    dbPath: join(dbDir, 'index.db'),
    maxAliasesPerDoc: 3,
  });

  // 只看 shortNL（正例）与 mixedLang
  const targets = queries.filter(
    (q) => q.expectedUrl !== null && (q.variant === 'shortNL' || q.variant === 'mixedLang'),
  );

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

    console.log(`== 放宽档误召归因（语料 ${total} 篇，待查 ${targets.length} 条）==\n`);

    let suspicious = 0;
    for (const q of targets) {
      const ctx = {
        signal: new AbortController().signal,
        limit: 8,
        locale: 'zh-CN',
      };
      const full = await index.fts.search(q.query, ctx);
      const expectedKey = canonicalUrl(q.expectedUrl!) || q.expectedUrl!;
      const idx = full.findIndex((c) => (canonicalUrl(c.url) || c.url) === expectedKey);
      const rank = idx < 0 ? 0 : idx + 1;
      if (rank === 1) continue;

      const winner = full[0];
      const winnerKey = canonicalUrl(winner.url) || winner.url;
      const winnerPage = byUrl.get(winnerKey);
      const expectedPage = byUrl.get(expectedKey);

      const strip = stripIntentModifiers(q.query);
      const stripped = strip ? await index.fts.search(strip.text, ctx) : [];
      const strippedWinnerIdx = stripped.findIndex(
        (c) => (canonicalUrl(c.url) || c.url) === winnerKey,
      );
      const strippedExpectedIdx = stripped.findIndex(
        (c) => (canonicalUrl(c.url) || c.url) === expectedKey,
      );

      // 噪声页是不是只靠被剥掉的意图词命中
      const winnerMissing = winnerPage ? missingFromBody(q.query, winnerPage.body) : [];
      const winnerUrlHasIntent =
        strip !== null &&
        winnerPage !== undefined &&
        strip.phrases.length < tokensOf(q.query).length
          ? stripIntentModifiers(winnerPage.url)?.text !== undefined
          : false;

      suspicious += 1;
      console.log(`[${q.variant}${q.subset ? '.' + q.subset : ''}] ${JSON.stringify(q.query)}`);
      console.log(`  期望页排名：${rank === 0 ? '未进候选池' : rank}`);
      console.log(`  Top1（噪声页）：${winner.url}`);
      console.log(`    标题：${winnerPage?.title ?? '（不在语料里）'}`);
      console.log(
        `    score=${winner.score.toFixed(4)} matchKind=${winner.matchKind ?? '-'} source=${winner.source}`,
      );
      console.log(`  期望页：${expectedKey}`);
      console.log(`    标题：${expectedPage?.title ?? '（不在语料里）'}`);
      console.log(
        `  剥意图词后：${JSON.stringify(strip?.text ?? '-')} → 噪声页排名 ${strippedWinnerIdx < 0 ? '掉出' : strippedWinnerIdx + 1}、期望页排名 ${strippedExpectedIdx < 0 ? '掉出' : strippedExpectedIdx + 1}`,
      );
      console.log(
        `  噪声页正文里缺查询词：${winnerMissing.length > 0 ? winnerMissing.join(' ') : '（不缺）'}`,
      );
      console.log(
        `  Top3：${full
          .slice(0, 3)
          .map((c) => c.url.replace('https://developer.mozilla.org', '…'))
          .join(' | ')}`,
      );
      console.log();
    }
    console.log(`合计 Top-1 未中：${suspicious} 条`);
  } finally {
    await index.close();
    try {
      rmSync(dbDir, { recursive: true, force: true });
    } catch {
      /* Windows 文件占用 */
    }
  }
}

void main();
