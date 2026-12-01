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

console.log(`\n[scholar-cite] ${total} 项检查完成 · ALL_GREEN`);

// S6-2/S4-2：机器核验已全绿，但规划要求「人工抽检 ≥90%（20 题跨领域）」
// 必须由真人读论文问答完成。此处如实标注未执行，不编造比例、不伪装成已达标。
console.log(
  '[scholar-cite] 人工抽检：UNTESTED（0/20，门槛 ≥90%）—— ' +
    '机器核验只保证锚点存在于原文，不保证回答语义正确；需真人跨领域抽检后填入证据台账。',
);
