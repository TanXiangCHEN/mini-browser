#!/usr/bin/env node
/**
 * 反馈闭环硬闸：把「P0 清零」「每条 P0 都有门禁断言」从口头约定变成可执行判定。
 *
 * 为什么需要它：清单一旦靠自觉，最常出现两件事——P0 被悄悄改成 P1 放过去、
 * 修完不补门禁导致同一个 bug 再来一次。这个脚本只做两件事：
 *   1. 结构合规：定级 / 状态 / 归因模块必须是枚举值，不接受「前端」「优化下」；
 *   2. 放行条件：任何标为「已修复」的 P0 必须给出真实存在的门禁断言（文件[:行]）。
 *
 * 用法：
 *   node scripts/check-feedback-triage.mjs             # 扫 docs/问题清单/第*期.md
 *   node scripts/check-feedback-triage.mjs --dir <目录>
 *   node scripts/check-feedback-triage.mjs --self-test  # 不读磁盘，验解析与判定
 *
 * 口径：没有清单文件 = 通过（尚未进入反馈期）；有文件但 P0 未清零 = 失败。
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const COLUMNS = [
  '#',
  '频次',
  '用户原话 / 场景',
  '复现步骤',
  '定级',
  '归因模块',
  '修复提交',
  '门禁断言（文件:行）',
  '状态',
];
const LEVELS = ['P0', 'P1', 'P2'];
const STATUSES = ['待复现', '已确认', '修复中', '已修复', '挂起'];
const MODULE_RE =
  /^(app\.js|app\.css|index\.html|liquid-start\.js|electron|src|eval|scripts|test|engine|demo|docs|materials)(\/[A-Za-z0-9._/-]+)?$/;

const cellsOf = (line) =>
  line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim());

/** 解析清单：只认第一张表，表头必须齐全 */
export function parseReport(text) {
  const lines = String(text || '').split(/\r?\n/);
  const headIdx = lines.findIndex((l) => l.trim().startsWith('|') && l.includes('定级'));
  if (headIdx < 0) return { error: '缺少清单表格（找不到同时含「定级」的表头行）', rows: [] };
  const header = cellsOf(lines[headIdx]);
  const order = COLUMNS.map((c) => header.indexOf(c));
  const missing = COLUMNS.filter((c, i) => order[i] < 0);
  if (missing.length) return { error: '缺少列：' + missing.join('、'), rows: [] };
  const rows = [];
  for (let i = headIdx + 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line.startsWith('|')) break;
    const cells = cellsOf(line);
    if (cells.every((c) => /^-{3,}$/.test(c) || c === '')) continue; // 分隔行
    if (!cells[order[0]]) continue; // 空行
    const row = {};
    COLUMNS.forEach((c, idx) => {
      row[c] = cells[order[idx]] || '';
    });
    rows.push(row);
  }
  return { rows };
}

/** 单条校验：返回问题数组；exists / lineCount 由调用方注入，便于自检 */
export function validateRow(row, ctx = {}) {
  const problems = [];
  const level = row['定级'];
  const status = row['状态'];
  if (!LEVELS.includes(level)) problems.push(`定级「${level}」不在 ${LEVELS.join('/')} 内`);
  if (!STATUSES.includes(status)) problems.push(`状态「${status}」不在 ${STATUSES.join('/')} 内`);
  const mod = row['归因模块'];
  if (!mod) problems.push('归因模块为空');
  else if (!MODULE_RE.test(mod)) problems.push(`归因模块「${mod}」不是已知目录/文件名`);

  const needsGate = level === 'P0' && status === '已修复';
  if (needsGate) {
    const raw = row['门禁断言（文件:行）'];
    if (!raw || /^[-—\s]*$/.test(raw)) {
      problems.push('P0 已修复但门禁断言为空');
    } else {
      for (const part of raw
        .split(/[、,;；]/)
        .map((s) => s.trim())
        .filter(Boolean)) {
        const m = /^([A-Za-z0-9._/-]+?)(?::(\d+))?$/.exec(part);
        if (!m) {
          problems.push(`门禁断言「${part}」格式应为 路径[:行号]`);
          continue;
        }
        if (ctx.exists && !ctx.exists(m[1])) {
          problems.push(`门禁断言文件不存在：${m[1]}`);
          continue;
        }
        if (m[2] && ctx.lineCount) {
          const n = ctx.lineCount(m[1]);
          if (n > 0 && Number(m[2]) > n) {
            problems.push(`门禁断言行号越界：${part}（文件仅 ${n} 行）`);
          }
        }
      }
    }
  }
  return problems;
}

export function validateReport(report, ctx = {}) {
  const out = [];
  if (report.error) return [{ row: '-', problems: [report.error] }];
  report.rows.forEach((row, i) => {
    const problems = validateRow(row, ctx);
    if (problems.length) out.push({ row: `${i + 1}（#${row['#'] || '?'}）`, problems });
  });
  return out;
}

export function summarize(report) {
  const rows = report.rows || [];
  const p0 = rows.filter((r) => r['定级'] === 'P0');
  return {
    total: rows.length,
    P0: p0.length,
    P1: rows.filter((r) => r['定级'] === 'P1').length,
    P2: rows.filter((r) => r['定级'] === 'P2').length,
    p0Open: p0.filter((r) => r['状态'] !== '已修复').length,
    moduleFilled: rows.filter((r) => MODULE_RE.test(r['归因模块'] || '')).length,
  };
}

