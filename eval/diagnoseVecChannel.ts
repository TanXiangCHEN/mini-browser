/**
 * vec 通道零结果诊断（只读测量，不改任何默认值）。
 *
 * 用法：
 *   npx tsx eval/diagnoseVecChannel.ts                      # 12 篇「只回写标题」的模拟库
 *   npx tsx eval/diagnoseVecChannel.ts --build seed         # 46 条示例数据（带正文）
 *   npx tsx eval/diagnoseVecChannel.ts --db <index.db>      # 直接量真实库（只读打开）
 *   npx tsx eval/diagnoseVecChannel.ts --queries "react hooks,typescript"
 *
 * 输出分四层，避免把「阈值 / 模型质量 / 块覆盖 / 门控」混在一起：
 *  1. 原始余弦分布：doc 向量与每篇最佳块向量各自与查询的余弦（不经任何阈值）
 *  2. store 阈值：doc 用 floor、chunk 用 floor+chunkMargin；逐条给出被拒原因
 *  3. gateVecCandidates：在 store 存活候选上重放查询级门槛与相对领先
 *  4. 对照：同查询的 fts / trie 候选，以及 embedding 质量探针（含长文截断）
 */
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { EMBED_DIM, EMBED_MODEL_ID, embed, warmupEmbedder } from '../demo/embed';
import { SEED_ENTRIES, toStoreDocuments } from '../demo/seedData';
import { PersistentIndex, TrieIndex } from '../src/recall';
import { chunkEmbeddingTexts } from '../src/recall/chunking';
import { decodeVecQ8, encodeVecQ8 } from '../src/recall/quantize';
import {
  chunkVecMargin,
  detectQueryLang,
  gateVecCandidates,
  minVecScoreForQuery,
  VEC_RELATIVE_MARGIN,
} from '../src/recall/vecConfig';

const DEFAULT_QUERIES = ['react hooks', 'react.dev', 'r', 'typescript'];

const TITLE_ONLY_12: Array<{ url: string; title: string }> = [
  { url: 'https://github.com', title: 'GitHub' },
  { url: 'https://www.bilibili.com', title: '哔哩哔哩' },
  { url: 'https://www.zhihu.com', title: '知乎' },
  { url: 'https://weibo.com', title: '微博' },
  { url: 'https://www.douban.com', title: '豆瓣' },
  { url: 'https://zh.wikipedia.org', title: '维基百科' },
  { url: 'https://react.dev', title: 'React' },
  { url: 'https://react.dev/reference/react', title: 'React Hooks 官方文档' },
  { url: 'https://www.typescriptlang.org', title: 'TypeScript: JavaScript With Syntax For Types.' },
  { url: 'https://www.npmjs.com/package/typescript', title: 'typescript - npm' },
  { url: 'https://www.reddit.com', title: 'Reddit - Dive into anything' },
  { url: 'https://stackoverflow.com', title: 'Stack Overflow - Where Developers Learn' },
];

interface DocRow {
  id: string;
  url: string;
  title: string;
  body: string;
  visits: number;
}

interface VecRow {
  doc_id: string;
  vec: Buffer;
}

function cosine(q: readonly number[], qNorm: number, buf: Buffer): number {
  const v = decodeVecQ8(buf);
  if (v.length !== q.length) return 0;
  let dot = 0;
  let n = 0;
  for (let i = 0; i < v.length; i += 1) {
    dot += q[i] * v[i];
    n += v[i] * v[i];
  }
  const vn = Math.sqrt(n);
  return vn === 0 ? 0 : dot / (qNorm * vn);
}

function norm(q: readonly number[]): number {
  let n = 0;
  for (let i = 0; i < q.length; i += 1) n += q[i] * q[i];
  return Math.sqrt(n);
}

function loadDb(dbPath: string): {
  docs: DocRow[];
  docVecs: Map<string, Buffer>;
  chunkVecs: Map<string, Buffer[]>;
  vecDims: Record<string, number>;
} {
  const db = new Database(dbPath, { readonly: true });
  try {
    const rows = db
      .prepare(
        `select d.id as id, d.body as body, d.visits_total as visits, a.url_canonical as url, a.title as title
         from documents d left join aliases a on a.doc_id = d.id order by d.rowid, a.rowid`,
      )
      .all() as DocRow[];
    const seen = new Set<string>();
    const docs: DocRow[] = [];
    for (const row of rows) {
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      docs.push({ ...row, body: row.body ?? '', url: row.url ?? '', title: row.title ?? '' });
    }
    const docVecs = new Map<string, Buffer>();
    for (const row of db.prepare('select doc_id, vec from document_vecs').all() as VecRow[]) {
      docVecs.set(row.doc_id, row.vec);
    }
    const chunkVecs = new Map<string, Buffer[]>();
    const chunkRows = db
      .prepare('select doc_id, vec from chunks where vec is not null order by doc_id, ordinal')
      .all() as VecRow[];
    for (const row of chunkRows) {
      const list = chunkVecs.get(row.doc_id) ?? [];
      list.push(row.vec);
      chunkVecs.set(row.doc_id, list);
    }
    const vecDims: Record<string, number> = {};
    for (const row of db
      .prepare(
        'select length(vec) as len, count(*) as n from chunks where vec is not null group by len',
      )
      .all() as Array<{ len: number; n: number }>) {
      vecDims[String(Math.max(0, row.len - 4))] =
        (vecDims[String(Math.max(0, row.len - 4))] ?? 0) + row.n;
    }
    return { docs, docVecs, chunkVecs, vecDims };
  } finally {
    db.close();
  }
}

