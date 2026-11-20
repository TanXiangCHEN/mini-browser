#!/usr/bin/env node
/**
 * 把纯 TS 的地址栏解析引擎（src/queryParser.ts + src/pinyin.ts + pinyin-pro）
 * 打包成浏览器可用的单文件 electron/omni/engine.js，注入全局 window.MiniQuery。
 *
 * 用途：打包版（file:// 双击 / 安装版）的地址栏不再直连 :4321 开发服务，
 * 而是用这份本地引擎做输入分类、!g 等指令识别和拼音变体匹配（中文/拼音联想）。
 * 体积约 26KB，不引入任何 native 依赖，不破坏已收窄到 600KB 的包。
 *
 * 运行：npm run build:omni（被 build 与 verify:all 自动调用）
 */
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { mkdirSync } from "node:fs";

const HERE = dirname(fileURLToPath(import.meta.url));
const root = join(HERE, "..");
const out = join(root, "electron", "omni", "engine.js");

mkdirSync(dirname(out), { recursive: true });

// 同时导出地址栏解析（queryParser）与拼音转写（pinyin），两者都是纯 TS、无原生依赖
const entry = {
  contents:
    'export * from "./src/queryParser.ts";\n' +
    'export * from "./src/pinyin.ts";\n',
  resolveDir: root,
};

await build({
  stdin: entry,
  bundle: true,
  format: "iife",
  globalName: "MiniQuery",
  platform: "browser",
  target: "es2020",
  outfile: out,
  logLevel: "warning",
  legalComments: "none",
});

console.log("[omni] 已生成 " + out);
