#!/usr/bin/env node
/**
 * 探针：主进程 session.fetch 的请求在 webRequest.onBeforeRequest 里长什么样
 *
 * 要回答两个问题（凭猜改守卫容易改错方向）：
 *   1. details.webContentsId 对「主进程自己发起的 fetch」到底是 undefined / -1 / 0？
 *      —— 现有守卫是 `wcId == null || wcId < 0`，若真实值是 0，守卫形同虚设。
 *   2. 用户实际加载的规则文件，会不会命中 B 站媒体地址（bilivideo CDN）。
 *
 * 只读、不写文件、不改用户配置；用独立 partition，不污染 persist:main。
 */
import { app, session } from 'electron';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseRules, matchUrl } from '../electron/adblock/rules.mjs';

app.disableHardwareAcceleration();

app
  .whenReady()
  .then(async () => {
    const ses = session.fromPartition('persist:probe-webrequest');
    const seen = [];
    ses.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, callback) => {
      seen.push({
        url: String(details.url).slice(0, 80),
        webContentsId: details.webContentsId,
        hasWebContents: !!details.webContents,
        resourceType: details.resourceType,
      });
      callback({ cancel: false });
    });

    try {
      const res = await ses.fetch('https://api.bilibili.com/x/web-interface/nav', {
        headers: { 'User-Agent': ses.getUserAgent(), Accept: 'application/json' },
      });
      console.log('FETCH_STATUS', res.status);
    } catch (err) {
      console.log('FETCH_ERR', err && err.message);
    }

    console.log('SEEN', JSON.stringify(seen, null, 1));

    const rulesPath = join(app.getPath('userData'), 'adblock', 'adblock-rules.txt');
    const settingsPath = join(app.getPath('userData'), 'adblock', 'adblock.json');
    console.log('USERDATA', app.getPath('userData'));
    console.log('RULES_EXISTS', existsSync(rulesPath), rulesPath);
    console.log('SETTINGS_EXISTS', existsSync(settingsPath), settingsPath);
    if (existsSync(settingsPath)) {
      try {
        const s = JSON.parse(readFileSync(settingsPath, 'utf8'));
        console.log('CUSTOM_RULES_LEN', String(s.customRules || '').length);
        console.log(
          'ENABLED',
          s.enabled,
          'SITES_DISABLED',
          JSON.stringify(s.sitesDisabled || {}).slice(0, 200),
        );
      } catch (err) {
        console.log('SETTINGS_ERR', err && err.message);
      }
    }
    if (existsSync(rulesPath)) {
      const compiled = parseRules(readFileSync(rulesPath, 'utf8'));
      const probes = [
        'https://upos-sz-mirrorcos.bilivideo.com/upgcxcode/12/34/567-1-30280.m4s?e=1&deadline=2',
        'https://api.bilibili.com/x/player/wbi/playurl?bvid=BV1xx&cid=1',
      ];
      for (const u of probes) {
        for (const type of ['xhr', 'media', 'other']) {
          let verdict;
          try {
            verdict = matchUrl(compiled, u, type);
          } catch (err) {
            verdict = { error: err && err.message };
          }
          console.log('MATCH', type, u.slice(0, 48), JSON.stringify(verdict));
        }
      }
    }

    app.quit();
  })
  .catch((err) => {
    console.log('FATAL', (err && err.stack) || err);
    app.quit();
  });
