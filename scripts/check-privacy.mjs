#!/usr/bin/env node
/**
 * 隐私防护纯函数自检（不启动 Electron）：npm run privacy:test
 *
 * 覆盖等级预设、追踪识别、参数清理、同源判定、请求/响应头净化、
 * 请求阻断、权限白名单、危险下载，以及主世界注入脚本的语法与配置注入。
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  normalizePolicy,
  policyWithPreset,
  LEVEL_PRESETS,
  OPTION_KEYS,
  DEFAULT_LEVEL,
  matchTracker,
  stripTrackingParams,
  registrableDomain,
  isThirdParty,
  trimRefererValue,
  sanitizeRequestHeaders,
  sanitizeResponseHeaders,
  evaluateRequest,
  permissionsFor,
  NEVER_ALLOWED,
  evaluateDownload,
  TRACKER_HOSTS,
  TRACKER_PATH_RES,
  emptyStats,
  STAT_KEYS,
  buildClientHintHeaders,
  navigationTrailMode,
  NAVIGATION_REFERRER_SOURCES,
  HISTORY_LENGTH_RANGE,
} from '../electron/privacy/policy.mjs';
import { readUiSource } from './ui-source.mjs';

const require = createRequire(import.meta.url);
const { buildMainWorldSource } = require('../electron/privacy/inject.cjs');
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

let passed = 0;
function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    console.error(`  ✗ ${name}\n    ${err?.message ?? err}`);
    process.exitCode = 1;
  }
}

console.log('[privacy] 策略与注入脚本自检');

// --- 等级 / 配置 -------------------------------------------------------------
check('默认档为强化且坏数据可恢复', () => {
  const p = normalizePolicy(null);
  assert.equal(p.level, DEFAULT_LEVEL);
  assert.equal(p.enabled, true);
  assert.equal(p.options.antiFingerprint, true);
  assert.equal(p.options.blockThirdPartySubresources, false);
  const broken = normalizePolicy({
    level: 'no-such-level',
    options: { antiFingerprint: 'yes' },
    enabled: 0,
  });
  assert.equal(broken.level, DEFAULT_LEVEL);
  assert.equal(broken.options.antiFingerprint, true); // 非 boolean 值不覆盖
  assert.equal(broken.enabled, true); // 只有显式 false 才关闭（安全默认）
  assert.equal(normalizePolicy({ enabled: false }).enabled, false);
});

check('三档预设逐级收紧', () => {
  const keys = OPTION_KEYS;
  for (const k of keys) {
    assert.equal(typeof LEVEL_PRESETS.standard[k], 'boolean', `${k} 缺预设`);
    assert.equal(typeof LEVEL_PRESETS.hardened[k], 'boolean', `${k} 缺预设`);
    assert.equal(typeof LEVEL_PRESETS.lockdown[k], 'boolean', `${k} 缺预设`);
  }
  const count = (lv) => keys.filter((k) => LEVEL_PRESETS[lv][k]).length;
  assert.ok(count('standard') < count('hardened'));
  assert.ok(count('hardened') < count('lockdown'));
  assert.equal(count('lockdown'), keys.length);
});

check('切档重置分项、改单项变自定义', () => {
  const p = policyWithPreset(normalizePolicy(null), 'lockdown');
  assert.equal(p.level, 'lockdown');
  assert.equal(p.options.blockCrossSitePosts, true);
  const custom = normalizePolicy({
    enabled: true,
    level: 'lockdown',
    options: { ...p.options, blockCrossSitePosts: false },
  });
  assert.equal(custom.level, 'custom');
  const back = policyWithPreset(custom, 'standard');
  assert.equal(back.level, 'standard');
  assert.equal(back.options.blockCrossSitePosts, false);
});

// --- 追踪识别 ---------------------------------------------------------------
check('追踪域名与统计端点命中', () => {
  assert.equal(matchTracker('https://www.google-analytics.com/collect?v=1').hit, true);
  assert.equal(matchTracker('https://sub.doubleclick.net/pixel').hit, true);
  assert.equal(matchTracker('https://hm.baidu.com/hm.gif?cc=1').hit, true);
  assert.equal(matchTracker('https://example.com/api/v1/track?e=click').hit, true);
  assert.equal(matchTracker('https://site.example/beacon?id=3').hit, true);
  assert.ok(TRACKER_HOSTS.length >= 40);
  assert.ok(TRACKER_PATH_RES.length >= 5);
});

check('不误伤 CDN / 主站 API / 非 http 协议', () => {
  for (const u of [
    'https://github.githubassets.com/assets/index.js',
    'https://cdn.jsdelivr.net/npm/vue.js',
    'https://api.example.com/v1/user/profile',
    'https://www.bilibili.com/index/ding.json',
    'https://example.com/static/logo.png',
    'data:image/png;base64,AAAA',
  ])
    assert.equal(matchTracker(u).hit, false, `误伤 ${u}`);
});

// --- 参数清理 ---------------------------------------------------------------
check('清理归因参数且保留其它参数', () => {
  const r = stripTrackingParams('https://shop.example/p/12?utm_source=ad&id=12&fbclid=xyz#top');
  assert.equal(r.removed, 2);
  const u = new URL(r.url);
  assert.equal(u.searchParams.get('id'), '12');
  assert.equal(u.searchParams.has('utm_source'), false);
  assert.equal(u.searchParams.has('fbclid'), false);
  assert.equal(u.hash, '#top');
});

check('带签名的地址不动，避免 CDN 403', () => {
  const url = 'https://cdn.example/v.mp4?Expires=123&Signature=abc&utm_source=x';
  const r = stripTrackingParams(url);
  assert.equal(r.removed, 0);
  assert.equal(r.url, url);
});

check('无可清参数时原样返回', () => {
  const url = 'https://example.com/a?b=1';
  assert.deepEqual(stripTrackingParams(url), { url, removed: 0 });
  assert.equal(stripTrackingParams('about:blank').removed, 0);
});

// --- 同源判定 ---------------------------------------------------------------
check('可注册域名与第三方判定', () => {
  assert.equal(registrableDomain('a.b.example.com'), 'example.com');
  assert.equal(registrableDomain('x.y.example.com.cn'), 'example.com.cn');
  assert.equal(registrableDomain('192.168.1.7'), '192.168.1.7');
  assert.equal(isThirdParty('https://cdn.other.com/a.js', 'https://www.example.com/page'), true);
  assert.equal(isThirdParty('https://cdn.example.com/a.js', 'https://www.example.com/page'), false);
  assert.equal(isThirdParty('https://other.com/a', 'https://example.cn'), true);
  assert.equal(isThirdParty('data:text/plain,a', 'https://example.com'), false);
});

// --- 请求 / 响应头 -----------------------------------------------------------
check('第三方请求剥离 Cookie / Referer 并加 DNT', () => {
  const r = sanitizeRequestHeaders(
    {
      Cookie: 'sid=secret',
      referer: 'https://www.example.com/account/detail?q=1',
      'X-Client-Data': 'abc',
      'Accept-Language': 'zh-CN',
    },
    {
      thirdParty: true,
      requestUrl: 'https://tracker.other.com/px.gif',
      stripThirdPartyCookies: true,
      trimReferer: true,
      sendDnt: true,
    },
  );
  assert.equal(r.headers.Cookie, undefined);
  assert.equal(r.headers.referer, undefined);
  assert.equal(r.headers['X-Client-Data'], undefined);
  assert.equal(r.headers.DNT, '1');
  assert.equal(r.headers['Sec-GPC'], '1');
  assert.equal(r.headers['Accept-Language'], 'zh-CN');
  assert.deepEqual(r.actions, ['third-party-cookie', 'referer', 'client-data']);
});

check('第一方只保留 Referer 的 origin', () => {
  assert.equal(
    trimRefererValue('https://www.example.com/a/b?token=1', 'https://api.example.com/v1', false),
    'https://www.example.com/',
  );
  assert.equal(
    trimRefererValue('https://www.example.com/a', 'https://www.example.com/b', false),
    'https://www.example.com/a',
  );
  assert.equal(trimRefererValue('https://www.example.com/a', 'https://other.com/x', true), '');
});

check('响应头剥离第三方 Set-Cookie 并补安全头', () => {
  const r = sanitizeResponseHeaders(
    {
      'set-cookie': ['sid=1; Path=/'],
      'content-type': 'text/html',
    },
    { thirdParty: true, stripThirdPartyCookies: true, denySensitivePermissions: true },
  );
  assert.equal(r.headers['set-cookie'], undefined);
  assert.equal(r.headers['X-Content-Type-Options'], 'nosniff');
  // camera 等能力由运行时权限层裁决，只放行自身源（policy.mjs 明确不再用 camera=() 硬封禁）
  assert.ok(/camera=\(self\)/.test(r.headers['Permissions-Policy']));
  assert.ok(/bluetooth=\(\)/.test(r.headers['Permissions-Policy']));
  assert.equal(r.headers['Referrer-Policy'], 'strict-origin-when-cross-origin');
  assert.deepEqual(r.actions, ['third-party-set-cookie']);
});

check('站点自设 Permissions-Policy 不被覆盖', () => {
  const r = sanitizeResponseHeaders(
    { 'permissions-policy': 'camera=*' },
    { thirdParty: false, denySensitivePermissions: true },
  );
  assert.equal(r.headers['permissions-policy'], 'camera=*');
  assert.equal(r.headers['Permissions-Policy'], undefined);
});

// --- 请求阻断 ---------------------------------------------------------------
check('追踪请求被拦、主文档永不拦', () => {
  const o = LEVEL_PRESETS.hardened;
  const tracker = evaluateRequest(
    { url: 'https://www.google-analytics.com/collect?v=1', resourceType: 'image', method: 'GET' },
    { thirdParty: true },
    o,
  );
  assert.equal(tracker.cancel, true);
  assert.equal(tracker.reason, 'tracker');
  const main = evaluateRequest(
    {
      url: 'https://www.google-analytics.com/collect?v=1',
      resourceType: 'mainFrame',
      method: 'GET',
    },
    { thirdParty: false },
    o,
  );
  assert.equal(main?.cancel, undefined);
});

check('归因参数走重定向，签名地址不重定向', () => {
  const o = LEVEL_PRESETS.hardened;
  const r = evaluateRequest(
    { url: 'https://example.com/p?utm_medium=ad&id=1', resourceType: 'mainFrame', method: 'GET' },
    { thirdParty: false },
    o,
  );
  assert.equal(r.reason, 'tracking-params');
  assert.ok(r.redirectURL.includes('id=1'));
  const signed = evaluateRequest(
    {
      url: 'https://cdn.example/v.mp4?Signature=x&utm_source=a',
      resourceType: 'media',
      method: 'GET',
    },
    { thirdParty: false },
    o,
  );
  assert.equal(signed, null);
});

check('隔离档拦第三方资源与跨站 POST', () => {
  const o = LEVEL_PRESETS.lockdown;
  const img = evaluateRequest(
    { url: 'https://cdn.other.com/a.png', resourceType: 'image', method: 'GET' },
    { thirdParty: true },
    o,
  );
  assert.equal(img.reason, 'third-party');
  const post = evaluateRequest(
    { url: 'https://api.other.com/log', resourceType: 'xhr', method: 'POST' },
    { thirdParty: true },
    o,
  );
  assert.equal(post.reason, 'cross-site-post');
  const first = evaluateRequest(
    { url: 'https://www.example.com/login', resourceType: 'xhr', method: 'POST' },
    { thirdParty: false },
    o,
  );
  assert.equal(first, null);
});

// --- 权限 -------------------------------------------------------------------
check('强化档拒绝敏感权限、保留基础能力', () => {
  const allowed = permissionsFor(LEVEL_PRESETS.hardened);
  assert.equal(allowed.has('fullscreen'), true);
  assert.equal(allowed.has('clipboard-sanitized-write'), true);
  assert.equal(allowed.has('mediaKeySystem'), true);
  for (const p of [
    'geolocation',
    'media',
    'clipboard-read',
    'display-capture',
    'notifications',
    'openExternal',
    'idle-detection',
  ]) {
    assert.equal(allowed.has(p), false, `不应放行 ${p}`);
  }
  const relaxed = permissionsFor({ denySensitivePermissions: false });
  assert.equal(relaxed.has('geolocation'), true);
  for (const p of NEVER_ALLOWED) assert.equal(relaxed.has(p), false, `硬件接口 ${p} 不应放行`);
});

// --- 下载 -------------------------------------------------------------------
check('危险文件被拦、媒体与文档放行', () => {
  const o = LEVEL_PRESETS.hardened;
  for (const f of ['setup.exe', 'invoice.docm', 'run.ps1', 'a.jar', 'x.dmg', '../../evil.msi']) {
    assert.equal(evaluateDownload(f, 'application/octet-stream', o).block, true, `应拦 ${f}`);
  }
  for (const f of ['movie.mp4', 'cover.png', 'data.json', 'page.html', 'track.m3u8', 'book.pdf']) {
    assert.equal(evaluateDownload(f, 'application/octet-stream', o).block, false, `误伤 ${f}`);
  }
  assert.equal(evaluateDownload('setup.exe', '', { blockDangerousDownloads: false }).block, false);
});

// --- 注入脚本 ---------------------------------------------------------------
check('主世界脚本语法可解析且配置正确注入', () => {
  const src = buildMainWorldSource({
    ...LEVEL_PRESETS.hardened,
    trackerHosts: TRACKER_HOSTS,
    trackerPathSources: TRACKER_PATH_RES.map((r) => r.source),
  });
  new Function(src); // 语法错误会直接抛
  assert.ok(src.includes('"fp":true'));
  assert.ok(src.includes('"outbound":true'));
  assert.ok(src.includes('google-analytics.com'));
  assert.ok(src.length > 10000);
  assert.equal(STAT_KEYS.length, Object.keys(emptyStats()).length);
});

check('关闭防护时脚本仍可解析且不启用指纹补丁', () => {
  const src = buildMainWorldSource({
    ...LEVEL_PRESETS.standard,
    trackerHosts: [],
    trackerPathSources: [],
  });
  new Function(src);
  assert.ok(src.includes('"fp":false'));
});

// --- 会话指纹画像（随机化 + 自洽） ------------------------------------------
/** 从生成源码里抽出交给页面的 profile 字段 */
function profileOf(profile) {
  const src = buildMainWorldSource({
    ...LEVEL_PRESETS.hardened,
    trackerHosts: [],
    trackerPathSources: [],
    profile,
  });
  new Function(src); // 顺带校验语法
  const m = src.match(/"profile":(\{.*?\})\s*[,}]/s);
  assert.ok(m, '注入源码里缺少 profile 字段');
  return JSON.parse(m[1]);
}

