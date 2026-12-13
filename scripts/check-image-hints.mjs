#!/usr/bin/env node
/**
 * P2 图片属性提示自检（不启动浏览器）：
 *   1. imageHintPlan 纯函数真值表（首屏保护 / 回退 / 不覆盖 / 非 http / 布局未就绪）
 *   2. 从源码抠出 initImageHints 在 vm + DOM stub 里真实跑：验证 MutationObserver
 *      新增图、dataset 去重、异常 DOM 不影响页面。
 *   3. 静态接线守卫：入口调用 / IPC handler / 默认开 + env 回退 / 三道职责不动。
 */
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const requireCjs = createRequire(import.meta.url);
const pure = requireCjs('../electron/grabber/content-preload.cjs');
const preloadSrc = readFileSync(join(ROOT, 'electron/grabber/content-preload.cjs'), 'utf8');
const mainWireSrc = readFileSync(join(ROOT, 'electron/p1/main-wire.mjs'), 'utf8');
const mainSrc = readFileSync(join(ROOT, 'electron/main.mjs'), 'utf8');

let pass = 0;
let fail = 0;
function check(name, fn) {
  try {
    fn();
    pass += 1;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    fail += 1;
    console.error(`  FAIL  ${name}: ${err?.message || err}`);
  }
}

// --- 一、纯函数真值表 ------------------------------------------------------

check('纯函数：关闭开关时什么都不加', () => {
  assert.deepEqual(pure.imageHintPlan({ enabled: false, src: 'https://a.com/1.png', inViewport: false, layoutReady: true }), {
    decoding: false, lazy: false,
  });
});

check('纯函数：首屏图只加 decoding、绝不加 lazy（保护 LCP）', () => {
  assert.deepEqual(pure.imageHintPlan({ enabled: true, src: 'https://a.com/1.png', inViewport: true, layoutReady: true }), {
    decoding: true, lazy: false,
  });
});

check('纯函数：视口下方、布局已定的图加 decoding + lazy', () => {
  assert.deepEqual(pure.imageHintPlan({ enabled: true, src: 'https://a.com/1.png', inViewport: false, layoutReady: true }), {
    decoding: true, lazy: true,
  });
});

check('纯函数：布局未就绪时不猜 lazy，交给下次扫描', () => {
  assert.deepEqual(pure.imageHintPlan({ enabled: true, src: 'https://a.com/1.png', inViewport: false, layoutReady: false }), {
    decoding: true, lazy: false,
  });
});

check('纯函数：站点已设 loading / decoding 则不覆盖', () => {
  assert.deepEqual(
    pure.imageHintPlan({ enabled: true, src: 'https://a.com/1.png', hasLoading: true, hasDecoding: true, inViewport: false, layoutReady: true }),
    { decoding: false, lazy: false },
  );
  assert.deepEqual(
    pure.imageHintPlan({ enabled: true, src: 'https://a.com/1.png', hasLoading: true, inViewport: false, layoutReady: true }),
    { decoding: true, lazy: false },
  );
});

check('纯函数：非 http(s)（data/blob/about）都不加', () => {
  for (const src of ['data:image/png;base64,AAAA', 'blob:https://a.com/uuid', 'about:blank', '', null, undefined]) {
    assert.deepEqual(pure.imageHintPlan({ enabled: true, src, inViewport: false, layoutReady: true }), { decoding: false, lazy: false });
  }
});

// --- 二、vm 里真实跑 initImageHints ----------------------------------------

function extractInit() {
  const start = preloadSrc.indexOf('function initImageHints() {');
  const endMark = '// --- END initImageHints ---';
  const end = preloadSrc.indexOf(endMark, start);
  assert.ok(start > 0 && end > start, '未找到 initImageHints 函数体或结束标记');
  // initImageHints 调用纯函数 imageHintPlan，需把两者一起注入 vm 上下文。
  // imageHintPlan 体紧邻其后是 initImageHints 前的注释分隔线，据此定位结束。
  const planStart = preloadSrc.indexOf('function imageHintPlan(');
  const planEnd = preloadSrc.indexOf('\n}\n', planStart) + 2;
  assert.ok(planStart > 0 && planEnd > planStart, '未找到 imageHintPlan 函数体');
  return preloadSrc.slice(planStart, planEnd) + '\n' + preloadSrc.slice(start, end);
}

function makeImg({ src = 'https://cdn.example.com/photo.png', tag = 'IMG', attrs = {}, rect = { top: 1200, height: 200, width: 200 }, complete = false } = {}) {
  const store = new Map(Object.entries(attrs));
  return {
    nodeType: 1,
    tagName: tag,
    src,
    currentSrc: '',
    complete,
    attrs: store,
    added: [],
    getAttribute(k) { return store.has(k) ? store.get(k) : null; },
    hasAttribute(k) { return store.has(k); },
    setAttribute(k, v) { store.set(k, String(v)); this.added.push(k); },
    getBoundingClientRect() { return rect; },
  };
}

