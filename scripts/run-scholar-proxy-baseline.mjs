#!/usr/bin/env node
/**
 * S5-3 代理基线跑批器（用户 2026-12-03 明确授权改契约）。
 *
 * 口径：这是 **agent 操作的代理基线**，不是真人基线，不具备真人外部效度。
 * 题目与相关性关键词在跑批前固定（eval/scholar-real-tasks.questions.json），
 * 跑后不得按结果回调关键词。两次真实执行：
 *   ① 代理检索：主查询 + 一条改写查询串行跑 scholar.search，合并去重后按关键词判相关；
 *   ② 综述流水线：同一主查询跑 createReviewPipeline，取纳入文献与实测耗时。
 * 外发只走 scholar 隐私门（白名单域名 + 查询词），独立临时缓存，不碰用户开关与设置。
 *
 * 用法：
 *   npm run scholar:baseline:run              # 全量 10 题
 *   node scripts/run-scholar-proxy-baseline.mjs --only R04   # 单题预检
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import { format as prettierFormat } from 'prettier';
import { createScholarPrivacy } from '../electron/scholar/privacy.mjs';
import { createFetchers } from '../electron/scholar/fetchers.mjs';
import {
  createScholarSearch,
  dedupItems,
  normalizeDoi,
  normalizeTitle,
} from '../electron/scholar/search.mjs';
import { createReviewPipeline } from '../electron/scholar/review.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const write = async (p, text) => {
  const full = join(ROOT, p);
  mkdirSync(dirname(full), { recursive: true });
  const out = p.endsWith('.json') ? await prettierFormat(text, { parser: 'json' }) : text;
  writeFileSync(full, out, 'utf8');
};

const questionsPath = 'eval/scholar-real-tasks.questions.json';
const questions = JSON.parse(read(questionsPath));
const onlyIndex = process.argv.indexOf('--only');
const onlyId = onlyIndex >= 0 ? process.argv[onlyIndex + 1] : null;
const tasks = onlyId ? questions.tasks.filter((t) => t.id === onlyId) : questions.tasks;
if (!tasks.length) {
  console.error(`未找到题目：${onlyId}`);
  process.exit(2);
}

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const tmp = join(ROOT, '.tmp', `scholar-proxy-${stamp}`);
mkdirSync(join(tmp, 'cache'), { recursive: true });
writeFileSync(
  join(tmp, 'privacy.json'),
  JSON.stringify({ version: 1, enabled: true, changedAt: 0 }, null, 2) + '\n',
  'utf8',
);
const privacy = createScholarPrivacy({
  file: join(tmp, 'privacy.json'),
  auditFile: join(tmp, 'audit.jsonl'),
  now: () => Date.now(),
  log: () => {},
});
const fetchers = createFetchers({
  fetch: globalThis.fetch,
  privacy,
  cacheDir: join(tmp, 'cache'),
  now: () => Date.now(),
  timeoutMs: 25000,
});
const search = createScholarSearch({ fetchers });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** OpenAlex 429 退避重试；每次重试仍经隐私门，只发查询词。 */
async function resilientSearch(q, options) {
  let result = null;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    result = await search.search(q, options);
    const throttled = (result?.sources || []).some((s) => /429/.test(String(s.error || '')));
    if (!throttled || attempt === 3) break;
    await sleep(1200 * (attempt + 1));
  }
  return result;
}
const pipeline = createReviewPipeline({ search: { search: resilientSearch } });

