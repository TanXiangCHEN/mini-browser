#!/usr/bin/env node
/**
 * Android 桥接通道对账工具。
 *
 * 设计依据：MiniBrowser-Android实施方案-20261121.md 第五节。
 * 以 app.js 中全部 omnibox.* 引用为唯一真相，扫描 Android 侧实现的方法，
 * 做四层对账：直接命中 / 语义等价(别名) / 漏实现 / 设备侧专用。
 *
 * 支持两种原生桥机制：
 *   - Electron 完整桥：@JavascriptInterface（阶段1-3目标）
 *   - Capacitor 夹具桥：@PluginMethod（阶段0，MiniBrowserPlugin.java）
 *
 * 重要：别名命中仅表示“语义等价命名”，不表示 app.js 已在真机跑通。
 * 阶段0是 Capacitor 可信 UI 夹具桥，不暴露给任意网页内容，勿虚报覆盖。
 *
 * 用法：
 *   node scripts/check-android-bridge.mjs
 *   node scripts/check-android-bridge.mjs --impl <源码目录>
 *   node scripts/check-android-bridge.mjs --impl <目录> --aliases <映射.json>
 *   node scripts/check-android-bridge.mjs --impl <目录> --strict   # 漏实现即失败
 *   node scripts/check-android-bridge.mjs --json
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const APP_JS = path.join(ROOT, 'app.js');

/** 设备侧夹具命名 → app.js 真相通道名的语义映射（非等价运行证明）。 */
const DEFAULT_ALIASES = {
  goBack: 'back',
  goForward: 'forward',
  closeTab: 'close',
};

const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : null;
};
const implDir = opt('--impl');
const aliasesFile = opt('--aliases');
const asJson = args.includes('--json');
const strict = args.includes('--strict');

const aliases = aliasesFile
  ? JSON.parse(fs.readFileSync(path.resolve(aliasesFile), 'utf8'))
  : DEFAULT_ALIASES;

/** 抽取 app.js 中的 omnibox 方法引用。 */
function extractOmniboxRefs(source) {
  const re = /\b(?:window\s*\.\s*)?omnibox\s*\??\.\s*([A-Za-z_$][\w$]*)/g;
  const counts = new Map();
  const lines = new Map();
  for (const m of source.matchAll(re)) {
    const name = m[1];
    counts.set(name, (counts.get(name) || 0) + 1);
    if (!lines.has(name)) lines.set(name, source.slice(0, m.index).split('\n').length);
  }
  return { counts, lines, total: [...counts.values()].reduce((a, b) => a + b, 0) };
}

