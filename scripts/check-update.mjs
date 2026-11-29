#!/usr/bin/env node
/**
 * 自动更新闭环（P0-3）构建产物自检：验证 build.mjs 产出的闭环凭据是否自洽。
 *   - release/buildSeq.json：buildSeq 单调递增计数器存在且为整数
 *   - release/latest.json：存在、buildSeq 与计数器一致、installerPath 存在且 sha256 吻合
 *   - electron/version-meta.json：已烘焙进 app，buildSeq / version 合法，且与 latest 一致
 *   - 本机默认更新通道：userData 主通道（%APPDATA%）必须存在且与 release 完全一致；
 *     历史兼容通道（%LOCALAPPDATA%）存在时也校验一致
 *   - 运行时视角：用 update-channel.mjs 的 sourceCandidates/pickExisting 复算
 *     defaultSourceUrl 真正会读的文件，断言它存在且内容一致（防「发布/运行时漂移」）
 *
 * 尚未执行过打包（release/latest.json 不存在）时优雅跳过，退出码 0，不阻断 verify:all。
 * 通道文件缺失时先跑 npm run update:publish 重新发布（无需重新打包）。
 * 运行：npm run update:check
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { readBuildSeq } from './release-lib.mjs';
import {
  publishDirs,
  sourceCandidates,
  pickExisting,
  installerCandidates,
  hasSourceAbsoluteInstaller,
  CHANNEL_APP,
  CHANNEL_FILE,
} from '../electron/update-channel.mjs';
import { SOURCE_FILE, normalizeSourceMarker } from '../electron/update-source.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const RELEASE = join(ROOT, 'release');
const LATEST = join(RELEASE, 'latest.json');
const META = join(ROOT, 'electron', 'version-meta.json');
const UPDATE_CENTER = join(ROOT, 'electron', 'update-center.mjs');

const dirs = publishDirs();
const PRIMARY = dirs.length ? join(dirs[0], CHANNEL_FILE) : ''; // userData 侧主通道
const COMPAT = dirs.length > 1 ? join(dirs[1], CHANNEL_FILE) : ''; // 历史兼容通道

let passed = 0;
function check(name, fn) {
  fn();
  passed += 1;
  console.log('  [OK] ' + name);
}

if (!existsSync(LATEST)) {
  console.log('[update] SKIP · 尚未构建（release/latest.json 不存在），跳过自动更新产物校验');
  console.log(`[update] 已执行 ${passed} 项 · 提示：先 npm run build 再跑本自检`);
  process.exit(0);
}

check('buildSeq 计数器存在且为整数', () => {
  const seq = readBuildSeq();
  if (!Number.isInteger(seq) || seq < 0) throw new Error('buildSeq 非法：' + seq);
});

const latest = JSON.parse(readFileSync(LATEST, 'utf8'));
check('latest.json 含 buildSeq 且与计数器一致', () => {
  if (!Number.isInteger(latest.buildSeq)) throw new Error('latest.buildSeq 缺失/非整数');
  if (latest.buildSeq !== readBuildSeq()) {
    throw new Error(`latest.buildSeq(${latest.buildSeq}) ≠ buildSeq.json(${readBuildSeq()})`);
  }
});

check('安装包可解析且 sha256 吻合（相对 installerFile 优先，历史 installerPath 兜底）', () => {
  const candidates = installerCandidates(latest, LATEST);
  const found = candidates.find((p) => existsSync(p));
  if (!found) {
    throw new Error(
      '找不到可用安装包，已尝试：\n  ' +
        candidates.join('\n  ') +
        '\n（构建机先跑 npm run build 生成稳定副本；仅重新发布通道可用 npm run update:publish）',
    );
  }
  const h = createHash('sha256');
  h.update(readFileSync(found));
  const digest = h.digest('hex');
  if (digest !== latest.sha256) {
    throw new Error(`sha256 不匹配（${found}）\n  清单：${latest.sha256}\n  实际：${digest}`);
  }
  console.log('         → 安装包：' + found);
});

if (latest.installerFile && typeof latest.installerFile === 'string') {
  check('新清单：相对 installerFile + 稳定目录副本（就去源码绝对路径）', () => {
    if (latest.installerFile.includes('/') || latest.installerFile.includes('\\')) {
      throw new Error('installerFile 必须是纯文件名：' + latest.installerFile);
    }
    // installerPath 允许存在仅为旧版兜底，但不得再指向源码 release/ 树
    if (
      hasSourceAbsoluteInstaller(latest) &&
      String(latest.installerPath).split(/[\\/]/).includes('release')
    ) {
      throw new Error('installerPath 仍指向源码 release/，未去绝对路径：' + latest.installerPath);
    }
    const found = installerCandidates(latest, LATEST).find((p) => existsSync(p));
    if (!found || !found.split(/[\\/]/).includes('installers')) {
      throw new Error('安装包未复制到稳定目录 installers/：' + found);
    }
    console.log('         → 稳定副本：' + found);
  });
} else {
  console.log(
    '  [WARN] 当前 latest.json 为旧格式（无 installerFile，installerPath 指向源码 release/）。',
  );
  console.log(
    '         下一次 npm run build 会自动改写为相对清单并复制稳定副本；' +
      '也可用 npm run update:publish 仅重发清单（需构建机 release/ 仍在）。',
  );
}

check('version-meta.json 已烘焙且 buildSeq 与 latest 一致', () => {
  if (!existsSync(META)) throw new Error('electron/version-meta.json 缺失（未烘焙 buildSeq）');
  const m = JSON.parse(readFileSync(META, 'utf8'));
  if (!Number.isInteger(m.buildSeq)) throw new Error('version-meta.buildSeq 非法');
  if (m.buildSeq !== latest.buildSeq) {
    throw new Error(`version-meta.buildSeq(${m.buildSeq}) ≠ latest.buildSeq(${latest.buildSeq})`);
  }
  if (!m.version || typeof m.version !== 'string') throw new Error('version-meta.version 非法');
});

const latestText = readFileSync(LATEST, 'utf8');

check('本机默认更新通道（userData 侧）已写入且与 release 一致', () => {
  if (!PRIMARY || !existsSync(PRIMARY)) {
    throw new Error(
      '主通道缺失：' +
        (PRIMARY || '(APPDATA 未设置)') +
        '；先跑 npm run update:publish 重新发布本机通道（无需重新打包）',
    );
  }
  const text = readFileSync(PRIMARY, 'utf8');
  if (text !== latestText) throw new Error('主通道内容与 release/latest.json 不一致：' + PRIMARY);
  const c = JSON.parse(text);
  if (c.buildSeq !== latest.buildSeq || c.sha256 !== latest.sha256) {
    throw new Error('主通道 buildSeq / sha256 与 release 不一致：' + PRIMARY);
  }
});

if (COMPAT && existsSync(COMPAT)) {
  check('历史兼容通道（LOCALAPPDATA 侧）内容同步', () => {
    if (readFileSync(COMPAT, 'utf8') !== latestText) {
      throw new Error('兼容通道内容与 release/latest.json 不一致：' + COMPAT);
    }
  });
} else {
  console.log(
    '  [WARN] 历史兼容通道未写入：' +
      (COMPAT || '(LOCALAPPDATA 未设置)') +
      '；旧版已装 app 可能读不到清单',
  );
}

check('运行时默认源能解析到有效通道（发布 / 运行时路径一致）', () => {
  const uc = readFileSync(UPDATE_CENTER, 'utf8');
  if (!uc.includes('sourceCandidates') || !uc.includes('pickExisting')) {
    throw new Error('update-center.mjs 未使用统一路径约定，发布/运行时存在再次漂移的风险');
  }
  // 复算运行时 defaultSourceUrl() 的选路：userData 优先，缺失回退兼容通道
  const userData = process.env.APPDATA ? join(process.env.APPDATA, CHANNEL_APP) : '';
  const picked = pickExisting(sourceCandidates(userData), existsSync);
  if (!picked || !existsSync(picked)) {
    throw new Error(
      '运行时默认源解析到不存在的清单：' + (picked || '(无候选)') + '；先跑 npm run update:publish',
    );
  }
  if (readFileSync(picked, 'utf8') !== latestText) {
    throw new Error('运行时读到的清单与 release 不一致：' + picked);
  }
  console.log('         → 运行时默认源：' + picked);
});

check('版本标记（若存在）形状合法，且 UI / 主进程已覆盖漂移提示', () => {
  const center = readFileSync(UPDATE_CENTER, 'utf8');
  const ui = readFileSync(join(ROOT, 'app.js'), 'utf8');
  if (!center.includes('const sourceDrift =') || !center.includes('normalizeSourceMarker')) {
    throw new Error('update-center 未实现 sourceDrift 读取');
  }
  if (!ui.includes('info.sourceDrift')) throw new Error('app.js 未展示版本漂移');

  const files = publishDirs()
    .map((d) => join(d, SOURCE_FILE))
    .filter((f) => existsSync(f));
  for (const f of files) {
    const m = normalizeSourceMarker(JSON.parse(readFileSync(f, 'utf8')));
    if (!m) throw new Error('版本标记形状非法：' + f);
    if (m.kind === 'store-sample' && m.installable) {
      throw new Error('商店打样标记不得标为可安装：' + f);
    }
  }
  if (files.length) console.log('         → 版本标记：' + files.length + ' 个通道已写入');
  else console.log('         → 版本标记：本机通道尚未写入（纯源码环境正常）');
});

console.log(`[update] ${passed} 项检查完成 · 自动更新闭环凭据自洽（buildSeq=${latest.buildSeq}）`);
