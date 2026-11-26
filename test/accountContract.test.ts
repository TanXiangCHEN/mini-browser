import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * 账号与档案契约。
 *
 * 四条必须守住的性质：
 *   1. 向后兼容：默认档案的存储键必须等于历史主键 'mini-browser.v1'；
 *   2. 不碰用户数据：档案注册表独立存放，正常启动只读不改既有业务键；
 *   3. local-first：云同步默认 offline，未配置 endpoint 时零网络请求；
 *   4. 令牌不出渲染层：preload 只暴露 setToken/clearToken，没有 getToken。
 *
 * 另外把档案注册表的 CRUD / 冲突合并做成真单测（纯函数，无需 Electron）。
 */
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const read = (p: string): string => readFileSync(join(ROOT, p), 'utf8');

const ACC = require('../app/account-profiles.cjs') as {
  REGISTRY_KEY: string;
  DEFAULT_ID: string;
  LEGACY_KEY: string;
  makeRegistry: (now: string) => any;
  normalizeRegistry: (raw: any, now: string) => any;
  storageKeyFor: (id: string) => string;
  withWindowSuffix: (key: string, win: number) => string;
  addProfile: (reg: any, name: string, now: string, seed: number) => any;
  renameProfile: (reg: any, id: string, name: string) => any;
  removeProfile: (reg: any, id: string) => any;
  switchProfile: (reg: any, id: string) => any;
  currentKey: (reg: any) => string;
  sanitizeName: (s: unknown) => string;
};

const NOW = '2026-01-02T03:04:05.000Z';

describe('向后兼容：默认档案沿用历史键', () => {
  it('默认档案存储键等于 mini-browser.v1', () => {
    expect(ACC.storageKeyFor('default')).toBe('mini-browser.v1');
    expect(ACC.LEGACY_KEY).toBe('mini-browser.v1');
  });

  it('默认档案 + 主窗口仍是原键；第二窗口才带后缀', () => {
    const key = ACC.currentKey(ACC.makeRegistry(NOW));
    expect(ACC.withWindowSuffix(key, 1)).toBe('mini-browser.v1');
    expect(ACC.withWindowSuffix(key, 0)).toBe('mini-browser.v1');
    expect(ACC.withWindowSuffix(key, 2)).toBe('mini-browser.v1#w2');
  });

  it('新档案使用独立命名空间，不覆盖任何既有键', () => {
    const key = ACC.storageKeyFor('abc123');
    expect(key).toBe('mini-browser.v1#p-abc123');
    expect(key).not.toBe(ACC.LEGACY_KEY);
  });
});

describe('注册表容错：脏数据不能让浏览器打不开', () => {
  it('空值 / 非对象 / 缺 profiles 都回落到只有默认档案', () => {
    for (const raw of [null, undefined, 42, 'x', {}, { profiles: 'bad' }]) {
      const reg = ACC.normalizeRegistry(raw, NOW);
      expect(reg.profiles).toHaveLength(1);
      expect(reg.profiles[0].id).toBe('default');
      expect(reg.activeId).toBe('default');
    }
  });

  it('非法 id / 重复 default / activeId 悬空都被修正', () => {
    const reg = ACC.normalizeRegistry(
      {
        activeId: 'missing',
        profiles: [
          { id: 'default', name: 'hacked', createdAt: 1 },
          { id: 'default', name: 'dup' },
          { id: '../evil', name: 'path' },
          { id: 'p-ok', name: '  正常  ' },
        ],
      },
      NOW,
    );
    expect(reg.profiles.map((p: any) => p.id)).toEqual(['default', 'p-ok']);
    expect(reg.profiles[0].name).toBe('默认档案');
    expect(reg.profiles[1].name).toBe('正常');
    expect(reg.activeId).toBe('default');
  });
});

describe('档案 CRUD', () => {
  const reg = ACC.makeRegistry(NOW);

  it('新建 → 重命名 → 切换 → 删除回落默认', () => {
    const added = ACC.addProfile(reg, '工作', NOW, 0.5);
    expect(added).not.toBeNull();
    expect(added.reg.profiles).toHaveLength(2);

    const renamed = ACC.renameProfile(added.reg, added.id, '项目A');
    expect(renamed.profiles[1].name).toBe('项目A');

    const switched = ACC.switchProfile(renamed, added.id);
    expect(switched.activeId).toBe(added.id);
    expect(ACC.currentKey(switched)).toBe('mini-browser.v1#p-' + added.id);

    const removed = ACC.removeProfile(switched, added.id);
    expect(removed.activeId).toBe('default'); // 删掉在用档案 → 回落默认
    expect(removed.profiles).toHaveLength(1);
  });

  it('默认档案不可删除；重名/空名拒绝', () => {
    expect(ACC.removeProfile(reg, 'default')).toBeNull();
    expect(ACC.addProfile(reg, '   ', NOW, 0.1)).toBeNull();
    expect(ACC.addProfile(reg, '默认档案', NOW, 0.1)).toBeNull();
    expect(ACC.renameProfile(reg, 'default', '默认档案')).not.toBeNull();
  });

  it('名称去掉控制字符并按长度截断', () => {
    expect(ACC.sanitizeName('  a\x00b\nc  ')).toBe('abc');
    expect(ACC.sanitizeName('x'.repeat(50))).toHaveLength(20);
  });
});

