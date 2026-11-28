import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { PersistentIndex, type StoreDocument } from '../src/recall';
import { chunkBody, INDEX_CHUNK_OPTIONS } from '../src/recall/chunking';

const dirs: string[] = [];

function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'recall-store-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop() as string;
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Windows 上偶发句柄占用，测试结束不阻塞
    }
  }
});

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const ctx = (limit = 8) => ({
  signal: new AbortController().signal,
  limit,
});

function pad(n: number): string {
  return String(n).padStart(3, '0');
}

const docWords = (i: number, suffix: string): string => `word${pad(i)}${suffix}`;

function bodyOf(i: number): string {
  return ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta', 'eta']
    .map((s) => docWords(i, s))
    .join(' ');
}

function makeDocs(count: number): StoreDocument[] {
  const docs: StoreDocument[] = [];
  for (let i = 0; i < count; i += 1) {
    docs.push({
      id: `d${i}`,
      url: `https://site${i}.example.com/p/${i}`,
      title: `Document ${i} about topic${i}`,
      // 每条正文 token 全不同，避免 SimHash 把测试语料合并
      body: bodyOf(i),
      visits: i,
    });
  }
  return docs;
}

describe('落盘持久化：写入 / 重开', () => {
  it('写入 100 条 → 关闭 → 重开，关键词命中结果与关闭前一致', { timeout: 40000 }, async () => {
    const dir = makeDir();
    const dbPath = join(dir, 'index.db');
    let index = new PersistentIndex({ dbPath });
    try {
      await index.ready();
      await index.upsertDocuments(makeDocs(100));

      const queries = [docWords(42, 'alpha'), docWords(99, 'zeta'), docWords(7, 'gamma')];
      const before = await Promise.all(queries.map((q) => index.fts.search(q, ctx())));
      await index.close();

      index = new PersistentIndex({ dbPath });
      await index.ready();
      const after = await Promise.all(queries.map((q) => index.fts.search(q, ctx())));

      expect(after).toEqual(before);
      expect(after[0].map((c) => c.url)).toEqual(['https://site42.example.com/p/42']);
      expect(after[1].map((c) => c.url)).toEqual(['https://site99.example.com/p/99']);
      const stats = await index.stats();
      expect(stats.documents).toBe(100);
      expect(stats.aliases).toBe(100);
    } finally {
      await index.close();
    }
  });

  it(
    '同一 URL 写两次（标题不同）→ 仍 1 条别名，标题为新值，FTS 同步更新',
    { timeout: 30000 },
    async () => {
      const dir = makeDir();
      const index = new PersistentIndex({ dbPath: join(dir, 'index.db') });
      try {
        await index.ready();
        await index.upsertDocuments([
          {
            id: 'u',
            url: 'https://Example.COM/x#frag',
            title: 'Old title',
            body: 'alpha content',
          },
        ]);
        await index.flush();
        await index.upsertDocuments([
          {
            id: 'u',
            url: 'https://example.com/x',
            title: 'New title',
            body: 'beta content',
          },
        ]);

        const stats = await index.stats();
        expect(stats.documents).toBe(1);
        expect(stats.aliases).toBe(1);

        const row = await index.debugGetDocument('https://example.com/x');
        expect(row?.title).toBe('New title');
        expect(row?.body).toBe('beta content');
        expect(row?.aliasCount).toBe(1);

        expect((await index.fts.search('beta', ctx())).map((c) => c.url)).toEqual([
          'https://example.com/x',
        ]);
        expect(await index.fts.search('alpha', ctx())).toEqual([]);
      } finally {
        await index.close();
      }
    },
  );
});

