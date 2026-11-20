#!/usr/bin/env node
/**
 * 探针：在 headless Electron 里复现「B 站整片下载失败」的真实链路。
 *
 * 要回答三件事（不猜，全打日志）：
 *   1. 主进程 session.fetch 的请求，在 webRequest.onBeforeRequest 里的
 *      details.webContentsId 到底是 undefined / -1 / 0？（现有守卫是 `== null || < 0`）
 *   2. 用用户机器上实际加载的规则去匹配，会不会命中 bilivideo 媒体地址？
 *   3. 复现后 ses.fetch 抛出的真实错误是什么（是否 net::ERR_BLOCKED_BY_CLIENT）。
 *
 * 只读、不写用户配置；用独立 partition（persist:probe-bili），不污染 persist:main。
 */
import { app, session } from 'electron';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseRules, matchUrl } from '../electron/adblock/rules.mjs';
import {
  extractBiliRef,
  fetchWbiKeys,
  buildBiliManifest,
  pickQuality,
} from '../electron/grabber/bilibili.mjs';

app.disableHardwareAcceleration();

const RULES_DIR = join(process.env.APPDATA || '', 'omnibox-queryparser', 'adblock');
const SNAPSHOT = join(RULES_DIR, 'adblock-rules.txt');
const BUILTIN = join(process.cwd(), 'electron', 'adblock', 'default-rules.txt');
const BV = process.env.PROBE_BV || 'BV1GJ411x7h7';

function readText(p) {
  try {
    return readFileSync(p, 'utf8');
  } catch {
    return '';
  }
}

app
  .whenReady()
  .then(async () => {
    const ses = session.fromPartition('persist:probe-bili');
    const ua =
      `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ` +
      `(KHTML, like Gecko) Chrome/${process.versions.chrome || '156.0.0.0'} Safari/537.36`;
    ses.setUserAgent(ua);

    const snapshot = readText(SNAPSHOT);
    const builtin = readText(BUILTIN);
    const compiled = parseRules(snapshot + '\n' + builtin);
    console.log(
      'RULES snapshot=',
      snapshot.length,
      'builtin=',
      builtin.length,
      'urlRules=',
      compiled.urlRules.length,
      'exceptions=',
      compiled.urlExceptions.length,
    );

    const log = [];
    // 与 main.mjs 完全一致的判定顺序：先守卫，再 maybeRecordMedia（此处略），再 adblock.match
    ses.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, callback) => {
      const wcId = details.webContentsId;
      const guardOld = wcId == null || wcId < 0; // 线上现有守卫
      const guardNew = !(wcId > 0); // 拟采用守卫（把 0 也算主进程）
      let verdict = null;
      try {
        verdict = matchUrl(details.url, compiled);
      } catch (err) {
        verdict = { error: String(err && err.message) };
      }
      const entry = {
        url: String(details.url).slice(0, 72),
        wcId,
        type: details.resourceType,
        guardOld,
        guardNew,
        block: !!(verdict && verdict.block),
        rule: (verdict && verdict.rule) || '',
      };
      log.push(entry);
      if (guardOld) return callback({ cancel: false }); // 复现线上行为
      if (verdict && verdict.block) {
        console.log('CANCEL_HIT', JSON.stringify(entry));
        return callback({ cancel: true });
      }
      callback({ cancel: false });
    });

    const http = {
      async json(url, headers = {}) {
        const res = await ses.fetch(url, {
          headers: { 'User-Agent': ua, Accept: 'application/json', ...headers },
          redirect: 'follow',
          signal: AbortSignal.timeout(20000),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status} @ ${new URL(url).host}`);
        return res.json();
      },
      async buffer(url, headers = {}) {
        const res = await ses.fetch(url, {
          headers: { 'User-Agent': ua, Accept: '*/*', ...headers },
          redirect: 'follow',
          signal: AbortSignal.timeout(180000),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status} @ ${new URL(url).host}`);
        return Buffer.from(await res.arrayBuffer());
      },
    };

    const pageUrl = `https://www.bilibili.com/video/${BV}`;
    const ref = extractBiliRef(pageUrl);
    console.log('REF', JSON.stringify(ref));

    let manifest = null;
    try {
      const wbi = await fetchWbiKeys(http);
      console.log('WBI_OK', JSON.stringify(wbi).slice(0, 80));
      manifest = await buildBiliManifest(http, wbi, ref);
      console.log(
        'MANIFEST',
        manifest.type,
        'video=',
        manifest.video?.length,
        'audio=',
        manifest.audio?.length,
        'duration=',
        manifest.duration,
        'title=',
        String(manifest.title || '').slice(0, 30),
      );
    } catch (err) {
      console.log('MANIFEST_ERR', err && err.message);
    }

    if (manifest && manifest.type === 'dash' && manifest.video?.length) {
      const v = pickQuality(manifest.video, 0);
      console.log(
        'PICK',
        v.id,
        v.desc,
        v.width + 'x' + v.height,
        'bw=',
        v.bandwidth,
        'host=',
        (() => {
          try {
            return new URL(v.baseUrl).host;
          } catch {
            return '?';
          }
        })(),
      );
      try {
        const t0 = Date.now();
        const buf = await http.buffer(v.baseUrl, {
          Referer: pageUrl,
          Origin: 'https://www.bilibili.com',
        });
        console.log(
          'VIDEO_FETCH_OK bytes=',
          buf.length,
          'ms=',
          Date.now() - t0,
          'head=',
          buf.subarray(4, 12).toString('latin1'),
        );
      } catch (err) {
        console.log('VIDEO_FETCH_ERR', err && (err.message || String(err)));
        console.log(
          'VIDEO_FETCH_ERR_CODE',
          err && err.code,
          err && err.errno,
          err && err.cause && err.cause.message,
        );
      }
      if (manifest.audio?.length) {
        const a = pickQuality(manifest.audio, 0);
        try {
          const buf = await http.buffer(a.baseUrl, {
            Referer: pageUrl,
            Origin: 'https://www.bilibili.com',
          });
          console.log('AUDIO_FETCH_OK bytes=', buf.length, 'id=', a.id);
        } catch (err) {
          console.log('AUDIO_FETCH_ERR', err && (err.message || String(err)));
        }
      }
    }

    // 汇总：所有被判定为「主进程请求」的 webContentsId 实际取值
    const ids = [...new Set(log.map((x) => String(x.wcId)))];
    console.log('WEB_CONTENTS_IDS_SEEN', JSON.stringify(ids));
    console.log('REQ_TOTAL', log.length, 'BLOCK_HITS', log.filter((x) => x.block).length);
    for (const x of log) {
      if (x.block || /bilivideo|api\.bilibili/.test(x.url)) {
        console.log('REQ', JSON.stringify(x));
      }
    }
    app.quit();
  })
  .catch((err) => {
    console.log('FATAL', (err && err.stack) || String(err));
    app.quit();
  });
