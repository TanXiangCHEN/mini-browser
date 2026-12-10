#!/usr/bin/env node
/**
 * W1 身份一键回填（无需手改任何文件）
 *
 * 用途：Partner Center 账号实名通过 + 名称预留后，把分配到的 Publisher ID /
 * Identity name（以及预留日期）一次写入全部落点，重生成公开政策页并跑门禁核对。
 *
 * 用法：
 *   npm run store:identity -- --publisher-id "CN=XXXXXXXX" --identity-name "xxxxx.xxxxx" --reserved-date 2026-12-11
 *
 * 边界：
 *   - displayName / publisherDisplayName 为开发者自定/预留值（当前 Mini Browser Lite / MiniBrowser），本脚本不改。
 *   - 只接受形如 CN=... 的 publisher-id 与 xxxxx.xxxxx 的 identity-name；拒绝可疑字符，
 *     避免把注入内容写进 manifest 或文档。
 *   - 不打印、不落盘任何密钥/证书私钥；只处理公开身份字段。
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROOT } from './release-lib.mjs';

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : '';
}

const publisherId = (arg('publisher-id') || '').trim();
const identityName = (arg('identity-name') || '').trim();
const reservedDate = (arg('reserved-date') || '').trim();

function fail(msg) {
  console.error(`[store:identity] 失败：${msg}`);
  process.exit(1);
}

if (!/^CN=[A-Za-z0-9._\- ]{3,120}$/.test(publisherId)) {
  fail('--publisher-id 需形如 "CN=你的发布者ID"（仅字母/数字/点/下划线/连字符/空格）');
}
if (!/^[A-Za-z0-9][A-Za-z0-9._\-]{1,80}$/.test(identityName)) {
  fail('--identity-name 需形如 "xxxxx.xxxxx"（仅字母/数字/点/下划线/连字符）');
}
if (reservedDate && !/^\d{4}-\d{2}-\d{2}$/.test(reservedDate)) {
  fail('--reserved-date 需形如 YYYY-MM-DD');
}

function patch(rel, pairs, label) {
  const path = join(ROOT, rel);
  let text = readFileSync(path, 'utf8');
  const before = text;
  for (const [from, to] of pairs) {
    if (!text.includes(from)) fail(`${label} 未找到待替换字段：${from}`);
    text = text.split(from).join(to);
  }
  if (text === before) fail(`${label} 无可改动`);
  writeFileSync(path, text, 'utf8');
  console.log(`[store:identity] 已更新 ${rel}`);
}

// 1) 构建配置：identityName / publisher（displayName / publisherDisplayName 保持已定值）
patch(
  'electron-builder.store.yml',
  [
    [
      'identityName: com.workbuddy.minibrowser.store',
      `identityName: ${identityName}`,
    ],
    [
      "publisher: 'CN=Mini Browser Local Signing (Internal Testing)'",
      `publisher: '${publisherId}'`,
    ],
  ],
  '构建配置',
);

// 2) 提交元数据：保留占位符作为字段标签（门禁要求 policy/meta 至少各留 1 个占位符），
//    真实值写入状态列。这样门禁零改动即可在回填后继续通过。
patch(
  'docs/MSIX-提交元数据.md',
  [
    [
      '⏳ Partner Center 预留名称后分配（形如 `xxxxx.xxxxx`），见 W1 第 3 节',
      `✅ 已回填：**${identityName}**`,
    ],
    [
      '⏳ Partner Center 账号实名后分配（形如 `CN=...`），见 W1 第 3 节',
      `✅ 已回填：**${publisherId}**`,
    ],
  ],
  '提交元数据',
);

// 3) 隐私政策维护者章节：占位符集合需与 meta 同步（门禁约束），只改说明列
patch(
  'docs/MSIX-隐私政策.md',
  [
    [
      'Partner Center 分配的身份 | W1 预留后回填到构建配置；账号分配，无法提前代填',
      `Partner Center 分配的身份 | ✅ 已回填：**${identityName}** / **${publisherId}**`,
    ],
  ],
  '隐私政策',
);

// 4) W1 清单：勾选两项 + 记预留日期
{
  const date = reservedDate || '(未填预留日期)';
  patch(
    'docs/MSIX-W1-开发者账号与名称预留.md',
    [
      ['- [ ] **Publisher ID / Identity name**', `- [x] **Publisher ID / Identity name ＝ ${publisherId} / ${identityName}**`],
      ['- [ ] **预留日期**', `- [x] **预留日期 ＝ ${date}**`],
    ],
    'W1 清单',
  );
}

// 5) 重生成公开政策页（维护者章节不进公开页，但源变更后须重生成以通过一致性门禁）
{
  const r = spawnSync(process.execPath, [join(ROOT, 'scripts', 'build-privacy-site.mjs')], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  if (r.status !== 0) fail(`重生成公开政策页失败：${r.stdout}${r.stderr}`);
  console.log('[store:identity] 已重生成公开政策页');
}

// 6) 跑门禁核对
for (const [name, script] of [
  ['提交元数据门禁', 'scripts/check-store-metadata.mjs'],
  ['MSIX 静态契约', 'scripts/check-msix.mjs'],
]) {
  const r = spawnSync(process.execPath, [join(ROOT, script)], { cwd: ROOT, encoding: 'utf8' });
  if (r.status !== 0) {
    console.error(r.stdout);
    console.error(r.stderr);
    fail(`${name} 未通过，请核对回填值`);
  }
  console.log(`[store:identity] ${name} 通过`);
}

console.log('');
console.log('[store:identity] 全部回填完成。下一步：');
console.log('  1) npm run build:store         # 用真实身份重打 AppX');
console.log('  2) 按 MSIX-OV-Sideload签名手册 重签并本地验证');
console.log('  3) 在 Partner Center 提交，走 W10 审核');
