import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';

/**
 * 安装产物验收的「缺产物」语义 + CI 覆盖契约。
 *
 * 背景：`installed:check` / `:desktop` / `:mcp` 原本硬断言
 * `release/win-unpacked/resources/app` 存在。而 `release/` 不被 git 跟踪，
 * 干净 clone（CI）上必然没有产物 → 三项必然失败 → 这三个门禁**根本无法进 CI**。
 *
 * 本次引入专用退出码 78（SKIP），要求同时满足两件看似矛盾的事：
 *   1. 不能伪装成 PASS（否则又是「绿了但没验」）；
 *   2. 不能误红（否则 CI 永远红，人就开始忽略门禁）。
 *
 * 这组测试锁住三件事：退出码约定、verify-all 的三态判定、以及 CI 真的接了 fast 门禁。
 */

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const GUARD = join(ROOT, 'scripts', 'installed-guard.mjs');
const VERIFY = readFileSync(join(ROOT, 'scripts', 'verify-all.mjs'), 'utf8');
const CI = readFileSync(join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');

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

/** 在真实 Node 子进程里跑一个小脚本，拿到真实退出码（而不是模拟） */
function exitCodeOf(body: string, env: Record<string, string> = {}): number {
  const dir = mkdtempSync(join(tmpdir(), 'guard-probe-'));
  created.push(dir);
  const f = join(dir, 'probe.mjs');
  writeFileSync(f, body, 'utf8');
  const r = spawnSync(process.execPath, [f], {
    env: { ...process.env, ...env },
    encoding: 'utf8',
    timeout: 30000,
  });
  return r.status ?? -1;
}

// ESM 的 import 说明符必须是 URL；Windows 绝对路径直接传会被判为不支持的 scheme
const guardImport = `import { requireArtifacts } from ${JSON.stringify(pathToFileURL(GUARD).href)};`;

describe('缺产物约定：SKIP 退出码', () => {
  it('产物缺失时以 78 退出，且不是 0（不会被误读成成功）', () => {
    const dir = mkdtempSync(join(tmpdir(), 'guard-missing-'));
    created.push(dir);
    const code = exitCodeOf(`${guardImport}
requireArtifacts('probe:missing', [[${JSON.stringify(join(dir, 'nope.txt'))}, '测试路径']]);
console.log('SHOULD-NOT-REACH');
`);
    expect(code).toBe(78);
    expect(code).not.toBe(0);
  });

  it('产物在场时不退出，继续执行', () => {
    const dir = mkdtempSync(join(tmpdir(), 'guard-present-'));
    created.push(dir);
    const real = join(dir, 'here.txt');
    writeFileSync(real, 'x', 'utf8');
    const code = exitCodeOf(`${guardImport}
requireArtifacts('probe:ok', [[${JSON.stringify(real)}, '存在']]);
console.log('CONTINUED');
`);
    expect(code).toBe(0);
  });

  it('CHECK_INSTALL_REQUIRE=1 时缺产物直接失败（发版档不允许悄悄跳过）', () => {
    const dir = mkdtempSync(join(tmpdir(), 'guard-require-'));
    created.push(dir);
    const code = exitCodeOf(
      `${guardImport}
requireArtifacts('probe:req', [[${JSON.stringify(join(dir, 'nope.txt'))}, '测试路径']]);
`,
      { CHECK_INSTALL_REQUIRE: '1' },
    );
    expect(code).toBe(1);
  });
});

describe('verify-all 三态判定', () => {
  it('能识别 SKIP 退出码并与 FAIL 分开', () => {
    expect(VERIFY).toContain('const SKIP_EXIT = 78');
    expect(VERIFY).toContain('r.status === SKIP_EXIT');
    // 跳过不能算进 ok，也不能算进 failed
    expect(VERIFY).toMatch(
      /skipped\s*=\s*!r\.error\s*&&\s*!r\.signal\s*&&\s*r\.status\s*===\s*SKIP_EXIT/,
    );
    expect(VERIFY).toContain('const failed = rows.filter((r) => !r.ok && !r.skipped)');
  });

  it('有跳过时不喊「全绿」，而是 ALL_PASS_WITH_SKIPS', () => {
    expect(VERIFY).toContain('ALL_PASS_WITH_SKIPS');
    // 这条是关键：避免「跳了 3 项」被读成「全通过」
    expect(VERIFY).toMatch(/else if \(skipped\.length\)/);
  });

  it('汇总里单独报出跳过项与通过数，且要求打印真实跳过原因', () => {
    expect(VERIFY).toContain('跳过项：');
    expect(VERIFY).toContain('具体原因见各项 SKIP 说明');
    // 跳过原因不能写死成「缺产物 / 需先 build」——环境前提缺失也可能 SKIP
    expect(VERIFY).not.toContain('需先 npm run build');
  });
});

describe('三个 installed 脚本已接线', () => {
  for (const f of ['check-installed-package', 'check-installed-desktop', 'check-installed-mcp']) {
    it(`${f}.mjs 调用 requireArtifacts 而非硬断言`, () => {
      const src = readFileSync(join(ROOT, 'scripts', `${f}.mjs`), 'utf8');
      expect(src).toContain("from './installed-guard.mjs'");
      expect(src).toContain('requireArtifacts(');
    });
  }
});

describe('CI 覆盖契约', () => {
  it('新增 verify-fast job 且跑在 windows-latest', () => {
    expect(CI).toContain('verify-fast:');
    expect(CI).toMatch(/verify-fast:[\s\S]*?runs-on:\s*windows-latest/);
    expect(CI).toContain('npm run verify:all:fast');
  });

  it('CI 不下载 Electron 二进制（fast 档不依赖它，省 250MB）', () => {
    const block = CI.slice(CI.indexOf('verify-fast:'));
    expect(block).toContain('ELECTRON_SKIP_BINARY_DOWNLOAD');
  });

  it('fast 档不含 installed:*（它们需要打包产物）', () => {
    const src = readFileSync(join(ROOT, 'scripts', 'verify-all.mjs'), 'utf8');
    const all: string[] = [];
    const slow: string[] = [];
    for (const line of src.split('\n')) {
      if (!line.includes('{ name:')) continue;
      const m = line.match(/name:\s*'([^']+)'/);
      if (!m) continue;
      all.push(m[1]);
      if (/slow:\s*true/.test(line)) slow.push(m[1]);
    }
    const fast = all.filter((n) => !slow.includes(n));
    /**
     * 原来这里写死 `fast.length === 39`：每加一条 fast 门禁就要改测试，
     * 忘了改就变成「产品没问题、测试挡路」——2026-11-26 核对时它其实已经漂到 41，
     * 也就是说这条断言早就在红，只是没人跑全量 vitest。
     * 现在改成结构契约：fast = 全部 - slow，且只保证下限。
     */
    expect(fast.length).toBe(all.length - slow.length);
    expect(fast.length).toBeGreaterThanOrEqual(39);
    // eval:hard:gate 需要 130MB 本地模型，绝不能进 CI 的 fast 档
    expect(slow).toContain('eval:hard:gate');
    for (const n of ['installed:check', 'installed:desktop', 'installed:mcp']) {
      expect(fast).not.toContain(n);
    }
  });
});

