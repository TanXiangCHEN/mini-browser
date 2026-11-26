#!/usr/bin/env node
/**
 * 预编译本地检索引擎，供装机版使用（npm run build:engine）。
 *
 * 背景：装机版原本跳过引擎，因为 demo/server.ts 是 TS、依赖 tsx loader，
 * 且 node_modules 整体被打包白名单排除。这里把引擎变成自包含的纯 JS 产物：
 *
 *   release/engine/
 *     server.mjs                     ← esbuild 打包 demo/server.ts（TS → JS）
 *     storeWorker.mjs                ← esbuild 打包 src/recall/storeWorker.ts
 *     models/<default>/              ← 本地 embedding 模型（见 models.registry.json）
 *     node_modules/                  ← 精简运行时依赖，只留 win32/x64
 *
 * 原生模块（better-sqlite3 / onnxruntime / tokenizers）均为 Node-API，
 * Electron 45 可直接加载，无需 electron-rebuild；只保留 Windows x64 二进制以控制体积。
 *
 * 源码模式不调用本脚本，行为完全不变。
 */
import { build } from 'esbuild';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolveRoot();
// 输出放在源码根的 engine/（不是 release/engine）：electron-builder 会把 release/
// 当输出目录整体忽略，放那里虽在 files 白名单里也不会被打包。
const OUT = join(ROOT, 'engine');
const SRC_MODULES = join(ROOT, 'node_modules');

function resolveRoot() {
  const here = dirname(fileURLToPath(import.meta.url));
  return join(here, '..');
}

function sizeMb(dir) {
  let bytes = 0;
  const walk = (d) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      const st = statSync(p, { throwIfNoEntry: false });
      if (!st) continue;
      if (st.isDirectory()) walk(p);
      else bytes += st.size;
    }
  };
  walk(dir);
  return (bytes / 1024 / 1024).toFixed(1);
}

/** 手写递归复制：Windows 上 cpSync(recursive) 对大文件/已有目录偶发 EIO */
function copyTree(src, dst) {
  mkdirSync(dst, { recursive: true });
  for (const name of readdirSync(src)) {
    const s = join(src, name);
    const d = join(dst, name);
    if (statSync(s).isDirectory()) copyTree(s, d);
    else copyFileSync(s, d);
  }
}

/** 读取一个包的 package.json（容错：有的包没有） */
function readPkg(dir) {
  try {
    return JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  } catch {
    return {};
  }
}

/**
 * 递归收集运行时依赖闭包（dependencies + optionalDependencies，跳过 dev）。
 * 源码模式下 Node 会从项目根 node_modules 解析到 fastembed 的全部间接依赖；
 * 装机版必须把这些依赖一并打包，否则启动即 ERR_MODULE_NOT_FOUND。
 */
function collectDeps(roots) {
  const seen = new Map(); // name -> 是否可选（未安装也不影响）
  const queue = roots.map((n) => ({ name: n, optional: false }));
  while (queue.length) {
    const { name, optional } = queue.shift();
    if (seen.has(name)) {
      // 若之前只按 optional 记录、现在被强依赖引用，升级为必需
      if (!optional) seen.set(name, false);
      continue;
    }
    seen.set(name, optional);
    const dir = join(SRC_MODULES, ...name.split('/'));
    if (!existsSync(dir)) {
      if (!optional) console.warn(`[engine]   警告：依赖 ${name} 未安装，跳过`);
      continue;
    }
    const pkg = readPkg(dir);
    if (pkg.dependencies && typeof pkg.dependencies === 'object') {
      for (const dep of Object.keys(pkg.dependencies)) queue.push({ name: dep, optional: false });
    }
    if (pkg.optionalDependencies && typeof pkg.optionalDependencies === 'object') {
      for (const dep of Object.keys(pkg.optionalDependencies)) {
        queue.push({ name: dep, optional: true });
      }
    }
  }
  return [...seen.entries()].map(([name, optional]) => ({ name, optional }));
}

/** 复制一个 npm 包，可指定只保留哪些子路径（用于裁掉其它平台的原生二进制） */
function copyModule(name, keep, optional = false) {
  const src = join(SRC_MODULES, ...name.split('/'));
  const dst = join(OUT, 'node_modules', ...name.split('/'));
  if (!existsSync(src)) {
    // 间接依赖里含其它平台的 optional 包（如 tokenizers-linux-x64-gnu），本机没装属正常
    if (optional) return;
    throw new Error(`缺少依赖：${name}（先 npm install）`);
  }
  rmSync(dst, { recursive: true, force: true });
  mkdirSync(dst, { recursive: true });
  for (const entry of readdirSync(src)) {
    if (keep && !keep(entry)) continue;
    const s = join(src, entry);
    if (statSync(s).isDirectory()) copyTree(s, join(dst, entry));
    else copyFileSync(s, join(dst, entry));
  }
}

