/**
 * Electron 侧指纹采集（自包含）：起本地探针页 → 加载 → 主进程采集指纹 → 落盘。
 *
 * 复刻项目真实环境：
 *   - webPreferences 与项目一致（sandbox / contextIsolation / 无 nodeIntegration）
 *   - mode=injected 时走 engine.mjs 的注入路径：
 *     debugger.attach("1.3") + Page.addScriptToEvaluateOnNewDocument(项目 inject.cjs)
 *
 * 用法：electron scripts/probe-electron.cjs [injected|raw]
 */
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { pathToFileURL } = require('node:url');

const MODE = ['raw', 'nofp', 'injected'].includes(process.argv[2]) ? process.argv[2] : 'injected';
const ROOT = path.join(__dirname, '..');
const OUT_DIR = path.join(ROOT, '.tmp', 'fplab');
fs.mkdirSync(OUT_DIR, { recursive: true });
const PORT = 8791 + (MODE === 'raw' ? 1 : 0);

/**
 * 采集代码：与 Chrome 侧共用同一份文件，保证口径一致。
 *
 * 采集脚本本身是一个**立即调用的 IIFE**（末尾是 `})();`），因此它就是表达式。
 * 注意两点：
 *   1. 末尾的分号必须去掉 —— `})();` 后面直接接 `.then(...)` 是非法语法；
 *   2. 不能用模板字面量拼接 —— 采集脚本内部含有 ${...}，会被提前求值。
 */
const COLLECT = fs
  .readFileSync(path.join(ROOT, 'scripts', 'fingerprint-collect.js'), 'utf8')
  .replace(/^\/\*[\s\S]*?\*\/\s*/, '')
  .trim()
  .replace(/;\s*$/, '');

const LOG = path.join(OUT_DIR, 'electron-trace.log');
function trace(msg) {
  try {
    fs.appendFileSync(LOG, msg + '\n', 'utf8');
  } catch {}
  console.log(msg);
}

process.on('uncaughtException', (e) => {
  trace('UNCAUGHT: ' + ((e && e.stack) || e));
  try {
    fs.writeFileSync(path.join(OUT_DIR, 'electron-err.txt'), String((e && e.stack) || e), 'utf8');
  } catch {}
  try {
    app.exit(1);
  } catch {
    process.exit(1);
  }
});
process.on('exit', (code) => {
  trace('process exit code=' + code);
});

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>fplab</title></head>
<body><h1>fingerprint lab</h1><p>collector</p></body></html>`;

app
  .whenReady()
  .then(async () => {
    trace('app ready, mode=' + MODE);
    const server = http.createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(PAGE);
    });
    await new Promise((r) => server.listen(PORT, '127.0.0.1', r));

    const win = new BrowserWindow({
      width: 1280,
      height: 800,
      show: false,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    });

    // 复刻项目修复后的 UA 覆盖（electron/main.mjs 的 CHROME_UA + wc.setUserAgent）——
    // session.setUserAgent 只改请求头，页面里仍带 Electron，必须落到 webContents 层。
    {
      const chromeMajor =
        parseInt(String(process.versions.chrome || '').split('.')[0] || '156', 10) || 156;
      const ua =
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
        `(KHTML, like Gecko) Chrome/${chromeMajor}.0.0.0 Safari/537.36`;
      win.webContents.session.setUserAgent(ua);
      win.webContents.setUserAgent(ua);
      trace('UA overridden to ' + ua);
    }

    trace('loading url (first)...');
    // 用一个「验证友好宿主」域名才能命中 GENTLE 温和模式。
    // 本地探针用 Host 头无法改 location.hostname，因此这里直接改注入配置的
    // verificationFriendlyHosts，把 127.0.0.1 列为友好站点。
    await win.loadURL(`http://127.0.0.1:${PORT}/`);
    trace('first url loaded');

    if (MODE === 'injected' || MODE === 'nofp') {
      trace('building main world source...');
      const { buildMainWorldSource } = require(
        path.join(ROOT, 'electron', 'privacy', 'inject.cjs'),
      );
      trace('inject.cjs loaded');
      // 注意：必须用 pathToFileURL —— 中文路径直接拼 "file:///" 不会被正确编码，
      // 动态 import 会挂住不返回。
      const pol = await import(
        pathToFileURL(path.join(ROOT, 'electron', 'privacy', 'policy.mjs')).href
      );
      trace('policy.mjs loaded');
      const base = {
        ...pol.LEVEL_PRESETS.hardened,
        trackerHosts: pol.TRACKER_HOSTS,
        trackerPathSources: pol.TRACKER_PATH_RES.map((r) => r.source),
        verificationHosts: pol.VERIFICATION_HOSTS,
        // 把 127.0.0.1 也列为友好站点，这样本地探针页能命中 GENTLE 温和模式，
        // 用来验证「验证友好站点」这条路径下的实际指纹表现。
        verificationFriendlyHosts: pol.DEFAULT_VERIFICATION_FRIENDLY_HOSTS.concat(['127.0.0.1']),
        profile: {
          cores: 8,
          memory: 8,
          screenWidth: 1920,
          screenHeight: 1080,
          availHeight: 1040,
          devicePixelRatio: 1,
          doNotTrack: '1',
          gpc: true,
        },
      };
      // nofp：把所有会改写指纹的开关全关，只留外发拦截，用于隔离「注入脚本改坏了多少」
      const cfg =
        MODE === 'nofp'
          ? {
              ...base,
              antiFingerprint: false,
              blockTrackers: false,
              blockCrossSitePosts: false,
              blockThirdPartySubresources: false,
              blockWebrtcLocalIp: false,
              denySensitivePermissions: false,
            }
          : base;
      const src = buildMainWorldSource(cfg);
      trace('buildMainWorldSource done, len=' + src.length);
      const dbg = win.webContents.debugger;
      trace('attaching debugger...');
      dbg.attach('1.3');
      trace('debugger attached');
      await dbg.sendCommand('Page.enable');
      trace('Page.enable done');
      await dbg.sendCommand('Page.addScriptToEvaluateOnNewDocument', {
        source: src,
        runImmediately: true,
      });
      trace('inject done');
      // 重新导航，让注入脚本在真实文档上执行
      await win.loadURL(`http://127.0.0.1:${PORT}/?n=2`);
      trace('second url loaded');
    }

    // 不在页面里 POST 回传（注入脚本会包装 fetch，POST 可能被自身拦截）；
    // 直接在主进程 executeJavaScript 采集，结果由主进程写盘。
    // 注意：Electron 的 executeJavaScript 不能直接返回复杂对象（会报
    // "An object could not be cloned"），必须在页面里先 JSON.stringify。
    let data = null;
    for (let i = 0; i < 30; i++) {
      await new Promise((r) => setTimeout(r, 500));
      try {
        const raw = await win.webContents.executeJavaScript(
          `${COLLECT}.then(v => JSON.stringify(v))`,
        );
        data = typeof raw === 'string' ? JSON.parse(raw) : raw;
      } catch (e) {
        data = { collectError: String((e && e.message) || e) };
      }
      if (data && data.ua) break;
    }
    fs.writeFileSync(
      path.join(OUT_DIR, `electron-${MODE}.json`),
      JSON.stringify(data, null, 2),
      'utf8',
    );
    try {
      server.close();
    } catch {}
    app.exit(data && data.ua ? 0 : 2);
  })
  .catch((e) => {
    try {
      fs.writeFileSync(path.join(OUT_DIR, 'electron-err.txt'), String(e.stack || e), 'utf8');
    } catch {}
    app.exit(1);
  });
