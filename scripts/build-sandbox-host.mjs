#!/usr/bin/env node
/** Build and verify the optional Windows AppContainer sandbox helper. */
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PROJECT = join(ROOT, 'native', 'sandbox-host', 'MbxSandboxHost.csproj');
const OUT = join(ROOT, 'dist', 'sandbox-host');
const EXE = join(OUT, 'mbx-sandbox-host.exe');
const MANIFEST = join(OUT, 'sandbox-host.json');
const VERIFY_ONLY = process.argv.includes('--verify');

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: options.capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    windowsHide: true,
  });
  if (result.error || result.status !== 0) {
    const detail = result.error?.message || result.stderr || 'exit ' + result.status;
    throw new Error(command + ' failed: ' + detail);
  }
  return result.stdout || '';
}

function safeResetOutput() {
  const rel = relative(ROOT, OUT);
  if (rel.startsWith('..') || !rel.replace(/\\/g, '/').startsWith('dist/sandbox-host')) {
    throw new Error('refusing to reset unexpected sandbox output path');
  }
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
}

function verify() {
  if (!existsSync(EXE)) throw new Error('sandbox helper executable missing');
  const bytes = statSync(EXE).size;
  if (bytes < 1_000_000) throw new Error('sandbox helper executable is unexpectedly small');
  const raw = run(EXE, ['probe'], { capture: true }).trim();
  const line = raw.split(/\r?\n/).filter(Boolean).at(-1) || '';
  const event = JSON.parse(line);
  if (
    event.type !== 'probe' ||
    event.protocolVersion !== 1 ||
    event.appContainer !== true ||
    event.jobObject !== true ||
    event.isolated !== true
  ) {
    throw new Error('sandbox helper probe failed: ' + line);
  }
  const hash = createHash('sha256').update(readFileSync(EXE)).digest('hex');
  const manifest = {
    version: 1,
    protocolVersion: 1,
    file: 'mbx-sandbox-host.exe',
    bytes,
    sha256: hash,
    appContainer: true,
    jobObject: true,
    networkCapability: event.networkCapability === true,
  };
  writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  console.log('[sandbox-build] verified ' + bytes + ' bytes · sha256=' + hash);
}

try {
  if (!VERIFY_ONLY) {
    if (!existsSync(PROJECT)) throw new Error('sandbox host project missing');
    safeResetOutput();
    run('dotnet', [
      'publish',
      PROJECT,
      '-c',
      'Release',
      '-r',
      'win-x64',
      '--self-contained',
      'true',
      '-p:PublishSingleFile=true',
      '-o',
      OUT,
    ]);
  }
  verify();
} catch (error) {
  console.error('[sandbox-build] ' + String(error?.message || error));
  process.exit(1);
}