async function main() {
  console.log('[engine] 预编译检索引擎…');
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });

  // 0) 模型登记表：万一有人只改了 demo/embed.ts 的默认目录，
  //    这里会先撞上「登记表与源码不一致」，而不是打出一个半新的包。
  const registry = JSON.parse(readFileSync(join(ROOT, 'models.registry.json'), 'utf8'));
  const defaultModel = typeof registry.default === 'string' ? registry.default : '';
  if (!defaultModel || !registry.models?.[defaultModel]) {
    throw new Error(`models.registry.json 缺默认模型登记：${defaultModel || '(空)'}`);
  }
  const embedSrc = readFileSync(join(ROOT, 'demo', 'embed.ts'), 'utf8');
  if (!embedSrc.includes(`'${defaultModel}'`)) {
    throw new Error(
      `demo/embed.ts 的默认模型目录与 models.registry.json 不一致（登记表：${defaultModel}）`,
    );
  }
  console.log(`[engine]   默认模型：${defaultModel}`);

  // 1) 两个入口：server 与 worker。第三方包保持 external，随包携带精简 node_modules。
  const external = ['better-sqlite3', 'fastembed', 'undici'];
  for (const [entry, out] of [
    ['demo/server.ts', 'server.mjs'],
    ['src/recall/storeWorker.ts', 'storeWorker.mjs'],
  ]) {
    await build({
      entryPoints: [join(ROOT, entry)],
      outfile: join(OUT, out),
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node20',
      external,
      logLevel: 'warning',
    });
    console.log(`[engine]   ${entry} → ${out}`);
  }

  // 1b) kernelServer.mjs 由 server 侧用 URL 拼接后动态 import（见 demo/server.ts 的
  //     new URL('./kernelServer.mjs', import.meta.url)），esbuild 不会把它内联进
  //     server.mjs。装机版必须原样放到产物根，否则引擎启动即报
  //     `Cannot find module ...\engine\kernelServer.mjs`，/app 完整模式不可用。
  copyFileSync(join(ROOT, 'demo', 'kernelServer.mjs'), join(OUT, 'kernelServer.mjs'));
  console.log('[engine]   demo/kernelServer.mjs → kernelServer.mjs');

  // 2) 模型文件（config / tokenizer / onnx 全量）
  const modelSrc = join(ROOT, 'models', defaultModel);
  if (!existsSync(modelSrc)) throw new Error(`缺少模型目录：${modelSrc}`);
  const modelDst = join(OUT, 'models', defaultModel);
  rmSync(modelDst, { recursive: true, force: true });
  // 手写递归：Windows 上 cpSync(recursive) 复制大文件（118 MB onnx）会偶发 EIO
  const copyTree = (src, dst) => {
    mkdirSync(dst, { recursive: true });
    for (const name of readdirSync(src)) {
      const s = join(src, name);
      const d = join(dst, name);
      if (statSync(s).isDirectory()) copyTree(s, d);
      else copyFileSync(s, d);
    }
  };
  copyTree(modelSrc, modelDst);
  console.log('[engine]   模型已复制');

  // 3) 精简依赖：onnxruntime 只留 win32/x64（原包 208 MB → 34 MB）
  copyModule('better-sqlite3', (entry) => entry !== 'src' && entry !== 'deps');
  copyModule('onnxruntime-node', (entry) => entry !== 'bin');
  const onnxBinSrc = join(SRC_MODULES, 'onnxruntime-node', 'bin', 'napi-v3', 'win32', 'x64');
  const onnxBinDst = join(
    OUT,
    'node_modules',
    'onnxruntime-node',
    'bin',
    'napi-v3',
    'win32',
    'x64',
  );
  copyTree(onnxBinSrc, onnxBinDst);

  // 3b) 自动收集 fastembed / undici 的完整运行时依赖闭包（含 @huggingface/* 等间接依赖）
  const roots = ['fastembed', 'undici', 'pinyin-pro', 'onnxruntime-node'];
  const deps = collectDeps(roots);
  console.log(`[engine]   依赖闭包 ${deps.length} 个包`);
  const special = new Set(['better-sqlite3', 'onnxruntime-node']); // 已在上面单独裁剪
  for (const { name, optional } of deps) {
    if (special.has(name)) continue;
    copyModule(name, name === '@anush008/tokenizers' ? (e) => e !== 'src' : undefined, optional);
  }
  copyModule('better-sqlite3', (entry) => entry !== 'src' && entry !== 'deps');

  // better-sqlite3 的 prebuilds 只留 win32-x64
  const sqlitePre = join(OUT, 'node_modules', 'better-sqlite3', 'prebuilds');
  if (existsSync(sqlitePre)) {
    for (const name of readdirSync(sqlitePre)) {
      if (name !== 'win32-x64.node') rmSync(join(sqlitePre, name), { force: true });
    }
  }

  console.log(`[engine] 精简依赖体积：${sizeMb(join(OUT, 'node_modules'))} MB`);
  console.log(`[engine] 引擎产物总体积：${sizeMb(OUT)} MB`);
  console.log(`[engine] 完成：${OUT}`);
}

main().catch((err) => {
  console.error(`[engine] 失败：${err.message}`);
  process.exit(1);
});
