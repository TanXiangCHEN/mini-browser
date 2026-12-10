/**
 * docgen · Markdown 规范化
 *
 * 把 AI 回答正文（可能是纯文本、也可能是带 markdown 标记的文本）整理成一份
 * 可直接落盘的 .md：统一换行、剥掉不可见字符、补标题与来源元信息，
 * 但不改写正文语义、不联网、不碰 Electron。
 */

const INVISIBLE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\uFEFF]/g;

/** Windows 文件名安全化；保留中文，替换非法字符与首尾空白/点 */
export function safeFileName(name, fallback = "未命名文档") {
  const s = String(name ?? "")
    .replace(/[\\/:*?"<>|\r\n\t]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/g, "")
    .slice(0, 80);
  return s || fallback;
}

/** 从正文里猜一个标题：优先首个 # 标题，其次首个非空行 */
export function guessTitle(text, fallback = "AI 回答") {
  const lines = String(text || "").split(/\r?\n/);
  for (const line of lines) {
    const m = /^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/.exec(line);
    if (m && m[1]) return safeFileName(m[1].replace(/[*`_]/g, ""), fallback);
  }
  for (const line of lines) {
    const t = line.trim().replace(/^[\s>*#-]+/, "").replace(/[*`_]/g, "").trim();
    if (t) return safeFileName(t, fallback);
  }
  return fallback;
}

/** 统一正文：换行归一、去掉不可见控制符、去首尾空行、限长 */
export function normalizeText(text, maxChars = 1_000_000) {
  let s = String(text ?? "").replace(/\r\n?/g, "\n").replace(INVISIBLE, "");
  if (s.length > maxChars) s = s.slice(0, maxChars) + "\n\n（内容超过上限，已截断）";
  return s.trim();
}

/**
 * 生成规范 Markdown 文档。
 * @param {object} opts
 * @param {string} opts.title 文档标题
 * @param {string} opts.content 正文（已有 markdown 标记会被保留）
 * @param {string} [opts.source] 来源说明，例如「迷你浏览器 AI 对话」
 * @param {Date|string} [opts.date] 生成时间
 * @param {string[]} [opts.tags] 来源链接/引用，逐条以引用块附在末尾
 */
export function buildMarkdown({ title, content, source = "迷你浏览器 AI 对话", date, tags = [] } = {}) {
  const t = safeFileName(title);
  const body = normalizeText(content);
  const stamp =
    date instanceof Date
      ? date.toISOString().slice(0, 10)
      : String(date || new Date().toISOString().slice(0, 10)).slice(0, 10);
  const hasH1 = /^\s{0,3}#\s+\S/m.test(body);
  const parts = [];
  if (!hasH1) parts.push("# " + t, "");
  parts.push("> 来源：" + source, "> 生成日期：" + stamp, "");
  parts.push(body);
  const list = Array.isArray(tags) ? tags.map((x) => String(x || "").trim()).filter(Boolean) : [];
  if (list.length) {
    parts.push("", "---", "", "## 参考来源", "");
    list.forEach((x, i) => parts.push((i + 1) + ". " + x));
  }
  return parts.join("\n").replace(/\n{3,}/g, "\n\n") + "\n";
}