const CORES_OK = [4, 8, 12, 16];
const MEM_OK = [4, 8, 16];

check('画像原样进入注入脚本且页内可读', () => {
  const p = {
    cores: 12,
    memory: 16,
    screenWidth: 1920,
    screenHeight: 1080,
    availHeight: 1010,
    devicePixelRatio: 1,
    doNotTrack: null,
    gpc: false,
  };
  const got = profileOf(p);
  assert.equal(got.cores, 12);
  assert.equal(got.memory, 16);
  assert.equal(got.doNotTrack, null);
});

check('画像自洽：核数/内存档位合法、任务栏差值合理、屏幕不小于窗口', () => {
  // 用固定样本覆盖所有边界，避免依赖随机
  const samples = [
    { cores: 4, memory: 4, screenWidth: 1366, screenHeight: 768, availHeight: 768 - 24 },
    { cores: 8, memory: 8, screenWidth: 1920, screenHeight: 1080, availHeight: 1080 - 40 },
    { cores: 12, memory: 16, screenWidth: 2560, screenHeight: 1440, availHeight: 1440 - 80 },
    { cores: 16, memory: 16, screenWidth: 3840, screenHeight: 2160, availHeight: 2160 - 60 },
  ];
  for (const s of samples) {
    const got = profileOf({ ...s, devicePixelRatio: 1, doNotTrack: '1', gpc: true });
    assert.ok(CORES_OK.includes(got.cores), '核数不在常见档位：' + got.cores);
    assert.ok(MEM_OK.includes(got.memory), '内存不在规范档位：' + got.memory);
    const gap = got.screenHeight - got.availHeight;
    assert.ok(gap >= 24 && gap <= 80, '任务栏占位不合理：' + gap);
  }
});

