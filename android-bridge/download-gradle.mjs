#!/usr/bin/env node
/**
 * 多线程分段下载 Gradle（应对国内镜像单连接限速）。
 * 用法：node download-gradle.mjs <url> <outFile> [segments=8]
 * 每段独立 curl -r，落到 .partN，全部完成后按顺序拼接。
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';

const [url, out, segArg] = process.argv.slice(2);
if (!url || !out) {
  console.error('用法: node download-gradle.mjs <url> <out> [segments]');
  process.exit(1);
}
const SEG = parseInt(segArg || '8', 10);

// 1) 取总大小
const head = execFileSync('curl', ['-sIL', '-m', '30', url], { encoding: 'utf8' });
const sizes = [...head.matchAll(/[Cc]ontent-[Ll]ength:\s*(\d+)/gi)].map((m) => +m[1]);
const total = sizes[sizes.length - 1];
if (!total || total < 1000000) {
  console.error('无法获取文件大小：' + total);
  process.exit(1);
}
console.log(`[dl] 总大小 ${(total / 1048576).toFixed(1)} MB，分 ${SEG} 段`);

const chunk = Math.ceil(total / SEG);
const parts = [];
const pending = [];
for (let i = 0; i < SEG; i++) {
  const start = i * chunk;
  const end = Math.min(start + chunk - 1, total - 1);
  const part = `${out}.part${i}`;
  parts.push({ part, start, end });
  if (fs.existsSync(part) && fs.statSync(part).size === end - start + 1) {
    console.log(`[dl] 段${i} 已完成（复用）`);
    continue;
  }
  pending.push({ i, part, start, end });
}

// 真正并发：同时 spawn 所有未完成段
console.log(`[dl] 并发启动 ${pending.length} 个下载段`);
const jobs = pending.map(
  ({ i, part, start, end }) =>
    new Promise((resolve, reject) => {
      const p = spawn(
        'curl',
        ['-fsSL', '-m', '900', '--retry', '3', '-r', `${start}-${end}`, '-o', part, url],
        { stdio: ['ignore', 'ignore', 'pipe'] },
      );
      let err = '';
      p.stderr.on('data', (d) => {
        err += d.toString();
      });
      p.on('close', (code) => {
        if (code === 0) {
          process.stdout.write(`[dl] 段${i} 完成\n`);
          resolve();
        } else reject(new Error(`段${i} curl 退出 ${code}: ${err.slice(-200)}`));
      });
    }),
);
await Promise.all(jobs);

// 2) 校验各段大小
for (const { part, start, end } of parts) {
  const size = fs.statSync(part).size;
  if (size !== end - start + 1) {
    console.error(`[dl] 段大小不符：${part} ${size} != ${end - start + 1}`);
    process.exit(1);
  }
}

// 3) 拼接
const outStream = fs.createWriteStream(out);
for (const { part } of parts) {
  outStream.write(fs.readFileSync(part));
}
outStream.end();
await new Promise((res) => outStream.on('finish', res));
console.log(`[dl] 拼接完成：${out} (${(fs.statSync(out).size / 1048576).toFixed(1)} MB)`);

// 4) 清理分段
for (const { part } of parts) fs.unlinkSync(part);
console.log('[dl] 分段已清理');