describe('CRLF 契约：.ps1 必须保持 CRLF', () => {
  const GA = readFileSync(join(ROOT, '.gitattributes'), 'utf8');

  it('.gitattributes 为 .ps1 声明 eol=crlf', () => {
    expect(GA).toMatch(/\*\.ps1\s+text\s+eol=crlf/);
  });

  /**
   * 这不是风格问题：PowerShell 5.1 解析「LF 换行 + 含中文」的 .ps1 会抛
   * Unexpected token '}'。本机工作区是 CRLF 所以看不出来，干净 clone 是 LF
   * 就必现——典型「本地绿、CI 红」。desktop:uia 在干净 clone 上曾因此假红。
   */
  it('工作区里的 uia-bridge.ps1 确实是 CRLF', () => {
    const p = join(ROOT, 'electron', 'desktop', 'uia-bridge.ps1');
    if (!existsSync(p)) return; // 脚本被移动时不做硬断言
    const raw = readFileSync(p, 'utf8');
    const crlf = (raw.match(/\r\n/g) || []).length;
    const lfOnly = (raw.match(/(?<!\r)\n/g) || []).length;
    expect(crlf).toBeGreaterThan(0);
    expect(lfOnly).toBe(0);
  });
});

describe('update:channel 不因缺产物而假红', () => {
  it('读取真实 release/latest.json 前先判存在性', () => {
    const src = readFileSync(join(ROOT, 'scripts', 'check-update-channel.mjs'), 'utf8');
    // 无条件 readFileSync 会在干净 clone 上 ENOENT
    expect(src).toMatch(/existsSync\(realLatestPath\)/);
    expect(src).not.toMatch(
      /const realLatest = readFileSync\(join\(ROOT, 'release', CHANNEL_FILE\), 'utf8'\);/,
    );
  });
});
