#!/usr/bin/env node
/**
 * 装机版引擎产物门禁（npm run engine:check）。
 *
 * 验证 build-engine.mjs 的产物完整、且装机版启动链路确实指向它：
 *  1) 预编译 JS 存在且不含 tsx loader 依赖；
 *  2) 模型文件齐全（onnx + tokenizer）；
 *  3) 精简原生依赖齐全（better-sqlite3 win32-x64 / onnxruntime win32/x64 / tokenizers）；
 *  4) electron-builder.yml 把 engine/ 纳入包；
 *  5) main.mjs 的 startEngine() 指向 engine/server.mjs 并配置 worker / 模型路径；
 *  6) 用 Electron 实测原生模块可加载 + SQLite 读写（ABI 兼容性的关键证明）。
 *
 * 运行前需先 npm run build:engine。由 verify:all 统一调度。
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ENGINE = join(ROOT, 'engine');

// engine/ 是 npm run build:engine 生成并被 gitignore 的装机产物。
// 干净 clone（含 CI）没有它：这是环境前提缺失，不是代码回归。
// verify-all 把退出码 78 识别为 SKIP，既不误红也不冒充通过。
if (!existsSync(ENGINE)) {
  console.log('[engine] SKIP · engine/ 预编译产物不在场（需先 npm run build:engine）');
  process.exit(78);
}

let passed = 0;
let failed = 0;
function check(name, ok, detail = '') {
  if (ok) {
    passed += 1;
    console.log(`  [OK] ${name}`);
  } else {
    failed += 1;
    console.log(`  [FAIL] ${name}${detail ? ' — ' + detail : ''}`);
  }
}
function sizeOf(p) {
  try {
    return statSync(p).size;
  } catch {
    return 0;
  }
}

const serverJs = join(ENGINE, 'server.mjs');
const workerJs = join(ENGINE, 'storeWorker.mjs');
check('server.mjs 已预编译', sizeOf(serverJs) > 50_000, `${sizeOf(serverJs)} bytes`);
check('storeWorker.mjs 已预编译', sizeOf(workerJs) > 100_000, `${sizeOf(workerJs)} bytes`);

const serverSrc = existsSync(serverJs) ? readFileSync(serverJs, 'utf8') : '';
const workerSrc = existsSync(workerJs) ? readFileSync(workerJs, 'utf8') : '';
check('预编译产物不依赖 tsx loader', !/tsx\/esm|from ['"]tsx['"]/.test(serverSrc + workerSrc));
check('预编译产物不含流程控制语句残留', !/\bimport\s*\(['"]tsx/.test(serverSrc + workerSrc));

// 模型登记表：换模型只改 models.registry.json，断言跟着走。
// 旧写法是「onnx > 100MB」，23MB 的 bge 会直接判红——体积不是目的，**装对模型**才是。
const registry = JSON.parse(readFileSync(join(ROOT, 'models.registry.json'), 'utf8'));
const modelName = String(registry.default || '');
const modelSpec = registry.models?.[modelName];
check('登记表有默认模型', Boolean(modelName && modelSpec), modelName || '(空)');
const modelDir = join(ENGINE, 'models', modelName);
check(`模型目录与登记一致（${modelName}）`, existsSync(modelDir));

let shippedModels = [];
try {
  shippedModels = readdirSync(join(ENGINE, 'models'), { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name);
} catch {
  shippedModels = [];
}
check(
  '只打包一个模型目录',
  shippedModels.length === 1 && shippedModels[0] === modelName,
  shippedModels.join(', ') || '(空)',
);

if (modelSpec) {
  for (const [rel, expected] of Object.entries(modelSpec.files || {})) {
    const actual = sizeOf(join(modelDir, rel));
    check(
      `模型文件字节数与登记一致：${rel}`,
      actual === Number(expected),
      `${actual} vs ${expected}`,
    );
  }
  const dimPath = join(modelDir, 'config.json');
  let dim = 0;
  try {
    dim = Number(JSON.parse(readFileSync(dimPath, 'utf8')).hidden_size) || 0;
  } catch {
    dim = 0;
  }
  check(`模型维度与登记一致（${modelSpec.dim}）`, dim === Number(modelSpec.dim), `实际 ${dim}`);
}

check(
  'better-sqlite3 win32-x64 原生模块',
  existsSync(join(ENGINE, 'node_modules', 'better-sqlite3', 'prebuilds', 'win32-x64.node')),
);
check(
  'onnxruntime win32/x64 二进制',
  existsSync(
    join(
      ENGINE,
      'node_modules',
      'onnxruntime-node',
      'bin',
      'napi-v3',
      'win32',
      'x64',
      'onnxruntime.dll',
    ),
  ),
);
check(
  'onnxruntime binding.node',
  existsSync(
    join(
      ENGINE,
      'node_modules',
      'onnxruntime-node',
      'bin',
      'napi-v3',
      'win32',
      'x64',
      'onnxruntime_binding.node',
    ),
  ),
);

// 未打包其它平台的 onnx 二进制（体积控制）
const onnxRoot = join(ENGINE, 'node_modules', 'onnxruntime-node', 'bin', 'napi-v3');
let platformCount = 0;
try {
  for (const p of readdirSyncSafe(onnxRoot)) platformCount += 1;
} catch {
  /* ignore */
}
check('onnx 只保留一个平台目录', platformCount === 1, `platformDirs=${platformCount}`);

