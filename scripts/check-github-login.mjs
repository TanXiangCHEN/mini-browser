#!/usr/bin/env node
/**
 * GitHub 登录可达性门禁：npm run github:login:check
 *
 * 背景（2026-12-10 实测）：hardened 档下访问 github.com/session 被 GitHub
 * 以 422 拒绝，页面渲染 "What? Your browser did something unexpected"。
 * 根因是 github.com 未列入「验证友好站点」，被完整注入反指纹 +
 * 强制改写请求头（DNT / Sec-GPC / Accept-Language / Sec-CH-UA / Referer），
 * 与 GitHub 登录风控要求的「真实一致设备信号」冲突。
 *
 * 修复：把 github.com 纳入 DEFAULT_VERIFICATION_FRIENDLY_HOSTS，
 * 走温和模式（补齐原生 API，但不加噪、不改硬件画像、不改请求头）。
 *
 * 本门禁验证：
 *   1. github.com 及其登录/session/子域被识别为友好站点；
 *   2. 普通站点不受影响（防护未削弱）；
 *   3. 友好站点下请求头不被强改（DNT/GPC/Accept-Language/Referer 原样）；
 *   4. 注入脚本源码里的 FRIENDLY_HOSTS 含 github.com（页内走 GENTLE）；
 *   5. 登录 POST 是同源，不会被「密码跨站提交」拦截。
 *
 * 这是纯函数级门禁（不联网、不启动 Electron、不需要账号）；
 * 真实登录是否成功受账号状态 / 2FA / 代理 IP 影响，不在本门禁覆盖范围。
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import {
  DEFAULT_VERIFICATION_FRIENDLY_HOSTS,
  isVerificationFriendlyHost,
  sanitizeRequestHeaders,
  isThirdParty,
} from '../electron/privacy/policy.mjs';

const require = createRequire(import.meta.url);
const { buildMainWorldSource } = require('../electron/privacy/inject.cjs');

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

console.log('[github:login] GitHub 登录可达性门禁');

// --- 1. 友好站点识别 ---------------------------------------------------------
check('github.com 在默认友好站点名单中', () => {
  assert(
    DEFAULT_VERIFICATION_FRIENDLY_HOSTS.map((h) => String(h).toLowerCase()).includes('github.com'),
    '默认名单缺少 github.com',
  );
});

check('github.com 登录相关 URL 全部识别为友好站点', () => {
  const urls = [
    'https://github.com/',
    'https://github.com/login',
    'https://github.com/session',
    'https://github.com/login/oauth/authorize',
    'https://www.github.com/session',
    'https://gist.github.com/',
  ];
  for (const u of urls) {
    assert(isVerificationFriendlyHost(u) === true, `${u} 未被识别为友好站点`);
  }
});

check('普通站点与仿冒域名不被误判为友好站点', () => {
  for (const u of [
    'https://example.com/session',
    'https://github.com.evil.test/session',
    'https://notgithub.com/session',
  ]) {
    assert(isVerificationFriendlyHost(u) === false, `${u} 被误判为友好站点`);
  }
});

// --- 2. 注入脚本走温和模式 ---------------------------------------------------
check('注入脚本源码的 FRIENDLY_HOSTS 含 github.com', () => {
  const src = buildMainWorldSource({
    antiFingerprint: true,
    verificationFriendlyHosts: DEFAULT_VERIFICATION_FRIENDLY_HOSTS,
    chromeMajor: 156,
    chromeFull: '156.0.8078.100',
    profile: null,
  });
  assert(
    /"github\.com"/.test(src),
    '生成的主世界脚本里没有 github.com，页内不会走 GENTLE 温和模式',
  );
});

// --- 3. 请求头不被强改 -------------------------------------------------------
// 模拟 engine.mjs 在 friendly 分支的调用参数（trailMode off / sendDnt false /
// alignLanguage null），验证登录请求头保持浏览器原生值。
check('友好站点请求头不发 DNT / Sec-GPC / 不改语言 / 不伪造 Referer', () => {
  const headers = {
    Referer: 'https://github.com/login',
    'Accept-Language': 'en-US,en;q=0.9',
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/156.0.0.0 Safari/537.36',
  };
  const url = 'https://github.com/session';
  const friendly = isVerificationFriendlyHost(url);
  const r = sanitizeRequestHeaders(headers, {
    thirdParty: false,
    requestUrl: url,
    stripThirdPartyCookies: true,
    trimReferer: true,
    trailMode: friendly ? 'off' : 'fake',
    profileReferrer: 'https://www.baidu.com/',
    navigation: true,
    sendDnt: !friendly, // engine.mjs: o.sendDnt && !friendly
    alignLanguage: friendly ? null : 'zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7',
    dntValue: '1',
    gpcValue: true,
    clientHints: null,
  });
  const keys = Object.keys(r.headers);
  assert(!keys.some((k) => k.toLowerCase() === 'dnt'), '友好站点不应被加 DNT');
  assert(!keys.some((k) => k.toLowerCase() === 'sec-gpc'), '友好站点不应被加 Sec-GPC');
  assert.equal(r.headers['Accept-Language'], 'en-US,en;q=0.9', '友好站点语言不应被改写');
  assert.equal(r.headers['Referer'], 'https://github.com/login', '友好站点 Referer 不应被伪造');
});

// --- 4. 防护未削弱 ------------------------------------------------------------
check('非友好站点仍按强化档强改请求头', () => {
  const headers = {
    Referer: 'https://www.baidu.com/s?wd=x',
    'Accept-Language': 'en-US,en;q=0.9',
  };
  const url = 'https://example.com/page';
  const r = sanitizeRequestHeaders(headers, {
    thirdParty: true,
    requestUrl: url,
    stripThirdPartyCookies: true,
    trimReferer: true,
    trailMode: 'fake',
    profileReferrer: 'https://www.baidu.com/',
    navigation: true,
    sendDnt: true,
    alignLanguage: 'zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7',
    dntValue: '1',
    gpcValue: true,
    clientHints: null,
  });
  assert(r.headers.DNT === '1', '非友好站点应仍被加 DNT（防护被削弱）');
  assert.equal(r.headers['Accept-Language'], 'zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7');
});

// --- 5. 跨站密码表单判定 -----------------------------------------------------
check('GitHub 登录 POST 与登录页同源，不被跨站提交拦截', () => {
  // form action=https://github.com/session，所在页 https://github.com/login
  assert(
    isThirdParty('https://github.com/session', 'https://github.com/login') === false,
    'github.com/session 被误判为跨站，会被「阻止密码跨站提交」拦截',
  );
});

console.log(`[github:login] ${passed}/7 通过`);