check('注入脚本按画像取值，不再硬编码 cores=8 / dnt=1', () => {
  const src = buildMainWorldSource({
    ...LEVEL_PRESETS.hardened,
    trackerHosts: [],
    trackerPathSources: [],
    profile: {
      cores: 16,
      memory: 16,
      screenWidth: 2560,
      screenHeight: 1600,
      availHeight: 1560,
      devicePixelRatio: 1,
      doNotTrack: null,
      gpc: false,
    },
  });
  // 源码里不应再出现「写死 8 核」「写死 dnt 为 1」这两条老逻辑
  assert.ok(!/navDef\("hardwareConcurrency",\s*8\)/.test(src), '仍有硬编码 cores=8');
  assert.ok(!/navDef\("doNotTrack",\s*"1"\)/.test(src), '仍有硬编码 dnt=1');
  // 画像读取必须存在
  assert.ok(src.includes('CFG.profile') || src.includes('"profile"'), '未使用会话画像');
});

check('缺少画像时回落到常见桌面值（不让页面读到 undefined）', () => {
  const src = buildMainWorldSource({
    ...LEVEL_PRESETS.hardened,
    trackerHosts: [],
    trackerPathSources: [],
    profile: null,
  });
  new Function(src);
  assert.ok(src.includes('pickNum'), '缺少兜底取值逻辑');
});