describe('落盘持久化：正文只存一份 + 别名', () => {
  const sharedBody = 'shared persistent index article about browser recall';

  it(
    '同一正文两个 URL → documents 1 / aliases 2，两个标题各自命中自己的 URL',
    { timeout: 30000 },
    async () => {
      const dir = makeDir();
      const index = new PersistentIndex({ dbPath: join(dir, 'index.db') });
      try {
        await index.ready();
        await index.upsertDocuments([
          {
            id: 'c1',
            url: 'https://first.example.com/a',
            title: 'First title',
            body: sharedBody,
            visits: 2,
            firstVisit: 1000,
            lastVisit: 1000,
          },
          {
            id: 'c2',
            url: 'https://second.example.com/a',
            title: 'Second title',
            body: sharedBody,
            visits: 3,
            firstVisit: 2000,
            lastVisit: 2000,
          },
        ]);
        await index.flush();

        const stats = await index.stats();
        expect(stats.documents).toBe(1);
        expect(stats.aliases).toBe(2);

        const docId = (await index.debugGetDocument('https://first.example.com/a'))!.docId;
        const aliases = await index.debugListAliases(docId);
        expect(aliases.map((a) => a.urlCanonical)).toEqual([
          'https://first.example.com/a',
          'https://second.example.com/a',
        ]);

        const byTitle1 = await index.fts.search('First title', ctx());
        expect(byTitle1.map((c) => c.url)).toEqual(['https://first.example.com/a']);
        expect(byTitle1[0].title).toBe('First title');

        const byTitle2 = await index.fts.search('Second title', ctx());
        expect(byTitle2.map((c) => c.url)).toEqual(['https://second.example.com/a']);
        expect(byTitle2[0].title).toBe('Second title');

        // 正文命中会展开为两条别名结果（同一内容不同 URL，有意为之）
        const byBody = await index.fts.search('persistent', ctx());
        expect(byBody.map((c) => c.url).sort()).toEqual([
          'https://first.example.com/a',
          'https://second.example.com/a',
        ]);
        expect(byBody.some((c) => c.title === 'First title')).toBe(true);
        expect(byBody.some((c) => c.title === 'Second title')).toBe(true);
      } finally {
        await index.close();
      }
    },
  );

  it('SimHash 合并后 visits_total 为两处之和', { timeout: 30000 }, async () => {
    const dir = makeDir();
    const index = new PersistentIndex({ dbPath: join(dir, 'index.db') });
    try {
      await index.ready();
      await index.upsertDocuments([
        {
          id: 'a',
          url: 'https://a.example.com/x',
          title: 'A',
          body: sharedBody,
          visits: 4,
        },
        {
          id: 'b',
          url: 'https://b.example.com/x',
          title: 'B',
          body: sharedBody,
          visits: 6,
        },
      ]);
      await index.flush();

      const view = await index.debugGetDocument('https://b.example.com/x');
      expect(view?.aliasCount).toBe(2);
      expect(view?.visitsTotal).toBe(10);
    } finally {
      await index.close();
    }
  });

  it(
    '删除其中一个别名后，另一个仍可检索、正文未丢；删光后内容才消失',
    { timeout: 30000 },
    async () => {
      const dir = makeDir();
      const index = new PersistentIndex({ dbPath: join(dir, 'index.db') });
      try {
        await index.ready();
        await index.upsertDocuments([
          {
            id: 'a',
            url: 'https://keep.example.com/x',
            title: 'Keep alias',
            body: sharedBody,
            visits: 3,
            embedding: [1, 0],
          },
          {
            id: 'b',
            url: 'https://drop.example.com/x',
            title: 'Drop alias',
            body: sharedBody,
            visits: 2,
          },
        ]);
        await index.flush();

        expect(await index.deleteAlias('https://drop.example.com/x')).toBe(true);
        let stats = await index.stats();
        expect(stats.documents).toBe(1);
        expect(stats.aliases).toBe(1);
        expect(stats.chunks).toBe(1);

        expect(await index.fts.search('Drop alias', ctx())).toEqual([]);
        const kept = await index.fts.search('Keep alias', ctx());
        expect(kept.map((c) => c.url)).toEqual(['https://keep.example.com/x']);
        expect((await index.fts.search('persistent', ctx())).map((c) => c.url)).toEqual([
          'https://keep.example.com/x',
        ]);

        expect(await index.deleteAlias('https://keep.example.com/x')).toBe(true);
        stats = await index.stats();
        expect(stats.documents).toBe(0);
        expect(stats.aliases).toBe(0);
        expect(stats.chunks).toBe(0);
        expect(await index.debugGetDocument('https://keep.example.com/x')).toBeNull();
      } finally {
        await index.close();
      }
    },
  );
});

describe('落盘持久化：崩溃安全', () => {
  it('不调 close 直接硬杀 worker → 重开后已提交数据完好', { timeout: 40000 }, async () => {
    const dir = makeDir();
    const dbPath = join(dir, 'index.db');
    let index = new PersistentIndex({ dbPath });
    try {
      await index.ready();
      await index.upsertDocuments(makeDocs(100));
      // 等 500ms 批提交定时器落盘，之后不做 close
      await sleep(700);

      await index.crash();

      index = new PersistentIndex({ dbPath });
      await index.ready();
      const stats = await index.stats();
      expect(stats.documents).toBe(100);
      expect(stats.aliases).toBe(100);
      expect((await index.fts.search(docWords(77, 'alpha'), ctx())).map((c) => c.url)).toEqual([
        'https://site77.example.com/p/77',
      ]);
    } finally {
      await index.close();
    }
  });
});

describe('落盘持久化：损坏恢复', () => {
  it(
    'db 文件被写成垃圾字节 → 能启动、旧文件改名为 .corrupt-*、查询返回空',
    { timeout: 40000 },
    async () => {
      const dir = makeDir();
      const dbPath = join(dir, 'index.db');
      let index = new PersistentIndex({ dbPath });
      await index.ready();
      await index.upsertDocuments(makeDocs(3));
      await index.close();

      writeFileSync(dbPath, Buffer.from('\u00ffgarbage-not-a-database'.repeat(64)));

      index = new PersistentIndex({ dbPath });
      try {
        await index.ready();
        const stats = await index.stats();
        expect(stats.documents).toBe(0);
        expect(stats.aliases).toBe(0);
        expect(await index.fts.search(docWords(1, 'alpha'), ctx())).toEqual([]);
        expect(await index.debugIntegrityCheck()).toBe(true);

        const quarantined = readdirSync(dir).filter((f) => f.includes('.corrupt-'));
        expect(quarantined.length).toBeGreaterThan(0);
      } finally {
        await index.close();
      }
    },
  );
});

