/**
 * 多 AI 圆桌 · 群历史轻量检索
 *
 * buildPrompt 不再只看「最近 N 条」：早期定下的结论、任务与约束也要能按主题召回。
 * 这里做纯 JS 的词 / 中文二元组倒排打分，零额外依赖、跨平台确定性一致；
 * 群消息本身已存 SQLite，若后续接入项目里的 FTS/HNSW，可只替换 retrieveHistory 的实现。
 */
import { sanitizeText } from "./adapters.mjs";

const CJK = /[\u3400-\u9fff]/;

/** 把查询拆成拉丁词与中文二元组；短中文整段也保留，便于精确命中 */
export function termsFor(text, limit = 40) {
  const raw = String(text || "")
    .toLowerCase()
    .replace(/[`~!@#$%^&*()+=[\]{}\\|;:'",.<>/?\n\r\t]/g, " ");
  const parts = raw.split(/\s+/).filter(Boolean);
  const terms = [];
  const add = (t) => {
    if (t && !terms.includes(t)) terms.push(t);
  };
  for (const part of parts) {
    if (/^[a-z0-9_-]{3,}$/.test(part)) {
      add(part);
      continue;
    }
    const cjkOnly = [...part].every((c) => CJK.test(c));
    if (cjkOnly) {
      if (part.length <= 8) add(part);
      for (let i = 0; i + 1 < part.length; i++) add(part.slice(i, i + 2));
    }
  }
  return terms.slice(0, limit);
}

function bodyOf(m) {
  return [m?.text, m?.content, m?.project, m?.title, m?.artifact, m?.speakerName]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
}

const KIND_WEIGHT = { report: 1.4, user: 1.3, host: 1.05, agent: 1, error: 0.5, skip: 0.4 };

/**
 * 按查询词召回早期消息。返回原始消息对象数组（保持时间顺序），
 * 已由调用方排除「最近窗口」里的消息。
 */
export function retrieveHistory(messages, query, limit = 4) {
  const terms = termsFor(query);
  if (!terms.length || !messages?.length) return [];
  const scored = [];
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    const body = bodyOf(m);
    if (!body) continue;
    let score = 0;
    for (const term of terms) {
      const at = body.indexOf(term);
      if (at < 0) continue;
      const count = body.split(term).length - 1;
      score += (1 + Math.min(2, count - 1)) * (term.length > 2 ? 1.5 : 1);
    }
    if (!score) continue;
    // 轻微偏向新消息，但不能压过主题相关性
    score *= (KIND_WEIGHT[m.kind] || 1) / (1 + (messages.length - 1 - i) * 0.006);
    scored.push({ m, i, score });
  }
  return scored
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .slice(0, limit)
    .sort((a, b) => a.i - b.i)
    .map((x) => ({ ...x.m, text: sanitizeText(x.m.text ?? x.m.content, 240) }));
}