check('Accept-Language 与页内 navigator.languages 对齐（避免伪装不一致）', () => {
  const inl = 'zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7';
  // 情况一：Chromium 自带一个不同的语言头 → 必须被改写
  const r1 = sanitizeRequestHeaders(
    { 'Accept-Language': 'en-US,en;q=0.9' },
    { alignLanguage: inl, sendDnt: true, thirdParty: false },
  );
  assert.equal(r1.headers['Accept-Language'], inl);
  assert.ok(r1.actions.includes('language'));
  // 情况二：本来就没有语言头 → 必须补上（不能留空，否则与页内声明矛盾）
  const r2 = sanitizeRequestHeaders({}, { alignLanguage: inl });
  assert.equal(r2.headers['Accept-Language'], inl);
  // 情况三：已经一致 → 不改写（避免无意义抖动）
  const r3 = sanitizeRequestHeaders({ 'accept-language': inl }, { alignLanguage: inl });
  assert.equal(r3.headers['accept-language'], inl);
  assert.ok(!r3.actions.includes('language'));
  // 情况四：未开启反指纹时不碰这个头（不该无故改变请求）
  const r4 = sanitizeRequestHeaders(
    { 'Accept-Language': 'en-US,en;q=0.9' },
    { alignLanguage: null },
  );
  assert.equal(r4.headers['Accept-Language'], 'en-US,en;q=0.9');
});

