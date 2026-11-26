import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

/**
 * 包 ↔ 源码全量一致性。
 *
 * 背景（真实事故，0.1.47）：安全门禁只抽查 7 个固定文件，而 electron/ 下有 60+ 模块。
 * 那次「装上去的包与源码不符」的 5 个 DIFF 文件全在盲区，靠人工哈希比对才发现——
 * 门禁当时给的是 PASS。这组测试锁定三件事：
 *   1. 排除规则必须按 YAML 语义解析（行尾注释不能当值，否则整条排除失效）；
 *   2. 全量清单能识别「源码已改」「包内缺失」「包内多出」「漏打」四类偏差；
 *   3. 任何偏差都要指名到文件，而不是只报个数。
 *
 * 库是 .mjs 且 tsconfig strict 覆盖 test/，故用动态 import + 最小本地类型收口，
 * 避免为测试单独维护一份 .d.ts。
 */
type PackPatterns = { includes: string[]; excludes: string[] };
type FileMap = Record<string, string>;
type Manifest = {
  fileCount: number;
  version: string | null;
  files: FileMap;
  semanticOnly?: string[];
  configDrift?: { expectedCount: number; actualCount: number; missing: string[]; extra: string[] };
};
type VerifyResult = {
  present: boolean;
  fileCount: number;
  same: number;
  diff: string[];
  absentInSource: string[];
  packedMissing: string[];
  packedExtra: string[];
  expectedMissing: string[];
  pkg: { version?: string; main?: string; type?: string } | null;
};

type Lib = {
  readPackPatterns: (yml: string) => PackPatterns;
  cleanYamlScalar: (raw: string) => string;
  globToRegExp: (p: string) => RegExp;
  expectedSourceFiles: (root: string, patterns: PackPatterns) => Set<string>;
  buildPackageManifest: (opts: {
    appDir: string;
    sourceRoot?: string;
    version?: string;
    patterns?: PackPatterns;
  }) => Manifest;
  writePackageManifest: (path: string, m: Manifest) => void;
  readPackageManifest: (path: string) => Manifest | null;
  verifyPackageHash: (opts: {
    sourceRoot: string;
    appDir: string;
    manifest: Manifest | null;
    patterns?: PackPatterns;
    expectedVersion?: string;
  }) => VerifyResult;
  summarize: (r: VerifyResult) => string;
};

const LIB_PATH = '../scripts/package-hash-lib.mjs';
const lib = (await import(LIB_PATH)) as unknown as Lib;

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const YML = readFileSync(join(ROOT, 'electron-builder.yml'), 'utf8');

/** 造一个最小可校验的「源码 + 包」对，避免依赖真实 release 产物 */
function fixture() {
  const base = mkdtempSync(join(tmpdir(), 'pkg-hash-'));
  const src = join(base, 'src');
  const app = join(base, 'app');
  const files = {
    'index.html': '<html></html>',
    'app.js': 'console.log(1);',
    'package.json': JSON.stringify({ name: 'x', main: 'electron/main.mjs', type: 'module' }),
    'electron/main.mjs': 'export const a = 1;',
    'electron/agent/bridge.mjs': 'export const b = 2;',
  };
  for (const [rel, body] of Object.entries(files)) {
    for (const root of [src, app]) {
      mkdirSync(join(root, dirname(rel)), { recursive: true });
      writeFileSync(join(root, rel), body, 'utf8');
    }
  }
  return { base, src, app };
}

const created: string[] = [];
afterEach(() => {
  for (const d of created.splice(0)) {
    try {
      rmSync(d, { recursive: true, force: true });
    } catch {
      /* 临时目录清理失败不影响断言 */
    }
  }
});

