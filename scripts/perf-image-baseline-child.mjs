/**
 * 图片渲染基线采集 · Electron 子进程
 *
 * 加载真实站点，用真实的 createPerfCollector 采集 Performance API 的 images 聚合。
 * 口径：真机加载回读（PerformanceResourceTiming），不是真人点击体验。
 * 隔离：全新 userData + 独立 partition，不碰用户真实浏览器数据/缓存/登录态。
 *
 * 冷/热两轮：同一分区连续 loadURL 同一 URL，第二轮期望命中磁盘缓存
 * （cacheHit 上升、bytes 下降）——这正是 P0 基线的核心对照。
 */
import { BrowserWindow, app, session } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const URL_TARGET = process.env.IMG_URL || 'https://news.qq.com';
const UD = process.env.IMG_UD;
const LABEL = process.env.IMG_LABEL || 'baseline';
const EV = path.join(UD, 'image-baseline-evidence.json');
const CHROME_MAJOR = '140';
const CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  `(KHTML, like Gecko) Chrome/${CHROME_MAJOR}.0.0.0 Safari/537.36`;
const log = (m) => console.log('[img-base] ' + m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// P3 观测：纯读 Performance 资源条目，按 host 聚合图片请求。不用正则（避开转义坑），
// 图片判定 = initiatorType==='img' 或 pathname 以图片扩展名结尾。零副作用、不改页面 DOM。
const HOST_SCRIPT = `(() => {
  const exts = ['.png','.jpg','.jpeg','.gif','.webp','.avif','.bmp','.ico','.svg'];
  const isImg = (r) => {
    if (r.initiatorType === 'img') return true;
    try { const p = new URL(r.name).pathname.toLowerCase(); return exts.some(e => p.endsWith(e)); }
    catch { return false; }
  };
  const byHost = {};
  for (const r of performance.getEntriesByType('resource')) {
    if (!isImg(r)) continue;
    let h = '?'; try { h = new URL(r.name).host; } catch {}
    const e = byHost[h] || (byHost[h] = { count: 0, bytes: 0, hit: 0, opaque: 0 });
    e.count += 1;
    e.bytes += r.transferSize || 0;
    if ((r.transferSize || 0) === 0 && (r.encodedBodySize || 0) > 0) e.hit += 1;
    if ((r.transferSize || 0) === 0 && (r.encodedBodySize || 0) === 0 && (r.decodedBodySize || 0) === 0) e.opaque += 1;
  }
  return Object.entries(byHost).map(([host, v]) => ({ host, ...v })).sort((a, b) => b.count - a.count).slice(0, 15);
})()`;
const evidence = {
  at: new Date().toISOString(),
  url: URL_TARGET,
  label: LABEL,
  ua: CHROME_UA,
  note: '真机加载回读 PerformanceResourceTiming；后台窗口无 CSS 动画依赖；非真人体验',
};

async function main() {
  const ROOT_DIR = path.join(process.cwd());
  // 用与真实视图一致的分区语义；全新 userData 保证冷启动态
  const PART = 'persist:img-baseline';
  const ses = session.fromPartition(PART);
  ses.setUserAgent(CHROME_UA);

  const win = new BrowserWindow({
    width: 1366,
    height: 768,
    show: false,
    webPreferences: {
      partition: PART,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false,
    },
  });
  const wc = win.webContents;
  wc.setUserAgent(CHROME_UA);

  const collectorMod = await import(pathToFileURL(path.join(ROOT_DIR, 'electron', 'perf', 'collector.mjs')).href);
  const collector = collectorMod.createPerfCollector({
    userDataDir: UD,
    env: { OMNIBOX_PERF: '1', OMNIBOX_PERF_DIR: UD, OMNIBOX_PERF_LABEL: LABEL },
    label: LABEL,
  });
  if (!collector.enabled) throw new Error('collector 未启用');

  const navSample = async (round) => {
    const tabId = 'img-' + round;
    collector.beginNav(tabId, URL_TARGET);
    if (round === 1) await wc.loadURL(URL_TARGET);
    else await wc.reload();

    // 等页面 complete + 图片数稳定（最多 ~10s）
    let last = -1;
    let stable = 0;
    let ready = { state: '', imgs: 0, complete: 0 };
    for (let i = 0; i < 40; i += 1) {
      await sleep(250);
      try {
        ready = await wc.executeJavaScript(`(() => {
          const imgs = [...document.images];
          return {
            state: document.readyState,
            imgs: imgs.length,
            complete: imgs.filter(im => im.complete && im.naturalWidth > 0).length,
            title: document.title,
          };
        })()`);
      } catch (e) {
        ready.evalError = String(e?.message || e).slice(0, 160);
      }
      if (ready.state === 'complete') {
        if (ready.imgs === last) stable += 1;
        else stable = 0;
        last = ready.imgs;
        if (stable >= 3 && ready.imgs > 0) break;
      }
    }
    // 手动采集：确保图片稳定后才读 Performance API
    await collector.finishNav(wc, tabId);
    // P3 观测：读 host 分布（独立于 collector，不改生产采集逻辑）
    let imgHosts = [];
    try {
      imgHosts = await wc.executeJavaScript(HOST_SCRIPT);
    } catch (e) {
      log('host 读回失败：' + String(e?.message || e).slice(0, 120));
    }
    return { ready, imgHosts };
  };

  const rounds = [];
  rounds.push({ round: 1, phase: 'cold', ...(await navSample(1)) });
  await sleep(400);
  rounds.push({ round: 2, phase: 'warm', ...(await navSample(2)) });
  evidence.roundsMeta = rounds;

  const navFile = path.join(UD, 'perf', 'nav.jsonl');
  if (fs.existsSync(navFile)) {
    const rows = fs
      .readFileSync(navFile, 'utf8')
      .split(/\r?\n/)
      .filter((l) => l.trim())
      .map((l) => {
        try {
          return JSON.parse(l);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
    evidence.nav = rows.map((r) => ({
      wall: r.wall,
      ttfb: r.ttfb,
      dcl: r.dcl,
      load: r.load,
      resourceCount: r.resourceCount,
      host: r.host,
      detailOk: r.detailOk,
      images: r.images,
    }));
  }
  evidence.collectorDir = collector.dir();
  evidence.allPass =
    !!evidence.nav &&
    evidence.nav.length >= 2 &&
    evidence.nav.every((r) => r.detailOk && r.images && r.images.count > 0);
  fs.writeFileSync(EV, JSON.stringify(evidence, null, 2));
  log('结论：' + (evidence.allPass ? 'ALL PASS' : 'FAIL'));
  for (const r of evidence.nav || []) {
    log(`  ${r.host} images=${r.images?.count} bytes=${r.images?.bytes} hit=${r.images?.cacheHit} opaque=${r.images?.opaque} max=${Math.round(r.images?.max || 0)}ms`);
  }
  app.quit();
}

app.whenReady().then(() => {
  main().catch((e) => {
    console.error('[img-base] 失败：' + (e?.stack || e));
    try {
      fs.writeFileSync(EV, JSON.stringify({ ...evidence, fatal: String(e?.stack || e), allPass: false }, null, 2));
    } catch {}
    app.quit();
    process.exitCode = 1;
  });
});
