#!/usr/bin/env node
/**
 * 毕设包云后端 · 无状态 HTTP 服务（零依赖，仅 node 内置模块）
 *
 * 职责只有两件：
 *   1) 静态分发 latest.json（每次 GET 内存计数 +1）
 *   2) 直发 /installers/ 下的安装包（单 IP 限速 + 限并发 + 路径穿越防护）
 * 另有 GET /count 仅回环可读，给出累计请求次数。
 *
 * 明确不做（A 纯计数口径）：
 *   - 不记 IP / UA / 时间戳 / 版本 / 请求路径到任何计数
 *   - 不写访问日志（stdout 只有启动/停止两行，无任何 per-request 输出）
 *   - 不落盘（无 sqlite / 无 json 写入 / 无文件日志）
 *   - 进程重启计数归零
 *
 * 用法：
 *   node cloud/server.mjs --root <静态目录> --host 127.0.0.1 --port 8443 \
 *     --bytes-per-second 450000 --max-per-ip 1
 *   --root 目录需含 latest.json 与 installers/ 子目录。
 *   --bytes-per-second 全局令牌桶速率（字节/秒，默认 2MB/s；4Mbps 水管建议 450000）
 *   --max-per-ip 单 IP 同时下载数（默认 2；小水管建议 1）
 * 作为模块导入（门禁用）：
 *   import { createCloudServer } from './server.mjs';
 *   const srv = createCloudServer({ root, host, port, bytesPerSecond, maxPerIp });
 *   await srv.listen(); ... await srv.close();
 */
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createCounter,
  isLoopback,
  safeInstallerName,
  createConcurrencyGuard,
  createByteLimiter,
} from './cloud-lib.mjs';

const sleep = (ms) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());

/** 解析 CLI 参数（导入为模块时不执行） */
export function parseArgs(argv) {
  const out = { root: '.', host: '127.0.0.1', port: 8443 };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--root' && argv[i + 1]) out.root = argv[++i];
    else if (a === '--host' && argv[i + 1]) out.host = argv[++i];
    else if (a === '--port' && argv[i + 1]) {
      const n = Number(argv[++i]);
      if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error('无效端口：' + n);
      out.port = n;
    } else if (a === '--bytes-per-second' && argv[i + 1]) {
      const n = Number(argv[++i]);
      if (!Number.isFinite(n) || n <= 0) throw new Error('无效限速：' + n);
      out.bytesPerSecond = Math.floor(n);
    } else if (a === '--max-per-ip' && argv[i + 1]) {
      const n = Number(argv[++i]);
      if (!Number.isInteger(n) || n < 1) throw new Error('无效并发：' + n);
      out.maxPerIp = n;
    }
  }
  out.root = resolve(out.root);
  return out;
}

/**
 * 创建云后端服务。返回 { listen, close, address, counter }。
 * 全部状态在内存，进程退出即消失。
 */
export function createCloudServer(opts = {}) {
  const root = resolve(opts.root || '.');
  const host = opts.host || '127.0.0.1';
  const port = opts.port ?? 8443;
  const counter = createCounter();
  const guard = createConcurrencyGuard({ maxPerIp: opts.maxPerIp ?? 2 });
  const limiter = createByteLimiter({ bytesPerSecond: opts.bytesPerSecond ?? 2 * 1024 * 1024 });
  const manifestPath = join(root, 'latest.json');
  const installersDir = join(root, 'installers');

  const server = http.createServer(async (req, res) => {
    // 只按方法 + 精确路径分发；不记录任何请求元数据。
    const method = req.method || 'GET';
    let pathname = '';
    try {
      pathname = new URL(req.url || '/', 'http://localhost').pathname;
    } catch {
      res.writeHead(400).end();
      return;
    }

    // 计数端点：仅回环可读。计数发生在 /latest.json 分支（见下）。
    if (method === 'GET' && pathname === '/count') {
      if (!isLoopback(req.socket.remoteAddress)) {
        res.writeHead(403).end();
        return;
      }
      const body = JSON.stringify({ count: counter.value() });
      res.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'content-length': Buffer.byteLength(body),
        'cache-control': 'no-store',
      });
      res.end(body);
      return;
    }

    // 更新清单：唯一计数点。bump() 零参数，不接收 ip/ua/时间。
    if (method === 'GET' && pathname === '/latest.json') {
      counter.bump();
      try {
        const buf = await readFile(manifestPath);
        res.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'content-length': buf.length,
          'cache-control': 'no-store',
        });
        res.end(buf);
      } catch {
        res.writeHead(404).end();
      }
      return;
    }

    // 安装包直发：路径穿越防护 + 单IP限并发 + 字节限速。
    if (method === 'GET' && pathname.startsWith('/installers/')) {
      const raw = pathname.slice('/installers/'.length);
      let decoded = raw;
      try {
        decoded = decodeURIComponent(raw);
      } catch {
        res.writeHead(400).end();
        return;
      }
      const name = safeInstallerName(decoded);
      if (!name) {
        res.writeHead(400).end();
        return;
      }
      const ip = req.socket.remoteAddress || '';
      const release = guard.acquire(ip);
      if (!release) {
        res.writeHead(429).end();
        return;
      }
      try {
        const file = join(installersDir, name);
        let size;
        try {
          const st = await stat(file);
          if (!st.isFile()) throw new Error('not a file');
          size = st.size;
        } catch {
          res.writeHead(404).end();
          return;
        }
        res.writeHead(200, {
          'content-type': 'application/octet-stream',
          'content-length': String(size),
          'content-disposition': `attachment; filename="${name}"`,
          'cache-control': 'no-store',
        });
        // 分块读取 + 令牌桶节流，避免整包进内存。
        const CHUNK = 64 * 1024;
        const { createReadStream } = await import('node:fs');
        const stream = createReadStream(file, { highWaterMark: CHUNK });
        for await (const chunk of stream) {
          if (res.destroyed) break;
          const wait = limiter.take(chunk.length);
          if (wait > 0) await sleep(wait);
          if (!res.write(chunk)) {
            await new Promise((done) => res.once('drain', done));
          }
        }
        res.end();
      } catch {
        if (!res.headersSent) res.writeHead(500).end();
        else res.end();
      } finally {
        release();
      }
      return;
    }

    res.writeHead(404).end();
  });

  return {
    server,
    counter,
    listen() {
      return new Promise((resolveListen, rejectListen) => {
        server.once('error', rejectListen);
        server.listen(port, host, () => {
          server.removeListener('error', rejectListen);
          resolveListen(server.address());
        });
      });
    },
    close() {
      return new Promise((resolveClose) => server.close(() => resolveClose()));
    },
    address() {
      return server.address();
    },
    config: { root, host, port },
  };
}

/** 作为 CLI 直接运行时才自动启动；被 import 时不启动。 */
export function main(argv = process.argv.slice(2)) {
  const cfg = parseArgs(argv);
  const srv = createCloudServer(cfg);
  // 仅启动/停止两行，无任何 per-request 输出。
  console.log(`[cloud] listening http://${cfg.host}:${cfg.port} root=${cfg.root}`);
  srv.listen().catch((err) => {
    console.error('[cloud] 启动失败：' + err.message);
    process.exitCode = 1;
  });
  const stop = () => {
    srv.close().finally(() => process.exit(0));
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  return srv;
}

// 仅当作为主脚本运行时自启；被 import 时 argv[1] 与本模块路径不同。
if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  main(process.argv.slice(2));
}