const stripTags = (value) =>
  String(value || '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#39;/g, "'")
    .trim();

/** 代理侧额外源：Crossref 直连，仍先过隐私门，只发查询词，绝不携带 Cookie。 */
async function crossrefSearch(query, rows) {
  try {
    privacy.assertOutbound({
      host: 'api.crossref.org',
      payload: { kind: 'query', value: String(query) },
    });
    const url =
      'https://api.crossref.org/works?query=' +
      encodeURIComponent(query) +
      '&rows=' +
      Math.max(1, Math.min(30, Number(rows) || 15)) +
      '&select=DOI,title,abstract,published,container-title,author,is-referenced-by-count';
    const res = await globalThis.fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json', 'User-Agent': 'MiniBrowser-proxy-baseline/1.0' },
      credentials: 'omit',
      redirect: 'error',
      signal: AbortSignal.timeout(25000),
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const body = await res.json();
    const items = (body?.message?.items || []).map((r) => {
      const doi = normalizeDoi(r?.DOI);
      return {
        doi,
        title: stripTags((r?.title || [])[0]),
        abstract: stripTags(r?.abstract).slice(0, 800),
        authors: (Array.isArray(r?.author) ? r.author : [])
          .slice(0, 5)
          .map((a) => [a?.given, a?.family].filter(Boolean).join(' '))
          .filter(Boolean),
        year: Number(r?.published?.['date-parts']?.[0]?.[0]) || null,
        venue: stripTags((r?.['container-title'] || [])[0]),
        citations: Number(r?.['is-referenced-by-count']) || 0,
        source: 'Crossref',
        url: doi ? `https://doi.org/${doi}` : '',
        oaUrl: '',
      };
    });
    return { ok: true, items };
  } catch (e) {
    return { ok: false, error: String(e?.message || e).slice(0, 160), items: [] };
  }
}

const minutes = (ms) => Number((ms / 60000).toFixed(3));
const keyOf = (item) =>
  normalizeDoi(item?.doi) || normalizeTitle(item?.title) || String(item?.id || '').slice(0, 160);

/** 关键词判定规则：跑批前固定，命中数 >= minHits 即判相关。 */
function judge(item, keywords, minHits) {
  const text = [item?.title, item?.abstract, item?.venue].filter(Boolean).join(' ').toLowerCase();
  const hits = keywords.filter((k) => text.includes(String(k).toLowerCase()));
  return { relevant: hits.length >= Number(minHits), hits: hits.slice(0, 8) };
}

const rows = [];
for (const task of tasks) {
  const proxyStart = Date.now();
  const poolRaw = [];
  const sourceLog = [];
  for (const q of task.queries) {
    const result = await resilientSearch(q.q, { limit: q.limit });
    const crossref = await crossrefSearch(q.q, q.limit);
    sourceLog.push({
      query: q.q,
      limit: q.limit,
      ok: Boolean(result?.ok) || crossref.ok,
      sources: [
        ...(result?.sources || []),
        {
          name: 'Crossref',
          ok: crossref.ok,
          error: crossref.error || null,
          count: crossref.items.length,
        },
      ],
      retrieved: (result?.items?.length || 0) + crossref.items.length,
    });
    poolRaw.push(...(result?.items || []), ...crossref.items);
  }
  const proxyElapsed = Date.now() - proxyStart;
  const pool = dedupItems(poolRaw);
  const judgments = pool.map((item) => {
    const verdict = judge(item, task.keywords, task.minHits);
    return {
      key: keyOf(item),
      title: String(item.title || '').slice(0, 300),
      year: Number(item.year) || null,
      source: String(item.source || ''),
      doi: String(item.doi || ''),
      relevant: verdict.relevant,
      hits: verdict.hits,
    };
  });
  const relevantPool = judgments.filter((j) => j.relevant);

  const pipelineStart = Date.now();
  const outcome = await pipeline.run({
    question: task.question,
    limit: 30,
    title: '代理基线：' + task.topic,
  });
  const pipelineElapsed = Date.now() - pipelineStart;
  const includedRows = outcome?.ok ? outcome.structured?.rows || [] : [];
  const retrievedKeys = includedRows.map((r) => keyOf({ doi: r.identifier, title: r.title }));
  const relevantSet = new Set(relevantPool.map((j) => j.key));
  const matched = [...new Set(retrievedKeys)].filter((k) => relevantSet.has(k));
  const recall = relevantPool.length
    ? Number((matched.length / relevantPool.length).toFixed(4))
    : 0;

  const evidencePath = `eval/evidence/${task.id}.json`;
  await write(
    evidencePath,
    JSON.stringify(
      {
        schema: 'scholar-proxy-evidence-v1',
        operator: 'agent',
        humanExternalValidity: false,
        task: {
          id: task.id,
          domain: task.domain,
          topic: task.topic,
          question: task.question,
          keywords: task.keywords,
          minHits: task.minHits,
        },
        ranAt: new Date().toISOString(),
        proxy: {
          protocol: questions.protocol.proxyPhase,
          queries: sourceLog,
          candidateCount: pool.length,
          relevantCount: relevantPool.length,
          elapsedMs: proxyElapsed,
          minutes: minutes(proxyElapsed),
          judgments,
        },
        pipeline: {
          ok: Boolean(outcome?.ok),
          error: outcome?.error || null,
          includedCount: includedRows.length,
          collectedItems: outcome?.collected?.items ?? 0,
          excludedCount: outcome?.collected?.excluded ?? 0,
          sources: outcome?.collected?.sources || [],
          elapsedMs: pipelineElapsed,
          minutes: minutes(pipelineElapsed),
          included: includedRows.map((r) => ({
            key: keyOf({ doi: r.identifier, title: r.title }),
            title: r.title,
            source: r.source,
          })),
        },
        recall: {
          formula: questions.protocol.recallFormula,
          matchedRelevant: matched.length,
          relevantPool: relevantPool.length,
          value: recall,
        },
        audit: {
          outboundAllowed: privacy.auditList(200).filter((e) => e.event === 'outbound-allowed')
            .length,
          outboundBlocked: privacy.auditList(200).filter((e) => e.event === 'outbound-blocked')
            .length,
        },
      },
      null,
      2,
    ) + '\n',
  );

  rows.push({
    id: task.id,
    domain: task.domain,
    topic: task.topic,
    question: task.question,
    agent: {
      operator: 'agent',
      proxyMinutes: minutes(proxyElapsed),
      relevantCount: relevantPool.length,
      notes: `代理协议：主查询+改写查询串行检索，关键词命中≥${task.minHits}判相关（候选池 ${pool.length} 条）`,
    },
    run: {
      recall,
      includedCount: includedRows.length,
      minutes: minutes(pipelineElapsed),
    },
    evidence: evidencePath,
  });
  console.log(
    `${task.id}  候选=${pool.length} 相关=${relevantPool.length} ` +
      `纳入=${includedRows.length} 召回=${recall} 代理=${minutes(proxyElapsed)}min 流水线=${minutes(pipelineElapsed)}min`,
  );
  if (!onlyId) await sleep(400);
}

if (!onlyId) {
  await write(
    'eval/scholar-real-tasks.json',
    JSON.stringify(
      {
        _note:
          'S5-3 十个真实调研任务【代理基线】对照表。由 agent 按固定协议执行，不是真人基线，不具备真人外部效度；真人验收仍以 S4-2/S6-2 抽检为准。',
        version: 1,
        protocol: { ...questions.protocol, ranAt: new Date().toISOString() },
        humanExternalValidity: false,
        tasks: rows,
      },
      null,
      2,
    ) + '\n',
  );
  console.log('\n已写入 eval/scholar-real-tasks.json 与 eval/evidence/R01..R10.json');
} else {
  console.log(`\n单题预检完成：${onlyId}（未改写汇总表）`);
}
