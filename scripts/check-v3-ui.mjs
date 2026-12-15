#!/usr/bin/env node
/**
 * V3 门禁：隐私三栏（零 fetch）+ 动效三档（零新 rAF）+ 品牌/效率双态（不进签名不重建）。
 *
 * 对应《MiniBrowser-首页方案落地判定-20261215.md》§4 V3 与 §5 红线：
 *   - 隐私三栏是静态说明 + <details>，不新增 fetch / IPC；
 *   - 动效三档 localStorage mini-browser.motion.v1，默认 full，关闭档停液态场 rAF；
 *   - 双态 page.dataset.vibe 就地切，绝不进 startPageSig（否则整页重建重跑粒子场撞 R9）；
 *   - 不做频率猜测（手动切换），prefers-reduced-motion 兜底仍在。
 * 纯静态，零网络 / 零 Electron / 零浏览器。
 */
import { readFileSync } from 'node:fs';

const ROOT = new URL('../', import.meta.url);
const read = (name) => readFileSync(new URL(name, ROOT), 'utf8');
const app = read('app.js');
const css = read('app.css');
const liquid = read('liquid-start.js');

const failures = [];
let total = 0;
function check(name, fn) {
  total += 1;
  try {
    if (fn() === false) throw new Error('断言为 false');
    console.log('  PASS ' + name);
  } catch (e) {
    failures.push(name + '：' + e.message);
    console.error('  FAIL ' + name + ' — ' + e.message);
  }
}
const slice = (from, to) => app.slice(app.indexOf(from), app.indexOf(to));
const sigBlock = () => slice('const startPageSig = JSON.stringify([', 'if (page.dataset.built');

console.log('[v3-ui] V3 静态门禁');

/* ---- 动效三档 ---- */
check('app.js：动效 key 为 mini-browser.motion.v1，三档 full/lite/off，默认 full', () => {
  if (!/MOTION_KEY\s*=\s*'mini-browser\.motion\.v1'/.test(app)) throw new Error('动效 key 不对');
  if (!/MOTION_LEVELS\s*=\s*Object\.freeze\(\['full',\s*'lite',\s*'off'\]\)/.test(app)) throw new Error('三档枚举不对');
  if (!/return\s+'full';/.test(slice('function readMotionLevel()', 'function readVibe()'))) throw new Error('默认不是 full');
});
check('app.js：动效档落到 html[data-motion]', () => {
  if (!/root\.dataset\.motion\s*=\s*motion/.test(app)) throw new Error('未落 html data-motion');
});
check('app.js：切 off 档立即停液态场帧（不等下一帧，resume 不重启）', () => {
  const body = slice('function setMotionLevel(next)', 'function setVibe(next)');
  if (!/next === 'off'/.test(body)) throw new Error('无 off 分支');
  if (!/window\.__liquid\.stop\(\)/.test(body)) throw new Error('未立即 stop');
});
check('liquid-start.js：off 档闸门在 frame/start/resume 三处生效，且不新增 rAF 循环', () => {
  if (!/function motionOff\(\)/.test(liquid)) throw new Error('无 motionOff 闸门');
  if (!/if \(!once && motionOff\(\)\)\s*\{\s*stop\(\);/.test(liquid)) throw new Error('frame 未停帧');
  if (!/hiddenNow\(\) \|\| motionOff\(\) \? 0 : requestAnimationFrame/.test(liquid)) throw new Error('start 未挡');
  if (!/if \(S\.raf \|\| !S\.ctx \|\| hiddenNow\(\) \|\| motionOff\(\)\) return;/.test(liquid)) throw new Error('resume 未挡');
});

/* ---- 双态 ---- */
check('app.js：双态 key 为 mini-browser.vibe.v1，brand/focus，默认 brand', () => {
  if (!/VIBE_KEY\s*=\s*'mini-browser\.vibe\.v1'/.test(app)) throw new Error('vibe key 不对');
  if (!/VIBES\s*=\s*Object\.freeze\(\['brand',\s*'focus'\]\)/.test(app)) throw new Error('双态枚举不对');
  if (!/return\s+'brand';/.test(slice('function readVibe()', 'function applyUIPrefs()'))) throw new Error('默认不是 brand');
});
check('app.js：vibe 落 html/page 的 data-vibe（就地切，不改 DOM 结构）', () => {
  if (!/root\.dataset\.vibe\s*=\s*vibe/.test(app)) throw new Error('未落 html data-vibe');
  if (!/page\.dataset\.vibe\s*=\s*vibe/.test(app)) throw new Error('未落 startPage data-vibe');
});
check('app.js：动效档与双态都不进 startPageSig（不重建、不重跑粒子场）', () => {
  const sig = sigBlock();
  for (const k of ['motion', 'MOTION', 'vibe', 'VIBE', 'readMotionLevel', 'readVibe']) {
    if (sig.includes(k)) throw new Error('签名混入 ' + k);
  }
});
check('app.js：双态手动切换，无频率/次数猜测', () => {
  const body = slice('function setVibe(next)', 'let viewSwitchTimer');
  for (const k of ['Math.random', 'Date.now', 'count', 'frequency']) {
    if (body.includes(k)) throw new Error('出现自动猜测 ' + k);
  }
});

/* ---- 隐私三栏 ---- */
check('app.js：隐私面板有三栏静态说明（本地处理 / 联网仅搜索词 / 未处理）', () => {
  const pn = slice('function renderPrivacyPanel(body)', '/* ==================== 设置栏');
  for (const k of ['本地处理', '联网仅搜索词', '未处理（密码支付私密页）', 'privacy-flow-cols']) {
    if (!pn.includes(k)) throw new Error('缺 ' + k);
  }
});
check('app.js：数据流向入口是 <details> 只读说明，隐私面板无新增 fetch', () => {
  const pn = slice('function renderPrivacyPanel(body)', '/* ==================== 设置栏');
  if (!/privacy-flow-detail/.test(pn) || !/<details/.test(pn)) throw new Error('无 details 入口');
  if (/\bfetch\s*\(/.test(pn)) throw new Error('隐私面板出现 fetch');
});

/* ---- CSS / 兜底 ---- */
check('app.css：三档与双态均有 data 属性规则，且 prefers-reduced-motion 兜底仍在', () => {
  for (const k of ["html[data-motion='lite']", "html[data-motion='off']", "html[data-vibe='focus']"]) {
    if (!css.includes(k)) throw new Error('CSS 缺 ' + k);
  }
  if (!css.includes('@media (prefers-reduced-motion: reduce)')) throw new Error('reduced-motion 兜底丢失');
});
check('app.js：V3 UI 偏好在 init 中应用（applyUIPrefs）', () => {
  if (!/applyUIPrefs\(\); \/\/ V3/.test(app)) throw new Error('init 未应用偏好');
});

const passed = total - failures.length;
console.log('[v3-ui] ' + passed + '/' + total + (failures.length ? ' FAIL' : ' ALL PASS'));
if (failures.length) process.exit(1);
