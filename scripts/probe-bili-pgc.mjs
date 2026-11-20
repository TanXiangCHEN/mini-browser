#!/usr/bin/env node
/**
 * 探针：坐实「番剧 playurl 返回 -400」的接口差异。
 *
 * 用榜首个番剧条目（战队大失格 01，BV1exZmYCEG8）作为样本：
 *   1. view 接口拿 cid / aid / redirect_url → 解析 ep_id
 *   2. x/player/wbi/playurl?ep_id=  （现实现）→ 预期 -400
 *   3. pgc/player/web/playurl?ep_id= （番剧专用）→ 预期 0，且返回体在 result
 *   4. x/player/wbi/playurl?bvid=&cid= （改走 UGC 口径）→ 是否可行
 *   5. 参数组合矩阵（qn / fnval / platform / high_quality）
 *
 * 只读：不落盘。
 */
import { createHash } from 'node:crypto';

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36';
const MIXIN_POS = [
  39, 37, 33, 29, 8, 44, 26, 46, 35, 50, 15, 48, 12, 40, 54, 45, 52, 47, 13, 36, 10, 22, 50, 28, 24,
  34, 16, 42, 21, 3, 9, 46, 27, 18, 6, 38, 11, 51, 43, 2, 32, 49, 23, 5, 20, 41, 1, 14, 25, 30, 17,
  4, 31, 19, 53, 7,
];
function mixinKey(img, sub) {
  const s = String(img) + String(sub);
  let out = '';
  for (const p of MIXIN_POS) out += s[p] || '';
  return out.slice(0, 32);
}
function sign(params, img, sub) {
  const mixin = mixinKey(img, sub);
  const wts = Math.floor(Date.now() / 1000);
  const p = { ...params, wts };
  const keys = Object.keys(p)
    .filter((k) => !['', undefined, null].includes(p[k]))
    .sort();
  let q = '';
  for (const k of keys) q += `${k}=${encodeURIComponent(String(p[k]))}&`;
  return (
    q +
    `w_rid=${createHash('md5')
      .update(q + mixin)
      .digest('hex')}`
  );
}
async function j(url) {
  const res = await fetch(url, {
    headers: {
      'User-Agent': UA,
      Referer: 'https://www.bilibili.com/',
      Origin: 'https://www.bilibili.com',
      Accept: 'application/json, text/plain, */*',
    },
    redirect: 'follow',
    signal: AbortSignal.timeout(25000),
  });
  const t = await res.text();
  try {
    return JSON.parse(t);
  } catch {
    return { code: -1, message: 'NON_JSON:' + t.slice(0, 80) };
  }
}

const SAMPLE_BV = process.env.PROBE_BV_PGC || 'BV1exZmYCEG8';

console.log('=== 1. view 接口解析番剧条目 ===');
const view = await j(`https://api.bilibili.com/x/web-interface/view?bvid=${SAMPLE_BV}`);
console.log('code:', view.code, 'message:', view.message);
const vd = view.data || {};
console.log('  title:', vd.title, '| aid:', vd.aid, '| cid:', vd.cid, '| duration:', vd.duration);
console.log('  redirect_url:', vd.redirect_url);
console.log('  全部顶层字段:', Object.keys(vd).join(','));
const epMatch = /\/bangumi\/play\/ep(\d+)/.exec(vd.redirect_url || '');
const epId = epMatch ? epMatch[1] : '';
console.log('  >>> ep_id =', epId || '(未解析到)');

console.log('\n=== 2. WBI 密钥 ===');
const nav = await j('https://api.bilibili.com/x/web-interface/nav');
const wi = (nav.data && nav.data.wbi_img) || {};
const imgKey = String(wi.img_url || '')
  .split('/')
  .pop()
  .split('.')[0];
const subKey = String(wi.sub_url || '')
  .split('/')
  .pop()
  .split('.')[0];
console.log('imgKey:', imgKey, '| subKey:', subKey);

function summarize(label, r) {
  const body = (r && (r.result || r.data)) || {};
  const dash = body.dash || {};
  const v = dash.video || [];
  const a = dash.audio || [];
  console.log(
    ` ${label.padEnd(34)} code=${String(r.code).padEnd(5)} msg=${(r.message || '').padEnd(8)}`,
    `v=${v.length} a=${a.length} dur=${dash.duration || 0}`,
    v[0] ? `| top: id=${v[0].id} ${v[0].width}x${v[0].height} bw=${v[0].bandwidth}` : '',
  );
  if (v[0]) {
    try {
      const u = new URL(v[0].baseUrl);
      console.log('     ', u.host, u.pathname.split('/').pop());
    } catch {
      /* ignore */
    }
  }
  return body;
}

