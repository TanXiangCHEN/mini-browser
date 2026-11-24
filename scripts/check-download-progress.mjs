#!/usr/bin/env node
/**
 * 下载进度 / 整片拷贝可取消性 · 静态接线 + 纯函数自检（npm run download:check）
 *
 * 背景：整片拷贝（HLS / DASH 分片）只回传 percent，下载面板于是显示「0 B / 0 B」；
 * 这类 synthetic 任务还没有取消按钮，某个分片挂起时用户只能干等。
 * 本脚本锁住修复后的四条接线：字节回传、估算总量、AbortController 取消、总超时，
 * 并用本地 HTTP 服务真实验证取消信号能打断 Node https 回退通道。
 */
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { nodeHttpsBuffer, progressNote } from '../electron/grabber/netguard.mjs';
import { readUiSource } from '../scripts/ui-source.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const mainSrc = readFileSync(join(ROOT, 'electron/main.mjs'), 'utf8');
const htmlSrc = readUiSource(ROOT); // 拆分后 = index.html + app.css + app.js
const guardSrc = readFileSync(join(ROOT, 'electron/grabber/netguard.mjs'), 'utf8');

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
function has(s, needle) {
  if (!s.includes(needle)) throw new Error(`缺少标记：${needle}`);
  return true;
}

console.log('[download] 下载进度与取消自检');

