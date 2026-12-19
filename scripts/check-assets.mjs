#!/usr/bin/env node
/**
 * AI 内容资产索引自检（阶段1）
 * 验证：纯投影无正文/无路径、跨对话聚合、二进制去重、有界、失败降级。
 * 不叫 *.test.mjs，避免被 vitest 扫到（与 docgen.selftest.mjs 同纪律）。
 */
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  createAssetIndex,
  assetKind,
  binaryLabel,
  ASSET_KINDS,
} from '../electron/aichat/assets.mjs';

let passed = 0;
const ok = (name, fn) => {
  fn();
  passed += 1;
  console.log('  ✓ ' + name);
};

console.log('AI 内容资产索引自检');

ok('assetKind 白名单收敛，未知回落 report', () => {
  assert.equal(assetKind('csv'), 'csv');
  assert.equal(assetKind('json'), 'json');
  assert.equal(assetKind('text'), 'text');
  assert.equal(assetKind(undefined), 'report');
  assert.equal(assetKind('conversation'), 'report');
  assert.equal(assetKind('binary'), 'report');
  assert.equal(assetKind('<script>'), 'report');
});

ok('binaryLabel 按扩展名 / MIME 给展示标签', () => {
  assert.equal(binaryLabel('a.xlsx'), '表格');
  assert.equal(binaryLabel('a.pptx'), '演示');
  assert.equal(binaryLabel('a.pdf'), 'PDF');
  assert.equal(binaryLabel('x.png'), '图片');
  assert.equal(binaryLabel('noext', 'image/webp'), '图片');
  assert.equal(binaryLabel('note.docx'), '文档');
  assert.equal(binaryLabel('mystery.zzz'), '文件');
});

ok('跨对话聚合 + 只回投影（正文/路径/令牌不外泄）', () => {
  const convs = [
    {
      id: 'c1',
      title: '第一段对话',
      updatedAt: 100,
      pinned: true,
      status: 'done',
      messageCount: 4,
    },
    {
      id: 'c2',
      title: '第二段对话',
      updatedAt: 300,
      pinned: false,
      status: 'planning',
      messageCount: 0,
    },
  ];
  const artifacts = {
    c1: {
      ok: true,
      items: [
        {
          artifactId: 'a1',
          title: '调研报告',
          kind: 'report',
          source: 'doc_export:docx',
          sourceLabel: 'doc_export:docx',
          status: 'done',
          updatedAt: 200,
          content: '这是不该外泄的正文 sk-abcdefgh1234',
          path: 'C:/secret/path.docx',
          versions: [{ content: '机密正文' }],
        },
      ],
    },
    c2: { ok: true, items: [] },
  };
  const binary = [
    {
      artifactId: 'a1',
      convId: 'c1',
      name: '报告.docx',
      mime: 'application/vnd.openxmlformats',
      bytes: 100,
      createdAt: 200,
    },
    {
      artifactId: 'b1',
      convId: 'c2',
      name: '数据.xlsx',
      mime: 'application/vnd.ms-excel',
      bytes: 50,
      createdAt: 400,
    },
  ];
  const idx = createAssetIndex({
    listConversations: () => convs,
    listArtifacts: (id) => artifacts[id] || { ok: false },
    listBinaryMeta: () => binary,
    now: () => 999,
  });
  const r = idx.list();
  assert.equal(r.ok, true);
  assert.equal(r.truncated, false);
  assert.equal(r.total, 4); // 2 对话 + 1 产物 + 1 独立二进制（a1 去重合并）
  assert.equal(r.items[0].artifactId, 'b1'); // 按 updatedAt 倒序
  assert.equal(r.items[0].label, '表格');
  const a1 = r.items.find((x) => x.artifactId === 'a1');
  assert.equal(a1.hasFile, true, '二进制登记与产物同 id 时合并为一行并打文件标记');
  assert.equal(a1.source, 'doc', 'doc_export 来源归到文档导出');
  assert.deepEqual(ASSET_KINDS.includes(a1.kind), true);
  for (const item of r.items) {
    const keys = Object.keys(item).join(',');
    assert.ok(!keys.includes('content'), '投影不含 content：' + keys);
    assert.ok(!keys.includes('path'), '投影不含 path：' + keys);
    assert.ok(!keys.includes('versions'), '投影不含 versions：' + keys);
    assert.ok(!JSON.stringify(item).includes('sk-abcdefgh'), '投影不含令牌串');
  }
});

ok('有界：超过 600 条截断且 total 如实', () => {
  const convs = Array.from({ length: 650 }, (_, i) => ({
    id: 'c' + i,
    title: '对话' + i,
    updatedAt: i,
  }));
  const idx = createAssetIndex({ listConversations: () => convs });
  const r = idx.list();
  assert.equal(r.items.length, 600);
  assert.equal(r.truncated, true);
  assert.equal(r.total, 650);
});

ok('失败降级：单个数据源抛错不影响其余聚合', () => {
  const idx = createAssetIndex({
    listConversations: () => [{ id: 'c1', title: '仍可用', updatedAt: 1 }],
    listArtifacts: () => {
      throw new Error('boom');
    },
    listBinaryMeta: () => {
      throw new Error('boom');
    },
    log: () => {},
  });
  const r = idx.list();
  assert.equal(r.ok, true);
  assert.equal(r.items.length, 1);
  assert.equal(r.items[0].title, '仍可用');
});

