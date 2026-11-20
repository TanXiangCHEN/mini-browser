import { afterAll, describe, expect, it } from "vitest";
import {
  FtsWorkerChannel,
  HotIndex,
  RecallOrchestrator,
  TrieIndex,
  VectorWorkerChannel,
  createLocalHint,
  type FtsDocument,
} from "../src/recall";
import {
  parseQuery,
  type LocalHintPort,
  type ParseConfig,
} from "../src/queryParser";

const ctx = (limit = 8) => ({
  signal: new AbortController().signal,
  limit,
});

const cfg: ParseConfig = {
  enableCalculator: true,
  intranetNames: new Set(),
  brandSet: new Set(),
  remoteSuggestions: true,
};

/** 基础语料：两条 github 命中 + 若干唯一 token 文档（并发测试用） */
function makeDocs(): FtsDocument[] {
  const docs: FtsDocument[] = [
    {
      id: "title-hit",
      url: "https://github.com/actions",
      title: "GitHub Actions",
      body: "continuous integration service",
    },
    {
      id: "body-hit",
      url: "https://example.com/workflow",
      title: "Workflow automation",
      body: "github actions pipeline",
    },
  ];
  for (let i = 0; i < 20; i += 1) {
    const token = `token${String(i).padStart(2, "0")}`;
    docs.push({
      id: `c-${i}`,
      url: `https://c${i}.example.com/`,
      title: `${token} guide`,
      body: `unique document ${token}`,
    });
  }
  return docs;
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

describe("worker 往返", () => {
  const fts = new FtsWorkerChannel();
  const vec = new VectorWorkerChannel((_text: string) => [1, 0]);

  afterAll(async () => {
    await Promise.all([fts.shutdown(), vec.shutdown()]);
  });

  it(
    "FTS：写入后能查到，先 ready 再增量写入同样生效",
    { timeout: 30000 },
    async () => {
      fts.addDocuments(makeDocs());
      await fts.ready();

      const r = await fts.search("github", ctx());
      expect(r.map((c) => c.id)).toContain("title-hit");
      expect(r.map((c) => c.id)).toContain("body-hit");
      expect(r.every((c) => c.source === "fts")).toBe(true);

      fts.addDocuments([
        {
          id: "late",
          url: "https://late.example.com/",
          title: "Late arrival",
          body: "zebra crossing",
        },
      ]);
      await fts.ready();
      const late = await fts.search("zebra", ctx());
      expect(late.map((c) => c.id)).toEqual(["late"]);
    },
  );

  it("向量：写入后能查到且按相似度排序", async () => {
    vec.addDocuments([
      { id: "a", url: "https://a.com/", title: "alpha", embedding: [1, 0] },
      { id: "b", url: "https://b.com/", title: "beta", embedding: [0, 1] },
      { id: "c", url: "https://c.com/", title: "mix", embedding: [0.8, 0.6] },
    ]);
    await vec.ready();

    const r = await vec.search("anything", ctx());
    expect(r.map((c) => c.id)).toEqual(["a", "c", "b"]);
    expect(r[0].score).toBeCloseTo(1, 9);
    expect(r.every((c) => c.source === "vec")).toBe(true);
  });

  it("空索引与空查询返回空数组", async () => {
    const empty = new FtsWorkerChannel();
    try {
      await empty.ready();
      expect(await empty.search("github", ctx())).toEqual([]);
      expect(await empty.search("   ", ctx())).toEqual([]);
    } finally {
      await empty.shutdown();
    }
  });
});

describe("超时隔离与终止后重建", () => {
  it(
    "worker 忙等 500ms 时，30ms 预算下该通道进 dropped，调用在预算附近返回",
    { timeout: 30000 },
    async () => {
      const fts = new FtsWorkerChannel();
      try {
        fts.addDocuments(makeDocs());
        await fts.ready();

        // 让 worker 的线程被 500ms 忙等占满
        void fts.debugSleep(500).catch(() => {});

        const hot = new HotIndex();
        hot.addDocuments([
          {
            id: "hot-hit",
            url: "https://hot.example.com/",
            title: "github hot",
            visits: 5,
            lastVisitMs: 0,
          },
        ]);

        const orch = new RecallOrchestrator([hot, fts], { budgetMs: 30 });
        const t0 = performance.now();
        const r = await orch.recall("github", ["hot", "fts"], 8);
        const elapsed = performance.now() - t0;

        expect(r.dropped).toContain("fts");
        expect(r.candidates.some((c) => c.source === "hot")).toBe(true);
        // 不能被 500ms 的忙等拖住
        expect(elapsed).toBeLessThan(150);

        // terminate 之后重建 + 重灌：下一次查询仍命中之前登记的数据
        const again = await fts.search("github", ctx());
        expect(again.map((c) => c.id)).toEqual(
          expect.arrayContaining(["title-hit", "body-hit"]),
        );

        // 重建后的 worker 也能接收新的增量数据
        fts.addDocuments([
          {
            id: "after-restart",
            url: "https://after.example.com/",
            title: "After restart",
            body: "walrus",
          },
        ]);
        await fts.ready();
        const after = await fts.search("walrus", ctx());
        expect(after.map((c) => c.id)).toEqual(["after-restart"]);
      } finally {
        await fts.shutdown();
      }
    },
  );

  it("正常查询不会误触发重建", { timeout: 30000 }, async () => {
    const fts = new FtsWorkerChannel();
    try {
      fts.addDocuments(makeDocs());
      await fts.ready();
      const before = await fts.search("github", ctx());
      await sleep(20);
      const after = await fts.search("github", ctx());
      expect(after.map((c) => c.id)).toEqual(before.map((c) => c.id));
    } finally {
      await fts.shutdown();
    }
  });
});

describe("异常隔离", () => {
  it(
    "worker 内部异常序列化成 ok:false，只影响该请求",
    { timeout: 30000 },
    async () => {
      const fts = new FtsWorkerChannel();
      try {
        fts.addDocuments(makeDocs());
        await fts.ready();

        await expect(fts.debugFault()).rejects.toThrow(/injected worker fault/);
        await expect(fts.search("__fault__", ctx())).rejects.toThrow(
          /injected search fault/,
        );

        // 同一个 worker 仍然存活，正常查询可用
        const ok = await fts.search("github", ctx());
        expect(ok.length).toBeGreaterThan(0);

        // 编排器层面：fts 抛异常时，hot 的结果照常返回，且 fts 不算 dropped
        const hot = new HotIndex();
        hot.addDocuments([
          {
            id: "h-fault",
            url: "https://h.example.com/",
            title: "__fault__ hot",
            visits: 1,
            lastVisitMs: 0,
          },
        ]);
        const orch = new RecallOrchestrator([hot, fts], { budgetMs: 30 });
        const r = await orch.recall("__fault__", ["hot", "fts"], 8);
        expect(r.candidates.some((c) => c.source === "hot")).toBe(true);
        expect(r.dropped).not.toContain("hot");
        expect(r.dropped).not.toContain("fts");
      } finally {
        await fts.shutdown();
      }
    },
  );
});

describe("并发不串号", () => {
  it(
    "20 个 FTS 请求使用不同 id 与不同查询词，结果一一对应",
    { timeout: 30000 },
    async () => {
      const fts = new FtsWorkerChannel();
      try {
        fts.addDocuments(makeDocs());
        await fts.ready();

        const queries = Array.from(
          { length: 20 },
          (_, i) => `token${String(i).padStart(2, "0")}`,
        );
        const results = await Promise.all(queries.map((q) => fts.search(q, ctx())));
        results.forEach((r, i) => {
          expect(r.map((c) => c.id)).toEqual([`c-${i}`]);
        });
      } finally {
        await fts.shutdown();
      }
    },
  );

  it(
    "两个 worker 同时并发 20+20 请求也不串号",
    { timeout: 30000 },
    async () => {
      const fts = new FtsWorkerChannel();
      // 查询词末尾数字决定目标文档（第 i 个请求返回第 i 个文档）
      const vec = new VectorWorkerChannel((text: string) => {
        const m = /(\d+)$/.exec(text);
        const n = m ? Number(m[1]) : 0;
        return [1, n / 10];
      });
      try {
        fts.addDocuments(makeDocs());
        vec.addDocuments(
          Array.from({ length: 20 }, (_, i) => ({
            id: `v-${i}`,
            url: `https://v${i}.example.com/`,
            title: `vec${i}`,
            embedding: [1, i / 10],
          })),
        );
        await Promise.all([fts.ready(), vec.ready()]);

        const ftsQueries = Array.from(
          { length: 20 },
          (_, i) => `token${String(i).padStart(2, "0")}`,
        );
        const vecQueries = Array.from({ length: 20 }, (_, i) => `vec${i}`);

        const [ftsResults, vecResults] = await Promise.all([
          Promise.all(ftsQueries.map((q) => fts.search(q, ctx(1)) )),
          Promise.all(vecQueries.map((q) => vec.search(q, ctx(1)) )),
        ]);

        ftsResults.forEach((r, i) => {
          expect(r.map((c) => c.id)).toEqual([`c-${i}`]);
        });
        vecResults.forEach((r, i) => {
          expect(r.map((c) => c.id)).toEqual([`v-${i}`]);
        });
      } finally {
        await Promise.all([fts.shutdown(), vec.shutdown()]);
      }
    },
  );
});

describe("shutdown", () => {
  it(
    "shutdown 后 pending 被释放、不再接受查询，worker 已终止",
    { timeout: 30000 },
    async () => {
      const fts = new FtsWorkerChannel();
      fts.addDocuments(makeDocs());
      await fts.ready();

      // 让 worker 忙 500ms，制造一个悬挂请求
      const pending = fts.debugSleep(500);
      pending.catch(() => {});

      await fts.shutdown();

      await expect(pending).rejects.toThrow(/shutdown/);
      await expect(fts.search("github", ctx())).rejects.toThrow(
        /closed|unavailable/,
      );
    },
  );

  it("shutdown 幂等", async () => {
    const fts = new FtsWorkerChannel();
    await fts.shutdown();
    await fts.shutdown();
  });
});

describe("localHint 接入真实索引", () => {
  const hot = new HotIndex({ now: () => 0 });
  hot.addDocuments([
    {
      id: "h1",
      url: "https://github.com/",
      title: "GitHub",
      visits: 3,
      lastVisitMs: 0,
    },
  ]);
  const trie = new TrieIndex();
  trie.addDocuments([
    { id: "t1", url: "https://github.com/", title: "GitHub", lastVisitMs: 1 },
  ]);
  const hint = createLocalHint({ hot, trie });

  it("exact / 前缀 / 查不到", () => {
    expect(hint.prefixHit("github.com")).toEqual({ exact: true, prefixLen: 10 });
    expect(hint.prefixHit("githu")).toEqual({ exact: false, prefixLen: 5 });
    expect(hint.prefixHit("zzz")).toBeNull();
    expect(hint.prefixHit("")).toBeNull();
    expect(hint.prefixHit("   ")).toBeNull();
  });

  it("内部异常返回 null", () => {
    const broken = createLocalHint({
      hot: {
        prefixHit(): never {
          throw new Error("boom");
        },
      },
    });
    expect(broken.prefixHit("github.com")).toBeNull();
  });

  it("端到端：已入库地址让 intents.local 明显抬升", () => {
    const parse = (localHint?: LocalHintPort) =>
      parseQuery({
        raw: "ＧitＨub．com",
        now: 0,
        locale: "zh-CN",
        config: cfg,
        localHint,
      });

    const without = parse();
    const withHint = parse(hint);

    expect(withHint.normalized).toBe("github.com");
    expect(without.intents.local).toBe(0);
    expect(withHint.intents.local).toBeGreaterThan(0.45);
    expect(withHint.intents.local).toBeGreaterThan(without.intents.local);
  });
});
