#!/usr/bin/env node
/**
 * 本地信誉防护（P0-4）自检。
 *
 * 覆盖三层：
 *   1) 启发式纯函数：编辑距离 / eTLD+1 抽取 / 品牌仿冒 / 同形异义 / 高风险后缀
 *   2) 内置名单：blocklist.json 结构合法、哈希格式正确、seeds.json 与其一一对应
 *   3) 引擎闭环：拦截裁决（主文档 / 子资源）、等级切换、放行名单、自维护名单、会话放行
 *
 * 运行：npm run reputation:check
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  levenshtein,
  extractEtld1,
  brandDistance,
  isHomograph,
  isRiskTld,
  scoreHost,
} from '../electron/reputation/heuristics.mjs';
import { createReputationEngine, hashHost } from '../electron/reputation/engine.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const SEEDS = join(ROOT, 'electron', 'reputation', 'seeds.json');
const LIST = join(ROOT, 'electron', 'reputation', 'blocklist.json');

let passed = 0;
const failures = [];

function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log('  [OK] ' + name);
  } catch (err) {
    failures.push(name + ' → ' + (err?.message ?? err));
    console.log('  [FAIL] ' + name + ' → ' + (err?.message ?? err));
  }
}

const eq = (actual, expected, what) => {
  if (actual !== expected) {
    throw new Error(
      `${what || '值'} 期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`,
    );
  }
};

// ---------------------------------------------------------------------------
console.log('[reputation] 启发式纯函数');
// ---------------------------------------------------------------------------
check('levenshtein 基本距离正确', () => {
  eq(levenshtein('google', 'google'), 0, '相同串');
  eq(levenshtein('google', 'g0ogle'), 1, '单字符替换');
  eq(levenshtein('google', 'gooogle'), 1, '单字符插入');
  eq(levenshtein('kitten', 'sitting'), 3, '经典例子');
});

check('extractEtld1 正确处理单段 / 多段后缀', () => {
  eq(extractEtld1('example.com').etld1, 'example.com', '两段');
  eq(extractEtld1('a.b.example.com').etld1, 'example.com', '三段');
  eq(extractEtld1('bbc.co.uk').etld1, 'bbc.co.uk', '多段后缀 co.uk');
  eq(extractEtld1('shop.example.com.cn').etld1, 'example.com.cn', '多段后缀 com.cn（shop 为子域）');
  eq(extractEtld1('shop.bbc.co.uk').etld1, 'bbc.co.uk', '多段后缀 co.uk（shop 为子域）');
  eq(extractEtld1('google.com.hk').etld1, 'google.com.hk', '多段后缀 com.hk');
});

check('官方域名不被误判为仿冒', () => {
  for (const h of [
    'google.com',
    'www.google.com',
    'google.com.hk',
    'paypal.com',
    'taobao.com',
    'bankofchina.com',
    'icbc.com.cn',
    'amazon.co.uk',
    'netflix.com',
  ]) {
    const r = brandDistance(h);
    if (r) throw new Error(`${h} 被误判为仿冒 ${r.brand}(d=${r.dist})`);
  }
});

check('品牌仿冒被识别', () => {
  const cases = [
    ['g0ogle.com', 'google', 1],
    ['gooogle.com', 'google', 1],
    ['secure-paypal-login.example', 'paypal', 0],
    ['paypal.evil.com', 'paypal', 0],
    ['apple-support.example', 'apple', 0],
    ['taobao-login.example', 'taobao', 0],
  ];
  for (const [host, brand, dist] of cases) {
    const r = brandDistance(host);
    if (!r) throw new Error(`${host} 未识别出仿冒`);
    if (r.brand !== brand) throw new Error(`${host} 品牌判定错误：${r.brand} ≠ ${brand}`);
    if (r.dist !== dist) throw new Error(`${host} 编辑距离错误：${r.dist} ≠ ${dist}`);
  }
});

check('短品牌不因编辑距离误伤普通域名', () => {
  for (const h of ['ec.com', 'it.net', 'my-shop.org', 'go.dev']) {
    const r = brandDistance(h);
    if (r) throw new Error(`${h} 被误判为仿冒 ${r.brand}(d=${r.dist})`);
  }
});

check('同形异义与高风险后缀识别', () => {
  if (!isHomograph('xn--80ak6aa92e.com')) throw new Error('punycode 未识别');
  if (!isHomograph('gοοgle.com')) throw new Error('非 ASCII 未识别');
  if (isHomograph('google.com')) throw new Error('正常域名被误判同形异义');
  if (!isRiskTld('site.tk')) throw new Error('高风险后缀 .tk 未识别');
  if (isRiskTld('site.com')) throw new Error('正常后缀被误判');
});

check('scoreHost 汇总评分', () => {
  const s = scoreHost('g0ogle.com');
  if (!(s.score > 0)) throw new Error('仿冒域名评分应为正：' + s.score);
  if (!s.typosquat || s.typosquat.brand !== 'google') throw new Error('评分未带出品牌线索');
  const ok = scoreHost('example.com');
  if (ok.score !== 0) throw new Error('正常域名评分应为 0：' + ok.score);
});

// ---------------------------------------------------------------------------
console.log('[reputation] 内置哈希名单');
// ---------------------------------------------------------------------------
check('blocklist.json 存在且结构合法', () => {
  if (!existsSync(LIST))
    throw new Error('名单缺失：' + LIST + '（请先运行 npm run build:reputation）');
  const j = JSON.parse(readFileSync(LIST, 'utf8'));
  if (!j.version) throw new Error('缺少 version');
  if (!Array.isArray(j.entries) || !j.entries.length) throw new Error('entries 为空');
  for (const e of j.entries) {
    if (!/^[0-9a-f]{64}$/.test(e.h || '')) throw new Error('哈希格式非法：' + e.h);
    if (!['phishing', 'malware', 'scam', 'suspicious'].includes(e.cat)) {
      throw new Error('类别非法：' + e.cat);
    }
  }
});

check('名单只存哈希，不含明文域名', () => {
  const raw = readFileSync(LIST, 'utf8');
  for (const probe of ['phishing-example.com', 'malware-sample.test', 'scam-prize-example.com']) {
    if (raw.includes(probe)) throw new Error('名单中出现明文域名：' + probe);
  }
});

check('seeds.json 与 blocklist.json 一一对应', () => {
  const seeds = JSON.parse(readFileSync(SEEDS, 'utf8'));
  const list = JSON.parse(readFileSync(LIST, 'utf8'));
  const hashes = new Set(list.entries.map((e) => e.h));
  for (const e of seeds.entries || []) {
    const h = createHash('sha256').update(String(e.host).toLowerCase()).digest('hex');
    if (!hashes.has(h)) throw new Error('种子域名未进入名单：' + e.host);
  }
  eq(list.entries.length, (seeds.entries || []).length, '名单条数');
});

check('hashHost 与名单哈希一致', () => {
  const list = JSON.parse(readFileSync(LIST, 'utf8'));
  const h = hashHost('phishing-example.com');
  if (!list.entries.some((e) => e.h === h)) throw new Error('hashHost 与名单不匹配');
});

// ---------------------------------------------------------------------------
console.log('[reputation] 引擎闭环');
// ---------------------------------------------------------------------------
const dir = mkdtempSync(join(tmpdir(), 'minibrowser-rep-'));
const engine = createReputationEngine({ dir, fromId: () => null });

try {
  check('标准档：名单内域名主文档被拦截并给出警告', () => {
    const v = engine.beforeRequest({
      url: 'https://phishing-example.com/login',
      resourceType: 'mainFrame',
      webContentsId: 7,
    });
    if (!v?.warn) throw new Error('主文档未被拦截：' + JSON.stringify(v));
    if (v.warn.category !== 'phishing') throw new Error('类别错误：' + v.warn.category);
    if (!v.warn.target.includes('phishing-example.com')) throw new Error('拦截页未携带原始网址');
  });

  check('标准档：子资源命中静默取消', () => {
    const v = engine.beforeRequest({
      url: 'https://malware-sample.test/p.js',
      resourceType: 'script',
      webContentsId: 7,
    });
    if (!v?.cancel) throw new Error('子资源未被取消：' + JSON.stringify(v));
  });

  check('正常域名放行', () => {
    for (const u of [
      'https://example.com/',
      'https://www.google.com/search?q=x',
      'http://127.0.0.1:4321/app.js',
    ]) {
      const v = engine.beforeRequest({ url: u, resourceType: 'mainFrame', webContentsId: 7 });
      if (v) throw new Error(`${u} 被误拦：` + JSON.stringify(v));
    }
  });

  check('非 http(s) 协议一律放行', () => {
    for (const u of [
      'file:///C:/app/index.html',
      'data:text/html,hi',
      'about:blank',
      'chrome://settings',
    ]) {
      const v = engine.beforeRequest({ url: u, resourceType: 'mainFrame', webContentsId: 7 });
      if (v) throw new Error(`${u} 被误拦`);
    }
  });

  check('主进程自身请求放行（无 webContentsId）', () => {
    const v = engine.beforeRequest({
      url: 'https://malware-sample.test/x',
      resourceType: 'mainFrame',
    });
    if (v) throw new Error('主进程请求被误拦');
  });

  check('关闭档不拦截', () => {
    engine.setLevel('off');
    const v = engine.beforeRequest({
      url: 'https://phishing-example.com/',
      resourceType: 'mainFrame',
      webContentsId: 7,
    });
    if (v) throw new Error('关闭档仍拦截');
    engine.setLevel('standard');
  });

  check('严格档：启发式识别品牌仿冒', () => {
    engine.setLevel('strict');
    const v = engine.beforeRequest({
      url: 'https://g0ogle.com/',
      resourceType: 'mainFrame',
      webContentsId: 7,
    });
    if (!v?.warn) throw new Error('仿冒域名未被拦截：' + JSON.stringify(v));
    if (!/仿冒/.test(v.warn.reason)) throw new Error('判定理由未说明仿冒：' + v.warn.reason);
    engine.setLevel('standard');
  });

  check('严格档：官方域名不因启发式被拦', () => {
    engine.setLevel('strict');
    for (const u of ['https://google.com/', 'https://www.google.com/', 'https://paypal.com/']) {
      const v = engine.beforeRequest({ url: u, resourceType: 'mainFrame', webContentsId: 7 });
      if (v) throw new Error(`${u} 被误拦：` + JSON.stringify(v));
    }
    engine.setLevel('standard');
  });

  check('放行名单生效（持久）', () => {
    engine.allowHost('phishing-example.com');
    const v = engine.beforeRequest({
      url: 'https://phishing-example.com/',
      resourceType: 'mainFrame',
      webContentsId: 7,
    });
    if (v) throw new Error('放行后仍被拦截');
    if (!engine.check('https://phishing-example.com/').allowed)
      throw new Error('探针未反映放行状态');
    engine.removeAllow('phishing-example.com');
    const v2 = engine.beforeRequest({
      url: 'https://phishing-example.com/',
      resourceType: 'mainFrame',
      webContentsId: 7,
    });
    if (!v2?.warn) throw new Error('移除放行后未恢复拦截');
  });

  check('会话放行生效（拦截页「仍要访问」）', () => {
    engine.bypassHost('malware-sample.test');
    const v = engine.beforeRequest({
      url: 'https://malware-sample.test/x',
      resourceType: 'mainFrame',
      webContentsId: 7,
    });
    if (v) throw new Error('会话放行未生效');
  });

  check('自维护名单导入后立即拦截', () => {
    const r = engine.importCustom('my-bad-site.example phishing\n# 注释行\ninvalid\n');
    if (r.added !== 1) throw new Error('导入条数异常：' + r.added);
    if (r.skipped !== 1) throw new Error('跳过条数异常：' + r.skipped);
    const v = engine.beforeRequest({
      url: 'https://my-bad-site.example/',
      resourceType: 'mainFrame',
      webContentsId: 7,
    });
    if (!v?.warn) throw new Error('自维护条目未被拦截');
    engine.removeCustom('my-bad-site.example');
  });

  check('拦截页 URL 可生成且含目标地址', () => {
    const url = engine.buildWarnUrl({
      host: 'phishing-example.com',
      target: 'https://phishing-example.com/login',
      category: 'phishing',
      reason: '测试原因',
    });
    if (!url.startsWith('data:text/html')) throw new Error('拦截页不是 data: URL');
    const decoded = decodeURIComponent(url.split(',').slice(1).join(','));
    if (!decoded.includes('phishing-example.com')) throw new Error('拦截页缺少目标域名');
    if (!decoded.includes('reputationBypass')) throw new Error('拦截页缺少放行接线');
  });

  check('统计随拦截累加', () => {
    const s = engine.getState();
    if (!(s.stats.blocked > 0)) throw new Error('拦截计数未累加：' + s.stats.blocked);
    if (!s.listCount || s.listCount <= 0) throw new Error('名单条数异常：' + s.listCount);
  });

  check('恢复默认可清空放行与自维护条目', () => {
    engine.allowHost('keep-me.example');
    engine.addCustom('gone.example', 'scam');
    engine.reset();
    const s = engine.getState();
    eq(s.allowCount, 0, '放行数');
    eq(s.customCount, 0, '自维护条数');
    eq(s.level, 'standard', '防护等级');
  });
} finally {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    /* 忽略 */
  }
}

// UI 接线：误报放行 / 自维护单条添加入口已暴露给渲染层（拦截页文案承诺了这些入口）
check('设置安全区接线误报放行与自维护单条添加', () => {
  const app = readFileSync(join(ROOT, 'app.js'), 'utf8');
  const pre = readFileSync(join(ROOT, 'electron', 'preload.cjs'), 'utf8');
  for (const id of ['reputationAllowInput', 'reputationAllowBtn', 'reputationAddCustomBtn']) {
    if (!app.includes(`id="${id}"`)) throw new Error('缺少 UI 入口：' + id);
  }
  if (!app.includes('reputationAllow(host)')) throw new Error('未接 reputationAllow');
  if (!app.includes('reputationAddCustom(host, finalCat)'))
    throw new Error('未接 reputationAddCustom');
  for (const m of ['reputationAllow', 'reputationAddCustom']) {
    if (!pre.includes(m + ':')) throw new Error('preload 未暴露：' + m);
  }
});

console.log('');
console.log(
  `[reputation] ${passed} 项检查完成 · ${failures.length ? failures.length + ' 项失败' : '全部通过'}`,
);
if (failures.length) {
  for (const f of failures) console.log('  · ' + f);
  process.exit(1);
}
