/**
 * S4-2 Chat with Paper：把论文抽取文本分块塞进上下文，并强制句级引用。
 *
 * 三处强制（对齐规划 §7 S4-2）：
 *   1. prompt 约束：system 明确只允许依据原文、每句必须带锚点、无依据必须直说；
 *   2. UI 渲染：回答里的 [pX-bY-sZ] 由渲染层做成可点锚点（见 app.js renderPaperAnswer）；
 *   3. 核验脚本：verifyCitations 机器判定锚点是否真实存在（S6-2 / scripts/check-scholar-cite.mjs）。
 *
 * 安全：API key 只在主进程 secrets() 里取，绝不进渲染层；模型端点沿用 aichat 已配置连接，
 * 不走学术隐私门（那是检索外发通道，与用户主动配置的模型端点不是一回事）。
 */

import { chatCompletion as defaultChatCompletion } from "../aichat/client.mjs";

export const PAPER_CHAT_SYSTEM =
  "你是论文阅读助手，只依据用户提供的论文原文片段回答问题。" +
  "每一条论断后面必须紧跟原文锚点，格式：[p3-b2-s1]。" +
  "锚点必须原样取自提供的片段，不得编造、不得改写编号。" +
  "每次回答至少标注一个锚点；原文没有依据时必须明说「原文未提及」，不许用常识补全。" +
  "用简体中文回答，先给结论再给依据，不要复述整段原文。";

/** 提取回答中的全部锚点并核验是否真的存在于抽取结果 */
export function verifyCitations(answer, validIds) {
  const text = String(answer || "");
  const ids = [...text.matchAll(/\[(p\d+-b\d+-s\d+)\]/g)].map((m) => m[1]);
  const set = validIds instanceof Set ? validIds : new Set(Array.isArray(validIds) ? validIds : []);
  const invalid = ids.filter((id) => !set.has(id));
  const valid = ids.filter((id) => set.has(id));
  return {
    total: ids.length,
    valid: valid.length,
    invalid,
    ok: ids.length > 0 && invalid.length === 0,
    unanchored: ids.length === 0,
  };
}

/** 纯本地关键词打分选块：不为省 token 改写句子，只挑相关片段 */
export function selectChunks(chunks, question, { maxChunks = 5 } = {}) {
  const list = Array.isArray(chunks) ? chunks : [];
  if (!list.length) return [];
  const q = String(question || "").toLowerCase();
  const terms = q
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter((t) => t.length >= 2);
  // 中文按二字滑窗补词，避免整句查询切不出词
  const zh = (q.match(/[\u4e00-\u9fff]+/g) || []).flatMap((s) =>
    s.length > 2 ? Array.from({ length: s.length - 1 }, (_, i) => s.slice(i, i + 2)) : [s],
  );
  const keys = [...new Set([...terms, ...zh])];
  if (!keys.length) return list.slice(0, Math.min(maxChunks, 3));
  return list
    .map((c) => {
      const text = String(c.text || "").toLowerCase();
      let score = 0;
      for (const k of keys) score += text.split(k).length - 1;
      return { chunk: c, score };
    })
    .sort((a, b) => b.score - a.score || a.chunk.index - b.chunk.index)
    .slice(0, Math.max(1, Math.min(maxChunks, 8)))
    .map((x) => x.chunk);
}

/**
 * @param {object} deps
 * @param {Function} deps.getSecrets  从 aichat config 取 { endpoint, model, apiKey }（主进程内）
 * @param {Function} [deps.chatCompletion] 模型调用（测试可注入）
 */
export function createPaperChat({ getSecrets, chatCompletion = defaultChatCompletion } = {}) {
  if (typeof getSecrets !== "function") throw new Error("paperChat 需要 getSecrets");

  async function ask({ question, chunks = [], anchors = [], history = [] } = {}) {
    const q = String(question || "").trim();
    if (!q) return { ok: false, error: "问题不能为空" };
    if (!Array.isArray(chunks) || !chunks.length)
      return { ok: false, error: "这篇论文没有可用的原文片段" };
    const cfg = getSecrets() || {};
    if (!cfg.endpoint || !cfg.model)
      return { ok: false, error: "请先在设置里配置 AI 对话的模型与接口地址" };

    const selected = selectChunks(chunks, q);
    const context = selected.map((c) => c.text).join("\n");
    const messages = [
      { role: "system", content: PAPER_CHAT_SYSTEM },
      ...(Array.isArray(history) ? history.slice(-8) : []),
      {
        role: "user",
        content:
          "【论文原文片段，唯一依据】\n" +
          context +
          "\n\n【问题】" +
          q +
          "\n请逐句标注锚点回答；无依据请说「原文未提及」。",
      },
    ];
    try {
      const r = await chatCompletion({
        endpoint: cfg.endpoint,
        apiKey: cfg.apiKey || "",
        model: cfg.model,
        messages,
        temperature: 0.2,
      });
      const answer = String(r?.text || "").trim();
      if (!answer) return { ok: false, error: "模型没有返回内容" };
      const citations = verifyCitations(
        answer,
        anchors.map((a) => a.id),
      );
      return {
        ok: true,
        answer,
        citations,
        chunks: selected.map((c) => c.index),
        // 钉钉子：核验失败时不谎称成功，UI 必须显式提示「引用无法核验」
        warned: !citations.ok,
      };
    } catch (e) {
      return { ok: false, error: "模型调用失败：" + String(e?.message || e).slice(0, 300) };
    }
  }

  return { ask, verify: verifyCitations, selectChunks };
}