describe('YAML files 白名单解析', () => {
  it('剥离行尾内联注释（引号内的 # 保留）', () => {
    expect(lib.cleanYamlScalar("'!electron/foo.cjs' # 死文件：说明")).toBe('!electron/foo.cjs');
    expect(lib.cleanYamlScalar('!node_modules/**')).toBe('!node_modules/**');
    expect(lib.cleanYamlScalar('# 整行注释')).toBe('# 整行注释');
  });

  it('真实配置的排除项不带注释尾巴，且关键排除项都在', () => {
    const p = lib.readPackPatterns(YML);
    expect(p.includes).toContain('electron/**/*');
    /**
     * 这里刻意**不断言排除项的具体条数**。
     * 之前写死 `toBe(8)`，本轮新增两条类型声明排除后就假红了一次——
     * 数量本身不是契约，契约是「解析正确 + 关键项在」。
     * 数条目这种断言只会让每次改配置都去改测试，久了就没人看了。
     */
    expect(p.excludes.length).toBeGreaterThan(0);
    for (const e of p.excludes) expect(e).not.toContain('#');
    // 这条历史上就因为行尾注释而失效
    expect(p.excludes).toContain('electron/adblock/content-preload.cjs');
    expect(p.excludes).toContain('electron/reputation/seeds.json');
    // 类型声明不进生产包（运行时不需要，也避免包清单里出现无意义条目）
    expect(p.excludes).toContain('electron/**/*.d.mts');
  });

  it('glob 只支持 ** 与 *，但必须正确匹配本项目实际路径', () => {
    const re = lib.globToRegExp('electron/**/*');
    expect(re.test('electron/main.mjs')).toBe(true);
    expect(re.test('electron/agent/bridge.mjs')).toBe(true);
    expect(re.test('index.html')).toBe(false);
    expect(lib.globToRegExp('electron/*.md').test('electron/README.md')).toBe(true);
    // 单星不跨目录，这是排除规则生效的关键
    expect(lib.globToRegExp('electron/*.md').test('electron/sub/x.md')).toBe(false);
  });
});

describe('源码侧应打包集合', () => {
  it('白名单推导结果包含入口文件、排除项被剔除', () => {
    const f = fixture();
    created.push(f.base);
    const set = lib.expectedSourceFiles(f.src, lib.readPackPatterns(YML));
    expect(set.has('index.html')).toBe(true);
    expect(set.has('electron/main.mjs')).toBe(true);
    // fixture 里没有 electron/*.md，但排除规则本身必须能在真实仓库上生效
    expect([...set].every((p) => !p.includes('_draft'))).toBe(true);
  });
});

