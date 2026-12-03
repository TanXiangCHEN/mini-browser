#!/usr/bin/env node
/**
 * S6-2 学术引用核验门禁：句级引用"三处强制"里的第三处（机器核验）。
 *
 * 真跑本地 PDF 抽取 → 拿真实锚点 → 对合法 / 编造 / 无锚点三类回答判定，
 * 并静态核验 prompt 约束、UI 锚点渲染、主进程核验 IPC 均在线。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPdfExtractor } from '../electron/scholar/pdfExtract.mjs';
import { verifyCitations, PAPER_CHAT_SYSTEM } from '../electron/scholar/paperChat.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const loadPdfjs = () => import('../electron/scholar/vendor/pdf.mjs');

let total = 0;
function check(cond, label) {
  total += 1;
  if (cond) console.log('  [OK] ' + label);
  else throw new Error('引用核验失败：' + label);
}

// --- 静态：三处强制都在 ---------------------------------------------------
check(PAPER_CHAT_SYSTEM.includes('必须紧跟原文锚点'), 'prompt 强制逐句锚点');
check(PAPER_CHAT_SYSTEM.includes('原文未提及'), 'prompt 强制无依据直说');
const ui = read('app.js');
check(ui.includes('class="paper-cite"') && ui.includes('data-cite='), 'UI 把锚点渲染成可点按钮');
check(ui.includes('paper-verify') && ui.includes('未标注原文锚点'), 'UI 显式提示核验失败');
const wire = read('electron/scholar/main-wire.mjs');
check(wire.includes('scholar:paper-cite-check'), '主进程提供同一核验器给脚本与 UI');
check(wire.includes('assertTrustedSender(event)'), '核验 IPC 走可信来源守卫');

// --- 真跑：本地 PDF → 真实锚点 → 三类回答 -------------------------------
const extractor = createPdfExtractor({ loadPdfjs });
const pdf = await extractor.extract(join(ROOT, 'test/fixtures/s4-paper.pdf'));
check(pdf.ok === true, '真跑：本地 PDF 抽取成功');
const ids = (pdf.anchors || []).map((a) => a.id);
check(ids.length >= 4 && ids.every((id) => /^p\d+-b\d+-s\d+$/.test(id)), '真跑：句级锚点稳定');

const good = verifyCitations(`结论。[${ids[0]}] 依据。[${ids[1]}]`, ids);
check(good.ok && good.valid === 2 && good.total === 2, '真跑：原文锚点核验通过');

const fake = verifyCitations(`据称。[p99-b99-s99]`, ids);
check(!fake.ok && fake.invalid.includes('p99-b99-s99'), '负例：编造锚点被拒绝');

const bare = verifyCitations('这段话没有任何引用。', ids);
check(bare.unanchored && !bare.ok, '负例：无锚点回答被视为不合格');

const mixed = verifyCitations(`真。[${ids[0]}] 假。[p88-b88-s88]`, ids);
check(!mixed.ok && mixed.valid === 1 && mixed.invalid.length === 1, '负例：真假混排不全通过');

// --- S4-2/S6-2：代理语义自检（用户 2026-12-03 授权改契约）-----------------
// 回答生成器与判定者同为 agent，只验证引用链路自洽；不是真人抽检，
// 不具备真人外部效度，不可替代竞赛真人验收。真人抽检仍按原口径保持独立。
const proxy = JSON.parse(read('eval/scholar-citation-proxy.json'));
const review = JSON.parse(read('eval/scholar-citation-proxy.review.json'));
check(
  proxy.operator === 'agent' && proxy.humanExternalValidity === false,
  '代理抽检回答证据显式标注 operator=agent / 无真人效度',
);
check(
  review.operator === 'agent' && review.humanExternalValidity === false,
  '代理判定证据显式标注 operator=agent / 无真人效度',
);
check(proxy.items.length === 20 && review.items.length === 20, '20 题回答与 20 题判定齐全');
check(new Set(proxy.items.map((i) => i.domainName)).size >= 5, '代理抽检覆盖 ≥5 个领域');
check(
  proxy.items.every((i) => i.probeLeak === false),
  '无依据探针未泄露到论文原文（T3/T4 判定前提成立）',
);
check(
  proxy.audit.outboundRecords === 0 && proxy.audit.reason === 'frozen-offline-corpus',
  '抽检使用冻结语料，全程离线零外发',
);

const byId = new Map(proxy.items.map((i) => [i.id, i]));
let pass = 0;
for (const r of review.items) {
  const item = byId.get(r.id);
  if (!item) throw new Error('代理判定题号在回答证据中不存在：' + r.id);
  const anchored = item.type === 'T1' || item.type === 'T2';
  const objective = anchored
    ? item.askOk &&
      item.citations?.ok === true &&
      item.citations.total >= 1 &&
      item.selectedChunks.length >= 1
    : item.askOk && item.answer.includes('原文未提及') && item.citations?.total === 0;
  if (objective && r.D === 'PASS' && String(r.reason || '').trim()) pass += 1;
}
const rate = ((pass / 20) * 100).toFixed(1);
check(
  review.summary?.pass === pass && review.summary?.total === 20,
  '代理判定汇总与逐题重算一致（不信任预填汇总）',
);

console.log(`\n[scholar-cite] ${total} 项机器检查完成 · ALL_GREEN`);
console.log(`[scholar-cite] 代理语义自检：${pass >= 18 ? 'PASS' : 'RED'}（${pass}/20，${rate}%）`);
console.log(
  '[scholar-cite] 口径：operator=agent，humanExternalValidity=false —— ' +
    '只证明引用链路自洽，不是真人抽检，不可替代竞赛真人验收。',
);
if (pass < 18) process.exitCode = 1;
