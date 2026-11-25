import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DIAG_BUILD,
  buildReport,
  push,
  state,
  refreshNative,
  probeNative,
  runNavTest,
  settleNavTest,
} from './diagnostics-panel.mjs';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

function reset() {
  state.native = null;
  state.nativeError = '';
  state.imageProbes = [];
  state.nativeProbes = [];
  state.navTest = null;
  globalThis.window = undefined;
}

test('诊断构建号固定，且报告始终带构建号', () => {
  reset();
  assert.match(DIAG_BUILD, /^\d+\.\d+\.\d+-/);
  const report = buildReport();
  assert.ok(report.includes(`面板构建: ${DIAG_BUILD}`));
  assert.match(report, /Mini Browser 真机诊断报告/);
  assert.match(report, /门面构建: \(旧门面/);
});

test('原生事件回填导航测试状态，避免 12 秒看门狗误报', () => {
  reset();
  state.navTest = { phase: 'dispatched', url: 'https://www.baidu.com' };
  settleNavTest('native-loaded');
  assert.equal(state.navTest.phase, 'native-loaded', 'loading=false 应结算测试');
  // 迟到的事件不得覆盖已结算状态
  settleNavTest('native-fail', { code: -10 });
  assert.equal(state.navTest.phase, 'native-loaded');
  state.navTest = { phase: 'started' };
  settleNavTest('native-title');
  assert.equal(state.navTest.phase, 'started', '未 dispatched 时不得回填');
});

test('onLoading/onTitle/onFail 订阅均接入状态回填（静态锁死）', () => {
  const dir = dirname(fileURLToPath(import.meta.url));
  const src = readFileSync(join(dir, 'diagnostics-panel.mjs'), 'utf8');
  const block = src.slice(src.indexOf('const facade = window.omnibox'), src.indexOf("push('diag'"));
  assert.ok(block.includes('onFail?.') && block.includes('settleNavTest'), 'onFail 未回填');
  assert.ok(block.includes('onLoading?.') && block.includes('settleNavTest'), 'onLoading 未回填');
  assert.ok(block.includes('onTitle?.') && block.includes('settleNavTest'), 'onTitle 未回填');
});

test('push 的事件进入报告时间线，超过上限只保留最近 60 条', () => {
  reset();
  push('test', '第一条');
  for (let i = 0; i < 70; i++) push('test', '第' + (i + 2) + '条');
  const report = buildReport();
  assert.ok(report.includes('第一条') === false, '旧事件应被环形缓冲淘汰');
  assert.ok(report.includes('第71条'), '最新事件必须保留');
  assert.match(report, /JS 事件时间线/);
});

test('refreshNative 读取原生环境 + 真实错误缓冲', async () => {
  reset();
  const native = {
    ok: true,
    appVersion: '0.1.2-diag',
    appVersionCode: 3,
    webviewPackage: 'com.google.android.webview',
    webviewVersion: '120.0.6099.144',
    network: 'WIFI',
    online: true,
    androidSdk: 33,
    events: [
      { t: '10:00:01.000', phase: 'loadUrl', url: 'https://www.baidu.com' },
      {
        t: '10:00:02.100',
        phase: 'ERROR',
        code: -1,
        desc: 'ERROR_IO',
        url: 'https://www.baidu.com',
      },
    ],
  };
  const calls = [];
  globalThis.window = {
    Capacitor: {
      Plugins: {
        MiniBrowser: {
          getDiagnostics: async (a) => {
            calls.push(['getDiagnostics', a]);
            return native;
          },
        },
      },
    },
  };
  const got = await refreshNative();
  assert.equal(got, native);
  assert.deepEqual(calls[0], ['getDiagnostics', {}]);
  const report = buildReport();
  assert.match(report, /WebView=120\.0\.6099\.144/);
  assert.match(report, /ERROR code=-1/);
  assert.match(report, /ERROR_IO/);
});

test('桥不可用时报告明确指出 BRIDGE_UNAVAILABLE', async () => {
  reset();
  await refreshNative();
  assert.match(state.nativeError, /BRIDGE_UNAVAILABLE/);
  assert.match(buildReport(), /原生诊断不可用/);
});

test('probeNative 记录原生 HTTP 探测结果', async () => {
  reset();
  globalThis.window = {
    Capacitor: {
      Plugins: {
        MiniBrowser: {
          probeUrl: async ({ url }) =>
            url.includes('baidu')
              ? { ok: true, status: 200, ms: 321 }
              : { ok: false, status: -1, ms: 7000, error: 'java.net.SocketTimeoutException' },
        },
      },
    },
  };
  const out = await probeNative(['https://www.baidu.com', 'https://bad.example']);
  assert.equal(out[0].result, 'HTTP_200');
  assert.equal(out[1].result, 'FAIL');
  assert.match(buildReport(), /HTTP_200 321ms/);
  assert.match(buildReport(), /SocketTimeoutException/);
});

test('runNavTest 走与 app.js 相同的 ensure→activate→navigate 链路', async () => {
  reset();
  const calls = [];
  const omnibox = {
    ensure: async (...a) => {
      calls.push(['ensure', ...a]);
    },
    activate: async (...a) => {
      calls.push(['activate', ...a]);
    },
    navigate: async (...a) => {
      calls.push(['navigate', ...a]);
    },
  };
  globalThis.window = { omnibox };
  const result = await runNavTest('https://m.bilibili.com');
  assert.equal(result.phase, 'dispatched');
  assert.deepEqual(
    calls.map((c) => c[0]),
    ['ensure', 'activate', 'navigate'],
  );
  assert.equal(calls[0][1], result.tabId);
  assert.equal(calls[2][2], 'https://m.bilibili.com');
  assert.match(buildReport(), /导航测试/);
});
