/**
 * 异常退出留痕：只记录「偶发崩溃」，供下次启动时给 UI 发一条恢复提示。
 *
 * 标签本身由渲染层 localStorage 持久化，这里不复制一份标签数据，
 * 只在 userData 里留一个极小的计数文件；written 失败绝不影响页面。
 *
 * 纯 Node 可导入（依赖全部注入），便于门禁直接测文件往返。
 */
import {
  existsSync,
  readFileSync,
  writeFileSync,
  unlinkSync,
  readdirSync,
  statSync,
} from "node:fs";
import { join } from "node:path";

const RE_FILE = (dir) => join(dir, "session-restore.json");
const PREVIEW_RE = /^print-preview-\d+-\d+\.pdf$/;

/** 同 URL 只保留一条，最多 20 条，避免长会话把小文件撑大 */
export function markSessionCrash(userData, url, reason) {
  try {
    const file = RE_FILE(userData);
    let crashes = [];
    try {
      const old = JSON.parse(readFileSync(file, "utf8"));
      if (Array.isArray(old?.crashes)) crashes = old.crashes;
    } catch {
      /* 首次崩溃 / 文件损坏都从空列表开始 */
    }
    const item = { url: String(url || ""), reason: String(reason || "crashed"), at: Date.now() };
    const next = [...crashes.filter((x) => x?.url !== item.url).slice(-19), item];
    writeFileSync(file, JSON.stringify({ at: Date.now(), crashes: next }));
  } catch {
    /* 留痕失败不能影响已经崩溃的页面 */
  }
}

/** 启动时读取并消费留痕：只读一次，避免多窗口重复提示 */
export function consumeSessionCrash(userData) {
  try {
    const file = RE_FILE(userData);
    if (!existsSync(file)) return null;
    const raw = JSON.parse(readFileSync(file, "utf8"));
    const count = Array.isArray(raw?.crashes) ? raw.crashes.length : 0;
    try {
      unlinkSync(file);
    } catch {
      /* 删除失败下次还会提示，但不影响启动 */
    }
    return count > 0 ? { count, at: Number(raw.at) || 0 } : null;
  } catch {
    return null;
  }
}

/** 清理上一轮遗留的打印预览临时文件（超过 1 小时才删，避免误删正在看的） */
export function cleanupStalePdfPreviews(userData) {
  try {
    const now = Date.now();
    for (const name of readdirSync(userData)) {
      if (!PREVIEW_RE.test(name)) continue;
      const file = join(userData, name);
      try {
        if (now - statSync(file).mtimeMs > 3_600_000) unlinkSync(file);
      } catch {
        /* 占用中跳过，下次启动再试 */
      }
    }
  } catch {
    /* 目录不可读就跳过 */
  }
}
