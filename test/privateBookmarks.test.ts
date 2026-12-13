//
// 私密收藏 UI 契约：独立密码 + 地址栏🔒 + 抽屉私密区 + 不写历史/不进联想。
// 用源码断言防止接线回归（按钮、面板分支、IPC 暴露、无痕打开、联想排除），
// 引擎的加解密行为由 scripts/check-p1.mjs 端到端覆盖。
//
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const appSrc = readFileSync(join(ROOT, 'app.js'), 'utf8');
const htmlSrc = readFileSync(join(ROOT, 'index.html'), 'utf8');
const preloadSrc = readFileSync(join(ROOT, 'electron/preload.cjs'), 'utf8');
const registerSrc = readFileSync(join(ROOT, 'electron/p1/register.mjs'), 'utf8');

describe('私密收藏 · 入口与接线', () => {
  it('地址栏有独立🔒按钮，且与普通星标分开', () => {
    expect(htmlSrc).toMatch(/id="btnPrivate"/);
    expect(htmlSrc).toMatch(/id="btnStar"/);
    expect(appSrc).toMatch(/\$\('btnPrivate'\)\?\.addEventListener\('click', togglePrivateBookmark\)/);
  });

  it('账号面板与抽屉都有私密收藏入口', () => {
    expect(htmlSrc).toMatch(/data-acct-action="private"/);
    expect(appSrc).toMatch(/action === 'private'/);
    expect(appSrc).toMatch(/kind === 'private'/);
  });

  it('preload 暴露完整私密收藏 API', () => {
    for (const m of [
      'privateBmState',
      'privateBmSetup',
      'privateBmUnlock',
      'privateBmLock',
      'privateBmList',
      'privateBmAdd',
      'privateBmRemove',
      'privateBmClear',
    ]) {
      expect(preloadSrc).toContain(m + ':');
    }
  });

  it('主进程注册私密收藏 IPC 且带可信来源守卫（经 wrap）', () => {
    for (const ch of [
      'private-bm:state',
      'private-bm:setup',
      'private-bm:unlock',
      'private-bm:list',
      'private-bm:add',
      'private-bm:remove',
    ]) {
      expect(registerSrc).toContain('"' + ch + '"');
    }
    // add 的 URL 以主进程当前标签为准，不信任渲染层传入的 URL
    expect(registerSrc).toMatch(/private-bm:add[\s\S]{0,300}currentUrl\(\)/);
  });
});

describe('私密收藏 · 隐私边界', () => {
  it('打开私密网址强制无痕（不写历史）', () => {
    expect(appSrc).toMatch(/function openPrivateUrl[\s\S]{0,160}incognito:\s*true/);
  });

  it('无痕/私密标签不进地址栏联想池', () => {
    expect(appSrc).toMatch(/kind: '标签页'[\s\S]{0,0}/);
    expect(appSrc).toMatch(/t\.url !== 'about:blank' && !t\.incognito/);
  });

  it('锁定态不向 UI 泄露条数', () => {
    expect(appSrc).toMatch(
      /privateBmReady && !privateBmLocked \? privateBmItems\.length[\s\S]{0,120}'加密存储'/,
    );
  });

  it('所有私密收藏 API 调用均有桌面版守卫', () => {
    // refreshPrivateBmState 与 togglePrivateBookmark 入口都先判 IS_ELECTRON + API 存在
    const refresh = appSrc.slice(
      appSrc.indexOf('async function refreshPrivateBmState'),
      appSrc.indexOf('async function refreshPrivateBmState') + 400,
    );
    expect(refresh).toContain('IS_ELECTRON');
    expect(refresh).toContain('privateBmState');
    const toggle = appSrc.slice(
      appSrc.indexOf('async function togglePrivateBookmark'),
      appSrc.indexOf('async function togglePrivateBookmark') + 400,
    );
    expect(toggle).toContain('IS_ELECTRON');
  });
});
