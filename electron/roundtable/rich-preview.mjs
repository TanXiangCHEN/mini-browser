/**
 * 富文本预览渲染（零依赖纯函数，无 electron / fs 依赖）
 *
 * 用途：把 AI 任务产物（markdown / 受控文本）渲染成安全 HTML，
 * 供结果区富文本阅读视图使用。纪律：
 *   - 先转义、后拼标签：任何原文里的 < > & " 都不会成为可执行标记；
 *   - 白名单生成：只产出 h1-h6 / p / ul / ol / li / table / pre / code /
 *     blockquote / strong / em / a / hr / br，绝不放 script / iframe / style / 事件属性；
 *   - 链接只接受 http/https，强制 rel=noopener noreferrer target=_blank；
 *   - 不读文件、不联网、不触碰路径；输入多大只由调用方限长决定。
 *
 * 这是渲染纯函数，不是完整 CommonMark 实现——只覆盖 AI 产物实际会产出的语法。
 */

/** 输入上限（字符）：超过则截断并给出提示，避免超大产物卡死渲染层 */
export const MAX_RICH_INPUT = 128 * 1024;

function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** 行内元素：全部输入已 esc，替换只把受控语法变白名单标签 */
function inline(s) {
  let out = s;
  // 行内代码优先占位，避免内部的 ** / * 被误判
  const codes = [];
  out = out.replace(/`([^`]+)`/g, (_m, body) => {
    codes.push("<code>" + body + "</code>");
    return "\u0000C" + (codes.length - 1) + "\u0000";
  });
  out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>");
  // 链接：href 已在 esc 之后，只放行 http/https（转义后的引号不可能来自原文）
  out = out.replace(
    /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/gi,
    '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>',
  );
  out = out.replace(/\u0000C(\d+)\u0000/g, (_m, i) => codes[Number(i)] || "");
  return out;
}

function isTableSep(line) {
  return /^\s*\|[\s:|-]+\|\s*$/.test(line);
}
function cells(line) {
  return line
    .replace(/^\s*\|/, "")
    .replace(/\|\s*$/, "")
    .split("|")
    .map((x) => x.trim());
}

/**
 * markdown → 安全 HTML。
 * @param {string} raw 输入正文
 * @param {{maxChars?: number}} opts 可选限长
 * @returns {{ok:true, html:string, truncated:boolean, chars:number}}
 */
export function renderRichHtml(raw, opts = {}) {
  const max = Math.max(200, Math.min(MAX_RICH_INPUT, Number(opts.maxChars) || MAX_RICH_INPUT));
  const original = String(raw ?? "");
  const truncated = original.length > max;
  const text = truncated ? original.slice(0, max) : original;
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const out = [];
  let i = 0;
  let para = [];
  let listType = null; // 'ul' | 'ol'
  const flushPara = () => {
    if (!para.length) return;
    out.push("<p>" + inline(esc(para.join(" "))) + "</p>");
    para = [];
  };
  const closeList = () => {
    if (listType) {
      out.push("</" + listType + ">");
      listType = null;
    }
  };

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      flushPara();
      closeList();
      i++;
      continue;
    }

    // 代码围栏（```lang ... ```）：内部逐行 escape，不做行内替换
    if (/^\s*```/.test(line)) {
      flushPara();
      closeList();
      i++;
      const buf = [];
      while (i < lines.length && !/^\s*```/.test(lines[i])) {
        buf.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++; // 跳过收尾 ```
      out.push("<pre><code>" + esc(buf.join("\n")) + "</code></pre>");
      continue;
    }

    // 标题
    const h = /^(#{1,6})\s+(.*)$/.exec(trimmed);
    if (h) {
      flushPara();
      closeList();
      const lvl = h[1].length;
      out.push("<h" + lvl + ">" + inline(esc(h[2])) + "</h" + lvl + ">");
      i++;
      continue;
    }

    // 表格：表头行 + 分隔行
    if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && isTableSep(lines[i + 1])) {
      flushPara();
      closeList();
      const head = cells(line);
      i += 2;
      const rows = [];
      while (i < lines.length && /^\s*\|/.test(lines[i])) {
        rows.push(cells(lines[i]));
        i++;
      }
      out.push(
        "<table><thead><tr>" +
          head.map((c) => "<th>" + inline(esc(c)) + "</th>").join("") +
          "</tr></thead><tbody>",
      );
      for (const r of rows) {
        out.push(
          "<tr>" + head.map((_, k) => "<td>" + inline(esc(r[k] || "")) + "</td>").join("") + "</tr>",
        );
      }
      out.push("</tbody></table>");
      continue;
    }

    // 引用
    if (/^>\s?/.test(trimmed)) {
      flushPara();
      closeList();
      out.push("<blockquote>" + inline(esc(trimmed.replace(/^>\s?/, ""))) + "</blockquote>");
      i++;
      continue;
    }

    // 水平线
    if (/^\s*(---|\*\*\*|___)\s*$/.test(line)) {
      flushPara();
      closeList();
      out.push("<hr>");
      i++;
      continue;
    }

    // 无序列表
    if (/^\s*[-+]\s+/.test(line)) {
      flushPara();
      if (listType !== "ul") {
        closeList();
        out.push("<ul>");
        listType = "ul";
      }
      out.push("<li>" + inline(esc(line.replace(/^\s*[-+]\s+/, ""))) + "</li>");
      i++;
      continue;
    }

    // 有序列表
    const ol = /^\s*\d+[.)]\s+/.exec(line);
    if (ol) {
      flushPara();
      if (listType !== "ol") {
        closeList();
        out.push("<ol>");
        listType = "ol";
      }
      out.push("<li>" + inline(esc(line.replace(/^\s*\d+[.)]\s+/, ""))) + "</li>");
      i++;
      continue;
    }

    // 普通段落（连续非空行合并）
    para.push(trimmed);
    i++;
  }
  flushPara();
  closeList();

  if (truncated) out.push('<p class="rich-truncated">…（内容过长已截断，请用「打开原文件 / 另存」查看完整内容）</p>');
  return { ok: true, html: out.join("\n"), truncated, chars: text.length };
}
