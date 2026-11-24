#!/usr/bin/env node
/**
 * 「0 B 失败只给一句兜底猜测」· 诊断纯函数 + 静态接线自检（npm run diag:check）
 *
 * 真实故障（2026-11-16 14:54）：下载面板里一条失败记录显示
 *   「未收到任何数据（0 B）：多为防盗链 / 签名过期 / 站点拦截，
 *     或所选候选不是视频分片。请重新播放视频、等画面开始缓冲几秒后再点虚线框重试。」
 * 这段文字其实是渲染层对「旧记录没有 note」的兜底猜测，并不是服务器返回的真实原因：
 * 用户照着它排查，既不知道是 403 防盗链、404 签名过期、429 限流，还是候选根本不是分片，
 * 也看不出「地址是几分钟前嗅探到的、签名已失效」这个最常见诱因。
 *
 * 本脚本锁住三层修复：
 *   1. 纯函数：把 HTTP 状态 / 内容类型 / 错误文本翻译成中文原因 + 可操作下一步；
 *   2. 主进程：结构化诊断与地址新鲜度随失败事件、候选列表一起下发；
 *   3. UI：旧记录明确说「原因未保存」，新失败显示具体原因 + 诊断标签 + 过期提醒。
 */
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  classifyStreamFailure,
  describeFreshness,
  httpStatusOf,
  formatDiagnosis,
  STREAM_STALE_MS,
} from '../electron/grabber/stream-diagnosis.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const mainSrc = read('electron/main.mjs');
const preloadSrc = read('electron/grabber/content-preload.cjs');
const appSrc = read('app.js');
const cssSrc = read('app.css');
const pkgSrc = read('package.json');
const verifySrc = read('scripts/verify-all.mjs');
const diagSrc = read('electron/grabber/stream-diagnosis.mjs');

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
// 语义化匹配：容忍单双引号、换行与缩进差异，只校验符号 / 字段 / 行为标记本身。
function hasPattern(src, re, label = '源码') {
  if (!re.test(src)) throw new Error(`${label} 未匹配模式：${re}`);
  return true;
}

console.log('[diag] 整片拷贝失败原因与地址新鲜度自检');

// --- 一、纯函数：新鲜度 ----------------------------------------------------------
check('新鲜度阈值是 3 分钟，且与自检常量一致', () => STREAM_STALE_MS === 3 * 60 * 1000);

check('无时间戳不判过期，1 分钟内不算旧', () => {
  const now = 1_700_000_000_000;
  return (
    !describeFreshness(0, now).stale &&
    describeFreshness(now - 59_000, now).stale === false &&
    describeFreshness(now - 59_000, now).label === '59 秒前'
  );
});

check('超过 3 分钟判为过期并给出可读时间', () => {
  const now = 1_700_000_000_000;
  const f = describeFreshness(now - 7 * 60_000, now);
  return f.stale === true && f.seconds === 420 && f.label === '7 分钟前';
});

check('临界值 180s 恰好进入过期态', () => {
  const now = 1_700_000_000_000;
  return (
    describeFreshness(now - 179_999, now).stale === false &&
    describeFreshness(now - 180_000, now).stale === true
  );
});

// --- 二、纯函数：HTTP 状态与错误分类 --------------------------------------------
check(
  'httpStatusOf 同时支持 err.status 与 message 里的状态',
  () =>
    httpStatusOf({ status: 403 }) === 403 &&
    httpStatusOf(new Error('HTTP 404 @ cdn.test')) === 404 &&
    httpStatusOf('没写状态') === 0,
);

check('403 判为防盗链，提示重新播放后立刻重试', () => {
  const d = classifyStreamFailure(
    { status: 403, message: 'HTTP 403', stage: '分片下载' },
    { host: 'cdn.test' },
  );
  return (
    d.code === 'blocked' &&
    d.status === 403 &&
    d.retryable &&
    d.note.includes('防盗链') &&
    d.note.includes('cdn.test') &&
    d.hint.includes('重新播放') &&
    d.hint.includes('3~5 秒')
  );
});

check('404 判为签名过期，不再笼统说站点拦截', () => {
  const d = classifyStreamFailure(new Error('HTTP 404 @ cdn.test'), { host: 'cdn.test' });
  return d.code === 'expired' && d.note.includes('签名过期') && d.note.includes('不能隔几分钟再用');
});

