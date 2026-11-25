import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFacade, MEDIA_PARAM_CONTRACT, NATIVE_EVENT_MAP } from './omnibox-shim.mjs';

const dir = path.dirname(fileURLToPath(import.meta.url));
const javaDir = path.join(
  dir,
  '..',
  'android-stage0',
  'MiniBrowser-Android',
  'android',
  'app',
  'src',
  'main',
  'java',
  'app',
  'minibrowser',
  'stage0',
);

/** Capacitor 桥替身：记录调用 + 支持 addListener。 */
function mediaBridge() {
  const calls = [];
  const listeners = new Map();
  const bridge = {};
  for (const spec of Object.values(MEDIA_PARAM_CONTRACT)) {
    bridge[spec.native] = (payload) => {
      calls.push({ method: spec.native, payload });
      return Promise.resolve({ ok: true, enabled: payload.enabled, candidates: [], items: [] });
    };
  }
  bridge.addListener = (evt, cb) => {
    if (!listeners.has(evt)) listeners.set(evt, []);
    listeners.get(evt).push(cb);
    return Promise.resolve({ remove: () => {} });
  };
  const fire = (evt, payload) => (listeners.get(evt) || []).forEach((cb) => cb(payload));
  return { bridge, calls, fire, listeners };
}

test('媒体契约表：每个通道都有 native 方法与适配器', () => {
  for (const [channel, spec] of Object.entries(MEDIA_PARAM_CONTRACT)) {
    assert.equal(typeof spec.native, 'string', `${channel}.native 缺失`);
    assert.equal(typeof spec.adapt, 'function', `${channel}.adapt 缺失`);
    assert.ok(Array.isArray(spec.toGetter), `${channel}.toGetter 缺失`);
  }
});

test('saveMedia 下发命名对象，url/kind/filename 与 Java getter 对齐', async () => {
  const { bridge, calls } = mediaBridge();
  const { facade } = createFacade({ capacitorBridge: bridge });
  const r = await facade.saveMedia('https://img.test/a.jpg', 'image', 'a.jpg');
  assert.equal(r.ok, true);
  const p = calls.find((c) => c.method === 'saveMedia').payload;
  assert.equal(Array.isArray(p), false, '不得下发数组');
  assert.equal(p.url, 'https://img.test/a.jpg');
  assert.equal(p.kind, 'image');
  assert.equal(p.filename, 'a.jpg');
});

test('saveMedia 缺省 kind 为 image，filename 为空字符串', async () => {
  const { bridge, calls } = mediaBridge();
  const { facade } = createFacade({ capacitorBridge: bridge });
  await facade.saveMedia('https://v.test/x.mp4');
  const p = calls.find((c) => c.method === 'saveMedia').payload;
  assert.equal(p.kind, 'image');
  assert.equal(p.filename, '');
});

test('downloadControl 下发 act/path，不把 id 误当 path', async () => {
  const { bridge, calls } = mediaBridge();
  const { facade } = createFacade({ capacitorBridge: bridge });
  await facade.downloadControl('open', 'dl-42', { path: '/sdcard/Download/a.jpg' });
  const p = calls.find((c) => c.method === 'downloadControl').payload;
  assert.equal(p.act, 'open');
  assert.equal(p.path, '/sdcard/Download/a.jpg');
  assert.equal('id' in p, false, 'id 不应下发为命名 key');
});

test('grabberSetEnabled 下发布尔 enabled', async () => {
  const { bridge, calls } = mediaBridge();
  const { facade } = createFacade({ capacitorBridge: bridge });
  await facade.grabberSetEnabled(true);
  await facade.grabberSetEnabled(false);
  const ps = calls.filter((c) => c.method === 'grabberSetEnabled').map((c) => c.payload);
  assert.deepEqual(ps, [{ enabled: true }, { enabled: false }]);
});

