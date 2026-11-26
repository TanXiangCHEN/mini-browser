#!/usr/bin/env node
/**
 * 「下载失败但看不到原因」+「假分片组混进候选」· 纯函数与静态接线自检
 * （npm run failed:check）
 *
 * 真实故障（2026-11-16 14:18）：下载面板只剩
 *   「【…】- 大嫂TV-… 失败 / 0 B 已下载 / 删除」
 * 用户完全不知道为什么。持久化记录里的真实原因是
 *   「该分片组只有图片 / 清单 / 字幕等非视频地址（共 6 条）」。
 * 两处缺陷叠加：
 *   1. 候选生成时，带 seg-1.jpg 之类序号的图片 / 字幕地址被聚成一个
 *      「fMP4 分片组」，还被标成「★ 完整视频（推荐）」；点整片拷贝才被
 *      onlyMediaSegments 剔空报错，白等一轮。
 *   2. 失败原因没有稳定地写进下载历史：will-download 的 cancelled /
 *      interrupted 分支不带 note，旧失败记录也不渲染任何说明。
 *
 * 本脚本锁住三层修复：候选过滤、失败原因写入/回溯、渲染层兜底。
 */
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as s from '../electron/grabber/stream.mjs';
import { readMainSource } from './main-source.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const mainSrc = readMainSource(ROOT);
const streamSrc = read('electron/grabber/stream.mjs');
const preloadSrc = read('electron/grabber/content-preload.cjs');
const appSrc = read('app.js');

let pass = 0;
const failures = [];
function check(name, fn) {
  try {
    if (fn() === false) throw new Error('断言返回 false');
    pass += 1;
    console.log(`  ok  ${name}`);
  } catch (err) {
    failures.push(name);
    console.log(`  FAIL  ${name} · ${err?.message ?? err}`);
  }
}
function has(src, needle, label = '源码') {
  if (!src.includes(needle)) throw new Error(`${label} 缺少：${needle}`);
  return true;
}

// --- 一、纯函数：什么样的分片组才配出现在候选里 --------------------------------
check('导出 hasUsableMediaSegment', () => typeof s.hasUsableMediaSegment === 'function');

check(
  '真实 TS / fMP4 分片组可用',
  () =>
    s.hasUsableMediaSegment(['https://cdn.test/v/seg-1.ts', 'https://cdn.test/v/seg-2.ts']) &&
    s.hasUsableMediaSegment(['https://cdn.test/dash/init.mp4', 'https://cdn.test/dash/seg-1.m4s']),
);

check(
  '图片序列 / 字幕 / 网页 / 清单组成的假分片组不可用',
  () =>
    !s.hasUsableMediaSegment(['https://cdn.test/v/seg-1.jpg', 'https://cdn.test/v/seg-2.jpg']) &&
    !s.hasUsableMediaSegment([
      'https://cdn.test/v/seg-1.jpg',
      'https://cdn.test/v/sub.vtt',
      'https://cdn.test/v/index.m3u8',
      'https://cdn.test/v/seg-2.png',
      'https://cdn.test/v/seg-3.webp',
      'https://cdn.test/v/seg-4.srt',
    ]),
);

check(
  '带 query 的图片地址同样被拒（扩展名判定只看路径）',
  () => !s.hasUsableMediaSegment(['https://cdn.test/v/seg-1.jpg?token=abc&ts=123']),
);

check('混合组只要有一条真分片就保留（不误伤）', () =>
  s.hasUsableMediaSegment(['https://cdn.test/v/seg-1.jpg', 'https://cdn.test/v/seg-2.ts']),
);

check(
  '空组 / 非数组 / 非 http 地址都不可用',
  () =>
    !s.hasUsableMediaSegment([]) &&
    !s.hasUsableMediaSegment(null) &&
    !s.hasUsableMediaSegment(['blob:https://x/abc', 'data:image/png;base64,AA']),
);

