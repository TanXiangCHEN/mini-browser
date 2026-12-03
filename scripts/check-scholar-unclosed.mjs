#!/usr/bin/env node
/**
 * S1-2 / S1-4 / S5-3 未收口项的可执行验收用例（红灯门禁，不进 verify:all）。
 *
 * 为什么单独跑：这三项功能尚未实现，用例应当**如实 FAIL**，而不是把 fast 门禁染绿。
 * 每条用例给出明确的实现契约（标记名 / IPC 名 / 数据文件字段），
 * 功能落地后按契约改名或补数据，本脚本即自动转绿。
 *
 * 用法：
 *   npm run scholar:pending:check        # 跑全部三项
 *   npm run scholar:s1-2:check           # 只跑内容侧划词识别
 *   npm run scholar:s1-4:check           # 只跑页面内卡片
 *   npm run scholar:s5-3:check           # 只跑十个真实调研任务基线
 * 退出码：0 = 三项全绿；1 = 至少一项未收口（当前预期值）。
 *
 * 口径纪律：S5-3 的真人基线与耗时**只能由真人填写**，AI 不代填、不编造比例。
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isAcademicPageUrl } from '../electron/scholar/pageContext.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const has = (src, needle) => String(src).includes(needle);

const ck = (ok, label) => ({ ok: Boolean(ok), label });
const results = [];

/** 取顶层函数源码块（只匹配行首的 function / async function，避开缩进的嵌套函数）。 */
function fnBlock(src, name) {
  const start = src.indexOf(`function ${name}(`);
  if (start < 0) return '';
  const rest = src.slice(start);
  const next = /\n(?:async )?function [A-Za-z_$]/.exec(rest);
  return next ? rest.slice(0, next.index) : rest.slice(0, 8000);
}

function report(id, title, checks) {
  const passed = checks.filter((c) => c.ok).length;
  const ok = passed === checks.length;
  console.log(`\n=== ${id} ${title} ===`);
  for (const c of checks) console.log(`  ${c.ok ? '[CASE PASS]' : '[CASE FAIL]'} ${c.label}`);
  console.log(`--- ${id}: ${passed}/${checks.length} · ${ok ? 'GREEN' : 'RED（未收口）'}`);
  results.push({ id, ok, passed, total: checks.length });
}

// ---------------------------------------------------------------------------
// S1-2：内容侧划词 / 选中识别
// 契约标记：content-preload.cjs 里 data-mb-scholar-selection + SCHOLAR_SELECTION_LIMIT，
//          IPC 名 scholar:card-from-selection（preload 暴露 scholarCardFromSelection），
//          主进程经 registerContent() 显式 allowContent + assertTrustedSender 登记。
// ---------------------------------------------------------------------------
function runS12() {
  const content = read('electron/grabber/content-preload.cjs');
  const preload = read('electron/preload.cjs');
  const wire = read('electron/scholar/main-wire.mjs');

  const pageUrls = [
    'https://doi.org/10.1000/xyz',
    'https://arxiv.org/abs/2401.00001',
    'https://pubmed.ncbi.nlm.nih.gov/12345678/',
    'https://www.sciencedirect.com/science/article/pii/S1',
    'https://www.cnki.net/kcms/detail/detail.aspx?dbcode=CJFD',
  ];
  const domainOk = pageUrls.every((u) => isAcademicPageUrl(u));
  const spoofRejected = !isAcademicPageUrl('https://cnki.net.evil.com/fake');

  report('S1-2', '内容侧划词识别', [
    ck(
      has(content, 'data-mb-scholar-selection'),
      '内容视图存在学术选区浮层标记 data-mb-scholar-selection（与划词翻译并存）',
    ),
    ck(
      has(content, 'scholar:card-from-selection'),
      '选区事件经 scholar:card-from-selection 上送（不直接 invoke 正文）',
    ),
    ck(has(preload, 'scholarCardFromSelection'), 'preload 暴露 scholarCardFromSelection'),
    ck(
      has(wire, 'registerContent("scholar:card-from-selection"') &&
        has(wire, 'assertTrustedSender(event, { allowContent: true })'),
      '主进程经 registerContent 登记该 IPC（内容视图专用 allowContent + 可信来源闸）',
    ),
    ck(
      domainOk && spoofRejected,
      '真跑 isAcademicPageUrl：四类学术页命中且 cnki.net.evil.com 伪造被拒',
    ),
    ck(
      has(content, 'SCHOLAR_SELECTION_LIMIT') &&
        /slice\(0,\s*SCHOLAR_SELECTION_LIMIT\)/.test(content),
      '选区文本有 SCHOLAR_SELECTION_LIMIT 限长，只取标识符不整段外发',
    ),
  ]);
}

