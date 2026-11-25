// 0.1.11 两态布局回归：状态栏避让 / 起始页无白屏 / 网页全屏可唤回 UI。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const base = resolve(
  here,
  '../android-stage0/MiniBrowser-Android/android/app/src/main/java/app/minibrowser/stage0',
);
const main = readFileSync(resolve(base, 'MainActivity.java'), 'utf8');
const ctrl = readFileSync(resolve(base, 'BrowserController.java'), 'utf8');

test('状态栏避让：根布局含 statusBar 垫片并按 insets 校准', () => {
  assert.match(main, /statusBarHeight\(\)/, '缺少状态栏高度读取');
  assert.match(main, /getSystemWindowInsetTop\(\)/, '未按系统 insets 校准（刘海屏/手势栏）');
  assert.match(main, /root\.addView\(spacer/, '状态栏垫片未加入根布局');
});

test('起始页无白屏：content 初始 GONE，前端 UI 铺满叠加层', () => {
  assert.match(main, /content\.setVisibility\(View\.GONE\)/, 'content 初始未隐藏，会露白屏');
  assert.ok(
    main.indexOf('stack.addView(content') < main.indexOf('stack.addView(trustedUi'),
    '内容层必须在前端 UI 之下（先加 content）',
  );
  assert.match(main, /setContentMode\(false\)/, '冷启动未强制回起始页态');
});

test('网页全屏：webVisible=true 时内容铺满、前端 UI GONE、显示唤回按钮', () => {
  const block = main.slice(
    main.indexOf('if (webVisible)'),
    main.indexOf('} else {', main.indexOf('if (webVisible)')),
  );
  assert.match(block, /contentRef\.setVisibility\(View\.VISIBLE\)/);
  assert.match(block, /trustedUiRef\.setVisibility\(View\.GONE\)/);
  assert.match(block, /recallRef\.setVisibility\(View\.VISIBLE\)/);
});

test('唤回 UI：悬浮按钮切换 trustedUi 覆盖层', () => {
  assert.match(main, /toggleUiOverlay\(\)/, '缺少唤回切换');
  assert.match(main, /trustedUiRef\.setVisibility\(uiOverlay/, '覆盖层切换未作用到 trustedUi');
  assert.match(main, /recall\.setOnTouchListener/, '唤回按钮未绑定轻点/拖动处理');
});

test('0.1.17 唤回按钮：缩小为 30dp 方形，默认右上角内缩避开页面关闭键', () => {
  assert.match(main, /recall\.setTextSize\(14\)/, '按钮字号未缩小');
  assert.match(main, /int recallPx = dp\(30\)/, '按钮未缩小到 30dp');
  assert.match(main, /new FrameLayout\.LayoutParams\(recallPx, recallPx/, '按钮不是固定方形');
  assert.match(main, /rp\.topMargin = dp\(8\)/, '默认顶部间距未内缩');
  assert.match(main, /rp\.rightMargin = dp\(8\)/, '默认右侧间距未内缩');
});

test('0.1.17 唤回按钮：可拖动且坐标持久化', () => {
  assert.match(main, /PREF_RECALL/, '缺少位置持久化配置');
  assert.match(main, /KEY_RECALL_X_DP/, '缺少 X 坐标键');
  assert.match(main, /KEY_RECALL_Y_DP/, '缺少 Y 坐标键');
  assert.match(main, /MotionEvent\.ACTION_MOVE/, '缺少拖动移动处理');
  assert.match(main, /recallDragging/, '缺少拖动阈值判定');
  assert.match(
    main,
    /getSharedPreferences\(PREF_RECALL, MODE_PRIVATE\)\.edit\(\)/,
    '松手后未保存坐标',
  );
  assert.match(main, /applyRecallPosition\(\)/, '启动/切页时未恢复坐标');
});

test('BrowserController 在内容显示态变化时回调原生布局', () => {
  assert.match(ctrl, /interface ContentModeListener/, '缺少布局回调接口');
  assert.match(ctrl, /setContentModeListener/, '缺少监听器注入');
  const block = ctrl.slice(
    ctrl.indexOf('private void showContentViews'),
    ctrl.indexOf('public TabState closeTab'),
  );
  assert.match(block, /contentModeListener\.onMode\(visible\)/, 'showContentViews 未通知布局切换');
});