/** 从源码抽取 @JavascriptInterface / @PluginMethod 标注的方法名。 */
function extractImplMethods(dir) {
  const found = new Map();
  if (!dir) return found;
  const abs = path.resolve(dir);
  if (!fs.existsSync(abs)) {
    console.error(`实现目录不存在: ${abs}`);
    process.exit(2);
  }
  const walk = (p) => {
    for (const ent of fs.readdirSync(p, { withFileTypes: true })) {
      const fp = path.join(p, ent.name);
      if (ent.isDirectory()) walk(fp);
      else if (/\.(kt|java)$/.test(ent.name)) {
        const src = fs.readFileSync(fp, 'utf8');
        // Capacitor: @PluginMethod public void getTabs(PluginCall call)
        const cap =
          /@PluginMethod[\s\S]{0,120}?\b(?:public\s+)?[\w<>[\],\s?]+\s+([A-Za-z_$][\w$]*)\s*\(/g;
        // Electron: @JavascriptInterface fun navigate(...) / public String ...
        const ji =
          /@JavascriptInterface[\s\S]{0,200}?\b(?:fun|(?:public\s+)?[\w<>[\],\s?]+)\s+([A-Za-z_$][\w$]*)\s*\(/g;
        for (const [kind, re] of [
          ['PluginMethod', cap],
          ['JavascriptInterface', ji],
        ]) {
          for (const m of src.matchAll(re)) {
            if (!found.has(m[1])) found.set(m[1], { file: path.relative(ROOT, fp), kind });
          }
        }
      }
    }
  };
  walk(abs);
  return found;
}

const source = fs.readFileSync(APP_JS, 'utf8');
const { counts, lines } = extractOmniboxRefs(source);
const required = [...counts.keys()].sort((a, b) => a.localeCompare(b));
const impl = extractImplMethods(implDir);

// 反向索引：设备侧方法名 → 它映射到的真相通道名（若存在）
const aliasToTruth = new Map(Object.entries(aliases));
const implNames = [...impl.keys()];

const direct = required.filter((n) => impl.has(n));
const aliasHit = required.filter(
  (n) => !impl.has(n) && implNames.some((m) => aliasToTruth.get(m) === n),
);
const missing = required.filter((n) => !impl.has(n) && !aliasHit.includes(n));
// 设备侧实现里：既不直接命中真相、别名也不指向任何真相通道 → 夹具/设备专用
const deviceOnly = implNames.filter((m) => !counts.has(m) && !aliasToTruth.has(m)).sort();

const aliasPairs = implNames
  .filter((m) => aliasToTruth.has(m))
  .map((m) => ({ device: m, truth: aliasToTruth.get(m), present: impl.has(m) }));

const result = {
  source: 'app.js',
  implDir: implDir ? path.resolve(implDir) : null,
  aliasMode: aliasesFile ? path.resolve(aliasesFile) : 'builtin',
  caveat: '别名命中仅表示语义等价命名，不代表 app.js 已在真机运行；阶段0为夹具桥，勿虚报覆盖。',
  requiredCount: required.length,
  referenceCount: counts.size ? [...counts.values()].reduce((a, b) => a + b, 0) : 0,
  implCount: impl.size,
  coverage: {
    direct: direct.length,
    alias: aliasHit.length,
    missing: missing.length,
    deviceOnly: deviceOnly.length,
  },
  direct,
  aliasHit,
  aliasPairs,
  missing,
  deviceOnly,
  implMethods: implNames.sort().map((m) => ({ name: m, ...impl.get(m) })),
  required: required.map((name) => ({
    name,
    refs: counts.get(name),
    firstLine: lines.get(name),
    status: impl.has(name) ? 'direct' : aliasHit.includes(name) ? 'alias' : 'missing',
  })),
};

if (asJson) {
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
} else {
  console.log(
    `真相源: ${path.relative(ROOT, APP_JS)}  (${result.requiredCount} 唯一通道 / ${result.referenceCount} 次引用)`,
  );
  if (implDir) {
    console.log(`实现目录: ${path.resolve(implDir)}  (识别 ${impl.size} 个原生方法)`);
    console.log(`别名映射: ${result.aliasMode}`);
    console.log('');
    console.log(`  直接命中   ${String(direct.length).padStart(3)}  ${direct.join(', ') || '无'}`);
    console.log(
      `  语义等价   ${String(aliasHit.length).padStart(3)}  ${
        aliasPairs
          .filter((p) => p.present)
          .map((p) => `${p.device}→${p.truth}`)
          .join(', ') || '无'
      }`,
    );
    console.log(
      `  设备专用   ${String(deviceOnly.length).padStart(3)}  ${deviceOnly.join(', ') || '无'}`,
    );
    console.log(
      `  漏实现     ${String(missing.length).padStart(3)}  ${missing.slice(0, 12).join(', ')}${missing.length > 12 ? ` …(+${missing.length - 12})` : ''}`,
    );
    console.log('');
    console.log('  注：语义等价≠真机跑通；阶段0夹具桥不暴露给网页内容，勿据此宣称 app.js 已覆盖。');
    if (strict && missing.length) process.exitCode = 1;
  } else {
    console.log('未传 --impl，仅输出真相清单。');
    for (const r of result.required) {
      console.log(
        `  ${String(r.refs).padStart(3)}x  L${String(r.firstLine).padStart(5)}  ${r.name}`,
      );
    }
  }
}
