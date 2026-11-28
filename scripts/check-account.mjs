#!/usr/bin/env node
/**
 * 账号与档案静态自检：不启动 Electron，只做接线与性质校验。
 *   - 纯函数落在 app/account-profiles.cjs，可被 require 直接测
 *   - 主进程默认 offline，未配置不联网
 *   - 令牌加密落盘（DPAPI/AES-GCM），不经渲染层
 *   - IPC 全部走守卫，不裸 handle
 *   - 档案切换前先 persistNow，不丢防抖数据
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

const failures = [];
let total = 0;
const check = (cond, label) => {
  total += 1;
  if (cond) console.log('  [OK] ' + label);
  else failures.push(label);
};

const ACC = require('../app/account-profiles.cjs');
const SYNC = await import('../electron/account/sync.mjs');

// --- 1. 纯函数性质 ---------------------------------------------------------
const NOW = '2026-01-02T03:04:05.000Z';
const reg = ACC.makeRegistry(NOW);
check(ACC.storageKeyFor(ACC.DEFAULT_ID) === 'mini-browser.v1', '默认档案沿用历史存储键');
check(ACC.withWindowSuffix('mini-browser.v1', 1) === 'mini-browser.v1', '主窗口无后缀');
check(ACC.withWindowSuffix('mini-browser.v1', 3) === 'mini-browser.v1#w3', '副窗口带后缀');
check(ACC.normalizeRegistry(null, NOW).profiles.length === 1, '空注册表回落默认档案');
check(
  ACC.normalizeRegistry({ profiles: [{ id: '../evil' }] }, NOW).profiles.length === 1,
  '非法 id 被过滤',
);

const added = ACC.addProfile(reg, '工作', NOW, 0.25);
check(added && added.reg.profiles.length === 2, '新建档案成功');
check(ACC.removeProfile(added.reg, ACC.DEFAULT_ID) === null, '默认档案不可删除');
check(ACC.removeProfile(added.reg, added.id).activeId === ACC.DEFAULT_ID, '删除在用档案回落默认');

// --- 2. 同步合并真跑 -------------------------------------------------------
const base = {
  profileId: 'default',
  deviceId: 'd1',
  rev: 1,
  updatedAt: 100,
  data: { bookmarks: [], settings: {}, shortcuts: [] },
  tombstones: { bookmarks: [], shortcuts: [] },
};
const a = { ...base, data: { ...base.data, bookmarks: [{ url: 'https://a', time: 1 }] } };
const b = {
  ...base,
  deviceId: 'd2',
  updatedAt: 200,
  data: { ...base.data, bookmarks: [{ url: 'https://b', time: 2 }] },
};
const merged = SYNC.mergeSnapshots(a, b).snapshot;
check(merged.data.bookmarks.length === 2, '两端新增书签合并保留');
check(
  JSON.stringify(SYNC.SYNC_KINDS) === JSON.stringify(['bookmarks', 'settings', 'shortcuts']),
  '历史不在同步范围',
);

// --- 3. 接线与安全 ---------------------------------------------------------
const main = read('electron/main.mjs');
const preload = read('electron/preload.cjs');
const register = read('electron/account/register.mjs');
const vault = read('electron/account/vault.mjs');
const app = read('app.js');
const html = read('index.html');

check(main.includes('import { registerAccount }'), '主进程导入 registerAccount');
check(/registerAccount\(\{[\s\S]{0,200}assertTrustedSender/.test(main), '注册时传入来源守卫');
check(
  preload.includes('accountSetToken:') && !/getToken\s*:/.test(preload),
  'preload 只暴露设置令牌，不暴露读取',
);
check(
  register.includes('const mode = String(cfg.mode || "offline")') &&
    register.includes('return null; // offline'),
  'offline 模式不发请求',
);
check(!/ipcMain\.handle\(["'][^"']+["'],\s*\(event/.test(register), '没有裸 ipcMain.handle');
check(vault.includes('dpapi-v1') && vault.includes('aes-gcm-v1'), '令牌加密双方案');
check(vault.includes('mode: 0o600'), '密文文件 0600');
check(/persistNow\(\);[\s\S]{0,80}saveProfileRegistry\(next\)/.test(app), '切换档案前先持久化');
check(html.includes('app/account-profiles.cjs'), 'HTML 加载档案纯函数模块');

// --- 4. 账号栏（工具栏头像下拉面板） ---------------------------------------
check(
  html.includes('id="btnAccount"') && html.includes('id="accountPopover"'),
  '账号栏按钮与面板就位',
);
check(html.indexOf('id="btnAccount"') < html.indexOf('id="btnSettings"'), '账号栏在设置按钮之前');
check(
  app.includes('function bindAccountBar()') && app.includes('bindAccountBar();'),
  '账号栏事件已绑定',
);
check(
  app.includes('function toggleAccountPopover(') && app.includes('applyContentViewLayout();'),
  '面板切换同步内容视图层级',
);
check(
  app.includes('const accountOpen') && app.includes("el('accountPopover')"),
  '内容视图让位识别账号栏',
);
check(
  app.includes('function refreshAccountBar()') && app.includes('window.omnibox.accountStatus()'),
  '账号栏状态由主进程驱动',
);
check(html.includes('id="acctClose"'), '账号栏头部收起入口就位');
check(!html.includes('id="acctCollapseBtn"'), '账号栏不再保留重复的底部收起按钮');

// --- 5. 工具栏「更多工具」与图标角标去色 ----------------------------------
const css = read('app.css');
check(
  html.includes('id="btnMore"') && html.includes('id="toolMoreMenu"'),
  '更多工具按钮与菜单就位',
);
check(
  ['btnRoundtable', 'btnDesktop', 'btnGrabber', 'btnPrint', 'btnTranslate', 'btnReader'].every(
    (id) => html.includes(`id="${id}"`),
  ),
  '六个折叠工具按钮 id 全部保留',
);
check(
  app.includes('function toggleToolMoreMenu(') && app.includes('bindToolMoreMenu();'),
  '更多菜单事件已绑定',
);
check(
  app.includes('const toolMoreOpen') && app.includes("el('toolMoreMenu')"),
  '内容视图让位识别更多菜单',
);
check(
  /menu\.addEventListener\('click'[\s\S]{0,200}closest\('button'\)[\s\S]{0,80}toggleToolMoreMenu\(false\)/.test(
    app,
  ),
  '点菜单项后自动收起',
);
check(
  css.includes('.navbar-tools .icon-btn .glyph') && css.includes('.addr-scheme .glyph'),
  '灰度滤镜下移到 glyph 层',
);
check(html.includes('class="glyph"'), '图标本体已包 glyph 层');
check(css.includes('var(--danger, #e5484d)'), '角标沿用 danger 警示红');
check(
  css.includes('.profile-main') && css.includes('.profile-edit'),
  '档案行整块可点 + 行内改名样式就位',
);
check(
  app.includes('data-profile-rename-save') && app.includes('data-profile-remove-confirm'),
  '改名/删除改为行内确认，不弹原生对话框',
);
const profileActions = app.slice(
  app.indexOf('function handleProfileAction('),
  app.indexOf('/** 新建档案'),
);
check(!/window\.(prompt|confirm)\(/.test(profileActions), '档案操作不再调用原生 prompt/confirm');
check(
  app.includes('function updateProfileAddState()') && app.includes('MAX_PROFILES'),
  '档案上限提示就位',
);
check(html.includes('id="acctCount"'), '账号栏显示档案数量');

const failed = failures.length;
console.log(`\n[account] ${total - failed}/${total} 项通过`);
if (failed) {
  console.error('[account] 失败项：\n' + failures.map((f) => '  - ' + f).join('\n'));
  process.exit(1);
}
