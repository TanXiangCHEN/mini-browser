#!/usr/bin/env node
/**
 * 代理分流规则离线自检（npm run proxy:check）。
 *
 * 不启动 Electron、不发起任何网络请求：
 *  - 验证域名归一化 / 精确匹配 / 清单合并；
 *  - 把生成的 PAC 放进 node:vm 里真正执行一遍，模拟 Chromium 的
 *    FindProxyForURL(url, host) 调用，确认命中与不命中都正确；
 *  - 静态核对 main.mjs / index.html 确实接入了新模块，防止改着改着回退。
 */
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_SLOW_HOSTS,
  normalizeHost,
  normalizeHosts,
  mergeHosts,
  hostMatches,
  parseProxyUrl,
  buildPac,
  toPacUrl,
  toProxyRules,
} from '../electron/proxy/pac.mjs';
import { readUiSource } from './ui-source.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0;
let fail = 0;

function check(name, fn) {
  try {
    fn();
    console.log(`[proxy-check] PASS  ${name}`);
    pass++;
  } catch (err) {
    console.error(`[proxy-check] FAIL  ${name} → ${err?.message ?? err}`);
    fail++;
  }
}

/** 在独立 VM 上下文里执行 PAC，返回 FindProxyForURL 的结果字符串 */
function pacResult(pac, host) {
  const ctx = vm.createContext({});
  vm.runInContext(pac, ctx);
  return vm.runInContext(`FindProxyForURL("https://${host}/path", "${host}")`, ctx);
}

const HTTP = 'http://127.0.0.1:7890';
const SOCKS = 'socks5://127.0.0.1:1080';

console.log('[proxy-check] 代理分流规则离线自检（不联网）\n');

// --- 域名归一化 ---
check('归一化：纯域名 / 大小写 / 通配符 / 完整 URL / 带端口', () => {
  assert.equal(normalizeHost('Example.COM'), 'example.com');
  assert.equal(normalizeHost('*.example.com'), 'example.com');
  assert.equal(normalizeHost('https://WWW.Example.com/videos/1?a=b'), 'www.example.com');
  assert.equal(normalizeHost('example.com:443'), 'example.com');
});
check('归一化：拒绝空值 / IP / 非法字符 / 脚本注入', () => {
  assert.equal(normalizeHost(''), null);
  assert.equal(normalizeHost('127.0.0.1:7890'), null);
  assert.equal(normalizeHost('::1'), null);
  assert.equal(normalizeHost('example.com"); return "PROXY evil'), null);
  assert.equal(normalizeHost('not a domain'), null);
  assert.equal(normalizeHost(null), null);
});
check('批量归一化：去重、忽略非法项、稳定排序', () => {
  assert.deepEqual(normalizeHosts(['b.com', 'A.com', 'b.com', 'bad input']), ['a.com', 'b.com']);
  assert.deepEqual(normalizeHosts('not-an-array'), []);
});

// --- 清单合并 ---
check('默认清单 + 自定义追加（不覆盖内置）', () => {
  const hosts = mergeHosts({ extras: ['example.com', 'examplecdn.com'] });
  assert.equal(hosts.length, new Set(DEFAULT_SLOW_HOSTS).size + 2);
  assert.ok(hosts.includes('github.com'));
  assert.ok(hosts.includes('example.com'));
});
check('OMNIBOX_SLOW_HOSTS 仍为整体替换，追加项仍生效', () => {
  const hosts = mergeHosts({ customBase: 'a.com,b.com', extras: ['c.com'] });
  assert.deepEqual(hosts, ['a.com', 'b.com', 'c.com']);
  assert.ok(!hosts.includes('github.com'));
});
check('追加项可含逗号 / 换行 / 分号混合输入', () => {
  const hosts = mergeHosts({ customBase: 'a.com', extras: ['b.com, c.com\nd.com;e.com'] });
  assert.deepEqual(hosts, ['a.com', 'b.com', 'c.com', 'd.com', 'e.com']);
});

// --- 命中判定 ---
check('命中：精确域名与其子域，大小写不敏感', () => {
  assert.equal(hostMatches('example.com', ['example.com']), true);
  assert.equal(hostMatches('v16.example.com', ['example.com']), true);
  assert.equal(hostMatches('WWW.Example.COM', ['example.com']), true);
});
check('不误伤：相似域名 / 后缀拼接 / 无关域名', () => {
  assert.equal(hostMatches('notexample.com', ['example.com']), false);
  assert.equal(hostMatches('example.com.evil.net', ['example.com']), false);
  assert.equal(hostMatches('github.com.cn', ['github.com']), false);
  assert.equal(hostMatches('baidu.com', DEFAULT_SLOW_HOSTS), false);
});

