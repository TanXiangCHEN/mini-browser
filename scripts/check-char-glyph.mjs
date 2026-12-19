#!/usr/bin/env node
/**
 * GS2 逐字字形描边 · 静态门禁（不启 Electron）。
 * 守护红线：
 *   1. 字形点来自离屏 canvas getImageData 边缘检测（非机械圆/网格），落点=笔画轮廓；
 *   2. 字位置用同字体 measureText 累加前缀（数学定位），起点沿外框椭圆角度分布；
 *   3. 轨迹为二次贝塞尔，末帧停住附着 + 呼吸；退格清理、提交清理、IME 守卫；
 *   4. 新 class lb-char-spark 独立于 GS1 的 40 枚契约；reduced-motion 守卫；零 innerHTML。
 * 口径：证明契约与守卫正确，不证明观感。真机回读另见 check-char-glyph-ui.mjs。
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const app = readFileSync(join(ROOT, 'app.js'), 'utf8');
const css = readFileSync(join(ROOT, 'app.css'), 'utf8');

const failures = [];
let total = 0;
const check = (cond, label) => {
  total += 1;
  if (cond) console.log('  [OK] ' + label);
  else failures.push(label);
};

// --- 1. 函数存在与隔离 ---
check(/const gs2 = \{/.test(app), 'gs2 状态对象存在（groups/canvas/lastLen）');
check(/function gs2StrokePoints\(ch, font, count\)/.test(app), 'gs2StrokePoints 字形采样函数存在');
check(/function gs2CharPoint\(input, index, font\)/.test(app), 'gs2CharPoint 定位函数存在');
check(/function launchCharGlyph\(input, charIndex, ch\)/.test(app), 'launchCharGlyph 入口存在');
check(/function gs2OnInput\(e\)/.test(app), 'gs2OnInput 输入驱动存在');
check(
  /function gs2ClearGroup\(idx\)/.test(app) && /function gs2ClearAll\(\)/.test(app),
  '分组清理与全清函数存在',
);
check(
  /function gs2TextOutline\(input\)/.test(app),
  'GS5-P3 整段文字轮廓函数 gs2TextOutline 存在（GS1/GS2 共用）',
);
check(/function launchWordHalo\(input\)/.test(app), 'GS5-P8 整词彩色外层环 launchWordHalo 存在');

// GS2 代码块整体（从 const gs2 到 GS2 段末），确认零 innerHTML
const s = app.indexOf('const gs2 = {');
const e = app.indexOf('/** 对话条：可切换', s);
const g2 = app.slice(s, e);
check(!/innerHTML/.test(g2), 'GS2 源码零 innerHTML（安全红线）');
check(
  (g2.match(/document\.createElement\(/g) || []).length >= 3,
  'GS2 全用 createElement（canvas/主粒子/拖影）',
);

// --- 2. 字形采样数学规律 ---
check(
  /c\.getContext\('2d', \{ willReadFrequently: true \}\)/.test(g2),
  '离屏 canvas 取 2D 上下文（willReadFrequently）',
);
check(/g\.fillText\(ch, W \/ 2, H \/ 2\)/.test(g2), '以输入框同字体绘制该字到离屏 canvas');
check(/g\.getImageData\(0, 0, W, H\)\.data/.test(g2), 'getImageData 读取真实笔画像素');
check(
  /alpha\(x - 2, y\) < 128[\s\S]{0,140}?alpha\(x \+ 2, y\) < 128/.test(g2),
  '边缘检测：四邻有透明即笔画轮廓',
);
check(/粒子只落轮廓 → 描边而非填充/.test(g2), '注释明确「描边而非填充」意图');
check(
  /edge\.push\(\{ x: \(x - W \/ 2\) \/ SCALE, y: \(y - H \/ 2\) \/ SCALE \}\)/.test(g2),
  '轮廓点缩放回 CSS px、相对字心',
);
check(
  /edge\[Math\.floor\(\(i \* edge\.length\) \/ count\)\]/.test(g2),
  '轮廓点等距采样 count 个（非随机）',
);
check(/const SCALE = 3/.test(g2), '放大 3× 绘制保证采样精度');
check(
  /edge\.sort\(\(a, b\) => Math\.atan2\(a\.y, a\.x\) - Math\.atan2\(b\.y, b\.x\)\)/.test(g2),
  'GS5-P2 轮廓点按字心角度排序成环形（非行扫描堆左侧）',
);
check(/const OUTSET = 0;/.test(g2), 'GS5-P6 轮廓点外扩归零，最终贴合字形笔画外框');

// --- 3. 字位置数学定位 ---
check(/g\.measureText\(before\)\.width/.test(g2), 'measureText 累加前缀宽度定位字 x');
check(/wCh \/ 2 - \(input\.scrollLeft \|\| 0\)/.test(g2), '字心 x 减去 scrollLeft（滚动正确）');
check(/bb\.top \+ bb\.height \/ 2/.test(g2), '字心 y 取输入框垂直中心');
check(
  /parseFloat\(cs\.fontSize\)/.test(g2) && /cs\.fontFamily/.test(g2),
  '字体/字号取自输入框 computed style',
);

// --- 4. 起点与轨迹 ---
check(
  /const canvas = document\.getElementById\('lbCanvas'\)/.test(g2) &&
    /ca\.left \+ \(isFinite\(sm && sm\.x\)/.test(g2),
  'GS5-P12 起点=彩色丝带真实粒子屏幕坐标（非外框凭空）',
);
check(
  /spark\.dataset\.gsFrom = sx\.toFixed\(1\)/.test(g2) &&
    /ca\.top \+ \(isFinite\(sm && sm\.y\)/.test(g2),
  'GS5-P12 起点锚点写 dataset.gsFrom（真机校验来自丝带）',
);
check(
  /const ex = cp\.x \+ pts\[j\]\.x/.test(g2) && /const ey = cp\.y \+ pts\[j\]\.y/.test(g2),
  '终点=字心+笔画轮廓点（描边落点）',
);
check(
  (/" Q " \+ mx\.toFixed\(1\)/.test(g2) && /"\)"\)/.test(g2) === false) || /path\('M /.test(g2),
  'inline offset-path 为二次贝塞尔 M…Q…',
);
check(
  /mixX = \(isFinite\(sm && sm\.tx\)/.test(g2) && /mixY = \(isFinite\(sm && sm\.ty\)/.test(g2),
  'GS5-P12 控制点沿真实丝带切线脱离（数学规律）',
);
check(
  /samples\[j % samples\.length\]/.test(g2) && /sm && sm\.tone/.test(g2),
  '配色取真实丝粒子 ribbonEmit（非循环色表）',
);
check(
  /const COUNT = Math\.max\(14, Math\.min\(32/.test(g2),
  'GS5-P1 每字 14→32，长文本按 240 总量自适应降密度',
);
check(
  /const size = \(sizeNum \* 0\.55\)\.toFixed\(2\)/.test(g2) && !/\) \* 1\.05/.test(g2),
  'GS5-P6 字形粒子粒径为采样 0.55×（更细）',
);
check(/--orbit', orbit/.test(g2), 'GS5-P4 环绕半径 --orbit 由粒径推导并写入节点');
check(
  /const meltAt = delayNum \+ durNum/.test(g2) && /--melt-at', meltAt \+ 'ms'/.test(g2),
  'GS5-P11 融入时刻=飞抵时刻（delay+dur）写入粒子',
);
check(
  !/group\.timer = setTimeout/.test(g2),
  'GS5-P12 粒子飞抵定格常驻，无自动清场（仅退格/清空/提交清理）',
);
check(/if \(g\.timer\) clearTimeout\(g\.timer\)/.test(g2), 'GS5-P7 重建/退格时取消旧清场定时器');
check(
  /function gs2ClearWord\(\)/.test(g2) && /gs2ClearWord\(\);/.test(g2),
  'GS5-P8 整词外环有独立清理并纳入全清',
);
check(
  /createElementNS\(NS, 'text'\)/.test(g2) && /t\.textContent = text/.test(g2),
  'GS5-P10 外层用 SVG text 描边（完整线条，非粒子）',
);
check(
  g2.indexOf("t.setAttribute('fill', 'none')") >= 0 &&
    g2.indexOf("t.setAttribute('stroke', 'url(#' + gid + ')')") >= 0,
  'GS5-P10 只描边不填充，颜色取多色渐变',
);
check(
  /tones\.forEach\(/.test(g2) && /stop-color', tone/.test(g2),
  'GS5-P10 渐变 stop 来自真实丝带色（非循环色表）',
);
check(/w\.svg\.remove\(\)/.test(g2), 'GS5-P10 清理时移除 SVG 线条节点');
check(
  !/word\.timer = setTimeout\(gs2ClearWord/.test(g2),
  'GS5-P12 外环定格常驻，无自动清场（仅重建/清空清理）',
);
check(
  /--gs2-shift/.test(g2) &&
    /gs2\.baseScrollY = scroller\s*\?\s*scroller\.scrollTop \|\| 0\s*:\s*0/.test(g2),
  'GS5-P12 记录滚动基准，描边随 .start__scroll 平移跟随',
);
check(/launchWordHalo\(input\);/.test(g2), 'GS5-P8 输入变化时重建整词外环');

// --- 5. 交互与守卫 ---
check(
  /input\.addEventListener\('compositionstart'/.test(app) &&
    /input\.addEventListener\('compositionend'/.test(app),
  'IME composition 起止监听（拼音中间态跳过）',
);
check(
  /if \(!input\.dataset\.gs2Composing\) gs2OnInput\(e\)/.test(app),
  '组合期 input 事件不触发描边',
);
check(/if \(e\.isComposing\) return/.test(g2), 'gs2OnInput 有 isComposing 守卫');
check(
  /first\.dataset\.gsChar !== chars\[i\]\) launchCharGlyph/.test(g2) &&
    /if \(k >= limit\) gs2ClearGroup\(k\)/.test(g2),
  '全量对账重建 / 越界索引清理',
);
check(/gs2ClearAll\(\); \/\/ GS2：提交后清掉/.test(app), '提交搜索后清理描边粒子');
check(/prefers-reduced-motion: reduce/.test(g2), 'launchCharGlyph 有 reduced-motion 守卫');
check(/startPage\.dataset\.view !== 'browse'/.test(g2), '非浏览模式拒绝（只作用于起始页）');
check(/input\.id !== 'startInput'/.test(g2), '只作用于起始页搜索框');
check(/const limit = Math\.min\(chars\.length, 24\)/.test(g2), '描边上限 24 字（防刷屏）');

// --- 6. CSS 块契约 ---
const CSS_START =
  '/* ============================================================\n   GS2 逐字字形描边';
const cs = css.indexOf(CSS_START);
check(cs >= 0, 'GS2 CSS 覆盖块存在');
if (cs >= 0) {
  const block = css.slice(cs);
  const nxt = block.indexOf('/* =', 4);
  const tail = nxt > 0 ? block.slice(0, nxt) : block;
  check(
    /@media \(prefers-reduced-motion: no-preference\)/.test(tail),
    'GS2 动效包在 no-preference media 内',
  );
  check(/\.lb-char-spark \{/.test(tail), '.lb-char-spark 主粒子样式存在');
  check(
    /z-index: 9999/.test(tail) && /pointer-events: none/.test(tail),
    '主粒子 z9999 + pointer-events:none（不挡输入）',
  );
  check(/animation:\s*\n?\s*lb-char-fly/.test(tail), '主粒子挂 lb-char-fly 飞入动画');
  check(
    /lb-char-hold 2\.4s ease-in-out var\(--melt-at, 820ms\) infinite/.test(tail),
    'GS5-P12 飞抵后定格常驻（hold 极轻呼吸 infinite）',
  );
  check(
    !/lb-char-melt/.test(tail) && !/lb-char-retreat/.test(tail),
    'GS5-P12 粒子不再融入消失/原路退回，永久附着文字',
  );
  check(
    /@keyframes lb-char-hold/.test(tail) &&
      /50%\s*\{\s*scale:\s*1\.08 1\.08\s*;[\s\S]{0,60}?opacity:\s*1\s*;/.test(tail),
    'GS5-P12 定格末帧停在字形外框极轻呼吸',
  );
  check(
    /width: calc\(var\(--size, 2\.4px\) \* 1\.15\)/.test(tail) && !/\* 2\.4\)/.test(tail),
    'GS5-P0 字形粒子宽高回到原始粒径量级',
  );
  check(
    /inset: -60%/.test(tail) && !/inset: -220%/.test(tail),
    'GS5-P0 字形柔晕从 -220% 收敛到 -60%',
  );
  check(
    /html\[data-theme='light'\] \.lb-char-spark::after/.test(tail),
    'GS5-P5 浅色主题柔晕改 normal 低透明',
  );
  check(
    /translate: 0 var\(--gs2-shift, 0px\)/.test(tail),
    'GS5-P12 主粒子带 --gs2-shift 随起始页滚动平移贴字',
  );
  check(
    /lb-word-line-draw 680ms cubic-bezier\(0\.2, 0\.9, 0\.3, 1\) 620ms both/.test(tail),
    'GS5-P12 线条 draw 起点 620ms 与粒子飞抵对齐（融入即生长）',
  );
  check(
    /\.lb-word-line \{/.test(tail) && /z-index: 9997/.test(tail),
    'GS5-P10 整词彩色线条外层独立层存在',
  );
  check(
    /\.lb-word-line text \{/.test(tail) && /fill: none/.test(tail) && /stroke-dasharray/.test(tail),
    'GS5-P10 SVG text 只描边、描边生长动画',
  );
  check(
    /@keyframes lb-word-line-draw/.test(tail) && !/@keyframes lb-word-line-retreat/.test(tail),
    'GS5-P12 线条只有生长关键帧、无退回（定格常驻）',
  );
  check(
    /html\[data-theme='light'\] \.lb-word-line text/.test(tail),
    'GS5-P10 线条浅色主题对比适配',
  );
  check(
    /@keyframes lb-char-fly/.test(tail) &&
      /100%\s*\{\s*offset-distance:\s*100%\s*;[\s\S]{0,80}?scale:\s*1 1\s*;[\s\S]{0,80}?opacity:\s*0\.9\s*;/.test(
        tail,
      ),
    '飞入末帧停在 100% 且 opacity 保持（附着不停）',
  );
  check(/\.lb-char-trail \{/.test(tail) && /z-index: 9998/.test(tail), '逐字拖影 z9998 低于主粒子');
  check(/lb-char-trail-fly/.test(tail), '拖影飞入即隐动画存在');
  check(!/innerHTML/.test(tail), 'GS2 CSS 零 innerHTML（无关但不污染）');
}

const bad = failures.length;
console.log(
  '\n[char-glyph] ' +
    (total - bad) +
    '/' +
    total +
    ' 通过' +
    (bad ? '，失败 ' + bad + ' 条' : ' ALL PASS'),
);
if (bad) {
  failures.forEach((f) => console.error('  [FAIL] ' + f));
  process.exit(1);
}