check('整片任务有单分片超时与总超时常量', () => {
  has(mainSrc, 'const STREAM_SEGMENT_TIMEOUT_MS');
  has(mainSrc, 'const STREAM_GRAB_TIMEOUT_MS');
  return (
    /STREAM_SEGMENT_TIMEOUT_MS\s*=\s*20000/.test(mainSrc) &&
    /STREAM_GRAB_TIMEOUT_MS\s*=\s*4\s*\*\s*60\s*\*\s*1000/.test(mainSrc)
  );
});
check('每个整片任务注册 AbortController 并在结束时清理', () => {
  has(mainSrc, 'const streamTasks = new Map()');
  has(mainSrc, 'const controller = new AbortController()');
  has(mainSrc, 'task.reason = "timeout"');
  has(mainSrc, 'streamTasks.delete(id)');
  return true;
});
check('fetchSessionBuffer 同时接受单请求超时与任务取消信号', () => {
  // 旧断言写死 AbortSignal.any；现实现为兼容运行环境改成手写 combineSignals。
  has(mainSrc, 'combineSignals(opts.signal, local.signal)');
  has(mainSrc, 'if (opts.signal?.aborted) throw new Error("下载已取消")');
  return true;
});
check('字节上报换算成增量，避免 Node 回退重复计数', () => {
  // 双通道竞速（raceWithHedge）后有两个通道可能同时在途：
  //   publish(channel, received) 只发布「当前生效通道」的字节，
  //   换通道时先把上一通道已发布的字节用负增量退回来（onProgress(-reported)），
  //   再发布新通道的字节 —— 否则进度会虚高。
  has(mainSrc, 'const publish = (channel, received) => {');
  has(mainSrc, 'if (reported > 0 && onProgress) onProgress(-reported);');
  has(mainSrc, 'const delta = n - reported;');
  has(mainSrc, 'onProgress: (received) => publish("node", received)');
  return true;
});
check('分片下载走双通道竞速：Chromium 优先，挂起时并行拉起 Node', () => {
  // 注意：Chromium 通道是惰性启动的（startChromium 工厂）——
  // 熔断期一条 Chromium 请求都不发，只走 Node。
  has(mainSrc, 'const startChromium = () =>');
  has(mainSrc, 'chromium: startChromium,');
  has(mainSrc, 'hedgeMs,');
  has(mainSrc, 'retryOnChromiumError: (e) => shouldFallbackToNode(e),');
  has(mainSrc, 'if (winner.from === "node") {');
  return true;
});
check('分片重试回滚已上报字节，取消时立即停止', () => {
  has(mainSrc, 'segBytes = 0;');
  has(mainSrc, 'segBytes += delta');
  has(mainSrc, 'if (signal?.aborted) throw new Error("下载已取消")');
  return true;
});
check('进度事件回传真实字节、估算总量与分片文案', () => {
  has(mainSrc, 'note, received, total, totalEstimated: !!estimated');
  has(mainSrc, 'progressNote(bytes, videoTotal)');
  has(mainSrc, 'totalEstimated: !!extra?.totalEstimated');
  return true;
});
check('ffmpeg 阶段也响应取消信号', () => {
  has(mainSrc, 'function runFfmpeg(bin, args, timeoutMs = 120000, signal)');
  has(mainSrc, 'signal.addEventListener("abort", () => { try { p.kill(); }');
  return true;
});
check('超时 / 用户取消给出明确状态与提示', () => {
  has(mainSrc, '下载超时：服务器长时间没有响应');
  has(mainSrc, 'task.reason === "user"');
  has(mainSrc, 'mirrorGrabTask("failed", rec, { note, state, diagnosis })');
  return true;
});
check('download:cancel 支持整片任务（grab- 前缀）', () => {
  has(mainSrc, 'sid.startsWith("grab-")');
  has(mainSrc, 't.reason = "user"');
  return true;
});
check('Node https 回退通道可被取消信号打断', () => {
  has(guardSrc, 'const signal = opts.signal');
  has(guardSrc, '"abort",');
  has(guardSrc, 'req.destroy(new Error("下载已取消"))');
  // 取消时必须同时清掉硬超时定时器，否则定时器会一直挂着到超时
  has(guardSrc, 'clearHard();');
  return true;
});
check('下载面板显示真实 MB 与「约」估算总量', () => {
  has(htmlSrc, 'const sizeText = hasTotal');
  has(htmlSrc, "d.totalEstimated ? '约 ' : ''");
  has(htmlSrc, '${fmtBytes(d.received || 0)} 已下载');
  return true;
});
check('进度事件不再把已累计字节覆盖回 0', () => {
  has(htmlSrc, "if (typeof d.received === 'number') rec.received = d.received");
  has(htmlSrc, "if (typeof d.total === 'number') rec.total = d.total");
  return !htmlSrc.includes('rec.received = d.received || 0;');
});
check('整片任务显示取消按钮且 id 不被 Number() 成 NaN', () => {
  has(htmlSrc, "sid.startsWith('grab-') ? sid : Number(sid)");
  has(htmlSrc, "isLive && d.synthetic && st === 'progressing'");
  return true;
});
check('面板显示进度说明与等待响应计时', () => {
  has(htmlSrc, 'const stallText = stalled');
  has(htmlSrc, 'scheduleDownloadsRefresh()');
  has(htmlSrc, '.dl-note{');
  return true;
});
check('历史记录保留失败原因', () => {
  has(htmlSrc, "let reason = String(note || '').slice(0, 400)");
  has(htmlSrc, "note: String(d.note || '').slice(0, 400)");
  return true;
});
check('进度文案纯函数给出 MB', () => {
  const s = progressNote(5 * 1048576, 10 * 1048576);
  return s.includes('5.0 MB / 10.0 MB') && s.includes('50%');
});

// --- 本地 HTTP：真实取消 / 真实字节回传 -------------------------------------
const server = createServer((_req, res) => {
  setTimeout(() => {
    res.writeHead(200);
    res.end('x'.repeat(1024));
  }, 800);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}/slow`;

let normalOk = false;
try {
  const samples = [];
  const { buffer } = await nodeHttpsBuffer(
    url,
    {},
    {
      onProgress: (received) => samples.push(received),
      timeoutMs: 5000,
    },
  );
  normalOk = buffer.length === 1024 && samples.at(-1) === 1024;
} catch (err) {
  console.log(`  [diag] 正常请求异常：${err?.message ?? err}`);
}
let cancelOk = false;
try {
  const ctrl = new AbortController();
  const p = nodeHttpsBuffer(url, {}, { signal: ctrl.signal, timeoutMs: 5000 });
  setTimeout(() => ctrl.abort(), 60);
  try {
    await p;
  } catch (err) {
    cancelOk = /取消/.test(String(err?.message || err));
  }
} catch (err) {
  console.log(`  [diag] 取消测试异常：${err?.message ?? err}`);
}
server.closeAllConnections?.();
server.close();

check('正常请求回传累计字节且内容完整', () => normalOk);
check('取消信号真的打断在途请求', () => cancelOk);
