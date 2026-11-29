#!/usr/bin/env node
/**
 * 把已有的最高版本补发为「源码 / 商店版本标记」，只改 source-version.json。
 *
 * 用于历史遗留场景：0.1.77~0.1.81 的商店打样包是在本机制加入标记前构建的，
 * 通道里没有标记，导致已装 0.1.76 的自检仍报「已是最新」。以后 build:store
 * 会自动写标记；本脚本只做一次性补齐与排障，不打包、不安装、不碰 latest.json。
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { RELEASE, readBuildSeq, writeSourceMarker } from './release-lib.mjs';

const STORE_META = join(RELEASE, 'store-build.json');
const nsisSeq = readBuildSeq();

if (!existsSync(STORE_META)) {
  console.log('[version:sync] 没有 release/store-build.json，无需补发版本标记。');
  process.exit(0);
}

let store;
try {
  store = JSON.parse(readFileSync(STORE_META, 'utf8'));
} catch {
  console.error('[version:sync] release/store-build.json 损坏，请先人工检查。');
  process.exit(1);
}

const seq = Number(store.buildSeq);
if (!Number.isInteger(seq) || seq <= 0) {
  console.error('[version:sync] store-build.json 的 buildSeq 非法：' + store.buildSeq);
  process.exit(1);
}
if (seq <= nsisSeq) {
  console.log(
    `[version:sync] 商店/源码标记 #${seq} 未超过已发布 NSIS #${nsisSeq}，自检不会出现版本漂移。`,
  );
  process.exit(0);
}

const result = writeSourceMarker({
  buildSeq: seq,
  version: String(store.version || ''),
  builtAt: String(store.builtAt || ''),
  kind: 'store-sample',
  installable: false,
  note: 'Microsoft Store 打样构建；不走 NSIS 自更新通道，请在商店获取或另行打包 NSIS 版本。',
});
if (!result.written.length) {
  console.error('[version:sync] 未能写入任何本机更新通道（APPDATA / LOCALAPPDATA 不可用或无权限）');
  process.exit(1);
}
console.log(
  `[version:sync] 已补发版本标记 buildSeq=${seq} · v${store.version || '?'}（不可安装）到 ${result.written.length} 个通道：`,
);
for (const p of result.written) console.log('  ' + p);
