/**
 * scripts/package-hash-lib.mjs 的类型声明。
 *
 * 为什么需要它：tsconfig 的 strict 模式覆盖 test/，而该库是 .mjs；
 * 测试要真正调用函数（而不只是读源码文本），就必须有声明。
 * 只声明测试用到的导出，保持最小面。
 */
export interface PackPatterns {
  includes: string[];
  excludes: string[];
}

export type PackageFileMap = Record<string, string>;

export interface ConfigDrift {
  expectedCount: number;
  actualCount: number;
  missing: string[];
  extra: string[];
}

export interface PackageManifest {
  app: string;
  version: string | null;
  buildSeq: number | null;
  generatedAt: string;
  algorithm: string;
  fileCount: number;
  semanticOnly: string[];
  files: PackageFileMap;
  configDrift?: ConfigDrift;
}

export interface VerifyResult {
  present: boolean;
  fileCount: number;
  same: number;
  diff: string[];
  absentInSource: string[];
  packedMissing: string[];
  packedExtra: string[];
  expectedMissing: string[];
  configDrift: { expectedCount: number; listedCount: number } | null;
  pkg: { version?: string; main?: string; type?: string } | null;
  versionMismatch: { manifest: string; expected: string } | null;
}

export function walkFiles(root: string, opts?: { skipDirs?: Set<string> }): string[];
export function sha256File(absPath: string): string;
export function readPackPatterns(ymlText: string): PackPatterns;
export function cleanYamlScalar(raw: string): string;
export function globToRegExp(pattern: string): RegExp;
export function expectedSourceFiles(root: string, patterns: PackPatterns): Set<string>;
export function buildPackageManifest(opts: {
  appDir: string;
  sourceRoot?: string;
  version?: string;
  buildSeq?: number;
  patterns?: PackPatterns;
}): PackageManifest;
export function writePackageManifest(path: string, manifest: PackageManifest): void;
export function readPackageManifest(path: string): PackageManifest | null;
export function verifyPackageHash(opts: {
  sourceRoot: string;
  appDir: string;
  manifest: PackageManifest | null;
  patterns?: PackPatterns;
  expectedVersion?: string;
}): VerifyResult;
export function summarize(result: VerifyResult): string;
