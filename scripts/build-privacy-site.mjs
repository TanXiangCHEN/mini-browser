#!/usr/bin/env node
/**
 * W8 · 隐私政策静态站生成器（零依赖）
 *
 * 从唯一真相源 docs/MSIX-隐私政策.md 生成 docs/privacy/index.html：
 * 自包含、零外链、无脚本，可直接丢到 GitHub Pages / 任意静态托管。
 *
 *   node scripts/build-privacy-site.mjs          # 生成
 *   node scripts/build-privacy-site.mjs --check  # 只校验产物与源一致（门禁用）
 *
 * 不做完整 Markdown 实现：只覆盖政策文档实际使用的标题 / 表格 / 列表 / 段落 / 粗体 / 行内 code。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROOT } from './release-lib.mjs';

const SRC = join(ROOT, 'docs', 'MSIX-隐私政策.md');
const OUT = join(ROOT, 'docs', 'privacy', 'index.html');
const CHECK = process.argv.includes('--check');

function esc(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
function inline(s) {
  return esc(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
}
function isTableSep(line) {
  return /^\s*\|[\s:|-]+\|\s*$/.test(line);
}
function cells(line) {
  return line
    .replace(/^\s*\|/, '')
    .replace(/\|\s*$/, '')
    .split('|')
    .map((x) => x.trim());
}

function markdownToHtml(md) {
  const lines = md.split(/\r?\n/);
  // 只发布「中文版 + English」正文：顶部状态块与底部「提交前必须替换 / 官方出处」
  // 是给维护者看的提交说明，含未回填占位符，绝不能出现在公开政策页上。
  const start = lines.findIndex((l) => /^## 中文版/.test(l));
  const endMarker = lines.findIndex((l) => /^## 提交前必须替换/.test(l));
  const end = endMarker >= 0 ? endMarker : lines.length;
  const body = start >= 0 ? lines.slice(start, end) : lines.slice(0, end);
  const out = [];
  let i = 0;
  let inList = false;
  const closeList = () => {
    if (inList) {
      out.push('</ul>');
      inList = false;
    }
  };
  while (i < body.length) {
    const line = body[i];
    if (!line.trim()) {
      closeList();
      i++;
      continue;
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      closeList();
      const lvl = h[1].length;
      // 中文版 / English 作为文档分区标题，其余按层级递减一级
      out.push(`<h${lvl}>${inline(h[2])}</h${lvl}>`);
      i++;
      continue;
    }
    if (/^\s*\|\s*.*\|\s*$/.test(line) && i + 1 < body.length && isTableSep(body[i + 1])) {
      closeList();
      const head = cells(line);
      i += 2;
      const rows = [];
      while (i < body.length && /^\s*\|/.test(body[i])) {
        rows.push(cells(body[i]));
        i++;
      }
      out.push(
        '<table><thead><tr>' +
          head.map((c) => `<th>${inline(c)}</th>`).join('') +
          '</tr></thead><tbody>',
      );
      for (const r of rows) {
        out.push('<tr>' + head.map((_, k) => `<td>${inline(r[k] || '')}</td>`).join('') + '</tr>');
      }
      out.push('</tbody></table>');
      continue;
    }
    if (/^\s*-\s+/.test(line)) {
      if (!inList) {
        out.push('<ul>');
        inList = true;
      }
      out.push(`<li>${inline(line.replace(/^\s*-\s+/, ''))}</li>`);
      i++;
      continue;
    }
    closeList();
    if (/^>\s?/.test(line)) {
      out.push(`<p class="note">${inline(line.replace(/^>\s?/, ''))}</p>`);
    } else {
      out.push(`<p>${inline(line)}</p>`);
    }
    i++;
  }
  closeList();
  return out.join('\n');
}

const md = readFileSync(SRC, 'utf8');
const content = markdownToHtml(md);
const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="description" content="MiniBrowser 隐私政策：本机优先、默认离线、崩溃上报需显式同意。">
<title>MiniBrowser · 隐私政策 / Privacy Policy</title>
<style>
:root { color-scheme: light dark; --bg:#f7f8fa; --fg:#1a1d24; --mut:#5b6472; --bd:#dfe3e9; --accent:#2d6cdf; }
@media (prefers-color-scheme: dark) { :root { --bg:#0b0e13; --fg:#e8edf5; --mut:#9aa6b6; --bd:#2b323d; --accent:#6aa6ff; } }
* { box-sizing:border-box; }
body { margin:0; background:var(--bg); color:var(--fg); font:15px/1.75 system-ui,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif; }
main { max-width:860px; margin:40px auto 80px; padding:0 22px; }
h1 { font-size:28px; line-height:1.35; border-bottom:1px solid var(--bd); padding-bottom:14px; }
h2 { font-size:21px; margin-top:38px; border-bottom:1px solid var(--bd); padding-bottom:8px; }
h3 { font-size:17px; margin-top:26px; }
p,li { color:var(--fg); }
.note { color:var(--mut); font-size:13px; }
code { background:rgba(127,127,127,.14); padding:1px 5px; border-radius:4px; font-size:13px; }
table { width:100%; border-collapse:collapse; margin:16px 0; font-size:14px; }
th,td { border:1px solid var(--bd); padding:8px 10px; text-align:left; vertical-align:top; }
th { background:rgba(127,127,127,.08); }
ul { padding-left:22px; }
footer { margin-top:56px; padding-top:16px; border-top:1px solid var(--bd); color:var(--mut); font-size:13px; }
</style>
</head>
<body>
<main>
${content}
<footer>MiniBrowser · Privacy Policy · Effective 2026-11-28</footer>
</main>
</body>
</html>
`;

if (CHECK) {
  if (!existsSync(OUT)) {
    console.error(
      '[privacy-site] FAIL 缺少 docs/privacy/index.html，请先运行 node scripts/build-privacy-site.mjs',
    );
    process.exit(1);
  }
  const current = readFileSync(OUT, 'utf8');
  if (current !== html) {
    console.error('[privacy-site] FAIL 托管页与 Markdown 源不一致（源变更后未重新生成）');
    process.exit(1);
  }
  console.log('[privacy-site] PASS 托管页与隐私政策源一致');
} else {
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, html, 'utf8');
  console.log(
    `[privacy-site] 已生成 ${OUT.slice(ROOT.length + 1)}（${Buffer.byteLength(html)} bytes）`,
  );
}
