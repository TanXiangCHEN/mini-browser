#!/usr/bin/env node
/**
 * 探针：用「用户机器上实际加载的规则」离线匹配 B 站媒体地址。
 *
 * 目的：截图报错 `下载 B 站媒体失败：net::ERR_BLOCKED_BY_CLIENT` 只出自
 * downloadBiliTrack，说明 playurl 清单已成功、失败在下载媒体轨（bilivideo CDN）
 * 这一步，且是被 webRequest 取消。本项目唯一会 cancel 的是去广告，所以这里要
 * 找出「到底哪条规则命中了」，而不是凭猜改守卫。
 *
 * 注意 rules.mjs 的真实签名是 matchUrl(url, compiled)（旧探针参数顺序写反了）。
 * 本探针只读：不写文件、不改配置、不联网。
 * 自带阳性/阴性对照：命中 0 条且对照也不命中 → 说明参数顺序/编译方式有问题。
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseRules, matchUrl } from '../electron/adblock/rules.mjs';

const read = (p) => {
  try {
    return readFileSync(p, 'utf8');
  } catch {
    return '';
  }
};

const dir = join(process.env.APPDATA || '', 'omnibox-queryparser', 'adblock');
const snapshot = read(join(dir, 'adblock-rules.txt'));
const builtin = read(join(process.cwd(), 'electron', 'adblock', 'default-rules.txt'));
let settings = null;
let custom = '';
const settingsPath = join(dir, 'adblock.json');
if (existsSync(settingsPath)) {
  try {
    settings = JSON.parse(read(settingsPath));
    custom = String(settings.customRules || '');
  } catch {
    /* 忽略 */
  }
}

const compiled = parseRules([snapshot, custom, builtin].join('\n'));
console.log(
  'RULES',
  JSON.stringify({
    snapshotLen: snapshot.length,
    builtinLen: builtin.length,
    customLen: custom.length,
    urlRules: compiled.urlRules.length,
    exceptions: compiled.urlExceptions.length,
    enabled: settings ? settings.enabled : null,
    sitesDisabled: settings ? settings.sitesDisabled : null,
  }),
);

/** 真实形态：upos / mcdn 两种 CDN + 完整签名查询串 */
const QUERY =
  '?e=ig8euxZM2rNcNbRVhwdVhwxdVNaNBNaD9d7T&deadline=1799999999&gen=playurlv3' +
  '&os=mcdn&oi=1234567890&trid=abcdef0123456789&mid=0&platform=pc&upsig=deadbeef' +
  '&uparams=e,deadline,gen,os,oi,trid,mid,platform&mcdnid=50001234' +
  '&bvc=vod&nettype=0&bw=1234567&agrr=0&buvid=&build=0&f=u_0_0&qn_dyeid=&logid=123' +
  '&orderid=0,3&nbs=1';

const probes = [
  // ① DASH 视频轨（8K 走 100110 这类 id）
  [`https://upos-sz-mirrorcos.bilivideo.com/upgcxcode/12/34/567-1-100110.m4s${QUERY}`, 'xhr'],
  // ② DASH 音频轨
  [`https://upos-sz-mirrorali.bilivideo.com/upgcxcode/12/34/567-1-30280.m4s${QUERY}`, 'xhr'],
  // ③ mcdn 域名（PCDN 节点，8K 常见）
  [
    `https://xy118x85x13x125xy.mcdn.bilivideo.cn:4483/upgcxcode/42/09/1234/1234-1-100110.m4s${QUERY}`,
    'xhr',
  ],
  // ④ 同一条不带查询串（判断是否是 query 里的参数触发）
  ['https://upos-sz-mirrorcos.bilivideo.com/upgcxcode/12/34/567-1-100110.m4s', 'xhr'],
  // ⑤ playurl 清单（已知可通，作阴性对照）
  [
    'https://api.bilibili.com/x/player/wbi/playurl?bvid=BV1xx&cid=1&fnval=4048&fourk=1&qn=127&wts=1&w_rid=abc',
    'xhr',
  ],
  // ⑥ 封面图
  ['https://i0.hdslb.com/bfs/archive/abc.jpg', 'image'],
  // ⑦ 阳性对照：内置规则应命中
  ['https://example.com/ads/banner.js', 'script'],
  // ⑧ 阴性对照：普通脚本不应命中
  ['https://example.com/app.js', 'script'],
];

let hits = 0;
for (const [url, type] of probes) {
  let verdict = null;
  try {
    verdict = matchUrl(url, compiled);
  } catch (err) {
    verdict = { error: String((err && err.message) || err) };
  }
  if (verdict && verdict.block) hits += 1;
  console.log('MATCH', type, JSON.stringify(verdict), url.slice(0, 78));
}
console.log('BLOCK_HITS', hits, 'TOTAL', probes.length);
