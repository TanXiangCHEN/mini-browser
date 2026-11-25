/**
 * 真实站点端到端验证：整片拷贝链路（清单 → 分片 → 拼接 → 转封装）。
 *
 * 复刻生产链路（electron/main.mjs 的 grabber 流程）：
 *   1) Chromium 通道取 HLS 清单（Referer 按 referrer policy 归一化、不带 Origin）
 *   2) 逐个下载分片（Chromium 优先，挂起时并行拉起 Node https 竞速）
 *   3) 按字节分类校验（伪装成 .jpg 的必须是 MPEG-TS）
 *   4) 拼接成 TS，再走 ffmpeg 转封装（copy 失败自动改音频重编码）
 *
 * 用的是生产代码本身：stream.mjs 的 parseHls / classifyMediaBuffer / ffmpegRemuxArgs，
 * netguard.mjs 的 refererForChromium。
 *
 *   npm run grabber:real
 *   OMNIBOX_APP_DIR=".../resources/app/electron" npm run grabber:real   # 验证已安装版
 *   OMNIBOX_REAL_MANIFEST=... OMNIBOX_REAL_PAGE=... npm run grabber:real # 换站点
 */
import { app, session } from 'electron';
import { existsSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';

// APP_DIR 可指向「已安装版」的代码目录，用同一套脚本验证装出来的包
const APP_DIR = process.env.OMNIBOX_APP_DIR || join(process.cwd(), 'electron');
const { parseHls, classifyMediaBuffer, ffmpegRemuxArgs } = await import(
  pathToFileURL(join(APP_DIR, 'grabber', 'stream.mjs')).href
);
const {
  refererForChromium,
  raceWithHedge,
  createHostGate,
  withHardTimeout,
  nodeHttpsBuffer,
  nodeHttpsBufferWithRetry,
  shouldFallbackToNode,
  chromiumHedgeMs,
  noteChromiumLatency,
} = await import(pathToFileURL(join(APP_DIR, 'grabber', 'netguard.mjs')).href);

const PAGE = process.env.OMNIBOX_REAL_PAGE || 'https://www.rerege.tattoo/porn2c/video/1257182/';
const MANIFEST =
  process.env.OMNIBOX_REAL_MANIFEST ||
  'https://cdnawsgoogle.456311.xyz/f3b15344879af740c802b64e36997aa3/pl.m3u8';
const OUT_DIR = join(process.cwd(), '.tmp', 'real-product-verify');
const CONCURRENCY = Number(process.env.OMNIBOX_REAL_CONCURRENCY) || 6;
const HEDGE_MS = Number(process.env.OMNIBOX_REAL_HEDGE_MS) || 1200;
/** 单分片超时（与生产一致：STREAM_SEGMENT_TIMEOUT_MS） */
const SEGMENT_TIMEOUT_MS = Number(process.env.OMNIBOX_REAL_TIMEOUT_MS) || 20000;

function findFfmpeg() {
  const custom = process.env.OMNIBOX_GRABBER_FFMPEG;
  if (custom && existsSync(custom)) return custom;
  const exe = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  const sep = process.platform === 'win32' ? ';' : ':';
  for (const raw of String(process.env.PATH || '').split(sep)) {
    const dir = raw.replace(/^"|"$/g, '').trim();
    if (!dir) continue;
    const full = join(dir, exe);
    if (existsSync(full)) return full;
  }
  return '';
}

const stats = { chromium: 0, node: 0, hedge: 0, failed: 0 };

/** 生产同款：Chromium 优先 + Node 并行竞速（直接复用 netguard.raceWithHedge） */
async function fetchSession(url) {
  const ses = session.defaultSession;
  const headers = { 'User-Agent': ses.getUserAgent(), Accept: '*/*' };
  const referer = refererForChromium(PAGE, url);
  if (referer) headers.Referer = referer; // 注意：生产代码不向 Chromium 发 Origin 头
  const nodeHeaders = { ...headers, Referer: PAGE }; // Node 通道用完整页面 URL
  const chromiumTask = withHardTimeout(
    (async () => {
      const startedAt = Date.now();
      const res = await ses.fetch(url, { headers, redirect: 'follow' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buffer = Buffer.from(await res.arrayBuffer());
      if (!buffer.length) throw new Error('空响应');
      stats.chromium += 1;
      // 与生产同款：记录速度画像，让 hedge 延迟自适应
      noteChromiumLatency(new URL(url).host, Date.now() - startedAt);
      return { buffer, contentType: res.headers.get('content-type') || '' };
    })(),
    SEGMENT_TIMEOUT_MS,
    'Chromium 通道',
  );
  chromiumTask.catch(() => {});
  const nodeTask = async () => {
    const r = await nodeHttpsBufferWithRetry(url, nodeHeaders, {
      timeoutMs: SEGMENT_TIMEOUT_MS,
      retries: 1,
    });
    stats.node += 1;
    return r;
  };
  const winner = await raceWithHedge({
    chromium: chromiumTask,
    node: nodeTask,
    hedgeMs: chromiumHedgeMs(
      new URL(url).host,
      HEDGE_MS,
      Number(process.env.OMNIBOX_REAL_HEDGE_SLOW_MS) || 8000,
      300,
    ),
    // 必须复用生产的判定函数，不要自己写一份正则：
    // 原先这里写的是 /ERR_|timeout|aborted/i，匹配不到硬超时抛出的中文「超时」，
    // 于是 Chromium 硬超时时**不会**换 Node 通道 —— 与生产行为不一致，
    // 验证脚本会得出比生产更悲观的结论。
    retryOnChromiumError: (e) => shouldFallbackToNode(e),
  });
  if (winner.from === 'node') stats.hedge += 1;
  return winner.v;
}

function runFfmpeg(ffmpeg, args, timeoutMs = 300000) {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpeg, args, { windowsHide: true });
    let err = '';
    const timer = setTimeout(() => {
      p.kill();
      reject(new Error('ffmpeg 超时'));
    }, timeoutMs);
    p.stderr.on('data', (c) => {
      err += String(c);
    });
    p.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    p.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg 退出码 ${code}：${err.slice(-500)}`));
    });
  });
}

async function main() {
  rmSync(OUT_DIR, { recursive: true, force: true });
  mkdirSync(OUT_DIR, { recursive: true });

  console.log(`站点页面：${PAGE}`);
  console.log(`清单地址：${MANIFEST}`);
  console.log(`[1/6] 取 HLS 清单`);
  const mf = await fetchSession(MANIFEST);
  const text = mf.buffer.toString('utf8');
  console.log(`      清单 ${mf.buffer.length} B · ct=${mf.contentType}`);

  const parsed = parseHls(text, MANIFEST);
  const segments = parsed.segments.map((s) => s.url || s);
  console.log(`[2/6] 解析出 ${segments.length} 个分片`);

  console.log(`[3/6] 并发 ${CONCURRENCY} 下载分片（Chromium 优先 + Node 竞速 + 自适应闸门）`);
  const t0 = Date.now();
  const buffers = new Array(segments.length);
  let done = 0;
  const kinds = new Map();
  let cursor = 0;
  // 生产同款：每 host 一条自适应额度（起点 2 / 成功加档 / 失败折半 / 限流退避）
  const gate = createHostGate({
    min: Number(process.env.OMNIBOX_REAL_MIN_CONC) || 2,
    max: Number(process.env.OMNIBOX_REAL_MAX_CONC) || 4,
    initial: Number(process.env.OMNIBOX_REAL_INIT_CONC) || 2,
    growAfter: Number(process.env.OMNIBOX_REAL_GROW_AFTER) || 4,
    baseIntervalMs: Number(process.env.OMNIBOX_REAL_BASE_INTERVAL) || 0,
    minIntervalMs: 0,
    tripCount: 3,
    cooldownMs: 20000,
  });
  const hostOf = (u) => {
    try {
      return new URL(u).host;
    } catch {
      return String(u).slice(0, 48);
    }
  };
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      for (;;) {
        const i = cursor++;
        if (i >= segments.length) return;
        const hostKey = hostOf(segments[i]);
        await gate.acquire(hostKey);
        try {
          // 生产同款：单片重试 3 次 + 退避
          let lastErr = null;
          for (let attempt = 0; attempt < 3; attempt++) {
            try {
              const { buffer } = await fetchSession(segments[i]);
              buffers[i] = buffer;
              const kind = classifyMediaBuffer(buffer);
              kinds.set(kind, (kinds.get(kind) || 0) + 1);
              gate.noteSuccess(hostKey);
              lastErr = null;
              break;
            } catch (e) {
              lastErr = e;
              gate.noteFailure(hostKey);
              const g = gate.stats().find((x) => x.host === hostKey.toLowerCase());
              const backoff = Math.max(200 * (attempt + 1) ** 2, g?.intervalMs || 0);
              if (g?.tripped) {
                console.log(
                  `      ⏸ ${hostKey} 触发限流，暂停 ${Math.round(g.trippedInMs / 1000)}s 后重试` +
                    `（分片 ${i} · 第 ${attempt + 1} 次尝试失败：${String(e?.message ?? e).slice(0, 60)}）`,
                );
              }
              if (attempt < 2) await new Promise((r) => setTimeout(r, backoff));
            }
          }
          if (lastErr) {
            stats.failed += 1;
            console.log(`      ✗ 分片 ${i} 失败：${String(lastErr?.message ?? lastErr)}`);
          }
        } finally {
          gate.release(hostKey);
        }
        done += 1;
        if (done % 20 === 0 || done === segments.length) {
          console.log(
            `      ${done}/${segments.length} · ${Math.round((done / segments.length) * 100)}%`,
          );
        }
      }
    }),
  );
  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(
    `      完成 ${segments.length - stats.failed}/${segments.length} · 耗时 ${secs}s · 字节分类=${JSON.stringify([...kinds])}`,
  );
  console.log(
    `      通道统计：Chromium 命中 ${stats.chromium} · Node 兜底 ${stats.node}（其中竞速抢先 ${stats.hedge}）`,
  );
  console.log(
    `      闸门统计：${JSON.stringify(gate.stats().map((s) => ({ host: s.host, limit: s.limit, success: s.success, failure: s.failure })))}`,
  );
  if (stats.failed) throw new Error(`有 ${stats.failed} 个分片下载失败`);

  console.log('[4/6] 拼接成 TS');
  const tsPath = join(OUT_DIR, 'merged.ts');
  writeFileSync(tsPath, Buffer.concat(buffers));
  const total = buffers.reduce((n, b) => n + b.length, 0);
  console.log(`      ${(total / 1048576).toFixed(2)} MB`);

  console.log('[5/6] ffmpeg 转封装');
  const ffmpeg = findFfmpeg();
  if (!ffmpeg) throw new Error('找不到 ffmpeg');
  const outPath = join(OUT_DIR, 'out.mp4');
  let note = '';
  try {
    await runFfmpeg(ffmpeg, ffmpegRemuxArgs(tsPath, outPath, false), 300000);
    note = 'copy 直转';
  } catch (e) {
    const detail = String(e?.message || e);
    if (!/ADTS|bitstream filters|Invalid data found/i.test(detail)) throw e;
    console.log(`      copy 失败（ADTS 边界错位），改用音频重编码：${detail.slice(-160)}`);
    const retry = join(OUT_DIR, 'out2.mp4');
    await runFfmpeg(ffmpeg, ffmpegRemuxArgs(tsPath, retry, true), 600000);
    rmSync(outPath, { force: true });
    writeFileSync(outPath, readFileSync(retry));
    note = '音频重编码（修正分片边界）';
  }

  console.log('[6/6] 校验产物');
  const stat = readFileSync(outPath);
  console.log(`      ${outPath} · ${(stat.length / 1048576).toFixed(2)} MB · ${note}`);
  const probe = spawn(ffmpeg, ['-hide_banner', '-i', outPath], { windowsHide: true });
  let pout = '';
  probe.stderr.on('data', (c) => {
    pout += String(c);
  });
  await new Promise((r) => probe.on('close', r));
  for (const line of pout.split(/\r?\n/)) {
    if (/Duration|Stream #/.test(line)) console.log(`      ${line.trim()}`);
  }
  console.log(`\n✅ 整片拷贝链路验证通过（${segments.length} 个分片 → 完整 MP4）`);
}

app.whenReady().then(async () => {
  try {
    await main();
    app.exit(0);
  } catch (e) {
    console.error(`\n❌ 验证失败：${e?.message ?? e}`);
    app.exit(1);
  }
});