function tokenJaccard(a: string, b: string): number {
  const tok = (s: string): Set<string> =>
    new Set(
      s
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .split(' ')
        .filter((x) => x.length > 1),
    );
  const A = tok(a);
  const B = tok(b);
  if (A.size === 0 || B.size === 0) return 0;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter += 1;
  return inter / (A.size + B.size - inter);
}

function pearson(xs: number[], ys: number[]): number {
  const n = xs.length;
  if (n < 2) return 0;
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let dx = 0;
  let dy = 0;
  for (let i = 0; i < n; i += 1) {
    num += (xs[i] - mx) * (ys[i] - my);
    dx += (xs[i] - mx) ** 2;
    dy += (ys[i] - my) ** 2;
  }
  return dx === 0 || dy === 0 ? 0 : num / Math.sqrt(dx * dy);
}

async function ensureDb(build: string): Promise<{ dbPath: string; cleanup: () => void }> {
  const dir = mkdtempSync(join(tmpdir(), 'vec-diag-'));
  const dbPath = join(dir, 'index.db');
  const index = new PersistentIndex({ dbPath, embed });
  try {
    await index.ready();
    if (build === 'seed') {
      await index.upsertDocuments(toStoreDocuments(SEED_ENTRIES, Date.now()));
    } else {
      await index.upsertDocuments(
        TITLE_ONLY_12.map((doc, i) => ({
          id: `visit-${i}`,
          url: doc.url,
          title: doc.title,
          body: '',
          visits: 1,
          lastVisit: Date.now(),
        })),
      );
    }
    await index.flush();
  } finally {
    await index.close();
  }
  return { dbPath, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function fmt(n: number): string {
  return n.toFixed(3);
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const arg = (name: string): string | undefined => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const queries = (arg('--queries') ?? DEFAULT_QUERIES.join(','))
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  let dbArg = arg('--db');
  let cleanup = (): void => undefined;
  let mode = 'db';
  if (dbArg) {
    // 不碰原库：连同 WAL/SHM 复制一份到临时目录再打开
    const dir = mkdtempSync(join(tmpdir(), 'vec-diag-copy-'));
    for (const suffix of ['', '-wal', '-shm']) {
      const src = `${dbArg}${suffix}`;
      if (existsSync(src)) copyFileSync(src, join(dir, `index.db${suffix}`));
    }
    dbArg = join(dir, 'index.db');
    cleanup = () => rmSync(dir, { recursive: true, force: true });
    mode = `copy:${dbArg}`;
  } else {
    const build = arg('--build') ?? '12';
    const built = await ensureDb(build);
    dbArg = built.dbPath;
    cleanup = built.cleanup;
    mode = build === 'seed' ? 'seed46' : 'title-only-12';
  }

  await warmupEmbedder();
  if (argv.includes('--rebuild')) {
    // 与产品启动后一致：带上模型指纹与维度打开，清掉维度不符的旧向量，再后台重建
    const migrator = new PersistentIndex({
      dbPath: dbArg,
      embed,
      embedModelId: EMBED_MODEL_ID,
      embedDim: EMBED_DIM,
    });
    try {
      await migrator.ready();
      const n = await migrator.reindexChunkVectors();
      console.log(`[rebuild] 后台重建完成：${n} 篇（模型 ${EMBED_MODEL_ID}）`);
      await migrator.flush();
    } finally {
      await migrator.close();
    }
  }
  const { docs, docVecs, chunkVecs, vecDims } = loadDb(dbArg);
  const index = new PersistentIndex({ dbPath: dbArg });
  const trie = new TrieIndex();
  trie.addDocuments(
    docs.map((d) => ({
      id: d.id,
      url: d.url,
      title: d.title,
      visits: d.visits,
      lastVisitMs: Date.now(),
    })),
  );
  await index.ready();

  console.log(
    `\n库：${mode} · ${docs.length} 篇 · doc 向量 ${docVecs.size} · 有块向量的文档 ${chunkVecs.size} · ` +
      `块向量总数 ${[...chunkVecs.values()].reduce((a, b) => a + b.length, 0)}`,
  );
  console.log(
    `库内块向量维度分布：${JSON.stringify(vecDims)}（当前查询维度 ${(await embed('维度探测')).length}）`,
  );
  console.log(
    `门控：有效下限 = store 分语种 floor（en 0.72 / zh 0.75 …）+ 块 0.06；` +
      `gate 只做 best - ${VEC_RELATIVE_MARGIN} 的相对裁剪（已无查询级绝对下限）`,
  );

  try {
    for (const query of queries) {
      const q = await embed(query);
      const qNorm = norm(q);
      const lang = detectQueryLang(query);
      const floor = minVecScoreForQuery(query);
      const chunkFloor = Math.min(1, floor + chunkVecMargin());

      const docScores = docs
        .filter((d) => docVecs.has(d.id))
        .map((d) => ({
          doc: d,
          dim: (docVecs.get(d.id) as Buffer).length - 4,
          score: cosine(q, qNorm, docVecs.get(d.id) as Buffer),
        }))
        .sort((a, b) => b.score - a.score);
      const chunkBest = docs
        .filter((d) => (chunkVecs.get(d.id) ?? []).length > 0)
        .map((d) => {
          const vecs = chunkVecs.get(d.id) as Buffer[];
          return {
            doc: d,
            dim: vecs[0].length - 4,
            score: Math.max(...vecs.map((b) => cosine(q, qNorm, b))),
          };
        })
        .sort((a, b) => b.score - a.score);

      const survivors: Array<{ url: string; title: string; score: number; from: string }> = [];
      for (const d of docs) {
        const ds = docScores.find((x) => x.doc.id === d.id)?.score;
        const cs = chunkBest.find((x) => x.doc.id === d.id)?.score;
        const docOk = ds !== undefined && ds >= floor;
        const chunkOk = cs !== undefined && cs >= chunkFloor;
        if (!docOk && !chunkOk) continue;
        const score = docOk && (!chunkOk || ds! >= cs!) ? ds! : cs!;
        survivors.push({
          url: d.url,
          title: d.title,
          score,
          from: docOk && score === ds ? 'doc' : 'chunk',
        });
      }
      survivors.sort((a, b) => b.score - a.score);

      const gateInput = survivors.map((s) => ({ ...s, source: 'vec' }));
      const gated = gateVecCandidates(gateInput);
      const best = survivors[0]?.score ?? 0;
      const runner = survivors[1]?.score ?? 0;

      const ftsCtx = { signal: new AbortController().signal, limit: 8, locale: 'zh-CN' };
      const fts = await index.fts.search(query, ftsCtx);
      const trieHits = await trie.search(query, ftsCtx);

      console.log(
        `\n=== ${JSON.stringify(query)} · lang=${lang} · docFloor=${fmt(floor)} · chunkFloor=${fmt(chunkFloor)} ===`,
      );
      console.log('  doc 向量原始 top5：');
      for (const row of docScores.slice(0, 5)) {
        console.log(
          `    ${fmt(row.score)} ${row.score >= floor ? 'PASS' : 'LOW '}  [${row.dim}d] ${row.doc.title || row.doc.url}`,
        );
      }
      if (docScores.length === 0) console.log('    （0 篇有 doc 向量）');
      console.log('  块向量原始 top5（每篇取最佳块）：');
      for (const row of chunkBest.slice(0, 5)) {
        console.log(
          `    ${fmt(row.score)} ${row.score >= chunkFloor ? 'PASS' : 'LOW '}  [${row.dim}d] ${row.doc.title || row.doc.url}`,
        );
      }
      if (chunkBest.length === 0) console.log('    （0 篇有块向量）');

      console.log(
        `  store 存活 ${survivors.length} 条` +
          (survivors.length > 0
            ? `：${survivors
                .slice(0, 5)
                .map((s) => `${fmt(s.score)}(${s.from}) ${s.title}`)
                .join(' | ')}`
            : '（全部低于 docFloor / chunkFloor，gate 拿不到任何 vec 候选）'),
      );
      const keyDocs = docs
        .filter((d) => /react|typescript/i.test(d.title))
        .slice(0, 6)
        .map((d) => {
          const buf = docVecs.get(d.id) ?? chunkVecs.get(d.id)?.[0];
          const dim = buf ? buf.length - 4 : 0;
          return `${d.title || d.url}[${dim}d]=${buf ? fmt(cosine(q, qNorm, buf)) : 'n/a'}`;
        });
      if (keyDocs.length > 0) console.log(`  关键词页：${keyDocs.join(' | ')}`);
      if (survivors.length > 0) {
        console.log(
          `  gate：best=${fmt(best)} · 次高/底=${fmt(runner)} · 相对窗口 ${VEC_RELATIVE_MARGIN} · ` +
            `保留 ${gated.length}/${gateInput.length}`,
        );
      }
      console.log(
        `  对照：fts ${fts.length} 条` +
          (fts.length > 0
            ? `（${fts
                .slice(0, 3)
                .map((c) => c.title)
                .join(' | ')}）`
            : '') +
          ` · trie ${trieHits.length} 条` +
          (trieHits.length > 0
            ? `（${trieHits
                .slice(0, 3)
                .map((c) => c.title)
                .join(' | ')}）`
            : ''),
      );
    }

    // embedding 质量：语义 vs 词面
    console.log('\n=== embedding 质量探针 ===');
    const probes: Array<[string, string]> = [
      ['react hooks', 'React Hooks 官方文档'],
      ['前端状态管理', 'React Hooks 官方文档'],
      ['静态类型检查', 'TypeScript: JavaScript With Syntax For Types.'],
      ['浏览器渲染原理', "Newest 'browser' Questions - Stack Overflow"],
      ['react hooks', '中华美食菜谱'],
    ];
    for (const [a, b] of probes) {
      const va = await embed(a);
      const vb = await embed(b);
      const na = norm(va);
      const nb = norm(vb);
      let dot = 0;
      for (let i = 0; i < va.length; i += 1) dot += va[i] * vb[i];
      console.log(`  cos(${JSON.stringify(a)}, ${JSON.stringify(b)}) = ${fmt(dot / (na * nb))}`);
    }

    // BGE 官方检索口径：查询侧加指令前缀，文档侧不加
    const INSTRUCTION = '为这个句子生成表示以用于检索相关文章：';
    for (const [a, b] of probes.slice(0, 3)) {
      const va = await embed(`${INSTRUCTION}${a}`);
      const vb = await embed(b);
      const na = norm(va);
      const nb = norm(vb);
      let dot = 0;
      for (let i = 0; i < va.length; i += 1) dot += va[i] * vb[i];
      console.log(
        `  加检索指令前缀：cos(${JSON.stringify(a)}, ${JSON.stringify(b)}) = ${fmt(dot / (na * nb))}`,
      );
    }

    // 词面 vs 语义：文档两两余弦与 token Jaccard 的相关性
    const texts = docs.map((d) => `${d.title} ${d.body}`.trim()).filter((s) => s !== '');
    const vectors = await Promise.all(texts.map((t) => embed(t)));
    const norms = vectors.map((v) => norm(v));
    const cosines: number[] = [];
    const jaccards: number[] = [];
    for (let i = 0; i < texts.length; i += 1) {
      for (let j = i + 1; j < texts.length; j += 1) {
        let dot = 0;
        for (let k = 0; k < vectors[i].length; k += 1) dot += vectors[i][k] * vectors[j][k];
        if (norms[i] === 0 || norms[j] === 0) continue;
        cosines.push(dot / (norms[i] * norms[j]));
        jaccards.push(tokenJaccard(texts[i], texts[j]));
      }
    }
    console.log(
      `  文档两两：cos 与 token Jaccard 的 Pearson = ${fmt(pearson(cosines, jaccards))} ` +
        `(n=${cosines.length}；接近 1 = 词袋，接近 0 = 语义)`,
    );

    // 长文截断：正文尾部才是答案时，整篇向量还能不能看到
    const filler = '烘焙 面包 蛋糕 甜点 食谱 黄油 面粉 烤箱 '.repeat(60);
    const tail = 'react hooks useeffect usestate component state effect frontend javascript';
    const longText = `${filler}${tail}`;
    const qVec = await embed('react hooks');
    const qN = norm(qVec);
    const docText = `示例页面 ${longText}`;
    const docVec = await embed(docText);
    const fullCos = cosine(qVec, qN, encodeLike(docVec));
    const plan = chunkEmbeddingTexts(longText);
    const lastChunk = plan[plan.length - 1]?.text ?? '';
    const chunkVec = await embed(lastChunk);
    const chunkCos = cosine(qVec, qN, encodeLike(chunkVec));
    console.log(
      `\n  长文截断探针：正文 ${longText.length} 字，答案在最后 75 字；` +
        `整篇向量 cos=${fmt(fullCos)}（embed 只取前 1000 字 / 128 token）· ` +
        `末块 cos=${fmt(chunkCos)}（块 ${plan.length} 个，末块 ordinal=${plan[plan.length - 1]?.ordinal}）`,
    );
  } finally {
    await index.close();
    cleanup();
  }
}

/** 把 float 向量编码成 Q8 再按同一口径算余弦，保证与落盘路径一致 */
function encodeLike(vec: readonly number[]): Buffer {
  return encodeVecQ8(vec);
}

main().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
