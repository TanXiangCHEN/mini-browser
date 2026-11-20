#!/usr/bin/env node
/**
 * 完整链路实测（番剧）：真实 playurl 清单 → 真实下载 → 落盘 → 校验 mp4 头。
 *
 * 走的是与线上完全相同的两个函数：
 *   electron/grabber/bilibili.mjs 的 buildBiliManifest
 *   electron/grabber/netguard.mjs 的 nodeHttpsBuffer（Chromium 被拦时的退路）
 *
 * 只读线上、只写临时目录；临时目录结束后删除。
 */
import { app, session } from 'electron';
import { mkdtempSync, writeFileSync, statSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { extractBiliRef, fetchWbiKeys, buildBiliManifest } from '../electron/grabber/bilibili.mjs';
import { nodeHttpsBuffer, progressNote } from '../electron/grabber/netguard.mjs';

app.disableHardwareAcceleration();

const CASES = [
  ['番剧会员正片（未登录→试看）', 'https://www.bilibili.com/bangumi/play/ep3854823'],
  ['番剧限免集（→完整 dash）', 'https://www.bilibili.com/bangumi/play/ep733317'],
];

app
  .whenReady()
  .then(async () => {
    const ses = session.fromPartition('persist:main');
    const ua = ses.getUserAgent();
    const http = {
      async json(url, headers = {}) {
        const res = await ses.fetch(url, {
          headers: { 'User-Agent': ua, Accept: 'application/json', ...headers },
          redirect: 'follow',
          signal: AbortSignal.timeout(25000),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      },
    };
    const wbi = await fetchWbiKeys(http);
    const dir = mkdtempSync(join(tmpdir(), 'omnibox-pgc-'));
    let fail = 0;

    for (const [label, pageUrl] of CASES) {
      console.log('='.repeat(70));
      console.log(label);
      const ref = extractBiliRef(pageUrl);
      let manifest;
      try {
        manifest = await buildBiliManifest(http, wbi, ref);
      } catch (err) {
        console.log('  ✗ 清单失败:', String((err && err.message) || err));
        fail++;
        continue;
      }
      console.log(
        '  type:',
        manifest.type,
        '| 时长:',
        Math.round(manifest.duration),
        's',
        '| 实际片段:',
        Math.round(manifest.clipDuration || manifest.duration),
        's',
        '| preview:',
        !!manifest.preview,
      );
      if (manifest.notice) console.log('  notice:', manifest.notice);

      // 选出要下载的直链
      let url = '';
      let kind = '';
      if (manifest.type === 'dash') {
        const v = manifest.video[0];
        url = v.baseUrl;
        kind = `视频轨 ${v.desc}`;
      } else if (manifest.streams && manifest.streams.length) {
        url = manifest.streams[0].url;
        kind = 'durl 直链';
      }
      if (!url) {
        console.log('  ✗ 没有可下载地址');
        fail++;
        continue;
      }

      // 真实下载（与线上同一条退路通道）
      let ticks = 0;
      try {
        const { buffer } = await nodeHttpsBuffer(
          url,
          {
            'User-Agent': ua,
            Accept: '*/*',
            Referer: 'https://www.bilibili.com',
          },
          {
            timeoutMs: 180000,
            onProgress: (received, total) => {
              ticks++;
              if (ticks % 8 === 0) process.stdout.write(`\r    ${progressNote(received, total)}`);
            },
          },
        );
        process.stdout.write('\r');
        const head = buffer.subarray(4, 8).toString('latin1');
        const out = join(dir, `${label.slice(0, 8).replace(/\W/g, '_')}.mp4`);
        writeFileSync(out, buffer);
        const sz = statSync(out).size;
        console.log(
          `  ✓ ${kind} → ${(sz / 1048576).toFixed(1)} MB | 头部=${head} | 进度回调 ${ticks} 次 | 落盘 ${out}`,
        );
        if (head !== 'ftyp') {
          console.log('  ✗ 不是有效 mp4');
          fail++;
        }
        if (sz < 100 * 1024) {
          console.log('  ✗ 文件过小');
          fail++;
        }
      } catch (err) {
        console.log('  ✗ 下载失败:', String((err && err.message) || err));
        fail++;
      }
    }
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
    console.log('='.repeat(70));
    console.log(fail === 0 ? '结论：PASS（番剧链路完整可用）' : `结论：FAIL（${fail} 处异常）`);
    app.quit();
  })
  .catch((e) => {
    console.log('FATAL', e && (e.stack || e.message));
    app.quit();
  });