test('原生 grabberItem 事件转发到 app.js 的 onGrabberItem 回调', async () => {
  const { bridge, fire } = mediaBridge();
  const { facade } = createFacade({ capacitorBridge: bridge });
  let received = null;
  facade.onGrabberItem((d) => {
    received = d;
  });
  // 等 addListener 的 Promise 微任务完成
  await Promise.resolve();
  fire('grabberItem', { id: 'cand-1', state: 'candidate', kind: 'image' });
  assert.ok(received, 'onGrabberItem 未收到事件');
  assert.equal(received.id, 'cand-1');
  assert.equal(received.state, 'candidate');
});

test('事件映射表覆盖 app.js 拷贝/下载面板所需的 4 个通道', () => {
  assert.equal(NATIVE_EVENT_MAP.grabberItem, 'onGrabberItem');
  assert.equal(NATIVE_EVENT_MAP.grabberState, 'onGrabberState');
  assert.equal(NATIVE_EVENT_MAP.grabberToast, 'onGrabberToast');
  assert.equal(NATIVE_EVENT_MAP.download, 'onDownload');
  for (const ui of Object.values(NATIVE_EVENT_MAP)) {
    assert.ok(ui.startsWith('on'), `${ui} 不是订阅通道`);
  }
});

test('Java 侧媒体桥接方法均已实现（@PluginMethod 存在性静态检查）', () => {
  if (!fs.existsSync(javaDir)) return;
  const plugin = fs.readFileSync(path.join(javaDir, 'MiniBrowserPlugin.java'), 'utf8');
  const downloader = fs.readFileSync(path.join(javaDir, 'MediaDownloader.java'), 'utf8');
  for (const spec of Object.values(MEDIA_PARAM_CONTRACT)) {
    assert.ok(
      new RegExp(`@PluginMethod\\s+public void ${spec.native}\\s*\\(`).test(plugin),
      `Java 缺少 @PluginMethod ${spec.native}`,
    );
  }
  assert.ok(/class MediaDownloader/.test(downloader), 'MediaDownloader 未定义');
  assert.ok(/HttpURLConnection/.test(downloader), '未使用自建 HTTP 下载器');
});

test('content_probe.js 嗅探图片与视频（非仅 B 站流媒体）', () => {
  const probePath = path.join(
    dir,
    '..',
    'android-stage0',
    'MiniBrowser-Android',
    'www',
    'native',
    'content_probe.js',
  );
  if (!fs.existsSync(probePath)) return;
  const src = fs.readFileSync(probePath, 'utf8');
  assert.ok(/img,video,source/.test(src), '探针未嗅探 img/video/source 元素');
  assert.ok(/jpe\?g\|png/.test(src), '探针未识别图片扩展名');
  assert.ok(/type: "media"/.test(src), '探针未上报 media 类型');
});

