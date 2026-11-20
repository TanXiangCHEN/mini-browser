#!/usr/bin/env node
/**
 * 只重新发布「本机默认更新通道」，不重新打包、不改动 buildSeq。
 *
 * 用途：通道文件被清理 / 手动删除 / 换用户目录后，让已装版本立刻能查到最新构建，
 * 无需为此跑一次 116 MB 的打包与 /S 安装。清单用相对 installerFile，
 * 安装包稳定副本通常在上次 build 时已就位；这里仅在缺失时才尝试从 release/ 补齐。
 *
 * 真相源始终是 release/latest.json；写入路径由 electron/update-channel.mjs 统一定义。
 * 运行：npm run update:publish
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeLatest, RELEASE } from './release-lib.mjs';
import { installerDirs } from '../electron/update-channel.mjs';

const LATEST = join(RELEASE, 'latest.json');
if (!existsSync(LATEST)) {
  console.error('[update:publish] 缺少 release/latest.json，请先执行 npm run build');
  process.exit(1);
}

const meta = JSON.parse(readFileSync(LATEST, 'utf8'));
const file = String(meta.installerFile || meta.file || '');
const stagedAlready = installerDirs().some((d) => file && existsSync(join(d, file)));
const sourceExists = file && existsSync(join(RELEASE, file));
if (!stagedAlready && !sourceExists) {
  console.error(
    `[update:publish] 安装包稳定副本与 release/${file} 都不存在，无法重新发布；` +
      '请先执行 npm run build 重新生成产物。',
  );
  process.exit(1);
}
const published = writeLatest(meta, { installerFile: file, skipStage: stagedAlready });
if (!published.written.length) {
  console.error('[update:publish] 未能写入任何本机通道（APPDATA / LOCALAPPDATA 不可用或无权限）');
  process.exit(1);
}

console.log(
  `[update:publish] buildSeq=${meta.buildSeq} · 清单已写入 ${published.written.length} 个本机通道：`,
);
for (const p of published.written) console.log('  ' + p);
if (published.staged.length) {
  console.log(`[update:publish] 补复制安装包稳定副本 ${published.staged.length} 份：`);
  for (const p of published.staged) console.log('  ' + p);
}
