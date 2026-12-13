#!/usr/bin/env node
/**
 * W8 · 隐私政策与提交元数据一致性门禁
 *
 * 验证五件事：
 *   1) 政策文档（中英双语）逐项覆盖 W8 清单要求的隐私承诺；
 *   2) 政策承诺与代码真实默认值一致（静态源码 + 纯 Node 运行时反证）；
 *   3) Partner Center 元数据字段齐全，外部依赖披露段与 W6 文档一致；
 *   4) 公开托管页由 Markdown 唯一真相源生成，且不含任何内部占位符；
 *   5) 可选：给定 --url 时实测政策 URL 可匿名访问（仓库未公开前只报 WARN）。
 *
 * 用法：
 *   npm run store:meta:check
 *   node scripts/check-store-metadata.mjs --url https://<host>/privacy/   # 真实公开 URL 验收
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROOT } from './release-lib.mjs';
import { createCrashReporter } from '../electron/reporting/crash.mjs';
import { createSuggestProvider } from '../electron/suggest/provider.mjs';
import { PAGE_TEXT_LIMIT } from '../electron/aichat/session.mjs';

let pass = 0;
const failures = [];
const warnings = [];
function check(name, fn) {
  try {
    fn();
    pass += 1;
    console.log('  [OK] ' + name);
  } catch (err) {
    failures.push(name + ' → ' + (err?.message ?? err));
    console.log('  [FAIL] ' + name + ' → ' + (err?.message ?? err));
  }
}
const ok = (v, msg) => assert.ok(v, msg || '断言失败');
async function checkAsync(name, fn) {
  try {
    await fn();
    pass += 1;
    console.log('  [OK] ' + name);
  } catch (err) {
    failures.push(name + ' → ' + (err?.message ?? err));
    console.log('  [FAIL] ' + name + ' → ' + (err?.message ?? err));
  }
}
function read(rel) {
  const p = join(ROOT, rel);
  ok(existsSync(p), `缺少文件 ${rel}`);
  return readFileSync(p, 'utf8');
}
function has(text, needle, where) {
  ok(text.includes(needle), `${where} 缺少「${needle}」`);
}
function all(text, needles, where) {
  for (const n of needles) has(text, n, where);
}

console.log('[W8] 隐私政策与提交元数据 -------------------------------------');

const policy = read('docs/MSIX-隐私政策.md');
const meta = read('docs/MSIX-提交元数据.md');
const disclosure = read('docs/MSIX-外部依赖披露.md');
const siteHtml = read('docs/privacy/index.html');
const zh = policy.slice(policy.indexOf('## 中文版'), policy.indexOf('## English'));
const en = policy.slice(policy.indexOf('## English'), policy.indexOf('## 提交前必须替换'));

// ---------------------------------------------------------------------------
// 1) 政策覆盖度：每个承诺必须在中英两版都出现
// ---------------------------------------------------------------------------
check('政策双语完整且中文在前英文在后', () => {
  ok(zh.length > 3000, `中文版过短（${zh.length} 字）`);
  ok(en.length > 4000, `英文版过短（${en.length} 字）`);
  has(zh, '本机优先', '中文版');
  has(en, 'local-first', 'English');
});

const CLAIMS = [
  {
    name: '崩溃上报：默认关 + 白名单 + 显式同意',
    zh: ['匿名崩溃上报', '本地留痕', '外发关闭', '白名单', '不采集'],
    en: ['crash', 'upload is off by default', 'allowlist', 'explicit opt-in'],
  },
  {
    name: '账号档案：localStorage 快照 + 默认离线 + 历史不同步',
    zh: ['账号档案注册表', 'localStorage', 'offline', '浏览历史刻意不同步', 'DPAPI'],
    en: [
      'Profile registry',
      'localStorage',
      'offline',
      'browsing history is deliberately excluded',
      'DPAPI',
    ],
  },
  {
    name: '联网建议 / 翻译：默认离线，端点由用户配置',
    zh: ['地址栏联网建议', '默认离线，零请求', '完全离线', '127.0.0.1'],
    en: ['Address-bar suggestions', 'Offline, zero requests', 'Fully offline', '127.0.0.1'],
  },
  {
    name: 'AI 侧栏：只读标题 / 网址 / 正文摘要，不读输入值',
    zh: ['只读', '1200', '不读', '输入', 'Cookie'],
    en: ['read-only', '1200', 'never reads input values', 'cookies'],
  },
  {
    // 旧功能的 1200 字摘要断言必须保留；新对话是另一条数据口径（6000 字、内存态）。
    name: '内置 AI 对话：内存态 + 6000 字引用 + 用户配置端点',
    zh: ['内置 AI 对话', '会话内存', '不落盘', '6000', '工作模式默认关闭', 'DPAPI'],
    en: [
      'Built-in AI chat',
      'In-memory only',
      '6,000',
      'model endpoint you configured yourself',
      'Work mode is off by default',
      'DPAPI',
    ],
  },
  {
    name: '下载与缓存：本地落盘 + 7 天/2 GiB 淘汰',
    zh: ['下载与播放缓存', '7 天', '2 GiB', 'query'],
    en: ['Downloads and playback cache', '7 days', '2 GiB', 'query'],
  },
  {
    name: '权限与隐私等级：默认拒绝/逐次询问 + hardened',
    zh: ['站点权限', '默认拒绝', '强化（hardened）'],
    en: ['Site permissions', 'denied or asked', 'hardened'],
  },
  {
    name: '商店版更新由 Store 管理，不下载安装包',
    zh: ['Microsoft Store 管理', '不下载', '不执行安装程序'],
    en: ['updates are managed by the Store', 'never downloads', 'installer'],
  },
  {
    name: '儿童 / 删除权 / 政策变更 / 联系方式',
    zh: ['儿童', '数据删除与卸载', '政策变更', '联系方式'],
    en: ['Children', 'Deletion and uninstall', 'Changes', 'Contact'],
  },
];
for (const c of CLAIMS) {
  check(`政策覆盖 · ${c.name}`, () => {
    all(zh, c.zh, '中文版');
    all(en, c.en, 'English');
  });
}
check('政策明确「不出售数据 / 不上传浏览历史」', () => {
  has(zh, '不出售', '中文版');
  has(en, 'no sale', 'English');
  has(zh, '不上传浏览历史', '中文版');
  has(en, 'No upload of browsing history', 'English');
});

// ---------------------------------------------------------------------------
// 2) 政策 ↔ 代码默认值一致（静态 + 运行时）
// ---------------------------------------------------------------------------
const crashSrc = read('electron/reporting/crash.mjs');
const syncSrc = read('electron/account/sync.mjs');
const suggestSrc = read('electron/suggest/provider.mjs');
const contextSrc = read('electron/agent/context.mjs');
const cacheSrc = read('electron/grabber/playback-cache.mjs');
const privacySrc = read('electron/privacy/policy.mjs');
const vaultSrc = read('electron/account/vault.mjs');
const uiSrc = read('app.js');

check('代码默认：崩溃外发关闭且字段白名单', () => {
  ok(crashSrc.includes('enabled: raw.enabled === true'), 'crash 配置未默认关闭');
  ok(crashSrc.includes('if (!cfg.enabled || !cfg.endpoint)'), 'crash flush 未在请求前短路');
  ok(crashSrc.includes('const REASONS = new Set('), 'crash 原因非白名单');
  ok(crashSrc.includes('createHash("sha256")'), '安装 ID 未哈希');
});
check('代码默认：云同步离线且历史被排除', () => {
  ok(syncSrc.includes('SYNC_KINDS = ["bookmarks", "settings", "shortcuts"]'), '同步范围含历史');
  ok(syncSrc.includes('offlineOnly=true'), '未声明默认离线');
  ok(syncSrc.includes('createHttpAdapter(endpoint'), 'HTTP 适配器非显式构造');
  ok(vaultSrc.includes('DPAPI'), 'vault 未使用 DPAPI');
  ok(vaultSrc.includes('chmodSync(vaultPath, 0o600)'), '令牌文件未收紧权限');
});
check('代码默认：地址栏建议零请求 + 页面上下文只读摘要', () => {
  ok(suggestSrc.includes('if (cfg.enabled !== true || !cfg.endpoint)'), '建议未默认离线');
  ok(contextSrc.includes('CONTEXT_TEXT_LIMIT = 1200'), '摘要上限不是 1200');
  ok(contextSrc.includes('innerText'), '上下文未取可见正文');
  ok(
    !/input|\.value\b/i.test(contextSrc.slice(contextSrc.indexOf('executeJavaScript'))),
    '上下文疑似读取输入值',
  );
});
check('代码默认：内置 AI 对话上限 6000、复用共享读取器、旧摘要仍 1200', () => {
  const sessionSrc = read('electron/aichat/session.mjs');
  ok(PAGE_TEXT_LIMIT === 6000, `PAGE_TEXT_LIMIT 应为 6000，实际 ${PAGE_TEXT_LIMIT}`);
  ok(sessionSrc.includes('export const PAGE_TEXT_LIMIT = 6000'), '上限未导出为唯一常量');
  ok(sessionSrc.includes('readPageContext(deps.activeWc?.()'), '会话未复用共享上下文读取器');
  ok(contextSrc.includes('CONTEXT_TEXT_LIMIT = 1200'), '旧 AI 侧栏摘要上限被改动');
  ok(!/executeJavaScript/.test(sessionSrc), '会话仍保留重复的页面读取实现');
});
check('政策不出现「聊天记录落盘 / 上云」的相反措辞', () => {
  ok(!/聊天记录(?:会|将)?(?:落盘|上传|同步到云端)/.test(zh), '中文政策措辞与内存态实现冲突');
  ok(
    !/chat history (?:is )?(?:written to disk|uploaded|synced to the cloud)/i.test(en),
    '英文政策措辞与内存态实现冲突',
  );
  ok(/6000|6,000/.test(zh) && /6000|6,000/.test(en), '政策缺少 6000 字口径');
  ok(/内存/.test(zh) && /in-memory/i.test(en), '政策缺少内存态说明');
});
check('代码默认：缓存 7 天 / 2 GiB + 隐私档 hardened', () => {
  ok(cacheSrc.includes('7 * 24 * 60 * 60 * 1000'), 'TTL 不是 7 天');
  ok(cacheSrc.includes('2 * 1024 ** 3'), '上限不是 2 GiB');
  ok(privacySrc.includes('DEFAULT_LEVEL = "hardened"'), '默认隐私档不是 hardened');
});
check('UI 文案与政策一致（离线 / 商店管理 / 清空记录）', () => {
  has(uiSrc, '默认关闭：地址栏只从本机历史', 'app.js');
  has(uiSrc, '更新由 Microsoft Store 管理', 'app.js');
  has(uiSrc, '本地留痕始终开启；外发默认关闭', 'app.js');
  has(uiSrc, '默认「完全离线」', 'app.js');
});

// 运行时反证：未同意 + 无端点时，flushOnStart 一个请求都不发
{
  const dir = mkdtempSync(join(tmpdir(), 'mb-w8-'));
  try {
    let calls = 0;
    const reporter = createCrashReporter({
      dir,
      fetchImpl: async () => {
        calls += 1;
        throw new Error('不应发起请求');
      },
    });
    reporter.record({ reason: 'renderer-gone', process: 'renderer' });
    await checkAsync('运行时：崩溃上报未同意时零请求', async () => {
      const r = await reporter.flushOnStart();
      assert.equal(calls, 0, '未同意却发起了请求');
      assert.equal(r.skipped, 'offline', `skip 原因错误：${JSON.stringify(r)}`);
      const fields = Object.keys(reporter.list(1)[0]);
      for (const forbidden of ['url', 'title', 'stack', 'message', 'cookie', 'token']) {
        ok(!fields.includes(forbidden), `事件含禁止字段 ${forbidden}`);
      }
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
await checkAsync('运行时：建议 provider 空配置返回 offline', async () => {
  const suggest = createSuggestProvider({ getConfig: () => ({}) });
  const r = await suggest('测试词');
  assert.equal(r.enabled, false);
  assert.equal(r.reason, 'offline');
  assert.deepEqual(r.items, []);
});

// ---------------------------------------------------------------------------
// 3) 提交元数据完整性
// ---------------------------------------------------------------------------
check('元数据必备章节齐全', () => {
  for (const h of [
    '## 1. 身份与上架字段',
    '## 2. 商店描述（短）',
    '## 3. 商店描述（完整',
    '## 4. 功能声明',
    '## 5. `runFullTrust` 用途说明',
    '## 6. 年龄分级问卷',
    '## 7. 截图清单',
    '## 8. 其他提交字段',
    '## 9. 提交前总检查清单',
  ]) {
    has(meta, h, '提交元数据');
  }
});
check('描述中英双语且短描述不超限', () => {
  const zhShort = /\*\*中文（≤200 字符）\*\*\n\n> (.*)/.exec(meta)?.[1] || '';
  const enShort = /\*\*English \(≤200 chars\)\*\*\n\n> (.*)/.exec(meta)?.[1] || '';
  ok(zhShort.length > 20 && zhShort.length <= 200, `中文短描述长度 ${zhShort.length}`);
  ok(enShort.length > 20 && enShort.length <= 200, `英文短描述长度 ${enShort.length}`);
  has(meta, '> 本应用可独立完成浏览', '完整描述');
  has(meta, '> This app performs all core browsing', 'English description');
});
check('外部依赖披露段与 W6 文档逐字一致', () => {
  const line = '本应用可独立完成浏览、标签管理、下载、广告过滤与本地数据管理，无需安装额外软件。';
  has(disclosure, line, '披露文档');
  has(meta, line, '提交元数据');
  const enLine =
    'This app performs all core browsing, tab management, downloads, content filtering and local data management without additional software.';
  has(disclosure, enLine, '披露文档');
  has(meta, enLine, '提交元数据');
});
check('功能声明与 runFullTrust 用途说明无越界申请', () => {
  has(meta, 'broadFileSystemAccess', '功能声明');
  ok(/broadFileSystemAccess \| \*\*否\*\*/.test(meta), 'broadFileSystemAccess 未明确拒绝');
  has(meta, 'Chromium 156', '引擎说明');
  has(meta, 'runFullTrust', '用途说明');
  has(meta, 'windows.protocol', '协议说明');
});
check('年龄分级问卷覆盖广告/UGC/购买/数据收集', () => {
  for (const k of ['暴力', '裸露', '赌博', '用户生成内容', '可购买数字商品', '广告', '数据收集']) {
    has(meta, k, '年龄分级问卷');
  }
});
// JPEG 尺寸从 SOF 标记读取（PNG 走固定偏移即可，JPEG 需扫描段）。
function jpegSize(buf) {
  let i = 2;
  while (i < buf.length - 9) {
    if (buf[i] !== 0xff) { i += 1; continue; }
    let marker = buf[i + 1];
    while (marker === 0xff) { i += 1; marker = buf[i + 1]; }
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    const segLen = buf.readUInt16BE(i + 2);
    if (segLen < 2) break;
    if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
      return { w: buf.readUInt16BE(i + 7), h: buf.readUInt16BE(i + 5) };
    }
    i += 2 + segLen;
  }
  return { w: 0, h: 0 };
}
check('截图清单引用的素材真实存在', () => {
  // 清单同时允许 .png / .jpg / .jpeg：真实素材是 png+jpg 混合，只认 png 会把 jpg 漏掉。
  const listed = [...meta.matchAll(/`((?:\.screenshots\/)?[^`]+\.(?:png|jpe?g))`/gi)]
    .map((m) => (m[1].startsWith('.screenshots/') ? m[1] : `.screenshots/${m[1]}`))
    .filter((p, i, arr) => arr.indexOf(p) === i);
  // 下限对齐 .screenshots/ 中真实存在的 3 张；要更多须先补真实截图再提高此值。
  ok(listed.length >= 3, `截图清单不足 3 张（${listed.length}）`);
  // .screenshots/ 被 gitignore：干净 clone（含 CI）没有素材。
  // 清单完整性仍校验，逐张存在性/尺寸只在素材在场时校验，提交前由本地门禁兜住。
  if (!existsSync(join(ROOT, '.screenshots'))) {
    warnings.push('截图素材不在场（.screenshots/ 被 gitignore）：跳过逐张校验，提交前需本地核对');
    return;
  }
  for (const rel of listed) {
    ok(existsSync(join(ROOT, rel)), `截图不存在 ${rel}`);
    const buf = readFileSync(join(ROOT, rel));
    const isPng = buf.subarray(1, 4).toString() === 'PNG';
    const isJpg = buf[0] === 0xff && buf[1] === 0xd8;
    ok(isPng || isJpg, `不是 PNG/JPEG ${rel}`);
    const { w, h } = isPng
      ? { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) }
      : jpegSize(buf);
    ok(w >= 600 && h >= 600, `${rel} 尺寸过小 ${w}x${h}`);
  }
});
check('W1 身份占位符只在维护者文档，不进公开页', () => {
  const placeholders = [...policy.matchAll(/\{\{[A-Z_]+\}\}/g)].map((m) => m[0]);
  ok(placeholders.length >= 1, '政策文档未列出 W1 身份占位符');
  // W1 已回填的 URL 不应再是占位符，但仍必须在政策与元数据里逐字一致
  for (const p of ['{{SUPPORT_URL}}', '{{PRIVACY_URL}}']) {
    ok(!policy.includes(p), `政策文档仍残留已回填占位符 ${p}`);
    ok(!meta.includes(p), `提交元数据仍残留已回填占位符 ${p}`);
  }
  for (const p of placeholders) {
    has(meta, p, '提交元数据');
    ok(!siteHtml.includes(p), `公开页泄露占位符 ${p}`);
  }
  ok(!siteHtml.includes('W1 阻塞'), '公开页泄露内部提交状态');
  ok(!siteHtml.includes('提交前必须替换'), '公开页泄露维护者章节');
});
check('W1 已回填 URL 在政策与元数据中逐字一致', () => {
  const support = 'https://github.com/TanXiangCHEN/mini-browser/issues';
  const privacyUrl = 'https://tanxiangchen.github.io/mini-browser/privacy/';
  for (const u of [support, privacyUrl]) {
    has(policy, u, '隐私政策');
    has(meta, u, '提交元数据');
    ok(!siteHtml.includes(u), '公开页不应暴露内部 URL 清单');
  }
});
check('公开托管页自包含（无外链脚本/字体/图片）', () => {
  ok(siteHtml.startsWith('<!doctype html>'), '缺 doctype');
  ok(!/<script\b/i.test(siteHtml), '公开页含脚本');
  ok(!/<link\b/i.test(siteHtml), '公开页含外部 link');
  ok(!/(src|href)\s*=\s*["']https?:/i.test(siteHtml), '公开页含外部资源');
  has(siteHtml, '隐私政策', '公开页');
  has(siteHtml, 'Privacy Policy', '公开页');
});
check('公开页与 Markdown 唯一真相源一致', () => {
  const r = spawnSync(
    process.execPath,
    [join(ROOT, 'scripts', 'build-privacy-site.mjs'), '--check'],
    {
      cwd: ROOT,
      encoding: 'utf8',
    },
  );
  assert.equal(r.status, 0, (r.stdout || '') + (r.stderr || ''));
});

// ---------------------------------------------------------------------------
// 4) 可选：公开 URL 实测（W1 未回填时只提示，不判失败）
// ---------------------------------------------------------------------------
const urlIdx = process.argv.indexOf('--url');
const publicUrl = urlIdx >= 0 ? process.argv[urlIdx + 1] : '';
if (!publicUrl) {
  warnings.push(
    '政策公开 URL 本轮未实测：需用 --url https://tanxiangchen.github.io/mini-browser/privacy/ 验收',
  );
} else {
  await checkAsync(`政策 URL 可匿名访问：${publicUrl}`, async () => {
    const u = new URL(publicUrl);
    assert.equal(u.protocol, 'https:', '政策 URL 必须是 https');
    const res = await fetch(u, { signal: AbortSignal.timeout(10000) });
    assert.equal(res.status, 200, `HTTP ${res.status}`);
    const body = await res.text();
    has(body, '隐私政策', '公开政策页');
    has(body, 'Privacy Policy', '公开政策页');
    ok(!body.includes('{{'), '公开页含未替换占位符');
    // 可用性通过不代表内容已更新：本地改动未提交/推送时 Pages 仍是旧版。
    // 只报 WARN 不判失败，提交推送后重跑本命令应回到 0 WARN。
    if (body.trim() !== siteHtml.trim()) {
      warnings.push('线上政策页与本地生成物不一致：提交并推送后重跑验收');
    }
  });
}

console.log('');
if (warnings.length) {
  for (const w of warnings) console.log(`  [WARN] ${w}`);
}
console.log(`[W8] ${pass} 项通过 · ${failures.length} 项失败 · ${warnings.length} 项待办`);
if (failures.length) {
  console.error('[W8] 失败项：');
  for (const f of failures) console.error('  - ' + f);
  process.exitCode = 1;
}
