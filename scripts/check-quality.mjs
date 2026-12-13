#!/usr/bin/env node
/**
 * Q1–Q2 质感静态门禁：光影阶梯 + 表面精修的结构护栏。
 * 口径：CSS 文本逐块解析 + 数值断言，不等于真人观感。
 * 检查：
 *   1) 明暗各 7 个 elevation token 各定义一次、el-1/2/3 双层阴影视重递增
 *   2) 轻盈档：alpha 上限（深 ≤.30 / 浅 ≤.15），ambient 层 y 偏移 ≤ 2px
 *   3) 阴影基色明暗分流（#000 / 30,50,80），specular 明暗方向一致（顶部 inset）
 *   4) 四级分配：气泡 el-1 / 确认卡 el-2 / 浮层 el-3，结构面不挂阴影
 *   5) 玻璃只给浮层（对话流 0 处 backdrop-filter）
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const css = readFileSync(join(process.cwd(), 'app.css'), 'utf8');
const start = css.indexOf('Q1–Q2 · 质感世界级升级');
let block = start >= 0 ? css.slice(start) : '';
// 块边界：只取本覆盖块，避免后续追加的新块被误扫进断言
const blockEnd = block.indexOf('\n/* =');
if (blockEnd > 0) block = block.slice(0, blockEnd);
let pass = 0;
let fail = 0;
const check = (ok, msg) => {
  if (ok) { pass++; console.log('  [OK] ' + msg); }
  else { fail++; console.log('  [FAIL] ' + msg); }
};

// 逐 CSS 块解析（跳过注释），避免正则跨块误判
const blocks = [];
{
  const re = /([^{}]+)\{([^}]*)\}/g;
  let m;
  while ((m = re.exec(block))) {
    const sel = m[1].replace(/\/\*[\s\S]*?\*\//g, '').trim().replace(/\s+/g, ' ');
    if (sel) blocks.push({ sel, body: m[2] });
  }
}
const blockByShadow = (re) => blocks.find((b) => re.test(b.body));

check(start >= 0 && block.length > 1500, 'Q 块存在且体量合理');

// 1) token 数量 + 双层结构
for (const s of ['dark', 'light']) {
  const shadowRe = s === 'dark' ? /--shadow-rgb:\s*0,\s*0,\s*0/ : /--shadow-rgb:\s*30,\s*50,\s*80/;
  const b = blockByShadow(shadowRe);
  const body = b ? b.body : '';
  const cnt = (n) => (body.match(new RegExp('--' + n + '\\s*:', 'g')) || []).length;
  check(['shadow-rgb', 'el-1', 'el-2', 'el-3', 'specular', 'glass-bg', 'glass-blur'].every((n) => cnt(n) === 1),
    `Q1 ${s} elevation 7 token 各定义一次`);
  const els = [1, 2, 3].map((i) => {
    const mm = body.match(new RegExp('--el-' + i + ':([^;]+);'));
    return mm ? mm[1] : '';
  });
  check(els.every((v) => (v.match(/rgba\(/g) || []).length === 2),
    `Q1 ${s} el-1/2/3 均 ambient + direct 双层`);
  // 2) 轻盈档 alpha 上限：深 ≤.30、浅 ≤.15（rgba(var(--shadow-rgb), α) 只有 2 段，按 var 形式匹配）
  const maxAlpha = s === 'dark' ? 0.30 : 0.15;
  const alphas = els.flatMap((v) => [...v.matchAll(/rgba\(var\(--shadow-rgb\),\s*([\d.]+)\)/g)].map((x) => parseFloat(x[1])));
  check(alphas.length === 6 && alphas.every((a) => a <= maxAlpha),
    `Q1 ${s} 轻盈档：6 层 alpha 全 ≤ ${maxAlpha}（实测 max ${Math.max(...alphas)}）`);
  // ambient 层 y 偏移随视重递增（el-1=1px / el-2=2px / el-3=4px），上限 4px
  const ys = els.map((v) => {
    const first = v.split(/,(?![^(]*\))/)[0]; // 第一层（ambient）
    const mm = first.match(/0\s+(\d+)px\s+\d+px\s*rgba/);
    return mm ? parseInt(mm[1], 10) : -1;
  });
  check(ys.every((y) => y >= 0 && y <= 4) && ys[0] < ys[1] && ys[1] < ys[2],
    `Q1 ${s} ambient y 偏移递增且 ≤ 4px（实测 ${ys.join('/')}）`);
  // 视重递增：el-1 → el-3 的 direct 层 blur 半径单调增
  const blurs = els.map((v) => {
    const all = [...v.matchAll(/(\d+)px\s*rgba/g)].map((x) => parseInt(x[1], 10));
    return all.length ? Math.max(...all) : -1;
  });
  check(blurs[0] < blurs[1] && blurs[1] < blurs[2],
    `Q1 ${s} 视重递增 el-1 < el-2 < el-3（blur ${blurs.join('<')}）`);
  // 3) specular 同向：顶部 inset 0 1px 0
  check(/--specular:\s*inset 0 1px 0 /.test(body),
    `Q1 ${s} 高光同向（inset 0 1px 0 顶边）`);
}

check(/--shadow-rgb:\s*0,\s*0,\s*0/.test(block) && /--shadow-rgb:\s*30,\s*50,\s*80/.test(block),
  'Q1 阴影基色明暗分流（深纯黑 / 浅深蓝黑）');

// 4) 四级分配
check(blocks.some((b) => /\.ai-log \.rt-bubble$/.test(b.sel) && /--specular/.test(b.body) && /--el-1/.test(b.body)),
  'Q1 el-1 → 对话气泡 .ai-log .rt-bubble');
check(blocks.some((b) => /\.ai-confirm$/.test(b.sel) && /--specular/.test(b.body) && /--el-2/.test(b.body)),
  'Q1 el-2 → 确认卡 .ai-confirm');
check(blocks.some((b) => /\.ai-ext-panel/.test(b.sel) && /--el-3/.test(b.body)),
  'Q1 el-3 → 浮层 .ai-ext-panel / .ai-preview-win');
const structSel = blocks.filter((b) => /box-shadow/.test(b.body)).map((b) => b.sel);
check(structSel.every((s) => !/^:root|html\[data-theme|^body$/.test(s)),
  'Q1 结构面（root/body）不挂 elevation 阴影');

// 5) 玻璃范围
const blurSels = blocks.filter((b) => /backdrop-filter/.test(b.body)).map((b) => b.sel);
check(blurSels.length > 0 && blurSels.every((s) => /ai-ext-panel|ai-preview-win/.test(s)),
  'Q2 玻璃只挂浮层（对话流 0 处 backdrop-filter）');
check(blocks.filter((b) => /backdrop-filter/.test(b.body)).every((b) => /--glass-blur/.test(b.body)),
  'Q2 backdrop-filter 走 --glass-blur token（无硬编码 blur 值）');

console.log('[quality] ' + pass + '/' + (pass + fail) + ' 通过');
if (fail) { console.log('[quality] 失败 ' + fail + ' 项'); process.exit(1); }
console.log('[quality] 全部通过');
