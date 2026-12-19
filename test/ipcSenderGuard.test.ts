import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * IPC 来源校验覆盖率契约（回归护栏）。
 *
 * 背景：assertTrustedSender 早已存在且实现严谨（校验 senderFrame，
 * 并要求 UI 帧停在 index.html），但历史上只手工插在 20 处；
 * 84 个 handler 里 64 个没有守卫，其中 grabber:choose-dir、download:*、
 * privacy:clear-data、proxy:set 等属真实攻击面。
 *
 * 修法：registerUiHandler(name, fn, {allowContent, deny}) 包装器，
 * 默认强制校验，内容视图发起的接口用 allowContent 显式放行。
 *
 * 这组断言锁住「不再出现裸 ipcMain.handle」，避免新加的 handler 悄悄绕过校验。
 */

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const MAIN = readFileSync(join(ROOT, 'electron', 'main.mjs'), 'utf8').split('\n');
const SCHOLAR_WIRE = readFileSync(join(ROOT, 'electron', 'scholar', 'main-wire.mjs'), 'utf8');

/** 收集所有仍以 ipcMain.handle 直接注册的 handler 名 */
function bareHandlers(): string[] {
  const out: string[] = [];
  MAIN.forEach((line, i) => {
    const m = /ipcMain\.handle\(\s*["']([^"']+)["']/.exec(line);
    if (!m) return;
    // 允许：同块内（向后 6 行）自带了 assertTrustedSender
    const block = MAIN.slice(i, i + 6).join('\n');
    if (!/assertTrustedSender/.test(block)) out.push(m[1]);
  });
  return out;
}

/** 收集经 registerUiHandler 注册的 handler 及其 allowContent 放行情况 */
function wrappedHandlers(): Array<{ name: string; allowContent: boolean }> {
  const out: Array<{ name: string; allowContent: boolean }> = [];
  const src = MAIN.join('\n');
  const re = /registerUiHandler\(\s*["']([^"']+)["']/g;
  let m;
  while ((m = re.exec(src)) !== null) {
    // 从 registerUiHandler 的那个左括号起做括号配对，精确截取本次调用
    const open = src.indexOf('(', m.index);
    let depth = 0;
    let end = open;
    for (let i = open; i < src.length && i < open + 4000; i++) {
      const ch = src[i];
      if (ch === '(') depth += 1;
      else if (ch === ')') {
        depth -= 1;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    const seg = src.slice(m.index, end + 1);
    out.push({ name: m[1], allowContent: /allowContent:\s*true/.test(seg) });
  }
  // 域模块里的 registerContent 同样显式放行内容视图，必须纳入同一张白名单审计。
  const contentWire = /registerContent\(\s*["']([^"']+)["']/.exec(SCHOLAR_WIRE)?.[1] ?? null;
  if (contentWire) {
    const guard = /assertTrustedSender\(event,\s*\{\s*allowContent:\s*true\s*\}\)/.test(
      SCHOLAR_WIRE,
    );
    expect(guard, 'registerContent 必须带 assertTrustedSender allowContent 守卫').toBe(true);
    out.push({ name: contentWire, allowContent: true });
  }
  return out;
}

describe('IPC 来源校验覆盖率', () => {
  it('不存在没有来源校验的裸 ipcMain.handle', () => {
    const bare = bareHandlers();
    expect(
      bare,
      `以下 handler 未走 registerUiHandler 也未自带 assertTrustedSender：\n${bare.join('\n')}`,
    ).toEqual([]);
  });

  it('至少覆盖全部 handler 的既定规模（防止数量骤降=漏改）', () => {
    const wrapped = wrappedHandlers();
    expect(wrapped.length).toBeGreaterThanOrEqual(63);
  });

  it('allowContent 放行面被显式限定在内容视图发起的那几条', () => {
    const allowed = wrappedHandlers()
      .filter((h) => h.allowContent)
      .map((h) => h.name)
      .sort();
    // 抓取器 / 流媒体 / 划词翻译这类必须由网页侧 preload 发起；
    // 任何新增放行都必须改这里并写清理由，逼人审一遍。
    expect(allowed).toEqual([
      'grabber:bilibili-manifest',
      'grabber:bilibili-save',
      'grabber:copy-url',
      'grabber:save',
      'grabber:stream-candidates',
      'grabber:stream-save',
      // S1-2 学术划词：内容视图选中标识符后出卡，只上送标识符 + 来源页 URL。
      'scholar:card-from-selection',
    ]);
  });

  it('包装器默认拒绝，且拒绝值可按返回类型指定', () => {
    const src = MAIN.join('\n');
    expect(src).toMatch(
      /function registerUiHandler\(name, fn, \{ allowContent = false, deny = DENY_OBJ \} = \{\}\)/,
    );
    // 默认 allowContent 必须是 false：安全默认
    expect(src).toMatch(/allowContent = false/);
    // 拒绝值哨兵存在，供 UI 区分「被拒」与「空结果」
    for (const k of ['DENY_OBJ', 'DENY_NULL', 'DENY_FALSE', 'DENY_ARR']) {
      expect(src).toMatch(new RegExp(`const ${k} =`));
    }
  });

  it('Task 10 门面不得回退成平铺暴露，也不得绕过来源校验', () => {
    const preload = readFileSync(join(ROOT, 'electron', 'preload.cjs'), 'utf8');
    // 唯一允许的直接暴露是 buildFacadeApi(flat)：12 键；禁止有人把 382 个旧键再铺回顶层。
    expect(preload).toMatch(
      /contextBridge\.exposeInMainWorld\('omnibox',\s*buildFacadeApi\(flat\)\)/,
    );
    expect(preload).not.toMatch(/contextBridge\.exposeInMainWorld\(\s*['"]omnibox['"]\s*,\s*flat/);

    // 渲染层 facade 只做旧键投影，不允许自己持有 ipcRenderer 或直接发通道。
    const facade = readFileSync(join(ROOT, 'app', 'omnibox-facade.cjs'), 'utf8');
    expect(facade).not.toMatch(/ipcRenderer/);
    expect(facade).not.toMatch(/\.invoke\(|\.send\(/);
  });

  it('allowContent 白名单在门面收口后保持原有 7 条', () => {
    const src = MAIN.join('\n');
    expect((src.match(/allowContent:\s*true/g) || []).length).toBeLessThanOrEqual(7);
  });

  it('高敏感且曾有裸注册的 handler 现已收口', () => {
    const src = MAIN.join('\n');
    const mustGuard = [
      'grabber:choose-dir',
      'grabber:open-dir',
      'grabber:save',
      'download:pause',
      'download:cancel',
      'download:remove',
      'privacy:clear-data',
      'proxy:set',
      'window:new',
      'tab:ensure',
      'reputation:import',
      'agent:set-enabled',
      'roundtable:set-enabled',
    ];
    for (const name of mustGuard) {
      expect(src, `${name} 必须经 registerUiHandler 注册`).toMatch(
        new RegExp(`registerUiHandler\\(\\s*["']${name.replace(/[-:]/g, (m) => '\\' + m)}["']`),
      );
    }
  });
});
