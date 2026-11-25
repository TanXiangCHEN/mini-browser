#!/usr/bin/env node
/**
 * 把 diagnostics-panel.mjs 转成浏览器可直接 <script src> 加载的 IIFE。
 * 与 build-shim.mjs 同理：CSP script-src 'self' 禁 inline script，必须独立文件；
 * 本模块无 import，剔除 export 关键字并整体包进 IIFE 即可。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(path.join(dir, 'diagnostics-panel.mjs'), 'utf8');
const body = src
  .replace(/^export const /gm, 'const ')
  .replace(/^export function /gm, 'function ')
  .replace(/^export async function /gm, 'async function ');

const banner = '/* 由 build-diagnostics.mjs 从 diagnostics-panel.mjs 生成，请勿手改。 */\n';
const out =
  banner +
  `(function (global) {
'use strict';
${body}
if (global) {
  global.__mbDiagModule = {
    DIAG_BUILD, buildReport, report, push, installDiagnostics, open, close,
    refreshNative, probeImages, probeNative, runNavTest, state, log,
  };
}
})(typeof window !== 'undefined' ? window : undefined);
`;
fs.writeFileSync(path.join(dir, 'diagnostics-panel.global.js'), out, 'utf8');
console.log('已生成 diagnostics-panel.global.js');