describe('落盘持久化：TTL 与配额', () => {
  it(
    'doc 过期后 documents / aliases / 两张 FTS / chunks 均无残留',
    { timeout: 30000 },
    async () => {
      const dir = makeDir();
      const index = new PersistentIndex({ dbPath: join(dir, 'index.db') });
      try {
        await index.ready();
        const now = Date.now();
        await index.upsertDocuments([
          {
            id: 'old',
            url: 'https://old.example.com/a',
            title: 'Old one',
            body: 'expired unique body alpha',
            expiresAt: now - 5000,
            visits: 2,
            embedding: [1, 0],
          },
          {
            id: 'old2',
            url: 'https://old.example.com/b',
            title: 'Old two',
            body: 'expired unique body alpha',
            expiresAt: now - 5000,
            visits: 5,
          },
          {
            id: 'keep',
            url: 'https://keep.example.com/a',
            title: 'Keep me',
            body: 'keep unique body beta',
            expiresAt: null,
          },
        ]);
        await index.flush();

        // 两处过期 URL 合并成 1 条 content，keep 单独一条；每条正文各 1 块
        const before = await index.debugCounts();
        expect(before.documents).toBe(2);
        expect(before.aliases).toBe(3);
        expect(before.chunks).toBe(2);
        expect(before.docFtsRows).toBe(2);
        expect(before.aliasFtsRows).toBe(3);

        await index.cleanup(now);

        const after = await index.debugCounts();
        expect(after.documents).toBe(1);
        expect(after.aliases).toBe(1);
        expect(after.chunks).toBe(1);
        expect(after.docFtsRows).toBe(1);
        expect(after.aliasFtsRows).toBe(1);
        expect(await index.debugIntegrityCheck()).toBe(true);
        expect(await index.debugGetDocument('https://old.example.com/a')).toBeNull();
        expect(await index.debugGetDocument('https://old.example.com/b')).toBeNull();
        expect(await index.fts.search('expired', ctx())).toEqual([]);
        expect((await index.fts.search('keep', ctx())).map((c) => c.url)).toEqual([
          'https://keep.example.com/a',
        ]);
      } finally {
        await index.close();
      }
    },
  );

  it(
    '配额超限：先清正文再整条淘汰（连带别名），高 visits 文档保留',
    { timeout: 30000 },
    async () => {
      const dir = makeDir();
      const index = new PersistentIndex({ dbPath: join(dir, 'index.db') });
      try {
        await index.ready();
        const longBody = (visits: number): string =>
          Array.from({ length: 70 }, (_, k) => `quota${visits}x${k}`).join(' ');
        await index.upsertDocuments(
          [1, 2, 3, 4].map((visits) => ({
            id: `q${visits}`,
            url: `https://q${visits}.example.com/a`,
            title: `Quota ${visits}`,
            body: longBody(visits),
            visits,
          })),
        );
        await index.flush();

        const stats = await index.stats();
        expect((await index.debugCounts()).aliases).toBe(4);
        const payload = stats.bytes + stats.aliasBytes;
        const bodyBytes = longBody(1).length;

        // 阶段一：缺口比一篇正文略大 → 清掉 visits 最低的两篇正文
        const afterBody = await index.debugEnforceQuota(payload - bodyBytes - 50);
        expect(afterBody.documents).toBe(4);
        expect((await index.debugGetDocument('https://q1.example.com/a'))?.body).toBe('');
        expect((await index.debugGetDocument('https://q2.example.com/a'))?.body).toBe('');
        expect((await index.debugGetDocument('https://q3.example.com/a'))?.body).toBe(longBody(3));
        expect((await index.debugGetDocument('https://q4.example.com/a'))?.body).toBe(longBody(4));

        // 阶段二：连 q3/q4 的正文也清掉后仍超限 → 整条删除 visits 最低的一条
        const victim = await index.debugGetDocument('https://q1.example.com/a');
        expect(victim).not.toBeNull();
        const victimBytes = victim!.title.length + victim!.urlCanonical.length;
        const currentPayload = afterBody.bytes + afterBody.aliasBytes;
        const afterDelete = await index.debugEnforceQuota(
          currentPayload - bodyBytes * 2 - victimBytes,
        );

        expect(afterDelete.documents).toBe(3);
        expect(afterDelete.aliases).toBe(3);
        expect(await index.debugGetDocument('https://q1.example.com/a')).toBeNull();
        expect((await index.debugGetDocument('https://q4.example.com/a'))?.title).toBe('Quota 4');
      } finally {
        await index.close();
      }
    },
  );
});

