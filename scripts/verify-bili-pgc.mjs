#!/usr/bin/env node
/**
 * 端到端验证：用改后的 bilibili.mjs 跑真实 B 站接口。
 *
 * 覆盖四种页面：
 *   1. 番剧会员正片（凡人修仙传 第199集 ep3854823，1266s）→ 预期 type=mp4 + 试看提示
 *   2. 番剧限免集（第2集 ep733317，1076s）            → 预期 type=dash
 *   3. 番剧预告（第199集 ep4292443，50s）              → 预期 type=dash + mainAlt 指向正片
 *   4. 普通 UGC（BV1GJ411x7h7）                        → 预期 type=dash（现有逻辑不能被改坏）
 *
 * 只读：不落盘。
 */
import { extractBiliRef, fetchWbiKeys, buildBiliManifest } from '../electron/grabber/bilibili.mjs';

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36';

async function j(url, headers = {}) {
  const res = await fetch(url, {
    headers: {
      'User-Agent': UA,
      Referer: 'https://www.bilibili.com',
      Origin: 'https://www.bilibili.com',
      Accept: 'application/json, text/plain, */*',
      ...headers,
    },
    redirect: 'follow',
    signal: AbortSignal.timeout(25000),
  });
  const t = await res.text();
  try {
    return JSON.parse(t);
  } catch {
    throw new Error('NONJSON ' + t.slice(0, 80));
  }
}
const http = { json: (url, h) => j(url, h) };

const wbi = await fetchWbiKeys(http);
console.log('WBI keys:', wbi.imgKey, '/', wbi.subKey, '\n');

const CASES = [
  ['番剧会员正片 ep3854823', 'https://www.bilibili.com/bangumi/play/ep3854823'],
  ['番剧限免集 ep733317', 'https://www.bilibili.com/bangumi/play/ep733317'],
  ['番剧预告 ep4292443', 'https://www.bilibili.com/bangumi/play/ep4292443'],
  ['普通 UGC BV1GJ411x7h7', 'https://www.bilibili.com/video/BV1GJ411x7h7'],
];

let fail = 0;
for (const [label, url] of CASES) {
  const ref = extractBiliRef(url);
  console.log('='.repeat(72));
  console.log(label, '| ref:', JSON.stringify(ref));
  try {
    const m = await buildBiliManifest(http, wbi, ref);
    console.log(
      '  type:',
      m.type,
      '| duration:',
      Math.round(m.duration || 0),
      's',
      '| preview:',
      !!m.preview,
    );
    console.log(
      '  title:',
      JSON.stringify(m.title || ''),
      '| seasonTitle:',
      JSON.stringify(m.seasonTitle || ''),
    );
    if (m.episode) console.log('  episode:', JSON.stringify(m.episode));
    if (m.mainAlt) console.log('  mainAlt:', JSON.stringify(m.mainAlt));
    if (m.notice) console.log('  notice:', m.notice);
    if (m.video && m.video.length) {
      console.log('  video:', m.video.map((v) => `${v.desc}(${v.width}x${v.height})`).join(' / '));
      console.log('  audio:', (m.audio || []).map((a) => a.desc).join(' / '));
    }
    if (m.streams && m.streams.length) {
      console.log(
        '  streams:',
        m.streams.length,
        '| first size:',
        ((m.streams[0].size || 0) / 1048576).toFixed(1),
        'MB',
        '| len:',
        Math.round((m.streams[0].length || 0) / 1000),
        's',
      );
      console.log(
        '  first url host:',
        (() => {
          try {
            return new URL(m.streams[0].url).host;
          } catch {
            return '?';
          }
        })(),
      );
    }
    // 断言
    if (label.includes('会员正片')) {
      if (m.type !== 'mp4' && m.type !== 'flv') {
        console.log('  ✗ 期望拿到 durl 直链');
        fail++;
      }
      if (!m.notice) {
        console.log('  ✗ 期望有会员/试看提示');
        fail++;
      }
    }
    if (label.includes('限免') || label.includes('预告')) {
      if (m.type !== 'dash') {
        console.log('  ✗ 期望 dash，实际 ' + m.type);
        fail++;
      }
      if (!(m.video || []).length) {
        console.log('  ✗ 期望有视频轨');
        fail++;
      }
    }
    if (label.includes('预告') && !m.mainAlt) {
      console.log('  ✗ 期望识别出同名正片 mainAlt');
      fail++;
    }
    if (label.includes('UGC')) {
      if (m.type !== 'dash') {
        console.log('  ✗ UGC 应仍走 dash，实际 ' + m.type);
        fail++;
      }
      if (!(m.video || []).length) {
        console.log('  ✗ UGC 应有视频轨');
        fail++;
      }
    }
  } catch (err) {
    console.log('  ✗ 抛错:', String((err && err.message) || err));
    fail++;
  }
}
console.log('='.repeat(72));
console.log(fail === 0 ? '结论：PASS（4/4 场景）' : `结论：FAIL（${fail} 处异常）`);
process.exit(fail === 0 ? 0 : 1);