describe('主进程接线：离线优先 + 令牌不出渲染层', () => {
  const main = read('electron/main.mjs');
  const preload = read('electron/preload.cjs');
  const register = read('electron/account/register.mjs');
  const sync = read('electron/account/sync.mjs');
  const app = read('app.js');
  const html = read('index.html');

  it('preload 暴露 setToken/clearToken，但没有 getToken', () => {
    expect(preload).toContain('accountSetToken:');
    expect(preload).toContain('accountClearToken:');
    expect(preload).not.toMatch(/getToken\s*:/);
    expect(preload).toContain("invoke('account:sync'");
  });

  it('所有 account IPC 走守卫包装（trusted/wrap）', () => {
    expect(register).toContain('assertTrustedSender');
    expect(register).toContain('const wrap =');
    expect(register).toMatch(/ipcMain\.handle\("account:[a-zA-Z]+", api\./);
  });

  it('默认离线：offline 模式不发请求；只有 http+endpoint 才建适配器', () => {
    expect(register).toContain('const mode = String(cfg.mode || "offline")');
    expect(register).toContain('return null; // offline');
    expect(register).toContain('cfg.endpoint');
  });

  it('切换档案先 persistNow 再切注册表', () => {
    expect(app).toMatch(/persistNow\(\);[\s\S]{0,80}saveProfileRegistry\(next\)/);
  });

  it('HTML 按序加载纯函数模块（传统脚本，非 defer）', () => {
    expect(html.indexOf('app/ui-pure.cjs')).toBeLessThan(html.indexOf('app/account-profiles.cjs'));
    expect(html.indexOf('app/account-profiles.cjs')).toBeLessThan(html.indexOf('src="app.js"'));
  });

  it('同步引擎把历史排除在同步范围之外', () => {
    expect(sync).toContain('export const SYNC_KINDS = ["bookmarks", "settings", "shortcuts"]');
    expect(sync).not.toMatch(/SYNC_KINDS[^\n]*history/);
  });

  it('主进程接入 registerAccount 并传守卫', () => {
    expect(main).toContain('registerAccount({');
    expect(main).toContain('assertTrustedSender,');
  });
});

describe('同步冲突合并（纯函数真跑）', () => {
  const S = require('../electron/account/sync.mjs') as {
    createMemoryAdapter: () => any;
    mergeSnapshots: (a: any, b: any) => any;
    makeDeviceId: (seed: number) => string;
  };

  it('内存适配器可存取且幂等', async () => {
    const a = S.createMemoryAdapter();
    const snap = {
      profileId: 'default',
      rev: 1,
      deviceId: 'd1',
      updatedAt: 100,
      data: { bookmarks: [{ url: 'https://a', time: 1 }], settings: {}, shortcuts: [] },
      tombstones: { bookmarks: [], shortcuts: [] },
    };
    await a.push(snap);
    expect((await a.pull('default')).data.bookmarks).toHaveLength(1);
    await a.push(snap);
    expect(a.snapshotCount()).toBe(1);
  });

  it('两端各自新增书签合并后都保留（非全量覆盖）', () => {
    const local = {
      profileId: 'default',
      rev: 1,
      deviceId: 'd1',
      updatedAt: 100,
      data: {
        bookmarks: [{ url: 'https://local', time: 10 }],
        settings: { theme: 'light' },
        shortcuts: [],
      },
      tombstones: { bookmarks: [], shortcuts: [] },
    };
    const remote = {
      profileId: 'default',
      rev: 1,
      deviceId: 'd2',
      updatedAt: 200,
      data: {
        bookmarks: [{ url: 'https://remote', time: 20 }],
        settings: { engine: 'baidu' },
        shortcuts: [],
      },
      tombstones: { bookmarks: [], shortcuts: [] },
    };
    const { snapshot, applied } = S.mergeSnapshots(local, remote);
    expect(applied).toBe(true);
    expect(snapshot.data.bookmarks.map((b: any) => b.url).sort()).toEqual([
      'https://local',
      'https://remote',
    ]);
    expect(snapshot.data.settings.theme).toBe('light');
    expect(snapshot.data.settings.engine).toBe('baidu');
  });

  it('设备 id 生成确定性可测', () => {
    expect(S.makeDeviceId(0.5)).toBe(S.makeDeviceId(0.5));
    expect(S.makeDeviceId(0.5)).not.toBe(S.makeDeviceId(0.6));
  });
});
