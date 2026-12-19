#!/usr/bin/env node
/**
 * GS1 进入搜索 · 粒子引导动效静态门禁（不启 Electron）。
 *
 * 守护的红线：
 *   1. window.__liquid.attractTo 契约存在，且 reduced-motion / 未初始化时拒绝；
 *   2. attract 在 frame 里衰减偏移、在 stop() 里清零（切标签不残留）；
 *   3. launchSearchGuide 全用 createElement（零 innerHTML），发簇后自清；
 *   4. 挂点只在 focusSearch（进入搜索时），不在 submit 链路（本轮范围：进入搜索）；
 *   5. CSS 覆盖块包在 prefers-reduced-motion: no-preference 内，且以顶层注释收口（块边界干净）。
 *
 * 口径：这里证明「契约与守卫正确」，不证明「观感高级」；真机回读与观感另算。
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const app = readFileSync(join(ROOT, 'app.js'), 'utf8');
const liquid = readFileSync(join(ROOT, 'liquid-start.js'), 'utf8');
const css = readFileSync(join(ROOT, 'app.css'), 'utf8');

const failures = [];
let total = 0;
const check = (cond, label) => {
  total += 1;
  if (cond) console.log('  [OK] ' + label);
  else failures.push(label);
};

// --- 1. L1 粒子场：attractTo 契约 -----------------------------------------
check(
  /attract:\s*\{\s*x:\s*0,\s*y:\s*0,\s*strength:\s*0,\s*since:\s*0,\s*until:\s*0\s*\}/.test(liquid),
  'S.attract 状态字段完整（含 since 衰减基准）',
);
check(
  /attractTo:\s*function\s*\(nx, ny, strength, ttl\)/.test(liquid),
  '__liquid.attractTo 接口存在',
);
check(/attractState:\s*function\s*\(\)/.test(liquid), '__liquid.attractState 回读接口存在');
const atFn = liquid.slice(
  liquid.indexOf('attractTo: function'),
  liquid.indexOf('attractState: function'),
);
check(/prefers-reduced-motion: reduce/.test(atFn), 'attractTo 有 reduced-motion 拒绝守卫');
check(/!S\.ctx \|\| !S\.w \|\| !S\.h/.test(atFn), 'attractTo 未初始化时拒绝');
check(
  /Math\.min\(0, Math\.min\(0\.5/.test(atFn) || /Math\.min\(0\.5/.test(atFn),
  'attractTo 强度夹到 0–0.5',
);
check(/S\.attract\.until = now \+ life/.test(atFn), 'attractTo 写入衰减终点');
check(
  /S\.attract\.strength = 0;[\s\S]{0,60}S\.attract\.until = 0;/.test(liquid),
  'stop() 清零 attract（切标签不残留）',
);

// frame 里 home 偏移存在且有时窗守卫
check(/var at = S\.attract;/.test(liquid), 'frame 读取 attract 状态');
check(/now < at\.until/.test(liquid), 'home 偏移受时间窗守卫');
check(
  /h\.y \+= \(at\.y - h\.y\) \* (?:attractPull|pull)/.test(liquid),
  'home 目标朝 attract.y 偏移',
);
check(/p\.kind === 'silk' \|\| p\.kind === 'dustR'/.test(liquid), '偏移只作用丝粒子与右侧飞尘');

// --- 2. L2 跨区光点：安全与挂点 -------------------------------------------
check(/function launchSearchGuide\(\)/.test(app), 'launchSearchGuide 入口存在');
const start = app.indexOf('function launchSearchGuide()');
const end = app.indexOf('/** 起始页 AI 输入框');
if (start < 0 || end < 0 || end <= start) {
  console.error('[search-guide] 抽取 launchSearchGuide 失败，门禁无法运行');
  process.exit(1);
}
const fn = app.slice(start, end);
check(!/innerHTML/.test(fn), 'launchSearchGuide 源码零 innerHTML（安全红线）');
check(/document\.createElement\('i'\)/.test(fn), '丝带微粒用 createElement 落地');
check(
  /typeof window\.__liquid\?\.ribbonEmit/.test(fn),
  '起点取自真实丝粒子采样 __liquid.ribbonEmit',
);
check(!/const TONES = \[/.test(fn), '弃用 i%n 机械循环色表');
check(/ribbonEmit\(COUNT\)/.test(fn), '按弧长取样 COUNT 枚真实粒子（非单发射点）');
check(/const COUNT = 96/.test(fn), '微粒数量 96（GS5-P1 加密，仍受 ribbonEmit 120 上界）');
check(/--tone', s\.tone/.test(fn), '配色来自粒子真实色带色 s.tone（非循环色表）');
check(
  /const size = \(s\.size \* 0\.55\)\.toFixed\(2\)/.test(fn) && !/s\.size \* 1\.25/.test(fn),
  'GS5-P6 粒径为条带采样 0.55×（更细，无放大/钳位）',
);
check(/prefers-reduced-motion: reduce/.test(fn), 'launchSearchGuide 有 reduced-motion 守卫');
check(/initialized\?\.\(\)/.test(fn), '骨架接口缺失时静默跳过');
check(/b\.bottom < 0/.test(fn), '目标滚出视口上方时不发（已在下方时不挡）');
check(
  /rimCyRaw = f\.top < window\.innerHeight/.test(fn),
  '外框椭圆中心取搜索框真实中心，视口外才钳下缘',
);
// 数学规律（阶段①）：二次贝塞尔 P0→P1(切线脱离)→R(外框椭圆等角锚点)
check(
  /s\.tx : 0\) \* 0\.55 \+ ux \* 0\.45/.test(fn) && /s\.ty : 0\) \* 0\.55 \+ uy \* 0\.45/.test(fn),
  '控制点混合骨架切线与指向外框向量（切线脱离）',
);
check(/const arm = chord \* 0\.34/.test(fn), '控制点臂长取弦长 0.34（贝塞尔强度参数化）');
check(
  /rimCx \+ Math\.cos\(/.test(fn) && /rimCyRaw \+ Math\.sin\(/.test(fn),
  '外框锚点按弧长等角分布在椭圆上（cos/sin 聚成一圈）',
);
check(
  /const path1 =[\s\S]{0,180}?"path\('M "/.test(fn) && /' Q ' \+/.test(fn),
  'inline offset-path 为二次贝塞尔 path(M…Q…)',
);
check(/'--delay',\s*i \* 18/.test(fn), '时序按弧长单调递增（i*18ms，非 i%n 循环）');
check(/dataset\.gsU = s\.u\.toFixed\(4\)/.test(fn), '取证锚点带弧长 gsU（可回读有序性）');
check(/dataset\.gsCurve = cx/.test(fn), '取证锚点带控制点 gsCurve（贝塞尔可回读）');
// 数学规律（阶段②）：停留后切 path，终点按实时已打文字计算
check(/const RIM_HOLD = 1830/.test(fn), '外框聚拢后短暂停留（RIM_HOLD 1830ms）再切阶段②');
check(/gs2TextOutline\(target\)/.test(fn), 'GS5-P3 阶段②终点按整段文字轮廓分配（非文字末端单点）');
check(/textPts\[i % textPts\.length\]/.test(fn), 'GS5-P3 微粒按弧长映射全文字轮廓点');
check(
  /classList\.remove\('lb-guide-rim'\)/.test(fn) && /classList\.add\('lb-guide-text'\)/.test(fn),
  '阶段①→②切换 class 接续 offset-path',
);
check(/dataset\.gsTextX = ex\.toFixed\(1\)/.test(fn), '取证锚点带阶段②文字落点 gsTextX');
// B 组：拖影尾迹（独立节点，同 path 落后 95ms；取证契约只认主粒子）
check(/const trails = \[\]/.test(fn), 'B 组拖影数组独立维护（不混入 sparks 取证集）');
check(/const TRAIL_LAG = 95/.test(fn), '拖影落后主粒子 95ms');
check(
  /trail\.className = 'lb-guide-trail lb-guide-rim'/.test(fn),
  '拖影用独立 class lb-guide-trail 起于阶段①',
);
check(/trail\.style\.offsetPath = path1/.test(fn), '拖影阶段①复用主粒子同一 path1');
check(
  /trail\.style\.offsetPath =[\s\S]{0,160}?"path\('M "/.test(fn),
  '拖影阶段②同步切 path（贝塞尔）',
);
check(
  /trail\.classList\.remove\('lb-guide-rim'\)/.test(fn) &&
    /trail\.classList\.add\('lb-guide-text'\)/.test(fn),
  '拖影与主粒子同步切段',
);
check(/trails\.forEach\(\(t\) => t\.remove\(\)\)/.test(fn), '拖影纳入兜底清理（不留 DOM）');
check(
  /trails\.push\(trail\)/.test(fn) && /i \* 18 \+ TRAIL_LAG/.test(fn),
  '拖影沿弧长单调错峰（与主粒子同波次）',
);
check(/setTimeout\(clear, 3400\)/.test(fn), '微粒兜底自清（两段跑完，不留 DOM）');
check(/target\.dataset\.guideHit = ''/.test(fn), '落点 ping 通过 data-guide-hit');
check(/spark\.dataset\.gsTo = ey\.toFixed\(1\)/.test(fn), '光点带取证锚点 gsTo（终点可回读）');
check(!/addEventListener\('submit'/.test(fn), 'launchSearchGuide 不挂 submit（本轮只做进入搜索）');
// GS1c：在飞守卫（焦点二次触发/连点不叠加）
check(
  /document\.querySelector\('\.lb-guide-spark'\)\)\s*return/.test(fn),
  '在飞守卫：已有微粒时不重复发簇',
);

// GS1c：点搜索框 focus 触发（不影响文字输入）
const inputFocus = app.slice(
  app.indexOf("input.addEventListener('focus'"),
  app.indexOf("input.addEventListener('focus'") + 320,
);
check(/input\.addEventListener\('focus'/.test(inputFocus), 'GS1c 挂点在 #startInput 的 focus');
check(
  /page\.dataset\.view !== 'browse'\) return/.test(inputFocus),
  'GS1c 只在 browse 视图焦点触发',
);
check(/launchSearchGuide\(\)/.test(inputFocus), 'GS1c 焦点触发调用 launchSearchGuide');
check(
  !/scrollTo|\.value\s*=|\.blur\(/.test(inputFocus),
  'GS1c 焦点回调不改滚动、不改输入值、不 blur（文字输入不受影响）',
);

// 挂点只在 focusSearch
const focus = app.slice(
  app.indexOf('const focusSearch = () =>'),
  app.indexOf('const focusSearch = () =>') + 600,
);
check(/page\.dataset\.view === 'browse'/.test(focus), 'attractTo 只在 browse 视图触发');
check(
  /window\.__liquid\.attractTo\(0\.5, 0\.94, 0\.34, 1100\)/.test(focus),
  'focusSearch 调用 attractTo（朝下缘）',
);
check(/launchSearchGuide\(\)/.test(focus), 'focusSearch 调用 launchSearchGuide');
check(/scrollTo\('\.lb__search'\)/.test(focus), '既有滚动+聚焦时序保留');

// --- 3. CSS 覆盖块边界 -----------------------------------------------------
const CSS_START =
  '/* ============================================================\n   GS1c 点搜索框 · 真实丝粒子两段飞行';
const cssStart = css.indexOf(CSS_START);
check(cssStart >= 0, 'GS1c CSS 覆盖块存在');
if (cssStart >= 0) {
  const block = css.slice(cssStart);
  const next = block.indexOf('/* =', 4);
  const tail = next > 0 ? block.slice(0, next) : block;
  check(
    /@media \(prefers-reduced-motion: no-preference\)/.test(tail),
    '光点动效包在 no-preference media 内',
  );
  check(/@keyframes lb-guide-flight/.test(tail), '阶段①飞行 keyframes 存在');
  check(/\.lb-guide-spark\.lb-guide-rim/.test(tail), '阶段① class 选择器存在');
  check(/\.lb-guide-spark\.lb-guide-text/.test(tail), '阶段② class 选择器存在');
  check(/@keyframes lb-guide-text/.test(tail), '阶段②（外框→文字）keyframes 存在');
  check(/pointer-events: none/.test(tail), '微粒 pointer-events:none 不挡文字输入');
  check(/z-index: 9999/.test(tail), '微粒 z9999 盖在最外层');
  check(
    /offset-distance:\s*100%\s*;[\s\S]{0,80}?scale:\s*1 1\s*;[\s\S]{0,80}?opacity:\s*0\.92/.test(
      tail,
    ),
    '阶段①末帧停在 100% + 近圆 scale 供阶段②接续',
  );
  check(
    /offset-distance: 0%/.test(tail) && /offset-distance: 100%/.test(tail),
    '两段均沿 offset-path 推进（贝塞尔轨迹）',
  );
  check(!/translate3d\(var\(--dx\)/.test(tail), '弃用旧 --dx/--dy 直线位移');
  check(/will-change: offset-distance/.test(tail), '合成层优化指向 offset-distance');
  // GS1d A 组质感（纯 CSS，不动轨迹数学与取证契约）
  check(/offset-rotate: auto/.test(tail), 'A1 速度形变：offset-rotate:auto 让胶囊长轴沿切线');
  check(
    /width: calc\(var\(--size, 2\.4px\) \* 2\.2\)/.test(tail),
    'A1 胶囊 2.2:1 宽高比（高速拉长光条）',
  );
  check(
    /scale: 2\.2 0\.68/.test(tail) && /scale: 1 1/.test(tail),
    'A1 scale X/Y 随减速从拉伸收回近圆',
  );
  check(/color-mix\(in oklab, var\(--tone/.test(tail), 'A2 亮核走粒子原色混白（无硬编码色）');
  check(
    /\.lb-guide-spark::after/.test(tail) && /radial-gradient\(circle, var\(--tone/.test(tail),
    'A2 ::after 径向柔晕用粒子原色',
  );
  check(
    /inset: -60%/.test(tail) && !/inset: -220%/.test(tail),
    'GS5-P0 柔晕半径收敛到 -60%（原 -220% 糊成大光斑）',
  );
  check(/mix-blend-mode: screen/.test(tail), 'A2 柔晕 screen 叠加使交叠增亮');
  check(
    /--gs-swift: cubic-bezier/.test(tail) && /--gs-inout: cubic-bezier/.test(tail),
    'A3 两段独立 timing token',
  );
  check(
    /lb-guide-flight var\(--dur, 900ms\) var\(--gs-swift\) both/.test(tail),
    'A3 阶段①走 swift-out',
  );
  check(/animation: lb-guide-text 700ms var\(--gs-inout\)/.test(tail), 'A3 阶段②走 ease-in-out');
  check(/92%\s*\{\s*scale:\s*1\.3 0\.78/.test(tail), 'A3 阶段② 92% scale 脉冲（吸住过冲感）');
  // B 组：拖影 + 聚拢微动
  check(/\.lb-guide-trail \{/.test(tail), 'B 组拖影基础样式块存在');
  check(/z-index: 9998/.test(tail), '拖影 z9998 低于主粒子 9999、仍盖功能区');
  check(/width: calc\(var\(--size, 2\.4px\) \* 1\.6\)/.test(tail), '拖影更小（1.6× 粒径）');
  check(/color-mix\(in oklab, var\(--tone/.test(tail), '拖影走粒子原色混白（无硬编码）');
  check(
    /@keyframes lb-guide-trail-flight/.test(tail) && /@keyframes lb-guide-trail-text/.test(tail),
    '拖影两段 keyframes 存在',
  );
  check(
    /lb-guide-trail-flight var\(--dur, 900ms\) var\(--gs-swift\) both/.test(tail),
    '拖影阶段①同 swift-out 曲线',
  );
  check(
    /lb-guide-trail-text 700ms var\(--gs-inout\) both/.test(tail),
    '拖影阶段②同 ease-in-out 曲线',
  );
  check(
    /@keyframes lb-guide-hover/.test(tail) && /translate: 1\.6px -0\.8px/.test(tail),
    'B 组聚拢微动 translate 轻颤关键帧',
  );
  check(
    /lb-guide-hover 620ms ease-in-out infinite/.test(tail),
    '聚拢微动只叠在 rim 阶段、无限循环',
  );
  check(
    /animation-delay: var\(--delay, 0ms\), calc\(var\(--delay, 0ms\) \+ var\(--dur, 900ms\)\)/.test(
      tail,
    ),
    '微动延迟到飞行结束后才起（飞行期不干扰轨迹）',
  );
  check(/@keyframes lb-guide-hit/.test(tail), '落点 ping keyframes 存在');
  check(/\.lb__search\[data-guide-hit\]::before/.test(tail), 'ping 作用在搜索框外圈');
  check(
    !/@media \(prefers-reduced-motion: reduce\)[\s\S]*lb-guide-spark/.test(tail),
    '块内无 reduce 分支冲突',
  );
  // 块边界：不能再出现无关选择器（防止门禁误扫后续块）
  check(!/\.ai-md\b/.test(tail), '块边界干净（未吞入后续 P0 块）');
}

// --- 4. 不碰主进程 / 无 IPC -----------------------------------------------
const main = readFileSync(join(ROOT, 'electron', 'main.mjs'), 'utf8');
check(!/attractTo|launchSearchGuide|lb-guide-spark/.test(main), 'main.mjs 未改动（零加行契约）');
check(!/ipcMain\.(handle|on)\(['"]gs1|search-guide/.test(app), '未新增 IPC 通道');

// --- 汇总 ------------------------------------------------------------------
console.log(
  `[search-guide] ${failures.length ? 'FAIL' : '全部通过'}（${total - failures.length}/${total}）`,
);
if (failures.length) {
  for (const f of failures) console.error('  [FAIL] ' + f);
  process.exit(1);
}
