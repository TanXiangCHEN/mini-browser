#!/usr/bin/env node
/**
 * 探针：确定「番剧长视频」可用的 playurl 调用方式与参数组合。
 *
 * 已知：
 *   - x/player/wbi/playurl?ep_id=            → -400（现实现，坏的）
 *   - pgc/player/web/playurl?ep_id=           → 0，但会员集匿名只给 is_preview 的 durl
 *   - x/player/wbi/playurl?bvid+cid           → 普通集可用；会员集 -404
 *
 * 本探针要回答：
 *   1. 哪些参数组合能让 pgc 接口返回 dash（而不是 durl 试看）
 *   2. 免费集 / 限免集 / 会员集 的差别
 *   3. 带登录态（persist:main 的真实 cookie）时，会员集能否拿到完整 dash
 *
 * 只读：不落盘。
 */
import { createHash } from 'node:crypto';
import { app, session } from 'electron';

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36';
const MIXIN_POS = [
  39, 37, 33, 29, 8, 44, 26, 46, 35, 50, 15, 48, 12, 40, 54, 45, 52, 47, 13, 36, 10, 22, 50, 28, 24,
  34, 16, 42, 21, 3, 9, 46, 27, 18, 6, 38, 11, 51, 43, 2, 32, 49, 23, 5, 20, 41, 1, 14, 25, 30, 17,
  4, 31, 19, 53, 7,
];
function mixinKey(img, sub) {
  let o = '';
  for (const p of MIXIN_POS) o += (img + sub)[p] || '';
  return o.slice(0, 32);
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

app.disableHardwareAcceleration();

const EP_MAIN = 3854823; // 凡人修仙传 第199集 正片（大会员，1266s）
const EP_PV = 4292443; // 第199集 预告（50s）
const EP_FREE = 733317; // 第2集 限免（1076s）

async function run() {
  const ses = session.fromPartition('persist:main');
  const ua = ses.getUserAgent() || UA;

  async function j(url, { withCookie = false } = {}) {
    const headers = {
      'User-Agent': ua,
      Referer: 'https://www.bilibili.com/',
      Origin: 'https://www.bilibili.com',
      Accept: 'application/json, text/plain, */*',
    };
    if (withCookie) {
      try {
        const cs = await ses.cookies.get({ url: 'https://www.bilibili.com' });
        if (cs.length) headers.Cookie = cs.map((c) => `${c.name}=${c.value}`).join('; ');
      } catch {
        /* ignore */
      }
    }
    const res = await ses.fetch(url, {
      headers,
      redirect: 'follow',
      signal: AbortSignal.timeout(25000),
    });
    const t = await res.text();
    try {
      return JSON.parse(t);
    } catch {
      return { code: -1, message: 'NONJSON' };
    }
  }

  // 登录态探测
  const nav = await j('https://api.bilibili.com/x/web-interface/nav', { withCookie: true });
  const isLogin = !!(nav.data && nav.data.data && nav.data.data.isLogin);
  console.log('=== 登录态 ===');
  console.log(
    '  isLogin:',
    isLogin,
    '| uname:',
    (nav.data && nav.data.data && nav.data.data.uname) || '(未登录)',
    '| vipStatus:',
    (nav.data && nav.data.data && nav.data.data.vipStatus) || '?',
  );

  const wi = (nav.data && nav.data.wbi_img) || {};
  const ik = String(wi.img_url || '')
    .split('/')
    .pop()
    .split('.')[0];
  const sk = String(wi.sub_url || '')
    .split('/')
    .pop()
    .split('.')[0];
  if (!ik || !sk) {
    console.log('NO_WBI_KEYS');
    app.quit();
    return;
  }
  console.log('  imgKey:', ik, '| subKey:', sk);

  const season = await j('https://api.bilibili.com/pgc/view/web/season?season_id=28747', {
    withCookie: true,
  });
  const eps = (season.result || season.data || {}).episodes || [];
  const meta = (id) => {
    const e = eps.find((x) => String(x.id) === String(id)) || {};
    return {
      id: e.id,
      title: e.title,
      bvid: e.bvid,
      cid: e.cid,
      badge: e.badge,
      dur: Math.round((e.duration || 0) / 1000),
    };
  };
  console.log('\n=== 样本 ===');
  for (const id of [EP_MAIN, EP_PV, EP_FREE]) console.log(' ', JSON.stringify(meta(id)));

  function report(label, r) {
    const body = r.result || r.data || {};
    const dash = body.dash || {};
    const v = dash.video || [];
    const a = dash.audio || [];
    const durl = body.durl || [];
    console.log(
      `  ${label.padEnd(40)} code=${String(r.code).padEnd(5)} msg=${(r.message || '').padEnd(8)}`,
      `dash.v=${v.length} dash.a=${a.length} dash.dur=${dash.duration || 0}`,
      `durl=${durl.length}${durl[0] ? `(len=${durl[0].length}s,size=${(durl[0].size / 1048576).toFixed(1)}MB)` : ''}`,
      body.is_preview !== undefined ? `preview=${body.is_preview}` : '',
      body.can_watch_reason !== undefined ? `reason=${body.can_watch_reason}` : '',
    );
    if (v.length) {
      const ids = [...new Set(v.map((x) => x.id))].sort((x, y) => y - x);
      console.log(
        `      画质 ids=${JSON.stringify(ids)} accept=${JSON.stringify(body.accept_quality)}`,
      );
    }
    return body;
  }

  console.log('\n=== A. 匿名 vs 登录态：会员正片 ep3854823 ===');
  for (const withCookie of [false, true]) {
    console.log(` -- ${withCookie ? '带登录态' : '匿名'} --`);
    const params = { ep_id: EP_MAIN, qn: 0, fnval: 16, fourk: 1 };
    report(
      'pgc fnval=16',
      await j(`https://api.bilibili.com/pgc/player/web/playurl?${sign(params, ik, sk)}`, {
        withCookie,
      }),
    );
    report(
      'pgc fnval=4048',
      await j(
        `https://api.bilibili.com/pgc/player/web/playurl?${sign({ ...params, fnval: 4048 }, ik, sk)}`,
        { withCookie },
      ),
    );
    report(
      'pgc fnval=4048 qn=64',
      await j(
        `https://api.bilibili.com/pgc/player/web/playurl?${sign({ ...params, fnval: 4048, qn: 64 }, ik, sk)}`,
        { withCookie },
      ),
    );
    const m = meta(EP_MAIN);
    report(
      'x bvid+cid',
      await j(
        `https://api.bilibili.com/x/player/wbi/playurl?${sign({ bvid: m.bvid, cid: m.cid, qn: 0, fnval: 16, fourk: 1 }, ik, sk)}`,
        { withCookie },
      ),
    );
    report(
      'x bvid+cid fnval=4048',
      await j(
        `https://api.bilibili.com/x/player/wbi/playurl?${sign({ bvid: m.bvid, cid: m.cid, qn: 0, fnval: 4048, fourk: 1 }, ik, sk)}`,
        { withCookie },
      ),
    );
  }

  console.log('\n=== B. 免费/限免集 ep733317 对照 ===');
  const mf = meta(EP_FREE);
  report(
    'pgc fnval=16',
    await j(
      `https://api.bilibili.com/pgc/player/web/playurl?${sign({ ep_id: EP_FREE, qn: 0, fnval: 16, fourk: 1 }, ik, sk)}`,
      { withCookie: true },
    ),
  );
  report(
    'x bvid+cid',
    await j(
      `https://api.bilibili.com/x/player/wbi/playurl?${sign({ bvid: mf.bvid, cid: mf.cid, qn: 0, fnval: 16, fourk: 1 }, ik, sk)}`,
      { withCookie: true },
    ),
  );

  console.log('\n=== C. 预告 ep4292443 对照 ===');
  report(
    'pgc fnval=16',
    await j(
      `https://api.bilibili.com/pgc/player/web/playurl?${sign({ ep_id: EP_PV, qn: 0, fnval: 16, fourk: 1 }, ik, sk)}`,
      { withCookie: true },
    ),
  );

  console.log('\n=== D. 番剧页面里的其它端点 ===');
  const mv = await j(`https://api.bilibili.com/x/web-interface/view?bvid=${meta(EP_MAIN).bvid}`, {
    withCookie: true,
  });
  console.log(
    '  x/web-interface/view?bvid= →',
    mv.code,
    mv.message,
    '| cid:',
    mv.data && mv.data.cid,
    '| redirect:',
    mv.data && mv.data.redirect_url,
  );

  app.quit();
}

app
  .whenReady()
  .then(run)
  .catch((e) => {
    console.log('FATAL', e && (e.stack || e.message));
    app.quit();
  });
