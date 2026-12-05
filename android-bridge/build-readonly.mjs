#!/usr/bin/env node
/**
 * 把 readonly-snapshot.mjs（无 import 的 ESM）转成浏览器可直接加载的 IIFE。
 * 阶段0/1 的 CSP 是 script-src 'self'，不支持 inline script，因此生成独立文件。
 * 不使用打包器：去掉 export 关键字后整体包进 IIFE 即可。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(path.join(dir, 'readonly-snapshot.mjs'), 'utf8');
const body = src.replace(/^export const /gm, 'const ').replace(/^export function /gm, 'function ');

const banner = '/* 由 build-readonly.mjs 从 readonly-snapshot.mjs 生成，请勿手改。 */\n';
const out =
  banner +
  `(function (global) {\n'use strict';\n${body}\n\n` +
  `if (global) {\n` +
  `  global.__readonlySnapshot = {\n` +
  `    SNAPSHOT_VERSION, SNAPSHOT_LIMITS, SNAPSHOT_FIELDS,\n` +
  `    redactSecrets, hasResidualSecret, buildSnapshot, validateSnapshot,\n` +
  `  };\n` +
  `}\n` +
  `})(typeof window !== 'undefined' ? window : undefined);\n`;

fs.writeFileSync(path.join(dir, 'readonly-snapshot.global.js'), out, 'utf8');
console.log('已生成 readonly-snapshot.global.js');
