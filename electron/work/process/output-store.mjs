/** Run-scoped process output files with byte-offset reads. */
import * as nodeFs from "node:fs";
import { join } from "node:path";

const RUN_ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
const PROCESS_ID_RE = /^[A-Za-z0-9_-]{1,120}$/;
const STREAMS = new Set(["stdout", "stderr"]);

function fail(code, error) {
  return { ok: false, code, error };
}

function clean(value, pattern) {
  const id = String(value || "");
  return pattern.test(id) ? id : "";
}

export function createProcessOutputStore({
  root,
  fs = nodeFs,
  maxBytes = 1024 * 1024,
  maxReadBytes = 16_000,
} = {}) {
  if (!root) throw new Error("process output store 需要 root");
  const base = String(root);
  const limit = Math.max(1, Math.min(Number(maxBytes) || 1024 * 1024, 1024 * 1024));
  const readLimit = Math.max(1, Math.min(Number(maxReadBytes) || 16_000, 64_000));
  const counts = new Map();
  fs.mkdirSync(base, { recursive: true });

  function processInfo(runId, processId) {
    const run = clean(runId, RUN_ID_RE);
    const process = clean(processId, PROCESS_ID_RE);
    return run && process ? { run, process } : null;
  }

  function streamFile(runId, processId, stream) {
    const info = processInfo(runId, processId);
    if (!info || !STREAMS.has(stream)) return "";
    return join(base, info.run, info.process + "." + stream + ".log");
  }

  function prepare({ runId, processId } = {}) {
    const info = processInfo(runId, processId);
    if (!info) return fail("BAD_OUTPUT_ID", "输出 id 不合法");
    try {
      fs.mkdirSync(join(base, info.run), { recursive: true });
      for (const stream of STREAMS)
        fs.writeFileSync(streamFile(info.run, info.process, stream), Buffer.alloc(0));
      counts.set(info.run + "/" + info.process, {
        stdout: 0,
        stderr: 0,
        truncated: { stdout: false, stderr: false },
      });
      return { ok: true };
    } catch {
      return fail("OUTPUT_STORE_FAILED", "无法创建进程输出文件");
    }
  }

  function append({ runId, processId, stream, chunk } = {}) {
    const file = streamFile(runId, processId, stream);
    if (!file) return fail("BAD_OUTPUT_ID", "输出流参数不合法");
    const key = String(runId) + "/" + String(processId);
    const count = counts.get(key) || {
      stdout: 0,
      stderr: 0,
      truncated: { stdout: false, stderr: false },
    };
    if (!counts.has(key)) counts.set(key, count);
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk ?? ""), "utf8");
    const remaining = Math.max(0, limit - count[stream]);
    const accepted = buffer.subarray(0, remaining);
    if (accepted.length) {
      try {
        fs.appendFileSync(file, accepted);
        count[stream] += accepted.length;
      } catch {
        return fail("OUTPUT_STORE_FAILED", "进程输出写入失败");
      }
    }
    if (accepted.length < buffer.length) count.truncated[stream] = true;
    return {
      ok: true,
      accepted: accepted.length,
      bytes: count[stream],
      truncated: count.truncated[stream] === true,
    };
  }

  function read({ runId, id, stream = "stdout", offset = 0, limit: requested } = {}) {
    const file = streamFile(runId, id, stream);
    if (!file) return fail("BAD_OUTPUT_ID", "输出 id 或流不合法");
    let totalBytes = 0;
    try {
      totalBytes = fs.existsSync(file) ? fs.statSync(file).size : 0;
    } catch {
      return fail("OUTPUT_READ_FAILED", "输出文件不可读");
    }
    const start = Math.max(0, Math.min(totalBytes, Math.floor(Number(offset) || 0)));
    const count = Math.max(1, Math.min(readLimit, Math.floor(Number(requested) || readLimit)));
    const buffer = Buffer.alloc(Math.min(count, Math.max(0, totalBytes - start)));
    try {
      if (buffer.length) {
        const fd = fs.openSync(file, "r");
        try {
          fs.readSync(fd, buffer, 0, buffer.length, start);
        } finally {
          fs.closeSync(fd);
        }
      }
    } catch {
      return fail("OUTPUT_READ_FAILED", "输出文件读取失败");
    }
    const nextOffset = start + buffer.length;
    return {
      ok: true,
      id: String(id),
      stream,
      offset: start,
      nextOffset,
      text: buffer.toString("utf8"),
      hasMore: nextOffset < totalBytes,
      totalBytes,
    };
  }

  return { root: () => base, prepare, append, read, fileFor: streamFile };
}