ok('接线完整：主进程 / preload / UI / 入口四段齐全', () => {
  const root = process.cwd();
  const read = (p) => readFileSync(join(root, p), 'utf8');
  const wire = read('electron/aichat/wire.mjs');
  const preload = read('electron/preload.cjs');
  const app = read('app.js');
  const html = read('index.html');
  const files = read('electron/aichat/file-artifacts.mjs');
  assert.ok(wire.includes('"aichat:asset-list"'), '主进程未注册 asset-list');
  assert.ok(wire.includes('createAssetIndex'), '主进程未注入聚合器');
  assert.ok(
    wire.includes('assertTrustedSender') || wire.includes('uiHandler('),
    '聚合未走可信来源闸',
  );
  assert.ok(preload.includes('aiChatAssetList'), 'preload 未暴露通道');
  assert.ok(app.includes('async function openAssetLibrary'), 'UI 未实现面板');
  assert.ok(app.includes('assetLibVisible'), 'UI 未实现二维筛选');
  assert.ok(html.includes('data-acct-action="assets"'), '账号面板未加入口');
  assert.ok(files.includes('listPublic'), '文件登记表缺只读投影');
});

ok('阶段3 收藏置顶：只写本机 localStorage，不新增 IPC / 不联网 / 有界', () => {
  const app = readFileSync(join(process.cwd(), 'app.js'), 'utf8');
  const seg = app.slice(app.indexOf('/** 阶段3：收藏'), app.indexOf('let assetLibItems'));
  assert.ok(seg.includes("ASSET_PIN_KEY = 'mini-browser.asset-pin.v1'"), '存储键缺失');
  assert.match(seg, /localStorage\.setItem\(\s*ASSET_PIN_KEY\b/, '未落盘本机');
  assert.ok(seg.includes('ASSET_PIN_MAX = 300'), '缺少条数上限');
  assert.ok(seg.includes('/^(conv|art|file|m3d):[^\\s]{1,160}$/'), 'id 未做前缀白名单');
  assert.ok(!seg.includes('fetch('), '收藏逻辑不得联网');
  assert.ok(!seg.includes('ipcRenderer'), '收藏逻辑不得新增 IPC');
  assert.ok(!seg.includes('path'), '收藏逻辑不得碰路径');
});

ok('阶段3 收藏置顶行为：切换 / 落盘 / 非法 id 拒绝 / 300 条上限', () => {
  const app = readFileSync(join(process.cwd(), 'app.js'), 'utf8');
  const seg = app.slice(app.indexOf('const ASSET_PIN_KEY'), app.indexOf('let assetLibItems'));
  const store = new Map();
  store.set(
    'mini-browser.asset-pin.v1',
    JSON.stringify({
      favorites: ['art:old-1', 'art:has space', 'http:evil'],
      pinned: ['conv:c1'],
    }),
  );
  const ctx = {
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, v),
    },
  };
  const api = vm.runInNewContext(
    seg + '\n({ loadAssetPins, saveAssetPins, assetPinToggle, get pins() { return assetPins; } })',
    ctx,
  );
  // 读盘时清掉非法 id 与错误来源前缀
  assert.deepEqual([...api.pins.favorites], ['art:old-1']);
  assert.deepEqual([...api.pins.pinned], ['conv:c1']);

  api.assetPinToggle('favorites', 'art:new-2');
  assert.ok(api.pins.favorites.has('art:new-2'), '切换未生效');
  assert.ok(store.get('mini-browser.asset-pin.v1').includes('art:new-2'), '未落盘本机');
  api.assetPinToggle('favorites', 'art:new-2');
  assert.ok(!api.pins.favorites.has('art:new-2'), '取消收藏未生效');

  api.assetPinToggle('favorites', 'm3d:20261217100000000');
  assert.ok(api.pins.favorites.has('m3d:20261217100000000'), '3D 模型条目应可收藏');
  api.assetPinToggle('favorites', 'art:bad id');
  api.assetPinToggle('favorites', 'http:evil');
  assert.equal(api.pins.favorites.size, 2, '非法 id 不应进入标记集合');
  api.assetPinToggle('unknown', 'art:ok');
  assert.equal(api.pins.favorites.size, 2, '未知标记类型不应写入');

  for (let i = 0; i < 305; i += 1) api.assetPinToggle('pinned', 'conv:p' + i);
  assert.equal(api.pins.pinned.size, 300, '置顶应有 300 条上限');
  assert.equal(JSON.parse(store.get('mini-browser.asset-pin.v1')).pinned.length, 300);
});

ok('阶段3 收藏置顶 UI：筛选 / 置顶排序 / 条目按钮 / 事件分发齐全', () => {
  const app = readFileSync(join(process.cwd(), 'app.js'), 'utf8');
  const seg = app.slice(
    app.indexOf('const ASSET_FILTERS = {'),
    app.indexOf('function handleAccountAction'),
  );
  for (const needle of [
    "['favorite', '收藏']",
    "['pinned', '置顶']",
    "assetLibFilter.pin === 'favorite'",
    "assetLibFilter.pin === 'pinned'",
    "for (const group of ['source', 'kind', 'pin'])",
    'assetPins.pinned.has(b.id)) - Number(assetPins.pinned.has(a.id))',
    'data-asset-act',
    'assetPinToggle(act.dataset.assetAct, act.dataset.assetId)',
    '还没有收藏内容',
    '收藏与置顶只存这台设备',
  ])
    assert.ok(seg.includes(needle), '缺少：' + needle);
});

ok('阶段3 样式复用 token，无硬编码颜色', () => {
  const css = readFileSync(join(process.cwd(), 'app.css'), 'utf8');
  const a = css.indexOf('/* 我的内容 · 本地收藏与置顶');
  assert.ok(a >= 0, '缺少收藏置顶样式段');
  const seg = css.slice(a);
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(seg), '收藏置顶样式出现硬编码颜色');
  for (const cls of ['.assetlib-item-row', '.assetlib-acts', '.assetlib-act']) {
    assert.ok(seg.includes(cls), '缺少样式：' + cls);
  }
});

console.log(`资产索引自检通过：${passed} 组`);