describe('落盘持久化：别名展开上限', () => {
  const BASE = Date.now();
  const SHARED_BODY = 'shared body expansionword expansiontitle2 unique document retain cache';

  /** 10 个 URL 共享同一正文 → SimHash 合并成 1 个 doc + 10 个别名 */
  function tenAliases(): StoreDocument[] {
    return Array.from({ length: 10 }, (_, i) => ({
      id: `alias-${i}`,
      url: `https://alias${i}.example.com/page`,
      // visits = i+1：权重第 3~10 位分别是 alias9/8/7...；
      // alias2（visits=3）正好是权重第 8 位，标题带上 expansiontitle2 供直接命中
      title: i === 2 ? 'shared alias 2 expansiontitle2' : `shared alias ${i}`,
      body: SHARED_BODY,
      visits: i + 1,
      lastVisit: BASE,
    }));
  }

  /** 固定 16 维：真实 embedding 模型输出维度恒定，测试假向量也必须同维 */
  const embed = (text: string): number[] => {
    const v = new Array<number>(16).fill(0);
    Array.from(text.slice(0, 16)).forEach((ch, i) => {
      v[i] = ch.codePointAt(0) ?? 0;
    });
    return v;
  };

  it(
    '10 个别名 + 正文词搜索 → 恰好 3 条、moreAliases 均 7、选中权重最高的三条',
    { timeout: 30000 },
    async () => {
      const dir = makeDir();
      const index = new PersistentIndex({
        dbPath: join(dir, 'index.db'),
        embed,
      });
      try {
        await index.ready();
        await index.upsertDocuments(tenAliases());
        await index.flush();

        const stats = await index.stats();
        expect(stats.documents).toBe(1);
        expect(stats.aliases).toBe(10);

        const fts = await index.fts.search('expansionword', ctx());
        expect(fts.length).toBe(3);
        expect(fts.map((c) => c.url).sort()).toEqual([
          'https://alias7.example.com/page',
          'https://alias8.example.com/page',
          'https://alias9.example.com/page',
        ]);
        expect(fts.every((c) => c.moreAliases === 7)).toBe(true);

        // 向量通道同样受上限约束
        const vec = await index.vec.search('expansionword', ctx());
        expect(vec.length).toBe(3);
        expect(vec.every((c) => c.moreAliases === 7)).toBe(true);
        expect(vec.map((c) => c.url).sort()).toEqual(fts.map((c) => c.url).sort());
      } finally {
        await index.close();
      }
    },
  );

  it(
    '搜权重第 8 位别名的标题 → 它必须在结果里并占用名额，总数仍 ≤ 3',
    { timeout: 30000 },
    async () => {
      const dir = makeDir();
      const index = new PersistentIndex({ dbPath: join(dir, 'index.db') });
      try {
        await index.ready();
        await index.upsertDocuments(tenAliases());
        await index.flush();

        const r = await index.fts.search('expansiontitle2', ctx());
        expect(r.map((c) => c.url).sort()).toEqual([
          'https://alias2.example.com/page',
          'https://alias8.example.com/page',
          'https://alias9.example.com/page',
        ]);
        expect(r.length).toBe(3);
        expect(r.every((c) => c.moreAliases === 7)).toBe(true);
      } finally {
        await index.close();
      }
    },
  );

  it('只有 1 个别名 → 1 条结果且 moreAliases = 0', { timeout: 30000 }, async () => {
    const dir = makeDir();
    const index = new PersistentIndex({ dbPath: join(dir, 'index.db') });
    try {
      await index.ready();
      await index.upsertDocuments([
        {
          id: 'solo',
          url: 'https://solo.example.com/only',
          title: 'Solo title',
          body: 'solo unique body expansionword',
          visits: 5,
          lastVisit: BASE,
        },
      ]);
      await index.flush();

      const r = await index.fts.search('expansionword', ctx());
      expect(r.length).toBe(1);
      expect(r[0].url).toBe('https://solo.example.com/only');
      expect(r[0].moreAliases).toBe(0);
    } finally {
      await index.close();
    }
  });

  it(
    'visits 相同时按 last_visit 降序、再按 url 升序，两次查询结果一致',
    { timeout: 30000 },
    async () => {
      const dir = makeDir();
      const index = new PersistentIndex({
        dbPath: join(dir, 'index.db'),
        maxAliasesPerDoc: 1,
      });
      try {
        await index.ready();
        await index.upsertDocuments([
          // doc1：同 visits，A/B 的 last_visit 相同 → url 升序选中 aaa；
          // X 更旧 → 权重更低
          {
            id: 'tie-a',
            url: 'https://aaa.example.com/x',
            title: 'Tie A',
            body: 'tiebreak unique alpha beta gamma delta epsilon zeta eta theta iota',
            visits: 3,
            lastVisit: BASE,
          },
          {
            id: 'tie-b',
            url: 'https://zzz.example.com/x',
            title: 'Tie B',
            body: 'tiebreak unique alpha beta gamma delta epsilon zeta eta theta iota',
            visits: 3,
            lastVisit: BASE,
          },
          {
            id: 'tie-old',
            url: 'https://mmm.example.com/x',
            title: 'Tie Old',
            body: 'tiebreak unique alpha beta gamma delta epsilon zeta eta theta iota',
            visits: 3,
            lastVisit: BASE - 40 * 86_400_000,
          },
          // doc2：同 visits，last_visit 更新者胜出（即使 url 更大）
          {
            id: 'rec-old',
            url: 'https://aaa.example.com/y',
            title: 'Old entry',
            body: 'recency unique kappa lambda mu nu xi omicron pi rho sigma tau',
            visits: 3,
            lastVisit: BASE - 40 * 86_400_000,
          },
          {
            id: 'rec-new',
            url: 'https://zzz.example.com/y',
            title: 'New entry',
            body: 'recency unique kappa lambda mu nu xi omicron pi rho sigma tau',
            visits: 3,
            lastVisit: BASE,
          },
        ]);
        await index.flush();

        const first = await index.fts.search('tiebreak', ctx());
        const again = await index.fts.search('tiebreak', ctx());
        expect(first.map((c) => c.url)).toEqual(['https://aaa.example.com/x']);
        expect(first).toEqual(again);

        const recency = await index.fts.search('recency', ctx());
        expect(recency.map((c) => c.url)).toEqual(['https://zzz.example.com/y']);
        expect(recency).toEqual(await index.fts.search('recency', ctx()));
        expect(recency[0].moreAliases).toBe(1);
      } finally {
        await index.close();
      }
    },
  );
});