check('真实故障样本：6 条图片+清单+字幕会被 groupSegmentUrls 聚成组', () => {
  const urls = [
    'https://cdn.test/v/seg-1.jpg',
    'https://cdn.test/v/seg-2.jpg',
    'https://cdn.test/v/seg-3.png',
    'https://cdn.test/v/seg-4.webp',
    'https://cdn.test/v/sub.vtt',
    'https://cdn.test/v/seg-5.jpg',
  ];
  const groups = s.groupSegmentUrls(urls);
  return groups.length >= 1 && !s.hasUsableMediaSegment(groups[0].urls);
});

// --- 二、候选生成层：假组不进候选，并把剔除数量回给 UI --------------------------
check(
  'stream.mjs 定义并导出 hasUsableMediaSegment',
  // 2026-11-22：hasUsableMediaSegment 改用严格判据 isStrictlyMediaSegmentUrl——
  // 图片类扩展名需要字节复核才能定性，候选阶段一律不算「确定可用」，
  // 否则真图片序列组会重新冒进候选、顶着「★ 完整视频（推荐）」。
  () =>
    has(streamSrc, 'export function hasUsableMediaSegment(urls)') &&
    has(streamSrc, 'return isStrictlyMediaSegmentUrl(u)'),
);

check(
  '主进程导入 hasUsableMediaSegment',
  () =>
    has(mainSrc, 'isMediaSegmentUrl,') &&
    has(mainSrc, 'hasUsableMediaSegment,') &&
    has(mainSrc, 'isVideoContentType,'),
);

check(
  '候选分组先算 rawGroups，再按可用性过滤',
  () =>
    has(mainSrc, 'const rawGroups = groupSegmentUrls(') &&
    has(mainSrc, 'const usableGroups = rawGroups.filter((g) => hasUsableMediaSegment(g.urls))'),
);

check(
  '清单组仍被排除、且先过滤再取前 6 组',
  () =>
    has(mainSrc, '!g.urls.some((u) => isPlaylistUrl(u))') &&
    mainSrc.indexOf('const usableGroups') < mainSrc.indexOf('usableGroups.slice(0, 6)'),
);

