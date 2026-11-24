#!/usr/bin/env node
/**
 * 把 omnibox-shim.mjs 转成浏览器可直接 <script src> 加载的 IIFE 版本。
 * 阶段0 的 CSP 是 script-src 'self'，不支持 inline script，因此需要独立文件。
 * 不使用打包器：把 ESM 的 export 关键字剔除并整体包进 IIFE 即可（本模块无 import）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(path.join(dir, 'omnibox-shim.mjs'), 'utf8');

// 去掉 ESM 导出（保留 const/function 声明），保留文件末尾的自动安装逻辑。
let body = src
  .replace(/^export const /gm, 'const ')
  .replace(/^export function /gm, 'function ');

const banner = `/* 由 build-shim.mjs 从 omnibox-shim.mjs 生成，请勿手改。 */\n`;
const out = banner + `(function (global) {\n'use strict';\n${body}\n\n// 暴露给调试/原生层\nif (global) {\n  global.__omniboxShim = { createFacade, REQUIRED_CHANNELS, EVENT_CHANNELS, NAV_PARAM_CONTRACT, install, installMobileFetchGuard };\n}\n})(typeof window !== 'undefined' ? window : undefined);\n`;

fs.writeFileSync(path.join(dir, 'omnibox-shim.global.js'), out, 'utf8');
console.log('已生成 omnibox-shim.global.js');