describe('落盘持久化：行为日志 / CTR', () => {
  it(
    '写入曝光点击后按规范化 URL 聚合，未记录 URL 返回 0 曝光 / null CTR',
    { timeout: 20000 },
    async () => {
      const dir = makeDir();
      const index = new PersistentIndex({ dbPath: join(dir, 'index.db') });
      try {
        await index.ready();
        const first = await index.recordBehavior({
          url: 'https://a.example.com/x',
          queryHash: 'h1',
          shown: 10,
          clicked: 3,
        });
        expect(first).toEqual({
          url: 'https://a.example.com/x',
          shown: 10,
          clicked: 3,
          ctr: 0.3,
        });

        // 带 hash 的同一地址归并到同一条
        await index.recordBehavior({
          url: 'https://a.example.com/x#frag',
          queryHash: 'h2',
          shown: 2,
          clicked: 1,
        });

        const rows = await index.ctrFor(['https://a.example.com/x', 'https://b.example.com/y']);
        expect(rows).toEqual([
          { url: 'https://a.example.com/x', shown: 12, clicked: 4, ctr: 4 / 12 },
          { url: 'https://b.example.com/y', shown: 0, clicked: 0, ctr: null },
        ]);
      } finally {
        await index.close();
      }
    },
  );
});

describe('落盘持久化：schema 与向量', () => {
  it('user_version 人为设旧值 → 重开升到当前版本且数据不丢', { timeout: 30000 }, async () => {
    const dir = makeDir();
    const dbPath = join(dir, 'index.db');
    let index = new PersistentIndex({ dbPath });
    try {
      await index.ready();
      await index.upsertDocuments(makeDocs(5));
      await index.flush();
      await index.debugSetUserVersion(1);
      await index.close();

      index = new PersistentIndex({ dbPath });
      await index.ready();
      const stats = await index.stats();
      expect(stats.userVersion).toBe(8);
      expect(stats.documents).toBe(5);
      expect(stats.aliases).toBe(5);
      expect((await index.fts.search(docWords(3, 'alpha'), ctx())).map((c) => c.url)).toEqual([
        'https://site3.example.com/p/3',
      ]);
    } finally {
      await index.close();
    }
  });

  it(
    'v2 旧库（documents 一行一个 URL）能迁移成 documents + aliases，数据不丢',
    { timeout: 30000 },
    async () => {
      const dir = makeDir();
      const dbPath = join(dir, 'index.db');
      const legacy = new Database(dbPath);
      legacy.exec(`
        CREATE TABLE documents (
          id TEXT PRIMARY KEY,
          url_canonical TEXT NOT NULL UNIQUE,
          title TEXT NOT NULL DEFAULT '',
          body TEXT NOT NULL DEFAULT '',
          lang TEXT NOT NULL DEFAULT '',
          first_visit INTEGER NOT NULL DEFAULT 0,
          last_visit INTEGER NOT NULL DEFAULT 0,
          visits INTEGER NOT NULL DEFAULT 0,
          simhash TEXT,
          expires_at INTEGER
        );
        CREATE TABLE chunks (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          doc_id TEXT NOT NULL,
          ordinal INTEGER NOT NULL,
          vec BLOB NOT NULL
        );
      `);
      legacy
        .prepare(
          `INSERT INTO documents (id, url_canonical, title, body, lang, first_visit, last_visit, visits, simhash, expires_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          'legacy',
          'https://legacy.example.com/page',
          'Legacy title',
          'legacyword42 unique body',
          'zh',
          1000,
          2000,
          4,
          null,
          null,
        );
      legacy.pragma('user_version = 2');
      legacy.close();

      const index = new PersistentIndex({ dbPath });
      try {
        await index.ready();
        const stats = await index.stats();
        expect(stats.userVersion).toBe(8);
        expect(stats.documents).toBe(1);
        expect(stats.aliases).toBe(1);

        const hits = await index.fts.search('legacyword42', ctx());
        expect(hits.map((c) => c.url)).toEqual(['https://legacy.example.com/page']);
        expect(hits[0].title).toBe('Legacy title');
        expect((await index.fts.search('Legacy title', ctx())).map((c) => c.url)).toEqual([
          'https://legacy.example.com/page',
        ]);
      } finally {
        await index.close();
      }
    },
  );

  it('向量写入后重启，top-k 与重启前一致', { timeout: 30000 }, async () => {
    const dir = makeDir();
    const dbPath = join(dir, 'index.db');
    const embed = (text: string): number[] => (text === 'query-vec' ? [0.8, 0.6] : [1, 0]);
    // 这条测的是「重启后 top-k 一致」，与阈值无关：显式给 0 下限，
    // 免得被按语种的下限（en=0.70）干扰——beta 的余弦是 0。
    let index = new PersistentIndex({ dbPath, embed, minVecScore: 0 });
    try {
      await index.ready();
      await index.upsertDocuments([
        { id: 'a', url: 'https://a.com/', title: 'alpha', embedding: [1, 0] },
        { id: 'b', url: 'https://b.com/', title: 'beta', embedding: [0, 1] },
        { id: 'c', url: 'https://c.com/', title: 'mix', embedding: [0.8, 0.6] },
      ]);
      const before = await index.vec.search('query-vec', ctx());
      expect(before.map((c) => c.url)).toEqual([
        'https://c.com/',
        'https://a.com/',
        'https://b.com/',
      ]);
      await index.close();

      index = new PersistentIndex({ dbPath, embed, minVecScore: 0 });
      await index.ready();
      const after = await index.vec.search('query-vec', ctx());
      expect(after).toEqual(before);
    } finally {
      await index.close();
    }
  });

  it('同一批候选，按查询语种套用不同的向量下限', { timeout: 30000 }, async () => {
    const dir = makeDir();
    const dbPath = join(dir, 'index.db');
    // 三个文档与查询 [1,0] 的余弦分别是 1.0 / 0.8 / 0
    const embed = (): number[] => [1, 0];
    const index = new PersistentIndex({ dbPath, embed });
    try {
      await index.ready();
      await index.upsertDocuments([
        { id: 'a', url: 'https://a.com/', title: 'alpha', embedding: [1, 0] },
        { id: 'b', url: 'https://b.com/', title: 'beta', embedding: [0, 1] },
        { id: 'c', url: 'https://c.com/', title: 'mix', embedding: [0.8, 0.6] },
      ]);
      // en 的下限 0.72：a(1.0) 与 c(0.8) 都在线上
      const en = await index.vec.search('array', ctx());
      expect(en.map((x) => x.url)).toEqual(['https://a.com/', 'https://c.com/']);
      // ru 的下限 0.85：只剩 a；c 被挡掉
      const ru = await index.vec.search('массивы javascript', ctx());
      expect(ru.map((x) => x.url)).toEqual(['https://a.com/']);
    } finally {
      await index.close();
    }
  });

  it('换 embedding 模型指纹后清空旧向量，但正文与 FTS 保留', { timeout: 30000 }, async () => {
    const dir = makeDir();
    const dbPath = join(dir, 'index.db');
    const embed = (): number[] => [1, 0];

    const first = new PersistentIndex({
      dbPath,
      embed,
      minVecScore: 0,
      embedModelId: 'model-a@2',
    });
    await first.ready();
    await first.upsertDocuments([
      { id: 'a', url: 'https://a.com/', title: 'alpha', embedding: [1, 0] },
    ]);
    expect((await first.vec.search('array', ctx())).length).toBe(1);
    await first.close();

    const second = new PersistentIndex({
      dbPath,
      embed,
      minVecScore: 0,
      embedModelId: 'model-b@3',
    });
    try {
      await second.ready();
      // 维度/模型变了：旧向量被清空，语义通道暂时空；字面通道照常
      expect(await second.vec.search('array', ctx())).toEqual([]);
      expect((await second.fts.search('alpha', ctx())).map((c) => c.url)).toEqual([
        'https://a.com/',
      ]);
      expect((await second.stats()).documents).toBe(1);
    } finally {
      await second.close();
    }

    // 同一指纹再开一次：不应重复清理（第二次不该再打印警告）
    const third = new PersistentIndex({
      dbPath,
      embed,
      minVecScore: 0,
      embedModelId: 'model-b@3',
    });
    try {
      await third.ready();
      expect(await third.vec.search('array', ctx())).toEqual([]);
    } finally {
      await third.close();
    }
  });
});

describe('正文分块索引', () => {
  /** 每段 40 个短 token，约 200+ 字符，保证一段一块 */
  const fill = (tag: string, n = 40): string =>
    Array.from({ length: n }, (_, i) => `${tag}${i}`).join(' ');

  it(
    '落库分块只存 offset，body.slice(start,end) 可还原块文本，ordinal 连续',
    { timeout: 30000 },
    async () => {
      const dir = makeDir();
      const dbPath = join(dir, 'index.db');
      const body = `${fill('a1')}\n\n${fill('a2')} chunkmarker42\n\n${fill('a3')}`;
      const index = new PersistentIndex({ dbPath });
      try {
        await index.ready();
        await index.upsertDocuments([
          {
            id: 'doc-a',
            url: 'https://chunk.example.com/a',
            title: '分块文档',
            body,
          },
        ]);
        await index.flush();

        const db = new Database(dbPath, { readonly: true });
        const rows = db
          .prepare(
            'SELECT ordinal, start_offset, end_offset FROM chunks WHERE doc_id = ? ORDER BY ordinal',
          )
          .all('doc-a') as Array<{
          ordinal: number;
          start_offset: number;
          end_offset: number;
        }>;
        db.close();

        const expected = chunkBody(body, INDEX_CHUNK_OPTIONS);
        expect(rows.length).toBe(expected.length);
        expect(rows.length).toBeGreaterThan(1);
        expect(rows.map((r) => r.ordinal)).toEqual(rows.map((_, i) => i));
        for (let i = 0; i < rows.length; i += 1) {
          const row = rows[i];
          expect(body.slice(row.start_offset, row.end_offset)).toBe(expected[i].text);
        }
        for (let i = 1; i < rows.length; i += 1) {
          expect(rows[i].start_offset).toBeGreaterThanOrEqual(rows[i - 1].end_offset);
        }

        const hits = await index.fts.search('chunkmarker42', ctx());
        expect(hits).toHaveLength(1);
        expect(hits[0].url).toBe('https://chunk.example.com/a');
        expect(hits[0].matchKind).toBe('chunk');
        expect(hits[0].matchRanges).toHaveLength(1);
        const range = hits[0].matchRanges![0];
        expect(range.field).toBe('body');
        expect(body.slice(range.start, range.end)).toContain('chunkmarker42');
      } finally {
        await index.close();
      }
    },
  );

  it('正文更新后重建分块，旧 chunk 索引不残留', { timeout: 30000 }, async () => {
    const dir = makeDir();
    const dbPath = join(dir, 'index.db');
    const first = `${fill('u1')} oldmarker77\n\n${fill('u2')}`;
    const second = `${fill('u3')} newmarker88\n\n${fill('u4')}`;
    const index = new PersistentIndex({ dbPath });
    try {
      await index.ready();
      await index.upsertDocuments([
        {
          id: 'doc-u',
          url: 'https://chunk.example.com/update',
          title: '更新分块',
          body: first,
        },
      ]);
      await index.flush();
      expect((await index.fts.search('oldmarker77', ctx())).map((c) => c.url)).toEqual([
        'https://chunk.example.com/update',
      ]);

      await index.upsertDocuments([
        {
          id: 'doc-u',
          url: 'https://chunk.example.com/update',
          title: '更新分块',
          body: second,
        },
      ]);
      await index.flush();

      // 旧 token 的分块 FTS 行必须被同值 delete 清干净，不能出现幽灵命中
      expect(await index.fts.search('oldmarker77', ctx())).toEqual([]);
      const hits = await index.fts.search('newmarker88', ctx());
      expect(hits.map((c) => c.url)).toEqual(['https://chunk.example.com/update']);

      const db = new Database(dbPath, { readonly: true });
      const rows = db
        .prepare('SELECT start_offset, end_offset FROM chunks WHERE doc_id = ? ORDER BY ordinal')
        .all('doc-u') as Array<{
        start_offset: number;
        end_offset: number;
      }>;
      db.close();
      const expected = chunkBody(second, INDEX_CHUNK_OPTIONS);
      expect(rows.length).toBe(expected.length);
      for (let i = 0; i < rows.length; i += 1) {
        expect(second.slice(rows[i].start_offset, rows[i].end_offset)).toBe(expected[i].text);
      }
    } finally {
      await index.close();
    }
  });

  it('删除内容后 chunks_fts 不残留幽灵索引行', { timeout: 30000 }, async () => {
    const dir = makeDir();
    const dbPath = join(dir, 'index.db');
    const body = `${fill('d1')} deletemarker55\n\n${fill('d2')}`;
    const index = new PersistentIndex({ dbPath });
    try {
      await index.ready();
      await index.upsertDocuments([
        {
          id: 'doc-d',
          url: 'https://chunk.example.com/delete',
          title: '删除分块',
          body,
        },
      ]);
      await index.flush();
      expect((await index.fts.search('deletemarker55', ctx())).map((c) => c.url)).toEqual([
        'https://chunk.example.com/delete',
      ]);

      expect(await index.deleteAlias('https://chunk.example.com/delete')).toBe(true);
      expect(await index.fts.search('deletemarker55', ctx())).toEqual([]);
      expect(await index.debugIntegrityCheck()).toBe(true);
    } finally {
      await index.close();
    }
  });

  it(
    '中文正文片段也走分块通道，matchRanges 按 offset 映射回 body',
    { timeout: 30000 },
    async () => {
      const dir = makeDir();
      const dbPath = join(dir, 'index.db');
      const body = `${fill('z1')}\n\n${fill('z2')} 量子纠缠实验记录\n\n${fill('z3')}`;
      const index = new PersistentIndex({ dbPath });
      try {
        await index.ready();
        await index.upsertDocuments([
          {
            id: 'doc-zh',
            url: 'https://chunk.example.com/zh',
            title: '中文分块测试',
            body,
          },
        ]);
        await index.flush();

        const hits = await index.fts.search('量子纠缠实验记录', ctx());
        expect(hits).toHaveLength(1);
        expect(hits[0].matchKind).toBe('chunk');
        const range = hits[0].matchRanges?.[0];
        expect(range?.field).toBe('body');
        expect(body.slice(range?.start ?? 0, range?.end ?? 0)).toContain('量子纠缠实验记录');
      } finally {
        await index.close();
      }
    },
  );

  it(
    'v5 库迁到 v6：chunks 去掉 chunk_text，chunks_fts 转 contentless 后仍可检索',
    { timeout: 30000 },
    async () => {
      const dir = makeDir();
      const dbPath = join(dir, 'index.db');
      const body = `${fill('v5a')}\n\n${fill('v5b')} v5marker99\n\n${fill('v5c')}`;

      let index = new PersistentIndex({ dbPath });
      try {
        await index.ready();
        await index.upsertDocuments([
          {
            id: 'doc-v5',
            url: 'https://chunk.example.com/v5',
            title: 'v5 迁移',
            body,
          },
        ]);
        await index.flush();
      } finally {
        await index.close();
      }

      // 手工把库降级成 v5 形态：chunks 带 chunk_text，chunks_fts 是 external content
      const raw = new Database(dbPath);
      raw.exec("ALTER TABLE chunks ADD COLUMN chunk_text TEXT NOT NULL DEFAULT ''");
      raw.exec("ALTER TABLE chunks ADD COLUMN pinyin_full TEXT NOT NULL DEFAULT ''");
      raw.exec("ALTER TABLE chunks ADD COLUMN pinyin_initials TEXT NOT NULL DEFAULT ''");
      raw.exec(
        `UPDATE chunks SET chunk_text = substr(
           (SELECT body FROM documents WHERE documents.id = chunks.doc_id),
           start_offset + 1, end_offset - start_offset)`,
      );
      raw.exec('DROP TRIGGER IF EXISTS chunks_fts_delete');
      raw.exec('DROP TABLE chunks_fts');
      raw.exec(
        `CREATE VIRTUAL TABLE chunks_fts USING fts5(
           chunk_text, pinyin_full, pinyin_initials,
           content = 'chunks', content_rowid = 'rowid', tokenize = 'unicode61')`,
      );
      raw.exec("INSERT INTO chunks_fts(chunks_fts) VALUES('rebuild')");
      raw.pragma('user_version = 5');
      raw.close();

      index = new PersistentIndex({ dbPath });
      try {
        await index.ready();
        const stats = await index.stats();
        expect(stats.userVersion).toBe(8);
        const hits = await index.fts.search('v5marker99', ctx());
        expect(hits.map((c) => c.url)).toEqual(['https://chunk.example.com/v5']);
        expect(hits[0].matchKind).toBe('chunk');
      } finally {
        await index.close();
      }

      const check = new Database(dbPath, { readonly: true });
      try {
        const cols = (
          check.prepare('PRAGMA table_info(chunks)').all() as Array<{ name: string }>
        ).map((r) => r.name);
        expect(cols).not.toContain('chunk_text');
        expect(check.pragma('user_version', { simple: true })).toBe(8);
        const fts = check
          .prepare("SELECT sql FROM sqlite_master WHERE name = 'chunks_fts'")
          .get() as { sql: string };
        expect(fts.sql).toContain('contentless_delete');
      } finally {
        check.close();
      }
    },
  );

  it('多块命中时在最高块分上叠加 0.3×log(1+命中块数)', { timeout: 30000 }, async () => {
    const dir = makeDir();
    const dbPath = join(dir, 'index.db');
    const twoHitBody = `${fill('m1')} multichunkhit\n\n${fill('m2')} multichunkhit\n\n${fill('m3')}`;
    const oneHitBody = `${fill('n1')} multichunkhit\n\n${fill('n2')}\n\n${fill('n3')}`;
    const index = new PersistentIndex({ dbPath });
    try {
      await index.ready();
      await index.upsertDocuments([
        {
          id: 'two',
          url: 'https://chunk.example.com/two',
          title: '两块命中',
          body: twoHitBody,
        },
        {
          id: 'one',
          url: 'https://chunk.example.com/one',
          title: '一块命中',
          body: oneHitBody,
        },
      ]);
      await index.flush();

      const hits = await index.fts.search('multichunkhit', ctx());
      const two = hits.find((h) => h.url === 'https://chunk.example.com/two');
      const one = hits.find((h) => h.url === 'https://chunk.example.com/one');
      expect(two).toBeDefined();
      expect(one).toBeDefined();
      expect(two!.matchKind).toBe('chunk');
      // 单词语义下覆盖率加成两边相同（都覆盖 1/1），差异只剩分散度：0.3 × (log(3) − log(2))
      expect(two!.score - one!.score).toBeCloseTo(0.3 * (Math.log(3) - Math.log(2)), 6);
    } finally {
      await index.close();
    }
  });

  it('向量阈值：高于阈值的候选保留，低于阈值的直接丢弃', { timeout: 30000 }, async () => {
    const dir = makeDir();
    const dbPath = join(dir, 'index.db');
    const embed = (text: string): number[] => (text === 'queryvec' ? [1, 0] : [0, 1]);
    const docs = [
      { id: 'near', url: 'https://v.example.com/near', title: 'near', embedding: [1, 0] },
      { id: 'far', url: 'https://v.example.com/far', title: 'far', embedding: [0, 1] },
    ];

    let index = new PersistentIndex({ dbPath, embed, minVecScore: 0 });
    try {
      await index.ready();
      await index.upsertDocuments(docs);
      const low = await index.vec.search('queryvec', ctx());
      expect(low.map((c) => c.url)).toEqual([
        'https://v.example.com/near',
        'https://v.example.com/far',
      ]);
      await index.close();

      index = new PersistentIndex({ dbPath, embed, minVecScore: 0.33 });
      await index.ready();
      const high = await index.vec.search('queryvec', ctx());
      expect(high.map((c) => c.url)).toEqual(['https://v.example.com/near']);
    } finally {
      await index.close();
    }
  });

  it('FTS 阈值：低于阈值的候选丢弃，高于阈值的保留', { timeout: 30000 }, async () => {
    const dir = makeDir();
    const dbPath = join(dir, 'index.db');
    const url = 'https://t.example.com/hit';
    let index = new PersistentIndex({ dbPath });
    let score = 0;
    try {
      await index.ready();
      await index.upsertDocuments([
        { id: 'hit', url, title: '阈值文档', body: '阈值命中词 unique body' },
      ]);
      await index.flush();
      const hits = await index.fts.search('阈值命中词', ctx());
      expect(hits.map((c) => c.url)).toEqual([url]);
      score = hits[0].score;
    } finally {
      await index.close();
    }

    index = new PersistentIndex({ dbPath, minFtsScore: score - 0.01 });
    try {
      await index.ready();
      // 阈值低于候选分：仍然保留
      expect((await index.fts.search('阈值命中词', ctx())).map((c) => c.url)).toEqual([url]);
    } finally {
      await index.close();
    }

    index = new PersistentIndex({ dbPath, minFtsScore: score + 0.01 });
    try {
      await index.ready();
      // 阈值高于候选分：直接丢弃
      expect(await index.fts.search('阈值命中词', ctx())).toEqual([]);
    } finally {
      await index.close();
    }
  });
});
