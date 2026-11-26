/**
 * 应用版本回滚（npm run rollback）。
 *
 * 默认「预演」：只列出目标版本、校验 sha256、打印将要执行的命令；
 * 只有显式加 --apply 才会真正启动安装程序。这样回滚不会误触发。
 *
 *   npm run rollback                       # 列出可回滚版本
 *   npm run rollback -- --to 0.0.1        # 预演回滚到 0.0.1
 *   npm run rollback -- --to 0.0.1 --apply  # 真正静默重装
 *   npm run rollback -- --verify <文件名>  # 只校验产物完整性
 *
 * 注意：NSIS 配置为 deleteAppDataOnUninstall=false，重装不会清除
 * %APPDATA%\omnibox-queryparser 下的规则、白名单与设置。
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { readManifest, writeManifest, parseArgs, sha256, RELEASE } from './release-lib.mjs';

const { has, value } = parseArgs(process.argv.slice(2));
const apply = has('--apply');
const verify = value('--verify', null);
const to = value('--to', null);

function fmtSize(bytes) {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function findEntry(manifest, key) {
  if (!key) return null;
  const byFile = manifest.entries.find((e) => e.file === key || e.file === `${key}.exe`);
  if (byFile) return byFile;
  const byVersion = manifest.entries.find((e) => e.version === key);
  if (byVersion) return byVersion;
  const index = Number(key);
  if (Number.isInteger(index) && index >= 1 && index <= manifest.entries.length) {
    return manifest.entries[index - 1];
  }
  return null;
}

function printList(manifest) {
  if (!manifest.entries.length) {
    console.log('[rollback] 暂无可回滚版本。先执行 npm run build 生成安装包。');
    return;
  }
  const badVersions = Array.isArray(manifest.badVersions) ? manifest.badVersions : [];
  console.log(
    `[rollback] 清单版本 current=${manifest.current || '(未记录)'} · 共 ${manifest.entries.length} 个可回滚产物`,
  );
  console.log(
    '[rollback] #  版本      构建时间                 目标       大小      sha256   文件',
  );
  manifest.entries.forEach((e, i) => {
    const built = String(e.builtAt || '')
      .slice(0, 19)
      .replace('T', ' ');
    // 坏版本在列表里直接标出来，避免有人照着序号回滚过去再被拦
    const bad = badVersions.includes(e.version) ? '  ← 已知缺陷，禁止回滚' : '';
    console.log(
      `[rollback] ${String(i + 1).padEnd(2)} ${String(e.version).padEnd(9)} ${built.padEnd(23)} ` +
        `${String(e.target || '').padEnd(9)} ${fmtSize(e.size || 0).padEnd(8)} ` +
        `${String(e.sha256 || '').slice(0, 8)}  ${e.file}${bad}`,
    );
  });
  console.log('[rollback] 用法：npm run rollback -- --to <版本|序号|文件名> [--apply]');
}

async function verifyEntry(entry) {
  const file = join(RELEASE, entry.file);
  if (!existsSync(file)) {
    throw new Error(`产物文件不存在：${file}\n可能已被 --keep 清理，或 release/ 被移动过。`);
  }
  const digest = await sha256(file);
  if (digest !== entry.sha256) {
    throw new Error(
      `sha256 不匹配，已拒绝回滚\n  清单：${entry.sha256}\n  实际：${digest}\n` +
        `文件可能被替换或损坏，请重新执行 npm run build。`,
    );
  }
  return { file, digest };
}

async function main() {
  const manifest = readManifest();
  printList(manifest);

  if (verify) {
    const entry = findEntry(manifest, verify);
    if (!entry) throw new Error(`清单里找不到：${verify}`);
    const r = await verifyEntry(entry);
    console.log(`[rollback] 完整性校验通过：${entry.file} · ${r.digest.slice(0, 16)}…`);
    return;
  }
  if (!to) return;

  const entry = findEntry(manifest, to);
  if (!entry) {
    /**
     * 区分两种情况，否则用户会以为"只是文件丢了"：
     *   a) 本来就是已知缺陷版本（已从清单移除，仍留在 badVersions 里作历史事实）；
     *   b) 真的不存在。
     * 前者要明确说是缺陷版本，而不是让人去找那个已经删掉的包。
     */
    const badVersions = Array.isArray(manifest.badVersions) ? manifest.badVersions : [];
    if (badVersions.includes(String(to))) {
      throw new Error(
        `拒绝回滚到已知缺陷版本 ${to}（${badVersions.join(' / ')} 为坏版本，已从可回滚清单移除）。\n` +
          `可用版本：${manifest.entries.map((e) => e.version).join(' / ') || '（清单为空，先 build）'}`,
      );
    }
    throw new Error(
      `找不到可回滚目标：${to}（用 --list 查看可用版本：${manifest.entries.map((e) => e.version).join(' / ') || '清单为空'}）`,
    );
  }

  /**
   * 已知坏版本必须拦住。
   *
   * 这三版是真实缺陷：0.1.44 确认点显示错误；0.1.45 / 0.1.46 急停后残留「正在操作」。
   * 回滚到它们等于主动制造一个已知 bug，比不装更糟。
   * 用 manifest.badVersions 而不是写死在这里：让"哪几版不能回滚"成为仓库事实，
   * 换机器、换分支都一致。
   */
  const badVersions = Array.isArray(manifest.badVersions) ? manifest.badVersions : [];
  if (badVersions.includes(entry.version)) {
    throw new Error(
      `拒绝回滚到已知缺陷版本 ${entry.version}（${badVersions.join(' / ')} 为坏版本）。\n` +
        `请选择其它版本，例如 ${
          manifest.entries
            .filter((e) => !badVersions.includes(e.version) && e.version !== entry.version)
            .map((e) => e.version)
            .slice(0, 3)
            .join(' / ') || '（清单里没有其它可用版本，先 build 一个新包）'
        }`,
    );
  }

  const { file, digest } = await verifyEntry(entry);

  console.log('');
  console.log(`[rollback] 目标版本：${entry.version} · ${entry.builtAt}`);
  console.log(`[rollback] 产物：${file}`);
  console.log(`[rollback] sha256 校验通过：${digest.slice(0, 16)}…`);

  if (entry.target === 'portable') {
    console.log('[rollback] 便携版回滚方式：把上面这个 exe 复制到安装目录并替换现有主程序即可。');
    console.log('[rollback] 便携版无需执行安装程序，--apply 对它不生效。');
    return;
  }

  const command = `"${file}" /S`;
  console.log(`[rollback] 静默安装命令：${command}`);
  console.log(
    '[rollback] 说明：oneClick + perMachine=false，无需管理员权限；不会清除用户规则与设置。',
  );

  if (!apply) {
    console.log('[rollback] 预演模式：未执行安装。确认无误后加 --apply 才会真正回滚。');
    return;
  }

  console.log('[rollback] 正在静默安装，请稍候…');
  const code = await new Promise((resolve, reject) => {
    const child = spawn(file, ['/S'], { cwd: RELEASE, stdio: 'ignore' });
    child.on('error', reject);
    child.on('exit', (c) => resolve(c));
  });
  if (code !== 0) throw new Error(`安装程序退出码 ${code}，回滚可能未完成`);
  manifest.current = entry.version;
  writeManifest(manifest);
  console.log(`[rollback] 完成：已回滚到 ${entry.version}，清单 current 已同步。`);
  console.log(
    '[rollback] 若规则本身也要回退，用设置面板「回退规则」；配置用 npm run rollback:config。',
  );
}

main().catch((err) => {
  console.error(`[rollback] 失败：${err.message}`);
  process.exit(1);
});
