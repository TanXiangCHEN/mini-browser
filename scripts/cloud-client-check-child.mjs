/**
 * 云更新源真机探针 · Electron 子进程
 *
 * 在隔离 userData（清空态）下调用真实 update-center 的 checkUpdate（经 IPC handler 捕获），
 * 验证客户端能从阿里云 http 源读到清单、正确解析 installerUrl、正确判定新版本。
 *
 * 安全：只调用 update:check / update:source-set / update:source-get 三个只读或配置类 handler。
 *       绝不调用 update:apply —— 那个会下载并 /S 静默安装 exe。
 */
import { app, ipcMain } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import http from 'node:http';

const UD = process.env.CC_UD;
const REMOTE = process.env.CC_URL || 'http://101.201.211.182:8443/latest.json';
const EV = path.join(UD, 'cloud-client-evidence.json');
const log = (m) => console.log('[cloud-client] ' + m);
const evidence = { at: new Date().toISOString(), remote: REMOTE, ud: UD, checks: {} };

app.setPath('userData', UD);

async function main() {
  // 捕获 registerUpdateIpc 注册的 handler，直接调用真实逻辑；无 assertTrustedSender → guard 放行
  const handlers = {};
  const orig = ipcMain.handle.bind(ipcMain);
  ipcMain.handle = (ch, fn) => {
    handlers[ch] = fn;
    return orig(ch, fn);
  };
  const uc = await import('../electron/update-center.mjs');
  uc.registerUpdateIpc();

  // 场景1：阿里云真实源
  await handlers['update:source-set'](null, { url: REMOTE });
  const got = await handlers['update:source-get'](null);
  const info = await handlers['update:check'](null);
  evidence.scenario1 = {
    sourceSet: got,
    source: info.source,
    current: info.current,
    latest: info.latest,
    error: info.error,
    updateAvailable: info.updateAvailable,
    manifestPath: info.manifestPath,
    managedByStore: info.managedByStore,
    sourceDrift: info.sourceDrift,
  };
  evidence.checks.sourceApplied = got === REMOTE;
  evidence.checks.remoteReadOk = info.error === null && !!info.latest;
  evidence.checks.isRemoteManifest = info.manifestPath === '';
  evidence.checks.fieldsComplete = !!(
    info.latest &&
    info.latest.buildSeq > 0 &&
    info.latest.version &&
    info.latest.sha256 &&
    info.latest.size > 0
  );
  evidence.checks.installerUrlOk = !!(
    info.latest &&
    /^http:\/\/101\.201\.211\.182:8443\/installers\/.+\.exe$/i.test(info.latest.installerUrl)
  );
  evidence.checks.notStoreManaged = info.managedByStore === false;
  evidence.checks.sameVersionNoUpdate = info.updateAvailable === false;

  // 场景2：本地受控 server 提供 buildSeq=999，验证「发现新版本」判定（不下载、不安装）
  const fakeLatest = {
    app: 'omnibox-queryparser',
    buildSeq: 999,
    version: '0.1.999',
    channel: 'stable',
    installerFile: 'x.exe',
    installerUrl: REMOTE.replace('latest.json', 'installers/x.exe'),
    sha256: 'deadbeef',
    size: 123,
    target: 'nsis',
  };
  const srv = http.createServer((req, res) => {
    if (req.url.startsWith('/latest.json')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(fakeLatest));
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  await handlers['update:source-set'](null, { url: `http://127.0.0.1:${port}/latest.json` });
  const info2 = await handlers['update:check'](null);
  evidence.scenario2 = {
    source: info2.source,
    latest: info2.latest,
    error: info2.error,
    updateAvailable: info2.updateAvailable,
  };
  evidence.checks.newVersionDetected =
    info2.error === null &&
    info2.updateAvailable === true &&
    !!info2.latest &&
    info2.latest.buildSeq === 999;
  await new Promise((r) => srv.close(r));

  evidence.allPass = Object.values(evidence.checks).every(Boolean);
  fs.writeFileSync(EV, JSON.stringify(evidence, null, 2));
  log('结论：' + (evidence.allPass ? 'ALL PASS' : 'FAIL') + ' ' + JSON.stringify(evidence.checks));
  app.quit();
}

app.whenReady().then(() =>
  main().catch((e) => {
    evidence.fatal = String((e && e.stack) || e);
    evidence.allPass = false;
    fs.writeFileSync(EV, JSON.stringify(evidence, null, 2));
    console.error('[cloud-client] 失败：' + evidence.fatal);
    app.quit();
    process.exitCode = 1;
  }),
);