check(
  '剔除数量随候选一并返回给 UI',
  // 候选 handler 走 registerUiHandler（不是裸 ipcMain.handle），且注册语句跨行书写。
  () =>
    has(mainSrc, 'const skippedGroups = rawGroups.length - usableGroups.length') &&
    has(mainSrc, 'skippedGroups,') &&
    /(?:registerUiHandler|ipcMain\.handle)\(\s*["']grabber:stream-candidates["']/.test(mainSrc),
);

check(
  'startStreamGrab 仍保留 onlyMediaSegments 兜底（不依赖单一防线）',
  () =>
    has(mainSrc, 'group.urls.map((url) => ({ url, init: "" }))') &&
    has(mainSrc, '该${what}只有图片 / 清单 / 字幕等非视频地址'),
);

check(
  '剔除为空时按字节复核首片，伪装成图片的 TS 分片照样放行',
  // 真实故障（2026-11-22 · rerege.tattoo）：站点把 MPEG-TS 分片伪装成 .jpg，
  // 清单 240 条全是 i0.jpg…i239.jpg。只看扩展名会整批误杀成「只有图片」。
  () =>
    has(mainSrc, 'const onlyMediaSegments = async (list, what) =>') &&
    has(mainSrc, 'const needsProbe = list.some((s) => isDisguisedSegmentCandidate(') &&
    has(mainSrc, 'bodyKind = classifyMediaBuffer(buffer);') &&
    has(mainSrc, 'bodyKind === "ts"'),
);

check(
  '失败文案给出可操作下一步',
  () => has(mainSrc, '等画面开始缓冲几秒后再点虚线框') && has(mainSrc, 'DRM / 未知加密内容不解密'),
);

// --- 三、候选面板：没有可用来源时说明「为什么没有」 ------------------------------
check('候选面板读取 skippedGroups', () => has(preloadSrc, 'res && res.skippedGroups'));

check(
  '空态区分「非视频分组」与「完全没检测到」',
  () => has(preloadSrc, '但里面只有图片 / 清单 / 字幕') && has(preloadSrc, '未检测到视频地址'),
);

check('有候选时也提示已忽略的非视频分组', () => has(preloadSrc, '已忽略 ${skipped} 个非视频分组'));

// --- 四、失败原因：写入、回溯、渲染三层都要有 ------------------------------------
// 从所有 omnibox:download 事件里取出 failed 分支的载荷对象（字段是多行书写的）。
const dlSendBlocks = Array.from(
  mainSrc.matchAll(/sendToUI\(\s*["']omnibox:download["']\s*,\s*\{([\s\S]*?)\}\s*\)/g),
).map((m) => m[1]);
const failedSend = dlSendBlocks.find((b) => /phase\s*:\s*["']failed["']/.test(b)) || '';
check(
  'will-download 失败分支带 note，不再只发 state',
  () =>
    /phase\s*:\s*["']failed["']/.test(failedSend) &&
    /\bid\b/.test(failedSend) &&
    /\bfilename\b/.test(failedSend) &&
    /path\s*:\s*item\.getSavePath\(\)/.test(failedSend) &&
    /\bstate\b/.test(failedSend) &&
    /note\s*:\s*failNote/.test(failedSend) &&
    has(mainSrc, '服务器未返回任何数据（0 B）') &&
    has(mainSrc, '防盗链 / 签名过期 / 站点主动中断'),
);

// failNote 的三元表达式跨行：条件判断 + 取消 / 中断两路文案都要在。
const failNoteBlock = (mainSrc.match(/const\s+failNote\s*=[\s\S]*?;/) || [''])[0];
check(
  '取消与中断有各自的说明',
  () =>
    /state\s*===\s*["']cancelled["']/.test(failNoteBlock) &&
    has(mainSrc, '下载被取消：未收到任何数据') &&
    has(mainSrc, '服务器未返回任何数据（0 B）'),
);

check(
  'commitDownload 失败时从拷贝记录回溯原因',
  () =>
    has(appSrc, 'const match = (state.grabberItems || []).find') &&
    has(appSrc, 'if (match) reason = String(match.note).slice(0, 400)'),
);

check(
  'commitDownload 对无原因的失败给通用诊断',
  () => has(appSrc, "if (!reason && dlState === 'failed')") && has(appSrc, '未收到任何数据（0 B）'),
);

check(
  '渲染层对旧失败记录再兜一层说明',
  () =>
    has(appSrc, '旧版本留下的失败记录没有原因') &&
    appSrc.includes("st === 'failed'") &&
    has(appSrc, '任务已中止，未产生文件'),
);

check(
  '失败任务不再显示令人困惑的「0 B 已下载」',
  () =>
    has(appSrc, "? '未产生文件'") &&
    has(
      appSrc,
      "(st === 'failed' || st === 'cancelled' || st === 'interrupted') && !Number(d.received)",
    ),
);

check('失败原因仍走 escapeHtml，不引入注入面', () =>
  has(appSrc, '<div class="dl-note">${escapeHtml(own)}</div>'),
);

check(
  '整片拷贝自身的失败仍下发 note（原有链路未被改动破坏）',
  () =>
    has(mainSrc, 'mirrorGrabTask("failed", rec, { note }') &&
    has(mainSrc, 'mirrorGrabTask("failed", rec, { note, state, diagnosis }'),
);

check(
  '真实浏览器 E2E 覆盖图片序列假组不进候选',
  () =>
    has(mainSrc, 'P2c 假分片组：候选已过滤') &&
    has(mainSrc, 'withFake.skippedGroups') &&
    has(mainSrc, 'mediaSightings.splice(sightingBase)'),
);

console.log('');
if (failures.length) {
  console.log(`[failed] 结论：FAIL（${failures.length} 项）`);
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
console.log(`[failed] 结论：PASS（${pass} 项）`);