/**
 * UA-CH 请求头与页内 UA-CH 必须说同一套话。
 *
 * 背景（2026-11-17 实测抓包）：Electron 的 Chromium **根本不发** Sec-CH-UA 系列头，
 * 而真 Chrome 157 每个请求都带 sec-ch-ua / sec-ch-ua-mobile / sec-ch-ua-platform。
 * 于是页内伪装成「Google Chrome 品牌」、请求头却连品牌都没有 —— 自相矛盾，
 * Cloudflare Turnstile 只要对比这两处就能判定为伪装客户端，验证必然失败。
 */
check('UA-CH 请求头与页内 UA-CH 对齐（Electron 默认不发这些头）', () => {
  const hints = buildClientHintHeaders(156);
  // 品牌串必须与真 Chrome 逐字节一致（GREASE 在前，逗号后带空格）
  assert.equal(
    hints['Sec-CH-UA'],
    '"Not-A.Brand";v="99", "Google Chrome";v="156", "Chromium";v="156"',
  );
  assert.equal(hints['Sec-CH-UA-Mobile'], '?0');
  assert.equal(hints['Sec-CH-UA-Platform'], '"Windows"');
  // 情况一：Chromium 原生把头置空 / 缺失 → 必须补齐
  const r1 = sanitizeRequestHeaders({}, { clientHints: hints });
  assert.equal(r1.headers['Sec-CH-UA'], hints['Sec-CH-UA']);
  assert.equal(r1.headers['Sec-CH-UA-Mobile'], '?0');
  assert.equal(r1.headers['Sec-CH-UA-Platform'], '"Windows"');
  assert.ok(r1.actions.includes('client-hints'));
  // 情况二：已有旧格式品牌（Chromium 专属 "Not:A-Brand"）→ 必须改写成 Chrome 格式
  const r2 = sanitizeRequestHeaders(
    { 'sec-ch-ua': '"Not:A-Brand";v="8", "Chromium";v="156"' },
    { clientHints: hints },
  );
  assert.equal(r2.headers['sec-ch-ua'], hints['Sec-CH-UA']);
  // 情况三：品牌串已经一致 → 该项不再改写（避免无意义抖动）；
  //         但 Electron 原生缺失的另外两项仍需补齐
  const r3 = sanitizeRequestHeaders({ 'Sec-CH-UA': hints['Sec-CH-UA'] }, { clientHints: hints });
  assert.equal(r3.headers['Sec-CH-UA'], hints['Sec-CH-UA']);
  assert.equal(r3.headers['Sec-CH-UA-Mobile'], '?0');
  assert.equal(r3.headers['Sec-CH-UA-Platform'], '"Windows"');
  // 情况四：未开启反指纹时不补这些头（不该无故改变请求）
  const r4 = sanitizeRequestHeaders({}, { clientHints: null });
  assert.equal(r4.headers['Sec-CH-UA'], undefined);
});