// ---------------------------------------------------------------------------
// S1-4：页面内卡片（不再是模态框）
// 契约标记：openScholarCard 内调用 showScholarCardFloat，DOM 钩子 data-scholar-inline-card，
//          app.css 中 .scholar-inline-card 定位样式，并保留 forceModal 兜底。
// ---------------------------------------------------------------------------
function runS14() {
  const ui = read('app.js');
  const css = read('app.css');
  const fn = fnBlock(ui, 'openScholarCard');

  report('S1-4', '页面内卡片', [
    ck(Boolean(fn), 'openScholarCard 函数存在'),
    ck(
      fn &&
        has(fn, 'showScholarCardFloat(') &&
        fn.indexOf('forceModal') >= 0 &&
        fn.indexOf('forceModal') < fn.indexOf('openModal('),
      '默认走页面内浮层，openModal 仅留在 forceModal 兜底路径之后',
    ),
    ck(has(fn, 'showScholarCardFloat('), '改走页面内浮层渲染器 showScholarCardFloat'),
    ck(has(ui, 'data-scholar-inline-card'), 'DOM 钩子 data-scholar-inline-card 存在'),
    ck(
      /\.scholar-inline-card\s*\{/.test(css),
      'CSS 有 .scholar-inline-card 定位样式（内容视图右上角）',
    ),
    ck(has(fn, 'forceModal') || has(ui, 'forceModal'), '保留 forceModal 模态兜底入口'),
    ck(
      ['card.title', 'card.authors', 'card.year', 'card.venue', 'card.citations'].every(
        (k) => has(fn, k) || has(ui, k),
      ),
      '卡片字段契约保留：标题 / 作者 / 年份 / 来源 / 引用数',
    ),
  ]);
}

// ---------------------------------------------------------------------------
// S5-3：十个真实调研任务基线（对照表数据契约）
// 数据文件 eval/scholar-real-tasks.json；模板 eval/scholar-real-tasks.template.json。
// 真人任务：检索召回 / 纳入命中 / 人工耗时都必须来自真实执行，AI 不代填。
// ---------------------------------------------------------------------------
function runS53() {
  const path = 'eval/scholar-real-tasks.json';
  const checks = [ck(existsSync(join(ROOT, path)), `对照表 ${path} 已归档`)];
  if (!existsSync(join(ROOT, path))) {
    checks.push(ck(false, '真人基线：UNTESTED（0/10）—— 请复制 template 为数据文件并逐条填写'));
    report('S5-3', '十个真实调研任务基线', checks);
    return;
  }

  let data = null;
  try {
    data = JSON.parse(read(path));
  } catch (e) {
    checks.push(ck(false, `对照表 JSON 可解析（${e.message}）`));
    report('S5-3', '十个真实调研任务基线', checks);
    return;
  }
  const tasks = Array.isArray(data?.tasks) ? data.tasks : [];
  const idsOk =
    tasks.length === 10 && tasks.every((t, i) => t.id === `R${String(i + 1).padStart(2, '0')}`);
  const domains = new Set(tasks.map((t) => String(t.domain || '').trim()).filter(Boolean));
  const filled = tasks.filter((t) => {
    const num = (v) => typeof v === 'number' && Number.isFinite(v);
    return (
      String(t.topic || '').trim() &&
      String(t.question || '').trim() &&
      num(t.human?.baselineMinutes) &&
      t.human.baselineMinutes > 0 &&
      num(t.human?.relevantCount) &&
      t.human.relevantCount >= 0 &&
      String(t.human?.notes || '').trim() &&
      num(t.run?.recall) &&
      t.run.recall >= 0 &&
      t.run.recall <= 1 &&
      num(t.run?.includedCount) &&
      t.run.includedCount >= 0 &&
      num(t.run?.minutes) &&
      t.run.minutes > 0 &&
      String(t.evidence || '').trim() &&
      existsSync(join(ROOT, String(t.evidence)))
    );
  });

  checks.push(
    ck(data.version === 1, 'schema version = 1'),
    ck(idsOk, '任务恰好 10 条，编号 R01–R10 唯一连续'),
    ck(domains.size >= 5, `覆盖 ≥5 个领域（当前 ${domains.size}）`),
    ck(
      filled.length === 10,
      `10 条均有真人题目 / 基线耗时 / 召回 / 纳入 / 证据文件（完整 ${filled.length}/10）`,
    ),
  );
  report('S5-3', '十个真实调研任务基线', checks);
}

const selected = process.argv[2] || 'all';
const runners = { 's1-2': runS12, 's1-4': runS14, 's5-3': runS53 };
if (selected === 'all') Object.values(runners).forEach((fn) => fn());
else if (runners[selected]) runners[selected]();
else {
  console.error(`未知用例：${selected}（可选 all / s1-2 / s1-4 / s5-3）`);
  process.exit(2);
}

const green = results.every((r) => r.ok);
console.log(
  `\n=== SCHOLAR_UNCLOSED ${green ? 'ALL_GREEN' : 'RED'} === ` +
    results.map((r) => `${r.id} ${r.passed}/${r.total}`).join(' · '),
);
if (!green) {
  console.log('提示：红灯项按各自契约实现/填表后重跑；AI 不代做真人基线与语义抽检。');
  process.exit(1);
}
