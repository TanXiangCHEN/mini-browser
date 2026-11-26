import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

/**
 * 发布卫生契约：坏版本标记 + 清理脚本的安全边界。
 *
 * 背景：`release/` 一度累积到 952 MB（5 个 exe 585 MB + win-unpacked 360 MB），
 * 而"哪几版不能回滚"只写在文档里（0.1.44 确认点显示错误；0.1.45/46 急停后残留「正在操作」）。
 * 文档不会被机器读，所以：
 *   1. 把坏版本写成 manifest.badVersions，让 rollback 真的拦得住；
 *   2. 清理脚本默认**保守**，额外清理必须显式开关；
 *   3. 被 manifest 引用的包永远不删——这是清理最不可原谅的错误类型。
 */

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const LIB = readFileSync(join(ROOT, 'scripts', 'release-lib.mjs'), 'utf8');
const CLEAN = readFileSync(join(ROOT, 'scripts', 'clean-release.mjs'), 'utf8');
const ROLLBACK = readFileSync(join(ROOT, 'scripts', 'rollback.mjs'), 'utf8');
const BUILD = readFileSync(join(ROOT, 'scripts', 'build.mjs'), 'utf8');

const created: string[] = [];
afterEach(() => {
  for (const d of created.splice(0)) {
    try {
      rmSync(d, { recursive: true, force: true });
    } catch {
      /* 清理失败不影响断言 */
    }
  }
});

describe('坏版本是机器可读的事实', () => {
  it('release-lib 定义了 BAD_VERSIONS，且与真实缺陷对应', () => {
    expect(LIB).toContain('export const BAD_VERSIONS');
    for (const v of ['0.1.44', '0.1.45', '0.1.46']) {
      expect(LIB).toContain(`'${v}'`);
    }
  });

  it('emptyManifest 带上 badVersions（新仓库也一致）', () => {
    expect(LIB).toMatch(/badVersions:\s*\[\.\.\.BAD_VERSIONS\]/);
  });

  it('build 每次写清单都会补齐该字段（兼容旧清单）', () => {
    expect(BUILD).toContain('BAD_VERSIONS');
    expect(BUILD).toMatch(/if \(!Array\.isArray\(manifest\.badVersions\)\)/);
  });

  it('当前仓里的 manifest 确实有该字段', () => {
    const p = join(ROOT, 'release', 'manifest.json');
    if (!existsSync(p)) return; // release 不入库，干净 clone 上没有
    const m = JSON.parse(readFileSync(p, 'utf8'));
    expect(Array.isArray(m.badVersions)).toBe(true);
    expect(m.badVersions).toContain('0.1.46');
  });
});

describe('rollback 真的拦得住', () => {
  it('回滚前检查 badVersions 并抛错', () => {
    expect(ROLLBACK).toContain('manifest.badVersions');
    expect(ROLLBACK).toContain('拒绝回滚到已知缺陷版本');
  });

  it('--list 会标注坏版本，避免有人照序号回滚后被拦', () => {
    expect(ROLLBACK).toContain('已知缺陷，禁止回滚');
  });

  /**
   * 行为级：真的跑一次 rollback --list / --to 坏版本，看退出码。
   * 只在有 release/manifest.json 的环境跑（干净 clone 上跳过）。
   */
  it('行为：--to 坏版本非零退出，--to 好版本可预演', () => {
    const p = join(ROOT, 'release', 'manifest.json');
    if (!existsSync(p)) return;
    type Entry = { version: string; file?: string };
    const m = JSON.parse(readFileSync(p, 'utf8')) as { badVersions?: string[]; entries: Entry[] };
    const bad = (m.badVersions || []).find((v: string) =>
      m.entries.some((e: Entry) => e.version === v),
    );
    const good = m.entries.find((e: Entry) => !(m.badVersions || []).includes(e.version));
    if (!bad || !good) return;

    const badRun = spawnSync(
      process.execPath,
      [join(ROOT, 'scripts', 'rollback.mjs'), '--to', bad],
      {
        cwd: ROOT,
        encoding: 'utf8',
        timeout: 30000,
      },
    );
    expect(badRun.status).not.toBe(0);
    expect(`${badRun.stderr}${badRun.stdout}`).toContain('拒绝回滚');

    // 好版本必须是预演（不带 --apply），不能真的装
    const goodRun = spawnSync(
      process.execPath,
      [join(ROOT, 'scripts', 'rollback.mjs'), '--to', good.version],
      { cwd: ROOT, encoding: 'utf8', timeout: 30000 },
    );
    expect(goodRun.status).toBe(0);
    expect(goodRun.stdout).toContain('预演模式');
  });
});

describe('清理脚本的安全边界', () => {
  it('默认只清构建残留，额外清理需显式开关', () => {
    expect(CLEAN).toContain("process.argv.includes('--blockmap')");
    expect(CLEAN).toContain("process.argv.includes('--unpacked')");
    // 缺省必须是不清理
    expect(CLEAN).not.toMatch(/const CLEAN_BLOCKMAP = true/);
    expect(CLEAN).not.toMatch(/const CLEAN_UNPACKED = true/);
  });

  it('孤儿 blockmap 按「版本号」判定，而不是按同名 exe 是否存在', () => {
    /**
     * 实现时踩到的真实坑：electron-builder 产出 <ver>-Setup.exe + 同名 .blockmap，
     * 随后 build.mjs 把 exe 重命名为带时间戳的名字，blockmap 没跟着改。
     * 于是「同名 exe 不存在」对**每个新包都成立**，会把新 blockmap 全误删。
     */
    expect(CLEAN).toContain('function versionOf');
    expect(CLEAN).toMatch(/listed\.has\(ver\)/);
    // 不能再依赖「同名 exe 存在」这种判据
    expect(CLEAN).not.toContain('const exeName = e.name.replace');
  });

  it('被 manifest 引用的文件永远不删（白名单来自清单原文）', () => {
    // 用正则从 manifest 原文提取所有 file 字段做白名单，是最保守的做法
    expect(CLEAN).toMatch(/matchAll\(\/"file"\\s\*:\\s\*"\(\[\^"\]\+\)"/);
    expect(CLEAN).toContain('keepFiles');
  });

  it('默认是预演：不加 --apply 不删任何东西', () => {
    expect(CLEAN).toContain("const APPLY = process.argv.includes('--apply')");
    expect(CLEAN).toMatch(/if \(!APPLY\)/);
    expect(CLEAN).toContain('未删除任何文件');
  });

  it('win-unpacked 只有显式 --unpacked 才删（installed:* 依赖它）', () => {
    expect(CLEAN).toMatch(/if \(CLEAN_UNPACKED\)/);
    expect(CLEAN).toMatch(/e\.name === 'win-unpacked'/);
    // 注释里必须写明这个依赖关系，否则后人会顺手默认开启
    expect(CLEAN).toContain('installed:*');
  });
});

describe('保留策略', () => {
  it('build 默认 --keep 降到 3', () => {
    expect(BUILD).toMatch(/value\('--keep', '3'\)/);
  });

  it('保留数量与坏版本标记相互独立（不能靠少留包来规避坏版本）', () => {
    // 若把"坏版本"和"keep"绑在一起，一调大 keep 坏版本就会重新变成可回滚候选
    expect(BUILD).not.toMatch(/keep.*badVersions/);
    expect(ROLLBACK).toContain('manifest.badVersions');
  });
});