function listReports(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((n) => /^第\d+期\.md$/.test(n))
    .sort()
    .map((n) => join(dir, n));
}

function main() {
  const argv = process.argv.slice(2);
  if (argv.includes('--self-test')) return selfTest();
  const dirIdx = argv.indexOf('--dir');
  const dir =
    dirIdx >= 0 && argv[dirIdx + 1] ? resolve(argv[dirIdx + 1]) : join(ROOT, 'docs', '问题清单');
  const files = listReports(dir);

  if (!files.length) {
    console.log('[feedback] 尚无问题清单（docs/问题清单/第N期.md），按「未进入反馈期」通过。');
    console.log('[feedback] 清单到位后本闸自动生效：P0 必须清零，且每条已修复 P0 都要有门禁断言。');
    return;
  }

  let failed = 0;
  for (const file of files) {
    const report = parseReport(readFileSync(file, 'utf8'));
    const problems = validateReport(report, {
      exists: (p) => existsSync(join(ROOT, p)),
      lineCount: (p) => {
        const abs = join(ROOT, p);
        return existsSync(abs)
          ? readFileSync(abs, 'utf8').replace(/\n$/, '').split('\n').length
          : 0;
      },
    });
    const s = summarize(report);
    const name = file.split(/[\\/]/).pop();
    console.log(
      `[feedback] ${name} · 共 ${s.total} 条 · P0 ${s.P0} / P1 ${s.P1} / P2 ${s.P2} · P0 未清零 ${s.p0Open} · 归因覆盖 ${s.moduleFilled}/${s.total}`,
    );
    for (const p of problems) {
      failed += p.problems.length;
      console.log(`  [FAIL] 第 ${p.row} 行：${p.problems.join('；')}`);
    }
    if (s.p0Open > 0) {
      failed += s.p0Open;
      console.log(`  [FAIL] P0 未清零：仍有 ${s.p0Open} 条未到「已修复」`);
    }
    if (s.total >= 5 && s.moduleFilled / s.total < 0.8) {
      failed += 1;
      console.log(`  [FAIL] 归因覆盖率 ${Math.round((s.moduleFilled / s.total) * 100)}% < 80%`);
    }
  }

  if (failed) {
    console.error(`[feedback] ${failed} 项不合格`);
    process.exit(1);
  }
  console.log('[feedback] 清单结构合规、P0 已清零、门禁断言可解析且文件存在');
}

/** 自检：纯字符串样例，不读磁盘 */
function selfTest() {
  const head = `| ${COLUMNS.join(' | ')} |\n|${COLUMNS.map(() => ' --- ').join('|')}|\n`;
  const cases = [
    {
      name: '空清单通过',
      text: head,
      ctx: {},
      ok: true,
    },
    {
      name: 'P0 已修复且有真实断言通过',
      text:
        head +
        '| 1 | 3 | 启动白屏 | 首启 | P0 | electron/stats | abc123 | scripts/check-usage-stats.mjs:10 | 已修复 |\n',
      ctx: { exists: () => true, lineCount: () => 100 },
      ok: true,
    },
    {
      name: 'P0 已修复但无断言 → 失败',
      text: head + '| 2 | 3 | 启动白屏 | 首启 | P0 | electron/stats | abc123 | - | 已修复 |\n',
      ctx: { exists: () => true, lineCount: () => 100 },
      ok: false,
    },
    {
      name: 'P0 未清零 → 失败',
      text: head + '| 3 | 1 | 崩溃 | 点开 | P0 | app.js | - | - | 修复中 |\n',
      ctx: { exists: () => true, lineCount: () => 100 },
      ok: false,
    },
    {
      name: '非法定级/状态/归因 → 失败',
      text: head + '| 4 | 1 | 卡 | 点 | 严重 | 前端 | - | - | 待复现 |\n',
      ctx: { exists: () => true, lineCount: () => 100 },
      ok: false,
    },
    {
      name: '断言文件不存在 → 失败',
      text: head + '| 5 | 1 | x | y | P0 | electron/stats | abc | scripts/nope.mjs:1 | 已修复 |\n',
      ctx: { exists: () => false, lineCount: () => 0 },
      ok: false,
    },
  ];
  let failed = 0;
  for (const c of cases) {
    const report = parseReport(c.text);
    const problems = validateReport(report, c.ctx);
    const s = summarize(report);
    const bad = problems.length > 0 || s.p0Open > 0;
    const pass = c.ok ? !bad : bad;
    if (!pass) {
      failed += 1;
      console.log(
        `  [FAIL] ${c.name}（期望${c.ok ? '通过' : '拦截'}，问题：${JSON.stringify(problems)}）`,
      );
    } else {
      console.log(`  [OK] ${c.name}`);
    }
  }
  const noHeader = validateReport(parseReport('没有表格'));
  if (!noHeader.length) {
    failed += 1;
    console.log('  [FAIL] 无表头应被拦截');
  } else {
    console.log('  [OK] 无表头被拦截');
  }
  console.log('');
  if (failed) {
    console.error(`[feedback] 自检 ${failed} 项失败`);
    process.exit(1);
  }
  console.log('[feedback] 自检全部通过');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
