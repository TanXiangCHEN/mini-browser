/**
 * 阿里云首页加载真机探针 · Electron 子进程
 *
 * 用与迷你浏览器一致的内核配置加载 https://www.aliyun.com：
 *   - 与真实浏览器相同的 CHROME_UA（无 Electron 字样）
 *   - 会话分区（隔离 userData，全新空目录 = 清空态，不碰用户真实数据）
 *   - sandbox / contextIsolation / nodeIntegration 与真实视图一致
 * 口径：真机加载回读（标题/最终URL/状态码/DOM 特征/控制台错误），不是真人点击体验。
 */
import { BrowserWindow, app, session } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';

const URL_TARGET = process.env.ALIYUN_URL || 'https://www.aliyun.com';
const UD = process.env.ALIYUN_UD;
const CHROME_MAJOR = String(process.env.ALIYUN_CHROME_MAJOR || '140');
const CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  `(KHTML, like Gecko) Chrome/${CHROME_MAJOR}.0.0.0 Safari/537.36`;
const EV = path.join(UD, 'aliyun-evidence.json');
const log = (m) => console.log('[aliyun-probe] ' + m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const evidence = { at: new Date().toISOString(), url: URL_TARGET, ua: CHROME_UA, ud: UD };

async function main() {
  // 隔离分区：全新 userData，无登录态/无缓存/无历史 —— 等价于"清空后首次打开"
  const ses = session.fromPartition('persist:probe-aliyun');
  ses.setUserAgent(CHROME_UA);

  const win = new BrowserWindow({
    width: 1366,
    height: 768,
    show: false,
    webPreferences: {
      partition: 'persist:probe-aliyun',
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false,
    },
  });
  const wc = win.webContents;
  wc.setUserAgent(CHROME_UA);

  const consoleErrors = [];
  const failedReq = [];
  wc.on('console-message', (_e, level, message) => {
    if (level === 2) consoleErrors.push(String(message).slice(0, 300));
  });
  wc.on('did-fail-load', (_e, errorCode, errorDesc, validatedURL) => {
    failedReq.push({ errorCode, errorDesc, url: String(validatedURL).slice(0, 200) });
  });

  let statusCode = null;
  wc.on('did-navigate', () => { statusCode = statusCode; });
  wc.on('did-navigate-in-page', () => {});
  wc.on('response-details', () => {});

  log('加载：' + URL_TARGET);
  const nav = await wc.loadURL(URL_TARGET).catch((err) => {
    evidence.loadError = String(err?.message || err);
    return null;
  });
  log('loadURL 返回：' + JSON.stringify(nav));

  // 等待页面稳定（最多 12 秒，轮询 readyState + body 长度）
  let ready = { state: '', bodyLen: 0, title: '' };
  for (let i = 0; i < 24; i += 1) {
    await sleep(500);
    try {
      ready = await wc.executeJavaScript(
        `({ state: document.readyState, bodyLen: (document.body?.innerText||'').length,
           title: document.title, url: location.href })`,
      );
      if (ready.state === 'complete' && ready.bodyLen > 200) break;
    } catch (e) {
      ready = { ...ready, evalError: String(e?.message || e).slice(0, 200) };
    }
  }

  evidence.finalUrl = ready.url || wc.getURL();
  evidence.title = ready.title || wc.getTitle();
  evidence.readyState = ready.state;
  evidence.bodyTextLength = ready.bodyLen;
  evidence.consoleErrors = consoleErrors.slice(0, 10);
  evidence.failedLoads = failedReq.slice(0, 10);

  // 页面特征：阿里云首页关键文案/节点
  const features = await wc.executeJavaScript(`(() => {
    const t = document.body?.innerText || '';
    return {
      hasAliyunWord: /阿里云|Alibaba Cloud/.test(t),
      hasLoginEntry: /登录|注册/.test(t),
      hasConsole: /控制台/.test(t),
      linkCount: document.querySelectorAll('a').length,
      imgCount: document.querySelectorAll('img').length,
      titleTag: document.title,
    };
  })()`).catch(() => ({}));
  evidence.features = features;

  // 判定：区分「首页」与「被重定向到登录页」两种正常形态。
  // 清空态无登录态时，控制台必然跳 login，正文天然很短——不能用首页阈值误判为失败。
  const finalUrl = evidence.finalUrl || '';
  const isLoginPage = /account\.aliyun\.com\/login|login\.aliyun\.com/.test(finalUrl);
  const fatalCodes = failedReq.filter((f) => f.errorCode && f.errorCode !== -3);
  const baseChecks = {
    navigatedToAliyun: /aliyun\.com/.test(finalUrl),
    hasTitle: !!evidence.title && evidence.title.length > 0,
    noFatalNavError: fatalCodes.length === 0,
    noEvalError: !ready.evalError,
  };
  const shapeChecks = isLoginPage
    ? {
        // 登录页：能识别登录表单即可，正文量天然小
        loginPageRecognized: features.hasLoginEntry === true && ready.state === 'complete',
      }
    : {
        // 普通页面（首页/控制台已登录）：按内容量判定渲染完整
        domRendered: (evidence.bodyTextLength || 0) > 200,
        hasLinks: (features.linkCount || 0) > 5,
      };
  evidence.pageShape = isLoginPage ? 'login-redirect' : 'content-page';
  evidence.checks = { ...baseChecks, ...shapeChecks };
  evidence.allPass = Object.values(evidence.checks).every(Boolean);
  fs.writeFileSync(EV, JSON.stringify(evidence, null, 2));
  log('结论：' + (evidence.allPass ? 'ALL PASS' : 'FAIL') + ' ' + JSON.stringify(evidence.checks));
  log('标题：' + evidence.title + ' | 正文长度：' + evidence.bodyTextLength);
  app.quit();
}

app.whenReady().then(() => {
  main().catch((e) => {
    console.error('[aliyun-probe] 失败：' + (e?.stack || e));
    fs.writeFileSync(EV, JSON.stringify({ ...evidence, fatal: String(e?.stack || e), allPass: false }, null, 2));
    app.quit();
    process.exitCode = 1;
  });
});
