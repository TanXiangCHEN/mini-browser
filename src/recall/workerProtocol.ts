import type { FtsDocument } from "./fts";
import type { VectorRecord } from "./vector";

export type WorkerMode = "fts" | "vec";

/** 请求体（不含 id）；主线程发送时补上自增 id */
export type WorkerRequestBody =
  | { type: "ping" }
  | { type: "add"; docs: FtsDocument[] | VectorRecord[] }
  | {
      type: "search";
      query?: string;
      vector?: number[];
      limit: number;
    }
  | { type: "sleep"; ms: number }
  | { type: "fault" };

/** 请求带自增 id，响应回传同一个 id 以区分并发请求 */
export type WorkerRequest = WorkerRequestBody & { id: number };

/** worker 内部异常序列化为 { ok: false, error }，不允许直接把 worker 崩掉 */
export type WorkerResponse =
  | { id: number; ok: true; result: unknown }
  | { id: number; ok: false; error: string };