describe('全量清单与四类偏差', () => {
  it('完全一致时 same=fileCount 且无任何告警项', () => {
    const f = fixture();
    created.push(f.base);
    const patterns = lib.readPackPatterns(YML);
    const m = lib.buildPackageManifest({
      appDir: f.app,
      sourceRoot: f.src,
      version: '0.0.1',
      patterns,
    });
    lib.writePackageManifest(join(f.base, 'pkg.json'), m);
    const r = lib.verifyPackageHash({ sourceRoot: f.src, appDir: f.app, manifest: m, patterns });
    expect(m.fileCount).toBe(5);
    expect(r.same).toBe(5);
    expect(lib.summarize(r)).toContain('全部与源码一致');
  });

  it('源码改了没重打包：diff 必须指名到文件', () => {
    const f = fixture();
    created.push(f.base);
    const patterns = lib.readPackPatterns(YML);
    const m = lib.buildPackageManifest({
      appDir: f.app,
      sourceRoot: f.src,
      version: '0.0.1',
      patterns,
    });
    writeFileSync(
      join(f.src, 'electron/agent/bridge.mjs'),
      'export const b = 3; // changed',
      'utf8',
    );
    const r = lib.verifyPackageHash({ sourceRoot: f.src, appDir: f.app, manifest: m, patterns });
    expect(r.diff).toContain('electron/agent/bridge.mjs');
    expect(lib.summarize(r)).toContain('electron/agent/bridge.mjs');
  });

  it('包内被删文件：packedMissing 指名', () => {
    const f = fixture();
    created.push(f.base);
    const patterns = lib.readPackPatterns(YML);
    const m = lib.buildPackageManifest({
      appDir: f.app,
      sourceRoot: f.src,
      version: '0.0.1',
      patterns,
    });
    rmSync(join(f.app, 'electron/agent/bridge.mjs'));
    const r = lib.verifyPackageHash({ sourceRoot: f.src, appDir: f.app, manifest: m, patterns });
    expect(r.packedMissing).toContain('electron/agent/bridge.mjs');
  });

  it('包内多出未登记文件：packedExtra 指名', () => {
    const f = fixture();
    created.push(f.base);
    const patterns = lib.readPackPatterns(YML);
    const m = lib.buildPackageManifest({
      appDir: f.app,
      sourceRoot: f.src,
      version: '0.0.1',
      patterns,
    });
    writeFileSync(join(f.app, 'electron/stray.txt'), 'x', 'utf8');
    const r = lib.verifyPackageHash({ sourceRoot: f.src, appDir: f.app, manifest: m, patterns });
    expect(r.packedExtra).toContain('electron/stray.txt');
  });

  it('源码已删除但清单还在：absentInSource 指名', () => {
    const f = fixture();
    created.push(f.base);
    const patterns = lib.readPackPatterns(YML);
    const m = lib.buildPackageManifest({
      appDir: f.app,
      sourceRoot: f.src,
      version: '0.0.1',
      patterns,
    });
    rmSync(join(f.src, 'electron/agent/bridge.mjs'));
    const r = lib.verifyPackageHash({ sourceRoot: f.src, appDir: f.app, manifest: m, patterns });
    expect(r.absentInSource).toContain('electron/agent/bridge.mjs');
  });

  it('package.json 走语义校验，不因构建器裁剪 devDependencies 而误报', () => {
    const f = fixture();
    created.push(f.base);
    const patterns = lib.readPackPatterns(YML);
    const m = lib.buildPackageManifest({
      appDir: f.app,
      sourceRoot: f.src,
      version: '0.0.1',
      patterns,
    });
    // 模拟 electron-builder：包内版本被注入，且 devDependencies 被裁掉
    const packed = {
      name: 'x',
      version: '0.1.48',
      main: 'electron/main.mjs',
      type: 'module',
      devDependencies: { vitest: '^3.0.0' },
    };
    writeFileSync(join(f.app, 'package.json'), JSON.stringify(packed), 'utf8');
    const r = lib.verifyPackageHash({ sourceRoot: f.src, appDir: f.app, manifest: m, patterns });
    expect(r.diff).not.toContain('package.json');
    expect(r.pkg?.version).toBe('0.1.48');
  });

  it('main 字段不一致时仍然报出来（语义校验不是无条件放行）', () => {
    const f = fixture();
    created.push(f.base);
    const patterns = lib.readPackPatterns(YML);
    const m = lib.buildPackageManifest({
      appDir: f.app,
      sourceRoot: f.src,
      version: '0.0.1',
      patterns,
    });
    const packed = { name: 'x', version: '0.1.48', main: 'electron/other.mjs', type: 'module' };
    writeFileSync(join(f.app, 'package.json'), JSON.stringify(packed), 'utf8');
    const r = lib.verifyPackageHash({ sourceRoot: f.src, appDir: f.app, manifest: m, patterns });
    expect(r.diff.join(' ')).toContain('main 字段不一致');
  });
});

describe('清单读写与缺清单降级', () => {
  it('清单损坏时读回 null，而不是抛异常打断门禁', () => {
    const f = fixture();
    created.push(f.base);
    const p = join(f.base, 'bad.json');
    writeFileSync(p, '{not json', 'utf8');
    expect(lib.readPackageManifest(p)).toBeNull();
    expect(lib.readPackageManifest(join(f.base, 'absent.json'))).toBeNull();
  });

  it('尚无清单时 summarize 给出可执行指引，而非误判为通过', () => {
    const r = lib.verifyPackageHash({ sourceRoot: 'x', appDir: 'y', manifest: null });
    expect(lib.summarize(r)).toContain('尚无包清单');
    expect(r.present).toBe(false);
  });
});

describe('门禁脚本接线契约', () => {
  const SEC = readFileSync(join(ROOT, 'scripts', 'check-security.mjs'), 'utf8');
  const BUILD = readFileSync(join(ROOT, 'scripts', 'build.mjs'), 'utf8');

  it('security:check 已改用全量清单，不再写死 7 个文件', () => {
    expect(SEC).toContain('verifyPackageHash');
    expect(SEC).not.toContain("'electron/privacy/policy.mjs',\n    'electron/privacy/engine.mjs'");
  });

  it('默认档不阻断日常门禁，--package-strict 才升为 FAIL', () => {
    expect(SEC).toContain('PACKAGE_STRICT');
    expect(SEC).toContain("drift ? (PACKAGE_STRICT ? 'FAIL' : 'WARN') : 'PASS'");
  });

  it('build.mjs 在生成清单后立即核对，不一致直接让构建失败', () => {
    expect(BUILD).toContain('buildPackageManifest');
    expect(BUILD).toContain('writePackageManifest');
    expect(BUILD).toMatch(/if\s*\(fatal\)/);
  });
});
