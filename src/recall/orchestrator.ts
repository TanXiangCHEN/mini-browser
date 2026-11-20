import {
  dedupeAndSort,
  type RecallCandidate,
  type RecallChannel,
  type RecallResult,
  type RecallSource,
} from "./types";
import type { FilterCriteria } from "./filters";

export interface OrchestratorOptions {
  /** 总预算，默认 30ms */
  budgetMs?: number;
  /** 默认 limit，默认 8 */
  defaultLimit?: number;
  now?: () => number;
}

interface TaskOutcome {
  name: RecallSource;
  items: RecallCandidate[];
  elapsed: number;
}

export class RecallOrchestrator {
  private readonly channels = new Map<RecallSource, RecallChannel>();
  private readonly budgetMs: number;
  private readonly defaultLimit: number;
  private readonly now: () => number;

  constructor(channels: readonly RecallChannel[], opts: OrchestratorOptions = {}) {
    for (const ch of channels) this.channels.set(ch.name, ch);
    this.budgetMs = opts.budgetMs ?? 30;
    this.defaultLimit = opts.defaultLimit ?? 8;
    this.now =
      opts.now ??
      (() =>
        typeof performance !== "undefined" ? performance.now() : Date.now());
  }

  get channelNames(): RecallSource[] {
    return [...this.channels.keys()];
  }

  /**
   * 并行发起指定通道，总预算到点立刻返回已完成部分；
   * 未完成通道会被 abort 并记入 dropped，其迟到结果直接丢弃。
   */
  async recall(
    query: string,
    channelNames: readonly string[] = this.channelNames,
    limit = this.defaultLimit,
    locale?: string,
    filter?: FilterCriteria,
  ): Promise<RecallResult> {
    const names: RecallSource[] = [];
    const seen = new Set<string>();
    for (const raw of channelNames) {
      const name = raw as RecallSource;
      if (seen.has(name) || !this.channels.has(name)) continue;
      seen.add(name);
      names.push(name);
    }

    if (typeof query !== "string" || query.trim() === "" || names.length === 0) {
      return { candidates: [], timings: {}, dropped: [] };
    }

    const safeLimit = Math.max(0, Math.min(limit, 8));
    if (safeLimit === 0) {
      return { candidates: [], timings: {}, dropped: [] };
    }

    const start = this.now();
    const controllers = new Map<RecallSource, AbortController>();
    const done = new Set<RecallSource>();
    const outcomes = new Map<RecallSource, TaskOutcome>();

    const tasks = names.map(async (name): Promise<void> => {
      const channel = this.channels.get(name)!;
      const ac = new AbortController();
      controllers.set(name, ac);
      const t0 = this.now();
      try {
        const items = await channel.search(query, {
          signal: ac.signal,
          limit: safeLimit,
          locale,
          filter,
        });
        outcomes.set(name, {
          name,
          items: Array.isArray(items) ? items : [],
          elapsed: this.now() - t0,
        });
      } catch {
        // 异常隔离：只影响该通道自身
        outcomes.set(name, { name, items: [], elapsed: this.now() - t0 });
      } finally {
        done.add(name);
      }
    });

    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), Math.max(0, this.budgetMs));
    });
    const allPromise = Promise.all(tasks).then(() => true as const);
    const finishedAll = await Promise.race([allPromise, timeoutPromise]);
    if (timer !== undefined) clearTimeout(timer);

    if (!finishedAll) {
      for (const ac of controllers.values()) ac.abort();
    }

    const timings: Record<string, number> = {};
    const dropped: string[] = [];
    const collected: RecallCandidate[] = [];

    for (const name of names) {
      if (done.has(name) && outcomes.has(name)) {
        const outcome = outcomes.get(name)!;
        timings[name] = roundMs(outcome.elapsed);
        collected.push(...outcome.items);
      } else {
        // 迟到结果不参与最终列表
        timings[name] = roundMs(Math.max(0, this.now() - start));
        dropped.push(name);
      }
    }

    return {
      candidates: dedupeAndSort(collected),
      timings,
      dropped,
    };
  }
}

function roundMs(v: number): number {
  const n = Number.isFinite(v) ? Math.max(0, v) : 0;
  return Math.round(n * 1000) / 1000;
}