check('429 / 5xx 分别给出限流与服务端故障建议', () => {
  const limited = classifyStreamFailure({ status: 429, message: 'HTTP 429' });
  const server = classifyStreamFailure({ status: 503, message: 'HTTP 503' });
  return (
    limited.code === 'limited' &&
    limited.note.includes('限流') &&
    server.code === 'server' &&
    server.note.includes('服务端故障')
  );
});

check('非视频字节 / 网页错误页判为「不是视频数据」且不可重试', () => {
  const a = classifyStreamFailure(new Error('第 1 个分片返回的是网页（html），不是视频分片'));
  const b = classifyStreamFailure(new Error('空响应'), {});
  const c = classifyStreamFailure({ message: 'HTTP 200', contentType: 'text/html; charset=utf-8' });
  return (
    a.code === 'notmedia' &&
    a.retryable === false &&
    a.note.includes('0 B') &&
    c.code === 'notmedia' &&
    b.code === 'empty'
  );
});

check('AES-128 / DRM 明确不解密并指向外部工具', () => {
  const d = classifyStreamFailure(new Error('该 HLS 分片已加密（AES-128 / DRM），本工具不解密'));
  return d.code === 'encrypted' && d.retryable === false && d.hint.includes('yt-dlp');
});

check(
  '超时 / 客户端拦截 / 空响应各有独立类型',
  () =>
    classifyStreamFailure(new Error('下载超时')).code === 'timeout' &&
    classifyStreamFailure(new Error('net::ERR_BLOCKED_BY_CLIENT')).code === 'blockedclient' &&
    classifyStreamFailure(new Error('服务器未返回任何数据（0 B）')).code === 'empty',
);

check('未知错误保留原文，不编造原因', () => {
  const d = classifyStreamFailure(new Error('某站点自定义错误 XYZ'));
  return d.code === 'unknown' && d.note.includes('某站点自定义错误 XYZ');
});

check('诊断文案不泄漏带 token 的完整签名地址', () => {
  const url = 'https://cdn.test/v/seg-1.ts?token=SECRET123&expires=99999999';
  const d = classifyStreamFailure(new Error(`第 1 个分片下载失败：HTTP 403 · 失败地址：${url}`), {
    host: 'cdn.test',
  });
  return !d.note.includes('SECRET123') && !diagSrc.includes('SECRET123');
});

check('formatDiagnosis 输出可扫读的一行标签', () => {
  const s = formatDiagnosis(
    classifyStreamFailure({ status: 404, message: 'HTTP 404', stage: '清单解析' }),
  );
  return (
    s.includes('类型：地址过期') &&
    s.includes('阶段：清单解析') &&
    s.includes('HTTP 404') &&
    formatDiagnosis(null) === ''
  );
});

// --- 三、主进程接线：诊断随事件下发，失败地址脱敏 --------------------------------
check(
  '主进程导入诊断模块',
  () =>
    has(mainSrc, 'classifyStreamFailure') &&
    has(mainSrc, 'describeFreshness') &&
    has(mainSrc, 'STREAM_STALE_MS') &&
    has(mainSrc, 'httpStatusOf') &&
    has(mainSrc, './grabber/stream-diagnosis.mjs'),
);

check(
  'HTTP 非 2xx 附结构化状态码 / 内容类型 / 阶段',
  () =>
    has(mainSrc, 'err.status = res.status;') &&
    has(mainSrc, 'err.stage = String(opts.stage || "媒体请求")') &&
    has(mainSrc, 'err.contentType = res.headers.get("content-type") || ""'),
);

check(
  '清单 / 分片 / 完整视频请求都标注阶段',
  () =>
    has(mainSrc, 'stage: "清单解析"') &&
    has(mainSrc, 'stage: "分片下载"') &&
    has(mainSrc, 'stage: "完整视频下载"'),
);

check(
  '分片失败地址改用 shortUrl 脱敏，并把状态带到上层',
  () =>
    has(mainSrc, '失败地址：${shortUrl(urls[i])}') &&
    has(mainSrc, 'err.status = Number(lastErr.status) || 0') &&
    !mainSrc.includes('失败地址：${urls[i]}'),
);