const yml = readFileSync(join(ROOT, 'electron-builder.yml'), 'utf8');
check('打包白名单纳入 engine/', /^\s*-\s+engine\/\*\*\/\*\s*$/m.test(yml));

// E-04：启动实现已外移到 electron/engine/launcher.mjs，断言读合并源保持原样。
const mainSrc =
  readFileSync(join(ROOT, 'electron', 'main.mjs'), 'utf8') +
  readFileSync(join(ROOT, 'electron', 'engine', 'launcher.mjs'), 'utf8');
check(
  '主进程启动逻辑指向 engine/server.mjs',
  /join\(ROOT, "engine", "server\.mjs"\)/.test(mainSrc),
);
check('主进程配置预编译 worker', /OMNIBOX_WORKER_FILE/.test(mainSrc));
check('主进程配置模型路径', /OMNIBOX_MODEL_DIR/.test(mainSrc));
check(
  `主进程模型路径指向登记的默认模型（${modelName}）`,
  mainSrc.includes(`"engine", "models", "${modelName}"`),
);
check('主进程不再跳过装机版引擎', !/打包版跳过本地检索引擎/.test(mainSrc));

// ABI 兼容：用 Electron 以 node 模式加载引擎依赖并做一次 SQLite 读写
const probe = join(ROOT, '.tmp', 'engine-native-probe.mjs');
try {
  const { mkdirSync, writeFileSync } = await import('node:fs');
  mkdirSync(dirname(probe), { recursive: true });
  writeFileSync(
    probe,
    `import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const base = ${JSON.stringify(join(ENGINE, 'node_modules')).replace(/\\/g, '/')};
const Database = require(base + '/better-sqlite3');
const db = new Database(':memory:');
db.exec('CREATE TABLE t(a TEXT)');
db.prepare('INSERT INTO t VALUES (?)').run('ok');
if (db.prepare('SELECT a FROM t').get().a !== 'ok') throw new Error('roundtrip mismatch');
db.close();
console.log('NATIVE_OK');
`,
  );
} catch (err) {
  check('原生模块探针脚本写入', false, String(err));
}

const electron = join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
if (existsSync(electron) && existsSync(probe)) {
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
  const r = spawnSync(electron, [probe], { cwd: ROOT, env, encoding: 'utf8', timeout: 30_000 });
  check(
    'Electron 可加载原生模块并读写 SQLite',
    /NATIVE_OK/.test(r.stdout || ''),
    (r.stderr || '').slice(-200),
  );
} else {
  check('Electron 可执行文件存在', false, electron);
}

function readdirSyncSafe(p) {
  return readdirSync(p);
}

// 真实启动：用 Electron 以 node 模式跑预编译 server.mjs，探测 /api/session。
// 这是唯一能证明「依赖闭包完整」的检查——静态文件齐全不代表运行时能 load。
if (existsSync(electron) && sizeOf(serverJs) > 0) {
  const PORT = 4499;
  const DATA = mkdtempSync(join(tmpdir(), 'engine-bundle-'));
  const env = {
    ...process.env,
    ELECTRON_RUN_AS_NODE: '1',
    PORT: String(PORT),
    OMNIBOX_DATA_DIR: DATA,
    OMNIBOX_MODEL_DIR: join(ENGINE, 'models', modelName),
    OMNIBOX_WORKER_FILE: join(ENGINE, 'storeWorker.mjs'),
    OMNIBOX_WORKER_PRECOMPILED: '1',
  };
  const srv = spawn(electron, [serverJs], {
    cwd: ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let log = '';
  srv.stdout?.on('data', (b) => (log += b.toString()));
  srv.stderr?.on('data', (b) => (log += b.toString()));
  let sessionOk = false;
  try {
    for (let i = 0; i < 40; i += 1) {
      if (srv.exitCode !== null) break;
      try {
        const r = await fetch(`http://127.0.0.1:${PORT}/api/session`, {
          signal: AbortSignal.timeout(1000),
        });
        const d = await r.json();
        if (r.ok && /^[0-9a-f]{64}$/.test(d.token || '')) {
          sessionOk = true;
          break;
        }
      } catch {
        /* 还没起来 */
      }
      await sleep(500);
    }
  } finally {
    try {
      srv.kill('SIGTERM');
    } catch {
      /* ignore */
    }
    try {
      rmSync(DATA, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
  check('Electron 真实启动预编译引擎并握手', sessionOk, sessionOk ? '' : log.slice(-400));
}

console.log(`\n装机版引擎产物：${passed} 通过 / ${failed} 失败`);
process.exitCode = failed === 0 ? 0 : 1;