test('0.1.12 拷贝栏：注入投放区、候选列表、显示隐藏、拖动与保存通道', () => {
  const probePath = path.join(
    dir,
    '..',
    'android-stage0',
    'MiniBrowser-Android',
    'www',
    'native',
    'content_probe.js',
  );
  if (!fs.existsSync(probePath)) return;
  const src = fs.readFileSync(probePath, 'utf8');
  assert.ok(/__mbCopyBarRoot/.test(src), '未挂载拷贝栏根节点');
  assert.ok(/dragover[\s\S]*?preventDefault/.test(src), '投放区未接管 dragover');
  assert.ok(/addEventListener\('drop'/.test(src), '投放区未监听 drop');
  assert.ok(/type: 'save'/.test(src), '拷贝栏未走 save 保存通道');
  assert.ok(/barState\.minimized/.test(src), '缺少隐藏 / 显示状态');
  assert.ok(/__mbCopyBarMini/.test(src), '隐藏后未留还原入口');
  assert.ok(/pointermove[\s\S]*?barState\.x/.test(src), '拷贝栏不支持拖动换位');
  assert.ok(/barVersion: BAR_VERSION/.test(src), '未暴露拷贝栏版本供诊断');
  assert.ok(/updateChip\(\)/.test(src), '候选数变化未同步到悬浮 chip');
  assert.ok(
    /barMounted: !!document\.getElementById\('__mbCopyBarRoot'\)/.test(src),
    'media 消息未回报拷贝栏挂载状态',
  );
  // display 不能写进 cssText 带 !important，否则 style.display 切换会被盖掉。
  assert.ok(!/display:none!important/.test(src), 'display 被 !important 锁死，显示隐藏会失效');
});

test('0.1.14 拷贝栏默认左上角：避开系统返回键，且旧版右下角坐标要迁移', () => {
  const probePath = path.join(
    dir,
    '..',
    'android-stage0',
    'MiniBrowser-Android',
    'www',
    'native',
    'content_probe.js',
  );
  if (!fs.existsSync(probePath)) return;
  const src = fs.readFileSync(probePath, 'utf8');
  const rootLine = src.split('\n').find((l) => l.includes("root = el('div'"));
  assert.ok(
    rootLine && /left:10px!important;top:12px!important/.test(rootLine),
    '拷贝栏根节点未默认左上角',
  );
  assert.ok(rootLine && !/right:10px|bottom:12px/.test(rootLine), '根节点仍带右下角定位');
  const miniLine = src.split('\n').find((l) => l.includes("const mini = el('div'"));
  assert.ok(
    miniLine && /left:10px!important;top:12px!important/.test(miniLine),
    '收起圆标未默认左上角',
  );
  const chipLine = src.split('\n').find((l) => l.includes('chipEl = el('));
  assert.ok(chipLine && /align-self:flex-start!important/.test(chipLine), 'chip 未左对齐');
  const chipIdx = src.indexOf('root.appendChild(chipEl)');
  const panelIdx = src.indexOf('root.appendChild(panelEl)');
  assert.ok(chipIdx >= 0 && panelIdx > chipIdx, '面板未在 chip 之后，未向下展开');
  assert.ok(
    /saved\.v !== BAR_VERSION[\s\S]{0,90}saved\.x = null; saved\.y = null/.test(src),
    'v1 右下角坐标未迁移，老用户升级后仍在右下角',
  );
});

test('0.1.15 三处拖动把柄：小条、面板标题栏、收起圆标', () => {
  const probePath = path.join(
    dir,
    '..',
    'android-stage0',
    'MiniBrowser-Android',
    'www',
    'native',
    'content_probe.js',
  );
  if (!fs.existsSync(probePath)) return;
  const src = fs.readFileSync(probePath, 'utf8');
  assert.ok(/const attachDrag = \(handle, target, onTap\)/.test(src), '缺少通用拖动函数');
  assert.ok(/attachDrag\(chipEl, root,/.test(src), '小条未绑定拖动');
  assert.ok(/attachDrag\(head, root, null\)/.test(src), '展开面板标题栏未绑定拖动');
  assert.ok(/attachDrag\(mini, mini,/.test(src), '收起圆标未绑定拖动');
  assert.ok(/vp\.h - 4 - hh - hy/.test(src), '边界仍按整面板高度算，展开时拖不动');
  assert.ok(/handle\.style\.touchAction = 'none'/.test(src), '触屏拖动会被页面滚动抢占');
  assert.ok(/e\.target\.closest\('button'\)/.test(src), '标题栏按钮会被误判为拖动');
  assert.ok(!/vh - rect\.height/.test(src), '旧的整面板边界算法仍残留');
});

test('0.1.12 原生：save 消息交给下载器且只接受 http(s)', () => {
  const ctrlPath = path.join(javaDir, 'BrowserController.java');
  const src = fs.readFileSync(ctrlPath, 'utf8');
  assert.ok(/"save"\.equals\(type\)/.test(src), '原生未处理 save 消息');
  const block = src.slice(
    src.indexOf('"save".equals(type)'),
    src.indexOf('"save".equals(type)') + 2600,
  );
  assert.ok(/MediaDownloader\.isHttpUrl\(url\)/.test(block), 'save 未校验 URL');
  assert.ok(
    /saveMedia\(url, kind, name, referer, alternates\)/.test(block),
    'save 未把 Referer / 候选交给下载器',
  );
  assert.ok(/optString\("page"/.test(block), '未读取页面地址作为 Referer');
  assert.ok(/Toast\.makeText/.test(block), 'save 无可见反馈');
  assert.ok(/webView\.post/.test(block), 'Toast 未回主线程');
});

test('0.1.16 空文件根因修复：Referer + 魔数校验 + 失败分类 + 候选重试', () => {
  const dl = fs.readFileSync(path.join(javaDir, 'MediaDownloader.java'), 'utf8');
  assert.ok(!/android\.app\.DownloadManager/.test(dl), '仍在用不能带 Referer 的 DownloadManager');
  // 防盗链：请求带页面 Referer / UA / Cookie
  assert.ok(
    /setRequestProperty\("Referer", referer\)/.test(dl),
    '未带 Referer，防盗链站点会返回空/HTML',
  );
  assert.ok(/setRequestProperty\("User-Agent", ua\)/.test(dl), '未带 UA');
  assert.ok(/setRequestProperty\("Cookie", cookie\)/.test(dl), '未带 Cookie');
  assert.ok(/setInstanceFollowRedirects\(true\)/.test(dl), '未跟随重定向');
  // 内容校验：空响应 / HTML / JSON 错误页不得落盘
  assert.ok(/total <= 0.*empty[\s\S]{0,120}0 字节/.test(dl), '未拒绝 0 字节响应');
  assert.ok(
    /"html"\.equals\(magic\) \|\| "json"\.equals\(magic\)/.test(dl),
    '未拒绝 HTML/JSON 错误页',
  );
  assert.ok(/static String classify\(byte\[\] h\)/.test(dl), '缺少文件头魔数分类');
  assert.ok(/tmp\.exists\(\).*tmp\.delete\(\)/.test(dl), '失败时未清理临时文件');
  // 失败原因分类 + 报告
  assert.ok(
    /return "blocked"/.test(dl) && /return "expired"/.test(dl) && /return "limited"/.test(dl),
    '缺少 HTTP 失败分类',
  );
  assert.ok(
    /String lastError\(\)/.test(dl) && /String lastCode\(\)/.test(dl),
    '未暴露最近失败原因给诊断',
  );
  assert.ok(/MAX_ATTEMPTS = 3/.test(dl), '未做候选自动重试');
  const ctrl = fs.readFileSync(path.join(javaDir, 'BrowserController.java'), 'utf8');
  assert.ok(/out\.put\("saveLastError"/.test(ctrl), '诊断报告未输出保存失败原因');
  assert.ok(
    /copyBarVersion: n\.copyBarVersion/.test(
      fs.readFileSync(path.join(dir, 'diagnostics-panel.mjs'), 'utf8'),
    ),
    '面板未渲染原生字段',
  );
  const panel = fs.readFileSync(path.join(dir, 'diagnostics-panel.mjs'), 'utf8');
  assert.ok(/saveLastCode: n\.saveLastCode/.test(panel), '报告未显示失败码');
  const probe = fs.readFileSync(
    path.join(
      dir,
      '..',
      'android-stage0',
      'MiniBrowser-Android',
      'www',
      'native',
      'content_probe.js',
    ),
    'utf8',
  );
  assert.ok(
    /type: 'save'[\s\S]{0,120}page: location\.href/.test(probe),
    'save 消息未带页面地址，Referer 拿不到',
  );
});

test('0.1.13 自检：拷贝栏版本/挂载状态写入诊断报告', () => {
  const ctrl = fs.readFileSync(path.join(javaDir, 'BrowserController.java'), 'utf8');
  assert.ok(/copyBarVersion = msg\.optInt\("bar"/.test(ctrl), '未记录拷贝栏版本');
  assert.ok(/copyBarMounted = msg\.optBoolean\("barMounted"/.test(ctrl), '未记录挂载状态');
  assert.ok(/out\.put\("copyBarVersion"/.test(ctrl), '诊断未输出拷贝栏版本');
  assert.ok(/out\.put\("mediaCandidates"/.test(ctrl), '诊断未输出候选数');
  const panel = fs.readFileSync(path.join(dir, 'diagnostics-panel.mjs'), 'utf8');
  assert.ok(/copyBarMounted: n\.copyBarMounted/.test(panel), '面板报告未显示拷贝栏状态');
});
