import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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
const controller = fs.readFileSync(path.join(javaDir, 'BrowserController.java'), 'utf8');
const config = JSON.parse(
  fs.readFileSync(
    path.join(dir, '..', 'android-stage0', 'MiniBrowser-Android', 'capacitor.config.json'),
    'utf8',
  ),
);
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

test('导航去重已实现（ensure+navigate 不重复下载整页）', () => {
  assert.ok(/loadUrlOnce\s*\(/.test(controller), '缺少 loadUrlOnce 去重方法');
  assert.ok(/NAV_DEDUP_MS/.test(controller), '缺少去重窗口常量');
  assert.ok(/public void navigate[\s\S]*?loadUrlOnce\(url\)/.test(controller), 'navigate 未走去重');
  assert.ok(
    /createTab[\s\S]*?lastRequestedUrl = url/.test(controller),
    'createTab 未标记已加载 URL',
  );
});

test('UA 去掉 wv 与 Version/4.0（避免站点降级页）', () => {
  assert.ok(/replace\("; wv", ""\)/.test(controller), '未移除 wv UA 标记');
  assert.ok(/replace\("Version\/4\.0 ", ""\)/.test(controller), '未移除 Version/4.0 UA 标记');
});

test('混合内容改为兼容模式（HTTPS 页面可加载 HTTP 子资源）', () => {
  assert.ok(
    /MIXED_CONTENT_COMPATIBILITY_MODE/.test(controller),
    '内容 WebView 仍用严格混合内容策略',
  );
  assert.equal(config.android.allowMixedContent, true, 'Capacitor UI WebView 未开启混合内容');
});

test('冷启动不再主动请求 example.com', () => {
  assert.ok(
    !/tabs\.createTab\("https:\/\/example\.com"/.test(controller),
    '冷启动仍在请求外部站点',
  );
});

test('媒体探针批量上报且移除了高开销 PerformanceObserver', () => {
  assert.ok(/type: "media", items: (found|batch)/.test(probe), '探针未批量上报');
  assert.ok(!/PerformanceObserver/.test(probe), '探针仍有 PerformanceObserver 重放开销');
  assert.ok(/MAX_CANDIDATES = 60/.test(probe), '候选上限未下调');
});

test('原生侧接收批量媒体消息，同时兼容旧单条格式', () => {
  assert.ok(/cacheMediaBatch\(msg, origin\)/.test(controller), '原生未走批量缓存');
  assert.ok(/optJSONArray\("items"\)/.test(controller), '原生未解析 items 数组');
  assert.ok(/msg\.optString\("url"/.test(controller), '原生丢失旧单条格式兼容');
});
