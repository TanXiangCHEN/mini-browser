#!/usr/bin/env node
/**
 * 性能埋点与 P0 优化的快速自检（不启动浏览器）。
 *
 * 覆盖：统计纯函数、噪声判定不会把随机波动当改善、采集器默认零开销、
 * 采集器写出的 jsonl 结构、以及三处 P0 优化的接线标记。
 */
import { strict as assert } from 'node:assert';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { runInNewContext } from 'node:vm';
import { percentile, summarize, compareNoise, parseJsonl } from '../electron/perf/stats.mjs';
import { createPerfCollector, perfEnabled } from '../electron/perf/collector.mjs';
import { readUiSource } from '../scripts/ui-source.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
let pass = 0;
const failures = [];
function check(name, fn) {
  try {
    fn();
    pass += 1;
    console.log('  ok  ' + name);
  } catch (err) {
    failures.push(name);
    console.log('  FAIL  ' + name + ' · ' + err.message);
  }
}

/** 真 Chromium 端到端：OMNIBOX_PERF_E2E=1 独立入口，隔离 userData / perf 目录 */
async function runE2E() {
  const tmp = mkdtempSync(join(tmpdir(), 'omnibox-perf-e2e-'));
  // OMNIBOX_PERF_EXE 可指向已安装版本的 exe，用于验证「装上去的那份」：
  // 已装 exe 自带 main，不能再传源码 main.mjs，否则会重复加载成两个 app。
  const installedExe = process.env.OMNIBOX_PERF_EXE || '';
  const appArgs = installedExe ? [] : [join(ROOT, 'electron', 'main.mjs')];
  let electronBin = installedExe;
  if (!electronBin) {
    try {
      electronBin = (await import('electron')).default;
    } catch {
      /* 找不到 electron */
    }
  }
  if (!electronBin || !existsSync(electronBin)) {
    console.error('[perf] 找不到 Electron 可执行文件');
    rmSync(tmp, { recursive: true, force: true });
    process.exit(1);
  }
  const env = {
    ...process.env,
    OMNIBOX_PERF_E2E: '1',
    OMNIBOX_PERF: '1',
    OMNIBOX_PERF_LABEL: 'e2e',
    OMNIBOX_PERF_DIR: tmp,
    OMNIBOX_HEADLESS: process.env.OMNIBOX_HEADLESS || '1', // U2 桌面门禁传 0 让窗口可见（隐藏窗口 rAF 不回调）
    OMNIBOX_NO_ENGINE: '1',
  };
  delete env.ELECTRON_RUN_AS_NODE;
  // 必须异步 spawn：主进程自检里的 data: 页面与 UI 都在同一个 Electron 实例里
  const installedCwd = installedExe ? join(dirname(installedExe), 'resources', 'app') : ROOT;
  const child = spawn(electronBin, appArgs, {
    cwd: existsSync(installedCwd) ? installedCwd : ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let out = '';
  child.stdout.on('data', (b) => {
    out += b.toString();
  });
  child.stderr.on('data', (b) => {
    out += b.toString();
  });
  const killer = setTimeout(() => {
    try {
      child.kill();
    } catch {
      /* ignore */
    }
  }, 120000);
  const status = await new Promise((r) => {
    child.on('error', () => r(-1));
    child.on('exit', (code) => r(code));
  });
  clearTimeout(killer);
  for (const line of out.split(/\r?\n/).filter((l) => l.includes('[perf-e2e]'))) {
    console.log('  | ' + line.trim());
  }
  const navFile = join(tmp, 'perf', 'nav.jsonl');
  const navRows = existsSync(navFile) ? parseJsonl(readFileSync(navFile, 'utf8')) : [];
  const ok = status === 0 && /\[perf-e2e\] 结论：PASS/.test(out) && navRows.length >= 1;
  if (ok) {
    console.log(`  ok  真浏览器：动画停/起 · 骨架复用 · 采集落盘（nav ${navRows.length} 条）`);
    console.log('[perf] ALL_GREEN');
  } else {
    console.log(`  FAIL  真浏览器 · exit=${status}`);
    console.log(out.trim().split(/\r?\n/).slice(-25).join('\n').replace(/^/gm, '  | '));
  }
  rmSync(tmp, { recursive: true, force: true });
  process.exit(ok ? 0 : 1);
}

if (process.argv.includes('--e2e-only')) await runE2E();

console.log('[perf] 性能埋点与 P0 优化自检');

check('百分位数：奇数 / 偶数 / 空数组', () => {
  assert.equal(percentile([3, 1, 2], 0.5), 2);
  assert.equal(percentile([1, 2, 3, 4], 0.5), 2.5);
  assert.equal(percentile([], 0.95), 0);
  assert.equal(percentile([5, 5, 5], 0.95), 5);
});

check('统计量：均值 / 样本标准差 / p95 正确', () => {
  const s = summarize([2, 4, 4, 4, 5, 5, 7, 9]);
  assert.equal(s.n, 8);
  assert.equal(s.mean, 5);
  assert.ok(Math.abs(s.sigma - 2.138) < 0.01);
  assert.equal(s.p50, 4.5);
  assert.ok(s.p95 > 8 && s.p95 <= 9);
});

check('噪声判定：同分布随机波动不判显著', () => {
  const base = Array.from({ length: 40 }, (_, i) => 100 + Math.sin(i * 1.7) * 12);
  const cand = Array.from({ length: 40 }, (_, i) => 100 + Math.cos(i * 1.3) * 12);
  const r = compareNoise(base, cand);
  assert.equal(r.significant, false);
  assert.ok(r.threshold > 0);
});

check('噪声判定：真实大幅改善判显著', () => {
  const base = Array.from({ length: 40 }, (_, i) => 200 + Math.sin(i * 1.7) * 8);
  const cand = Array.from({ length: 40 }, (_, i) => 120 + Math.cos(i * 1.3) * 8);
  const r = compareNoise(base, cand);
  assert.equal(r.significant, true);
  assert.ok(r.deltaP50 > 2 * r.base.sigma);
});

check('噪声判定：小样本不判显著', () => {
  const r = compareNoise([200, 210, 190], [100, 110, 90]);
  assert.equal(r.enough, false);
  assert.equal(r.significant, false);
});

check('jsonl 解析：跳过半行与坏行', () => {
  const rows = parseJsonl('{"a":1}\n{bad\n\n{"a":2}\n');
  assert.equal(rows.length, 2);
  assert.equal(rows[1].a, 2);
});

check('默认不启用：未设 OMNIBOX_PERF 时零开销', () => {
  assert.equal(perfEnabled({}), false);
  assert.equal(perfEnabled({ OMNIBOX_PERF: '0' }), false);
  assert.equal(perfEnabled({ OMNIBOX_PERF: '1' }), true);
});

const tmp = mkdtempSync(join(tmpdir(), 'omnibox-perf-check-'));
try {
  let t = 1000;
  const sample = {
    ok: true,
    ttfb: 12,
    dcl: 48,
    load: 130,
    resourceCount: 7,
    hosts: [{ host: 'cdn.example.com', count: 5, avg: 30, max: 90 }],
    images: { count: 4, bytes: 51200, total: 220, max: 90, avg: 55, cacheHit: 2, opaque: 1 },
  };
  const off = createPerfCollector({ userDataDir: tmp, env: {}, now: () => t });
  assert.equal(off.enabled, false);
  off.writeFrame({ p95: 16 });
  assert.equal(existsSync(join(tmp, 'perf', 'frames.jsonl')), false);

  const c = createPerfCollector({
    userDataDir: tmp,
    env: { OMNIBOX_PERF: '1' },
    label: 'baseline',
    now: () => t,
    execute: async () => sample,
  });
  const wc = new EventEmitter();
  wc.getURL = () => 'https://example.com/page';
  wc.isDestroyed = () => false;
  c.attach(wc, 't1');
  c.beginNav('t1', 'https://example.com/page');
  t += 320;
  wc.emit('did-stop-loading');
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  c.writeFrame({ p95: 18, over50: 1, longTasks: 2, longTaskMs: 96, count: 60 });

  check('采集器：导航样本写入 nav.jsonl 且字段完整', () => {
    const f = join(tmp, 'perf', 'nav.jsonl');
    assert.ok(existsSync(f), 'nav.jsonl 不存在');
    const rows = parseJsonl(readFileSync(f, 'utf8'));
    assert.equal(rows.length, 1);
    assert.equal(rows[0].label, 'baseline');
    assert.equal(rows[0].wall, 320);
    assert.equal(rows[0].host, 'example.com');
    assert.equal(rows[0].ttfb, 12);
    assert.equal(rows[0].resourceCount, 7);
    assert.equal(rows[0].detailOk, true);
    assert.equal(rows[0].images.count, 4);
    assert.equal(rows[0].images.cacheHit, 2);
    assert.equal(rows[0].images.opaque, 1);
    assert.equal(rows[0].images.bytes, 51200);
  });

  check('图片基线：NAV_SCRIPT 从 PerformanceResourceTiming 只读聚合、区分缓存命中与遮蔽', () => {
    assert.ok(/getEntriesByType\('resource'\)/.test(c.navScript), '未读取 resource 条目');
    assert.ok(/initiatorType\s*===\s*'img'/.test(c.navScript), '未按 img 类型识别');
    assert.ok(/IMG_EXT/.test(c.navScript), '未用扩展名兜底 css 背景图');
    assert.ok(/transferSize/.test(c.navScript) && /encodedBodySize/.test(c.navScript), '未读传输/编码字节');
    assert.ok(/cache\s*===\s*'hit'/.test(c.navScript), '未区分缓存命中');
    assert.ok(/'opaque'/.test(c.navScript), '未标注跨域遮蔽样本');
    assert.ok(!/Network\.enable|Network\.loadingFinished/.test(c.navScript), '不应引入 CDP Network 监听');
  });

  check('图片基线：NAV_SCRIPT 对真实 Performance 条目输出的 images 聚合正确', () => {
    // 5 条：2 张命中缓存、1 张跨域遮蔽、1 张未命中、1 条脚本（应被排除）。
    const entries = [
      { name: 'https://a.com/1.png', initiatorType: 'img', transferSize: 0, encodedBodySize: 900, decodedBodySize: 1200, duration: 40 },
      { name: 'https://a.com/2.webp', initiatorType: 'img', transferSize: 0, encodedBodySize: 500, decodedBodySize: 700, duration: 30 },
      { name: 'https://cdn.b.com/3.jpg', initiatorType: 'img', transferSize: 0, encodedBodySize: 0, decodedBodySize: 0, duration: 90 },
      { name: 'https://a.com/4.avif', initiatorType: 'img', transferSize: 2048, encodedBodySize: 2048, decodedBodySize: 4096, duration: 60 },
      { name: 'https://a.com/bg.webp', initiatorType: 'css', transferSize: 0, encodedBodySize: 300, decodedBodySize: 300, duration: 20 },
      { name: 'https://a.com/app.js', initiatorType: 'script', transferSize: 100, encodedBodySize: 100, decodedBodySize: 100, duration: 10 },
    ];
    const ctx = { performance: { getEntriesByType: (t) => (t === 'resource' ? entries : []) }, URL };
    const got = runInNewContext(c.navScript, ctx);
    assert.equal(got.ok, true);
    assert.equal(got.images.count, 5, '脚本应排除，css 背景图应靠扩展名兜底纳入');
    assert.equal(got.images.cacheHit, 3);
    assert.equal(got.images.opaque, 1, '跨域三零样本应标遮蔽，不算命中');
    assert.equal(got.images.bytes, 2048, '只累加实际传输字节');
    assert.equal(got.images.max, 90);
    assert.ok(Math.abs(got.images.avg - 48) < 0.001, 'avg=(40+30+90+60+20)/5=48');
  });

  check('采集器：帧样本写入 frames.jsonl', () => {
    const f = join(tmp, 'perf', 'frames.jsonl');
    assert.ok(existsSync(f));
    const rows = parseJsonl(readFileSync(f, 'utf8'));
    assert.equal(rows.length, 1);
    assert.equal(rows[0].p95, 18);
    assert.equal(rows[0].longTasks, 2);
  });

  check('采集器：导航脚本自包含且可解析', () => {
    new Function(c.navScript); // eslint-disable-line no-new-func
    assert.ok(c.navScript.includes("getEntriesByType('resource')"));
  });

  check('采集器：未开启时 beginNav / attach 不建目录', () => {
    const tmp2 = mkdtempSync(join(tmpdir(), 'omnibox-perf-off-'));
    const c2 = createPerfCollector({ userDataDir: tmp2, env: {} });
    const wc2 = new EventEmitter();
    wc2.getURL = () => 'about:blank';
    c2.attach(wc2, 't1');
    c2.beginNav('t1', 'about:blank');
    wc2.emit('did-stop-loading');
    assert.equal(existsSync(join(tmp2, 'perf')), false);
    rmSync(tmp2, { recursive: true, force: true });
  });
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

const main = read('electron/main.mjs');
const html = readUiSource(ROOT); // 拆分后 = index.html + app.css + app.js
const liquid = read('liquid-start.js');
const preload = read('electron/preload.cjs');
const verify = read('scripts/verify-all.mjs');

check('接线：主进程创建采集器并注册 perf IPC', () => {
  assert.ok(/from\s*(['"])\.\/perf\/collector\.mjs\1/.test(main), '缺少 perf 采集器导入');
  // perf:enabled 经 registerUiHandler 包装注册（内部仍是 ipcMain.handle），兼容单双引号
  assert.ok(
    /(?:ipcMain\.handle|registerUiHandler)\(\s*(['"])perf:enabled\1/.test(main),
    'perf:enabled 未注册为 IPC handler',
  );
  assert.ok(/ipcMain\.on\(\s*(['"])perf:frame\1/.test(main), 'perf:frame 未注册');
  assert.ok(/perf\.beginNav\(/.test(main), '未调用 perf.beginNav');
  assert.ok(/perf\.attach\(/.test(main), '未调用 perf.attach');
});

check('接线：preload 暴露 perfEnabled / perfFrame，UI 有帧探针', () => {
  assert.ok(preload.includes('perfEnabled:'));
  assert.ok(preload.includes('perfFrame:'));
  assert.ok(html.includes('function initPerfProbe'));
  assert.ok(html.includes('initPerfProbe()'));
});

check('P0-A：起始页动画隐藏即停，且缓存骨架不重复重建', () => {
  assert.ok(liquid.includes('S.host'));
  assert.ok(liquid.includes('host.hidden') || liquid.includes('host && S.host.hidden'));
  assert.ok(liquid.includes('resumeLiquid'));
  assert.ok(html.includes('startPageSig'));
  assert.ok(html.includes('resumeLiquid'));
});

check('P0-B：下载进度节流 + 面板渲染合并', () => {
  assert.ok(main.includes('lastEmitAt'));
  assert.ok(main.includes('DOWNLOAD_PROGRESS_MS'));
  assert.ok(html.includes('scheduleDownloadsRender'));
  assert.ok(html.includes('scheduleGrabberRender'));
});

check('P0-C：后台节流按标签可控，保留一键回退', () => {
  assert.ok(main.includes('OMNIBOX_KEEP_BACKGROUND'));
  assert.ok(main.includes('setBackgroundThrottling'));
  assert.ok(main.includes('shouldKeepAlive'));
  // 唯一的例外是启动探针：桌面不合成时 rAF 不回调，只有关节流才测得到首帧。
  // 但它必须被 OMNIBOX_STARTUP_PROBE 包住——普通浏览/带 perf 采样的浏览都不许关。
  const probeOnly =
    /if\s*\([^)]*OMNIBOX_STARTUP_PROBE[^)]*\)\s*\{[\s\S]{0,600}disable-background-timer-throttling/.test(
      main,
    );
  assert.ok(
    probeOnly,
    'disable-background-timer-throttling 只能出现在 OMNIBOX_STARTUP_PROBE 分支内',
  );
});

check('P1：图片请求跳过媒体嗅探，三道判定不动', () => {
  assert.ok(
    /details\.resourceType\s*!==\s*["']image["']\)\s*maybeRecordMedia\(details\)/.test(main),
    'onBeforeRequest 未对 image 跳过 maybeRecordMedia',
  );
  // 嗅探必须在去广告之前、三道判定之后仍全部保留（防止误删安全逻辑）
  const iSniff = main.indexOf('maybeRecordMedia(details)');
  const iPrivacy = main.indexOf('privacy?.beforeRequest(details)');
  const iAdblock = main.indexOf('adblock.match(details.url');
  assert.ok(iSniff > 0 && iPrivacy > iSniff && iAdblock > iPrivacy, '嗅探/隐私/去广告相对顺序被破坏');
});

check('P1 佐证：isSegmentUrl 序号正则确实覆盖图片，跳过嗅探非多余', () => {
  const stream = read('electron/grabber/stream.mjs');
  // isSegmentUrl 按 seg-N 序号判定，不含格式白名单——jpg/png 同样命中。
  assert.ok(/isSegmentUrl/.test(stream) && /seg-/.test(stream), '序号分片判定已变更，需复核跳过逻辑');
  const mediaExt = stream.match(/MEDIA_EXT\s*=\s*\/([^/]+)\//);
  assert.ok(mediaExt && !/\bjpe?g\b|\bpng\b|\bwebp\b/i.test(mediaExt[1]), 'isMediaFile 不应认图片为视频');
});

check('接线：perf:check 纳入 verify:all', () => {
  assert.ok(/name:\s*(['"])perf:check\1/.test(verify), 'verify:all 未纳入 perf:check');
});

console.log('');
console.log(`[perf] ${pass} 项通过 · ${failures.length} 项失败`);
if (failures.length) {
  console.log('[perf] 失败项：' + failures.join('、'));
  process.exit(1);
}
console.log('[perf] ALL_GREEN');