// --- 代理地址解析 ---
check('HTTP 代理 → PROXY 指令 + Electron proxyRules', () => {
  const p = parseProxyUrl(HTTP);
  assert.equal(p.ok, true);
  assert.equal(p.pacResult, 'PROXY 127.0.0.1:7890');
  assert.equal(p.proxyRules, 'http=127.0.0.1:7890;https=127.0.0.1:7890');
  assert.equal(p.assumedPort, false);
});
check('SOCKS5 代理 → SOCKS5 指令（旧实现误写 PROXY 会连不上）', () => {
  const p = parseProxyUrl(SOCKS);
  assert.equal(p.ok, true);
  assert.equal(p.pacResult, 'SOCKS5 127.0.0.1:1080');
  assert.equal(p.proxyRules, 'socks5://127.0.0.1:1080');
});
check('无 scheme 视为 HTTP；缺端口按协议补默认并标记', () => {
  const p = parseProxyUrl('127.0.0.1:7890');
  assert.equal(p.pacResult, 'PROXY 127.0.0.1:7890');
  const noPort = parseProxyUrl('http://127.0.0.1');
  assert.equal(noPort.assumedPort, true);
  assert.equal(noPort.hostPort, '127.0.0.1:80');
});
check('非法代理地址被拒绝，不生成坏 PAC', () => {
  assert.equal(parseProxyUrl('').ok, false);
  assert.equal(parseProxyUrl('ftp://127.0.0.1:21').ok, false);
  assert.throws(() => buildPac('', DEFAULT_SLOW_HOSTS));
  assert.throws(() => toProxyRules('::::'));
});

// --- PAC 真执行 ---
check('PAC：清单内域名走 PROXY，其余 DIRECT', () => {
  const pac = buildPac(HTTP, mergeHosts({ extras: ['example.com'] }));
  assert.equal(pacResult(pac, 'example.com'), 'PROXY 127.0.0.1:7890');
  assert.equal(pacResult(pac, 'v16.example.com'), 'PROXY 127.0.0.1:7890');
  assert.equal(pacResult(pac, 'github.com'), 'PROXY 127.0.0.1:7890');
  assert.equal(pacResult(pac, 'assets.github.githubassets.com'), 'PROXY 127.0.0.1:7890');
  assert.equal(pacResult(pac, 'baidu.com'), 'DIRECT');
});
check('PAC：相似域名不被误命中（旧正则的漏洞）', () => {
  const pac = buildPac(HTTP, DEFAULT_SLOW_HOSTS);
  assert.equal(pacResult(pac, 'notgithub.com'), 'DIRECT');
  assert.equal(pacResult(pac, 'github.com.example.org'), 'DIRECT');
  assert.equal(pacResult(pac, 'myx.com'), 'DIRECT');
});
check('PAC：SOCKS5 代理下命中域名返回 SOCKS5 而非 PROXY', () => {
  const pac = buildPac(SOCKS, mergeHosts({ extras: ['example.com'] }));
  assert.equal(pacResult(pac, 'example.com'), 'SOCKS5 127.0.0.1:1080');
  assert.equal(pacResult(pac, 'baidu.com'), 'DIRECT');
});
check('PAC：空清单时全部直连；自定义站点加入后立即生效', () => {
  assert.equal(pacResult(buildPac(HTTP, []), 'example.com'), 'DIRECT');
  const before = buildPac(HTTP, mergeHosts());
  const after = buildPac(HTTP, mergeHosts({ extras: ['Example.COM'] }));
  assert.equal(pacResult(before, 'example.com'), 'DIRECT');
  assert.equal(pacResult(after, 'example.com'), 'PROXY 127.0.0.1:7890');
  assert.notEqual(before, after);
});
check('PAC：同一输入生成同一脚本（可比对，无随机性）', () => {
  assert.equal(
    buildPac(HTTP, mergeHosts({ extras: ['b.com', 'a.com'] })),
    buildPac(HTTP, mergeHosts({ extras: ['a.com', 'b.com'] })),
  );
});

// --- data: URL 包装（Chromium 只认 URL，不认内联脚本） ---
check('toPacUrl：base64 data URL，解码后可还原完整脚本', () => {
  const script = buildPac(HTTP, mergeHosts({ extras: ['example.com'] }));
  const url = toPacUrl(script);
  assert.match(url, /^data:application\/x-ns-proxy-autoconfig;base64,/);
  const decoded = Buffer.from(url.split(',')[1], 'base64').toString('utf8');
  assert.equal(decoded, script);
  assert.match(decoded, /FindProxyForURL/);
});

// --- 集成：确认主进程 / UI 真的接上了新能力 ---
check('main.mjs 已接入 pac.mjs 且不再残留旧实现', () => {
  const src = readFileSync(join(ROOT, 'electron', 'main.mjs'), 'utf8');
  assert.match(src, /from "\.\/proxy\/pac\.mjs"/);
  assert.match(src, /effectiveHosts\(\)/);
  assert.match(src, /extraHosts/);
  assert.match(src, /toPacUrl\(/);
  assert.match(src, /mode: "pac_script"/);
  // 旧写法（内联脚本文本）会被 Chromium 判为非法 PAC URL 并静默退回 DIRECT
  assert.doesNotMatch(src, /setProxy\(\{ pacScript: pac \}\)/);
  assert.doesNotMatch(src, /function slowHosts/);
  assert.doesNotMatch(src, /只做最小转义/);
});
check('设置面板已提供域名编辑与合规提示', () => {
  const html = readUiSource(ROOT); // 拆分后 = index.html + app.css + app.js
  assert.match(html, /id="proxyHosts"/);
  assert.match(html, /id="proxyHostsSave"/);
  assert.match(html, /extraHosts/);
  assert.match(html, /合规提示/);
});
check('打包白名单覆盖新增的 electron/proxy 目录', () => {
  const yml = readFileSync(join(ROOT, 'electron-builder.yml'), 'utf8');
  assert.match(yml, /electron\/\*\*\/\*/);
});

console.log(`\n[proxy-check] 结果：${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);