function runInit({ enabled = true, imgs = [], addedNodes = null, domReadyFns = [] } = {}) {
  const documentStub = {
    querySelectorAll: () => imgs,
    addEventListener: (_type, fn) => domReadyFns.push(fn),
  };
  let observerCb = null;
  const ctx = {
    ipcRenderer: { sendSync: (ch) => { assert.equal(ch, 'image:hints-payload'); return { enabled }; } },
    document: documentStub,
    window: { innerHeight: 800 },
    MutationObserver: class {
      constructor(cb) { observerCb = cb; }
      observe() { /* noop */ }
    },
    String,
    console,
  };
  vm.createContext(ctx);
  vm.runInContext(`${extractInit()}\ninitImageHints();`, ctx);
  return { observerCb, domReadyFns };
}

check('vm 真实跑：视口下图被加 decoding=async + loading=lazy，且打标', () => {
  const img = makeImg();
  runInit({ imgs: [img] });
  assert.equal(img.getAttribute('decoding'), 'async');
  assert.equal(img.getAttribute('loading'), 'lazy');
  assert.equal(img.getAttribute('data-omni-img-decoding'), '1');
  assert.equal(img.getAttribute('data-omni-img-lazy'), '1');
});

check('vm 真实跑：首屏图只加 decoding、不加 lazy', () => {
  const img = makeImg({ rect: { top: 100, height: 200, width: 200 } });
  runInit({ imgs: [img] });
  assert.equal(img.getAttribute('decoding'), 'async');
  assert.equal(img.getAttribute('loading'), null);
});

check('vm 真实跑：开关关闭时完全不注入', () => {
  const img = makeImg();
  runInit({ enabled: false, imgs: [img] });
  assert.equal(img.getAttribute('decoding'), null);
  assert.equal(img.getAttribute('loading'), null);
});

check('vm 真实跑：站点已设属性不覆盖', () => {
  const img = makeImg({ attrs: { loading: 'eager', decoding: 'sync' } });
  runInit({ imgs: [img] });
  assert.equal(img.getAttribute('loading'), 'eager');
  assert.equal(img.getAttribute('decoding'), 'sync');
});

check('vm 真实跑：MutationObserver 新增图被补注入', () => {
  const img = makeImg();
  const { observerCb } = runInit({ imgs: [] });
  assert.equal(typeof observerCb, 'function', '未注册 MutationObserver');
  observerCb([{ addedNodes: [img] }]);
  assert.equal(img.getAttribute('decoding'), 'async');
  assert.equal(img.getAttribute('loading'), 'lazy');
});

check('vm 真实跑：新增图子树内的 img 也被扫描', () => {
  const child = makeImg();
  const wrapper = { nodeType: 1, tagName: 'DIV', querySelectorAll: () => [child] };
  const { observerCb } = runInit({ imgs: [] });
  observerCb([{ addedNodes: [wrapper] }]);
  assert.equal(child.getAttribute('loading'), 'lazy');
});

check('vm 真实跑：DOMContentLoaded 补扫 + 去重不重复打标', () => {
  const img = makeImg();
  const domReadyFns = [];
  runInit({ imgs: [img], domReadyFns });
  assert.equal(domReadyFns.length, 1);
  const before = img.added.length;
  domReadyFns[0]();
  assert.equal(img.added.length, before, '重复扫描不应再次 setAttribute');
});

check('vm 真实跑：异常 DOM 不抛、不影响其它图', () => {
  const bad = makeImg({ src: 'https://a.com/x.png' });
  bad.getBoundingClientRect = () => { throw new Error('layout bomb'); };
  const good = makeImg();
  runInit({ imgs: [bad, good] });
  assert.equal(good.getAttribute('loading'), 'lazy', '坏节点不应中断后续节点');
});

// --- 三、静态接线守卫 -------------------------------------------------------

check('接线：content-preload 入口调用了 initImageHints', () => {
  assert.ok(
    /initAdblock\(\);\s*\n\s*initImageHints\(\);/.test(preloadSrc),
    '入口未按预期调用 initImageHints',
  );
});

check('接线：main-wire 注册 image:hints-payload，默认开 + env=0 回退', () => {
  assert.ok(/ipcMain\?\.on\?\.\("image:hints-payload"/.test(mainWireSrc), '未注册 IPC handler');
  assert.ok(/OMNIBOX_IMAGE_HINTS\s*!==\s*"0"/.test(mainWireSrc), '默认开 / env=0 回退语义缺失');
  assert.ok(/sendSync\('image:hints-payload'\)/.test(preloadSrc), 'preload 未同步取开关');
});

check('接线：三道职责（去广告/拷贝/隐私）入口顺序未破坏', () => {
  const order = ['initAdblock()', 'initGrabber()', 'initPrivacy()'];
  const idx = order.map((s) => preloadSrc.indexOf(s + ';', preloadSrc.indexOf('if (typeof document')));
  assert.ok(idx[0] > 0 && idx[1] > idx[0] && idx[2] > idx[1], '三道职责入口顺序被破坏');
});

check('接线：main.mjs 行数棘轮未被本次改动消耗（零改动）', () => {
  assert.ok(!/image:hints-payload|OMNIBOX_IMAGE_HINTS/.test(mainSrc), 'main.mjs 不应出现 P2 接线');
});

console.log(`\ncheck-image-hints: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
