import { parentPort, workerData } from "node:worker_threads";
import { FtsIndex, type FtsDocument } from "./fts";
import { BruteForceVectorIndex, type VectorRecord } from "./vector";
import type { RecallCandidate } from "./types";
import type {
  WorkerMode,
  WorkerRequest,
  WorkerResponse,
} from "./workerProtocol";

/**
 * worker 侧运行时：fts / vec 各自持有独立的索引实例，
 * 任何异常都在这里转成 { ok: false, error } 回传，绝不把 worker 崩掉。
 */

const mode: WorkerMode =
  workerData && (workerData as { mode?: WorkerMode }).mode === "vec"
    ? "vec"
    : "fts";

// 每个 worker 只创建自己需要的那份索引，互不共享对象
const fts = mode === "fts" ? new FtsIndex() : null;
const vectors = mode === "vec" ? new BruteForceVectorIndex() : null;
const meta = new Map<string, { url: string; title: string }>();

/** 用忙等模拟占满 CPU 的重计算（不用 Atomics.wait，保证 terminate 能打断） */
function busyWait(ms: number): void {
  const deadline = Date.now() + Math.max(0, ms);
  while (Date.now() < deadline) {
    // 故意空转
  }
}

async function handle(req: WorkerRequest): Promise<unknown> {
  switch (req.type) {
    case "ping":
      return "pong";

    case "sleep":
      busyWait(req.ms);
      return "slept";

    case "fault":
      throw new Error("injected worker fault");

    case "add": {
      if (mode === "fts") {
        const before = fts!.size;
        fts!.addDocuments(req.docs as FtsDocument[]);
        return fts!.size - before;
      }
      const records = req.docs as VectorRecord[];
      for (const r of records) {
        if (!r || typeof r.id !== "string") continue;
        meta.set(r.id, { url: r.url ?? "", title: r.title ?? "" });
      }
      vectors!.add(records);
      return vectors!.size;
    }

    case "search": {
      const limit = Math.max(0, Math.min(req.limit, 8));
      if (mode === "fts") {
        // 测试注入点：让 worker 在搜索路径上抛异常
        if (req.query === "__fault__") throw new Error("injected search fault");
        return await fts!.search(req.query ?? "", {
          signal: new AbortController().signal,
          limit,
        });
      }

      const hits = vectors!.search(req.vector ?? [], limit);
      const candidates: RecallCandidate[] = hits.map((hit) => {
        const m = meta.get(hit.id);
        return {
          id: hit.id,
          source: "vec",
          url: m?.url ?? "",
          title: m?.title ?? "",
          score: hit.score,
        };
      });
      candidates.sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        if (a.url !== b.url) return a.url < b.url ? -1 : 1;
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
      });
      return candidates;
    }

    default:
      throw new Error("unknown worker request");
  }
}

parentPort?.on("message", (req: WorkerRequest) => {
  void handle(req).then(
    (result) => {
      parentPort?.postMessage({
        id: req.id,
        ok: true,
        result,
      } satisfies WorkerResponse);
    },
    (err: unknown) => {
      parentPort?.postMessage({
        id: req.id,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      } satisfies WorkerResponse);
    },
  );
});
