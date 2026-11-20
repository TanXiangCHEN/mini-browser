/**
 * 去广告配置回滚（npm run rollback:config）。
 *
 * 与「版本回滚」互补：版本回滚换安装包，配置回滚换回旧版 adblock.json。
 * 默认预演，只有 --apply 才写文件；恢复前会自动另存当前配置，可再次反悔。
 *
 *   npm run rollback:config                         # 列出备份
 *   npm run rollback:config -- --to <文件名>       # 预演恢复
 *   npm run rollback:config -- --to <文件名> --apply
 *   npm run rollback:config -- --user-data <路径>  # 自定义 userData 根目录
 */
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readPackageJson, parseArgs } from './release-lib.mjs';
import { listBackups, inspectBackup, restoreBackup } from '../electron/adblock/backup.mjs';

const { has, value } = parseArgs(process.argv.slice(2));
const apply = has('--apply');
const to = value('--to', null);

function adblockDir() {
  const name = readPackageJson().name;
  const explicit = value('--user-data', null) || process.env.MINI_BROWSER_USER_DATA;
  const base =
    explicit ||
    (process.env.APPDATA
      ? join(process.env.APPDATA, name)
      : process.platform === 'darwin'
        ? join(homedir(), 'Library', 'Application Support', name)
        : join(homedir(), '.config', name));
  return join(base, 'adblock');
}

function main() {
  const dir = adblockDir();
  console.log(`[config] 配置目录：${dir}`);
  const backups = listBackups(dir);
  if (!backups.length) {
    console.log('[config] 暂无备份。应用版本变化时会自动生成一份（首次升级后可见）。');
    console.log('[config] 也可用 npm run rollback 做安装包版本回滚，用户数据不会被清除。');
    return;
  }
  console.log(`[config] 共 ${backups.length} 份备份（倒序）：`);
  console.log('[config] #  来源版本   时间                     大小    文件');
  backups.forEach((b, i) => {
    console.log(
      `[config] ${String(i + 1).padEnd(2)} ${String(b.version).padEnd(10)} ` +
        `${b.mtime.slice(0, 19).replace('T', ' ').padEnd(23)} ` +
        `${String(b.size).padEnd(7)} ${b.file}`,
    );
  });

  if (!to) {
    console.log('[config] 用法：npm run rollback:config -- --to <文件名|序号> [--apply]');
    return;
  }
  const key = /^\d+$/.test(to) ? backups[Number(to) - 1]?.file || to : to;
  const info = inspectBackup(dir, key);
  const d = info.data;
  console.log('');
  console.log(`[config] 目标备份：${key}`);
  console.log(
    `[config] 内容摘要：enabled=${d.enabled} · version=${d.version} · ` +
      `totalBlocked=${d.totalBlocked} · 关闭站点 ${Object.keys(d.sitesDisabled || {}).length} 个`,
  );
  if (!apply) {
    console.log('[config] 预演模式：未写入。确认无误后加 --apply 才会恢复。');
    return;
  }
  const result = restoreBackup(dir, key);
  console.log(`[config] 已恢复：${result.restoredFrom}`);
  console.log(`[config] 恢复前的配置已另存为：${result.currentBackup || '(无)'}`);
  console.log('[config] 重启应用后生效；若规则文本也要回退，用设置面板「回退规则」。');
}

try {
  main();
} catch (err) {
  console.error(`[config] 失败：${err.message}`);
  process.exit(1);
}