console.log('\n=== 3. 现状：x/player/wbi/playurl?ep_id=  （现实现用的接口）===');
const q3 = sign({ ep_id: epId, qn: 0, fnval: 16, fourk: 1 }, imgKey, subKey);
const r3 = await j(`https://api.bilibili.com/x/player/wbi/playurl?${q3}`);
summarize('x/player/wbi/playurl?ep_id=', r3);

console.log('\n=== 4. 候选：pgc/player/web/playurl?ep_id= ===');
const q4 = sign({ ep_id: epId, qn: 0, fnval: 16, fourk: 1 }, imgKey, subKey);
const r4 = await j(`https://api.bilibili.com/pgc/player/web/playurl?${q4}`);
const body4 = summarize('pgc/player/web/playurl?ep_id=', r4);
console.log('  返回体顶层字段:', Object.keys(r4).join(','));
if (r4.code === 0) {
  const bb = r4.result || r4.data || {};
  console.log(
    '  accept_quality:',
    JSON.stringify(bb.accept_quality),
    '|',
    JSON.stringify(bb.accept_description),
  );
  console.log('  is_drm:', bb.is_drm, '| support_formats:', (bb.support_formats || []).length);
  console.log('  顶层(result内)字段:', Object.keys(bb).join(','));
}

console.log('\n=== 5. 候选：x/player/wbi/playurl?bvid=&cid= （改走 UGC 口径）===');
const q5 = sign({ bvid: vd.bvid, cid: vd.cid, qn: 0, fnval: 16, fourk: 1 }, imgKey, subKey);
const r5 = await j(`https://api.bilibili.com/x/player/wbi/playurl?${q5}`);
summarize('x/player/wbi/playurl?bvid+cid', r5);

console.log('\n=== 6. 候选：pgc/player/web/playurl?ep_id= 参数矩阵 ===');
for (const extra of [
  ['裸参数(无签名前)', null],
  ['qn=0,fnval=16', { qn: 0, fnval: 16 }],
  ['qn=0,fnval=16,fourk=1', { qn: 0, fnval: 16, fourk: 1 }],
  ['qn=64,fnval=16,fourk=1', { qn: 64, fnval: 16, fourk: 1 }],
  ['qn=16,fnval=16', { qn: 16, fnval: 16 }],
  ['qn=0,fnval=4048,fourk=1', { qn: 0, fnval: 4048, fourk: 1 }],
  ['qn=0,fnval=16,platform=html5', { qn: 0, fnval: 16, platform: 'html5' }],
  ['qn=0,fnval=16,high_quality=1', { qn: 0, fnval: 16, high_quality: 1 }],
]) {
  const [label, extraObj] = extra;
  const url = extraObj
    ? `https://api.bilibili.com/pgc/player/web/playurl?${sign({ ep_id: epId, ...extraObj }, imgKey, subKey)}`
    : `https://api.bilibili.com/pgc/player/web/playurl?ep_id=${epId}`;
  const r = await j(url);
  summarize('pgc ' + label, r);
}

console.log('\n=== 7. 对照：普通 UGC 视频（现有逻辑不能被改坏）===');
const uvc = await j('https://api.bilibili.com/x/web-interface/view?bvid=BV1GJ411x7h7');
if (uvc.code === 0) {
  const d = uvc.data;
  const q = sign({ bvid: d.bvid, cid: d.cid, qn: 0, fnval: 16, fourk: 1 }, imgKey, subKey);
  const r = await j(`https://api.bilibili.com/x/player/wbi/playurl?${q}`);
  summarize('x/player/wbi/playurl (UGC)', r);
  const q2 = sign({ bvid: d.bvid, cid: d.cid, qn: 0, fnval: 16, fourk: 1 }, imgKey, subKey);
  const r2 = await j(`https://api.bilibili.com/pgc/player/web/playurl?${q2}`);
  summarize('pgc/player/web/playurl (UGC)', r2);
}

console.log('\n=== 8. x/player/pagelist?ep_id= 能否补 cid ===');
const pl = await j(`https://api.bilibili.com/x/player/pagelist?ep_id=${epId}`);
console.log(
  'code:',
  pl.code,
  'msg:',
  pl.message,
  '| cid:',
  pl.data && pl.data[0] && pl.data[0].cid,
  'aid:',
  pl.data && pl.data[0] && pl.data[0].aid,
);