check(
  'startStreamGrab 失败时用 classifyStreamFailure 生成中文原因',
  () =>
    has(mainSrc, 'const diag = classifyStreamFailure(err, {') &&
    hasPattern(
      mainSrc,
      /cancelled\s*\?\s*['"]已取消本次整片拷贝['"]\s*:\s*diag\.note/,
      '取消分支回落诊断原因',
    ),
);

check(
  '失败事件把 diagnosis 同时发给拷贝面板与下载面板',
  () =>
    has(
      mainSrc,
      'sendToUI("omnibox:grabber-item", { phase: "finish", id, state, note, diagnosis }',
    ) && has(mainSrc, 'mirrorGrabTask("failed", rec, { note, state, diagnosis })'),
);

check(
  '候选列表回传地址新鲜度与分组年龄',
  () =>
    has(mainSrc, 'const freshness = describeFreshness(latestTs, now)') &&
    has(mainSrc, 'freshness,') &&
    has(mainSrc, 'staleMs: STREAM_STALE_MS') &&
    hasPattern(mainSrc, /ageSec:\s*age\.seconds,\s*stale:\s*age\.stale/, '分组年龄字段'),
);

// --- 四、UI：旧记录不再冒充诊断，新失败显示真实原因 ------------------------------
check(
  'commitDownload 保存 diagnosis',
  () =>
    has(appSrc, 'd.diagnosis || null') &&
    hasPattern(appSrc, /diagnosis:\s*diagnosis \|\| null,\s*time:\s*Date\.now\(\)/, '落库字段'),
);

check(
  '旧失败记录明确说「原因未保存」，不再断言多为防盗链',
  () =>
    has(appSrc, '这是旧版本留下的失败记录，未保存具体原因') &&
    has(appSrc, '这条记录没有保存具体失败原因') &&
    !appSrc.includes('多为防盗链 / 签名过期 / 站点拦截，或所选候选不是视频分片'),
);

check(
  '进行中记录也接收 note 与 diagnosis',
  () =>
    has(appSrc, 'if (d.note) rec.note = d.note;') &&
    has(appSrc, 'if (d.diagnosis) rec.diagnosis = d.diagnosis;'),
);

check(
  '完成 / 失败后移除进行中记录，避免同一任务渲染两行',
  () =>
    (appSrc.match(/liveDownloads\.delete\(d\.id\)/g) || []).length >= 2 &&
    has(appSrc, '以「历史」记录为唯一展示'),
);

check(
  '面板渲染诊断标签且经过 escapeHtml',
  () =>
    has(appSrc, 'const diagText') &&
    has(appSrc, '<div class="dl-note dl-diag">诊断 · ${escapeHtml(bits.join(\' · \'))}</div>') &&
    has(appSrc, '${diagText}'),
);

check('诊断标签有样式定义', () => hasPattern(cssSrc, /\.dl-diag\s*\{/, 'app.css'));

check(
  '候选面板提示地址过期，并支持点击时重放 / 一键刷新',
  () =>
    has(preloadSrc, 'freshness && freshness.stale') &&
    has(preloadSrc, '点击时会自动用最新地址重放') &&
    has(preloadSrc, '重新播放几秒后立刻重试') &&
    hasPattern(
      preloadSrc,
      /const fresh = await ipcRenderer\.invoke\(['"]grabber:stream-candidates['"]\)/,
      '点击时重取候选',
    ) &&
    has(preloadSrc, 'byKey(extra.groupKey)') &&
    has(preloadSrc, '↻ 刷新候选（重新读取最新地址）') &&
    hasPattern(preloadSrc, /g\.stale\s*\?\s*['"] · 地址较旧['"]\s*:\s*['"]['"]/, '分组过期标记'),
);

// --- 五、自检本身接入门禁 --------------------------------------------------------
check(
  'package.json 暴露 diag:check 并纳入 verify:all',
  () =>
    has(pkgSrc, '"diag:check"') &&
    hasPattern(verifySrc, /\{\s*name:\s*['"]diag:check['"]/, 'verify-all 步骤'),
);

console.log('');
if (failures.length) {
  console.log(`[diag] 结论：FAIL（${failures.length} 项）`);
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
console.log(`[diag] 结论：PASS（${pass} 项）`);