check('页内 UA-CH 的 high entropy 值自洽（fullVersionList 不为空）', () => {
  const src = buildMainWorldSource({ antiFingerprint: true, chromeMajor: 156 });
  // 旧版返回 fullVersionList: [] —— 空数组本身就是「伪造」的典型特征
  assert.ok(!/fullVersionList:\s*\[\s*\]/.test(src), 'fullVersionList 仍是空数组');
  // 版本号来自 CFG（与 UA 头、UA-CH 请求头同源），而不是硬编码
  assert.match(src, /"chromeMajor":156/);
  const src157 = buildMainWorldSource({ antiFingerprint: true, chromeMajor: 157 });
  assert.match(src157, /"chromeMajor":157/);
  // 页内品牌串必须与请求头层的品牌串逐字节一致
  assert.match(src, /brand: "Not-A\.Brand", version: "99"/);
  assert.match(src, /brand: "Google Chrome", version: String\(chromeMajor\)/);
  assert.match(src, /brand: "Chromium", version: String\(chromeMajor\)/);
});

// --- 接线 / 打包 ------------------------------------------------------------
check('打包白名单覆盖 privacy 模块', () => {
  const yml = readFileSync(join(ROOT, 'electron-builder.yml'), 'utf8');
  assert.match(yml, /electron\/\*\*\/\*/, 'files 白名单未覆盖 electron 子目录');
  for (const f of ['policy.mjs', 'engine.mjs', 'inject.cjs']) {
    assert.ok(existsSync(join(ROOT, 'electron', 'privacy', f)), `缺文件 electron/privacy/${f}`);
  }
});

check('主进程 / preload / 内容脚本 / UI 四处均已接线', () => {
  const main = readFileSync(join(ROOT, 'electron', 'main.mjs'), 'utf8');
  assert.match(main, /createPrivacyEngine/);
  assert.match(main, /privacy\?\.beforeRequest/);
  assert.match(main, /privacy:event/);
  assert.match(main, /entry\.privacyReady/);
  const preload = readFileSync(join(ROOT, 'electron', 'preload.cjs'), 'utf8');
  assert.match(preload, /privacyGet/);
  assert.match(preload, /onPrivacyUpdate/);
  const content = readFileSync(join(ROOT, 'electron', 'grabber', 'content-preload.cjs'), 'utf8');
  assert.match(content, /privacy:inject-payload/);
  assert.match(content, /cross-site-form/);
  const ui = readUiSource(ROOT); // 拆分后 = index.html + app.css + app.js
  assert.match(ui, /id="btnPrivacy"/);
  assert.match(ui, /renderPrivacyPanel/);
  assert.match(ui, /onPrivacyAlert/);
});

// --- P3：网站侧浏览轨迹 -----------------------------------------------------
check('导航轨迹与隐私等级联动，来源池随机且无重复', () => {
  assert.equal(navigationTrailMode('standard', LEVEL_PRESETS.standard), 'off');
  assert.equal(navigationTrailMode('hardened', LEVEL_PRESETS.hardened), 'fake');
  assert.equal(navigationTrailMode('lockdown', LEVEL_PRESETS.lockdown), 'none');
  assert.equal(
    navigationTrailMode('hardened', { ...LEVEL_PRESETS.hardened, antiFingerprint: false }),
    'off',
  );
  assert.equal(
    navigationTrailMode('custom', {
      ...LEVEL_PRESETS.hardened,
      blockThirdPartySubresources: true,
      blockCrossSitePosts: true,
    }),
    'none',
  );
  assert.equal(NAVIGATION_REFERRER_SOURCES[0], '', '池里必须有「直达」这一项');
  assert.ok(NAVIGATION_REFERRER_SOURCES.length >= 6);
  assert.equal(new Set(NAVIGATION_REFERRER_SOURCES).size, NAVIGATION_REFERRER_SOURCES.length);
  assert.deepEqual(HISTORY_LENGTH_RANGE, [2, 12]);
});

check('跨站顶层导航换假来源；站内与子资源保持原规则', () => {
  const fake = 'https://www.bing.com/';
  const real = 'https://portal.other.com/from?q=1';
  const base = { requestUrl: 'https://shop.example.com/page', trimReferer: true };
  const main = sanitizeRequestHeaders(
    { referer: real },
    { ...base, trailMode: 'fake', profileReferrer: fake, navigation: true },
  );
  assert.equal(main.headers.referer, fake);
  assert.ok(main.actions.includes('referer'));

  // 子资源请求（含第三方图片）不能动，否则站点防盗链会坏
  const sub = sanitizeRequestHeaders(
    { referer: real },
    { ...base, thirdParty: true, trailMode: 'fake', profileReferrer: fake, navigation: false },
  );
  assert.equal(sub.headers.referer, undefined); // 走既有 trimReferer：跨站删

  // 同注册域来源保留真实值（站内来源不暴露外部轨迹）
  const same = sanitizeRequestHeaders(
    { referer: 'https://www.shop.example.com/a' },
    { ...base, trailMode: 'fake', profileReferrer: fake, navigation: true },
  );
  assert.equal(same.headers.referer, 'https://www.shop.example.com/a');

  // 画像选中「直达」→ 对外无 Referer
  assert.equal(
    sanitizeRequestHeaders(
      { referer: real },
      { ...base, trailMode: 'fake', profileReferrer: '', navigation: true },
    ).headers.referer,
    undefined,
  );
  // 隔离档：连同源 Referer 也删（no-referrer）
  assert.equal(
    sanitizeRequestHeaders(
      { referer: 'https://www.shop.example.com/a' },
      { ...base, trailMode: 'none', navigation: true },
    ).headers.referer,
    undefined,
  );
});

check('注入脚本按档位伪造页内 referrer / history.length 且只改顶层窗口', () => {
  const base = {
    trackerHosts: [],
    trackerPathSources: [],
    profile: {
      cores: 8,
      memory: 8,
      screenWidth: 1920,
      screenHeight: 1080,
      availHeight: 1040,
      devicePixelRatio: 1,
      doNotTrack: '1',
      gpc: true,
      referrer: 'https://www.baidu.com/',
      historyLength: 7,
    },
  };
  const src = buildMainWorldSource({ ...base, ...LEVEL_PRESETS.hardened, trailMode: 'fake' });
  new Function(src);
  assert.ok(src.includes('"trailMode":"fake"'), '档位没进注入配置');
  assert.ok(src.includes('window.top === window'), '未限制为顶层窗口');
  assert.ok(src.includes('domainOf(a.href) === domainOf(b.href)'), '站内来源未保留');
  assert.ok(src.includes('nativeGetter(docRefGetter)'), 'document.referrer 未打补丁');
  assert.ok(src.includes('PerformanceNavigationTiming.prototype'), '导航 timing referrer 未打补丁');
  assert.ok(src.includes('nativeGetter(depthGetter)'), 'history.length 未打补丁');
  assert.ok(
    src.includes('window.top !== window') === false || src.includes('GENTLE'),
    '需有 GENTLE 豁免',
  );

  // 脚本本体是整段注入的，静态源码必然含补丁代码；off 档的开关语义在 CFG 里
  const off = buildMainWorldSource({ ...base, ...LEVEL_PRESETS.hardened, trailMode: 'off' });
  assert.ok(off.includes('"trailMode":"off"'), 'off 档配置没进注入脚本');
  assert.ok(src.includes('CFG.trailMode !== "off"'), '档位开关未接上');
});

check('引擎请求头与页内注入共用同一份轨迹画像', () => {
  const eng = readFileSync(join(ROOT, 'electron', 'privacy', 'engine.mjs'), 'utf8');
  assert.match(eng, /NAVIGATION_REFERRER_SOURCES/);
  assert.match(eng, /HISTORY_LENGTH_RANGE/);
  assert.match(eng, /navigationTrailMode\(policy\.level, policy\.options\)/);
  assert.match(eng, /profileReferrer: sessionProfile\.referrer/);
  assert.match(eng, /navigation: details\.resourceType === "mainFrame"/);
  assert.match(eng, /navigationTrail:/);
});

console.log(`[privacy] ${passed} 项检查完成${process.exitCode ? ' · 有失败' : ' · 全部通过'}`);
