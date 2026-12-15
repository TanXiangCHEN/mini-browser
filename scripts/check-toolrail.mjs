#!/usr/bin/env node
/**
 * AI 侧栏常驻工具架自检（阶段2）
 * 验证：入口四段齐全、妙招复用现有常量、用量如实标注、能力只复用既有通道。
 * 纯静态检查，不叫 *.test.mjs，避免被 vitest 扫到。
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (name) => readFileSync(join(process.cwd(), name), "utf8");
const slice = (s, from, to) => {
  const a = s.indexOf(from);
  const b = s.indexOf(to, a + 1);
  assert.ok(a >= 0 && b > a, `找不到切片边界：${from} → ${to}`);
  return s.slice(a, b);
};
const has = (s, needle, label) => assert.ok(s.includes(needle), label || `缺少：${needle}`);

let passed = 0;
const ok = (name, fn) => {
  fn();
  passed += 1;
  console.log("  ✓ " + name);
};

console.log("AI 侧栏常驻工具架自检");

const app = read("app.js");
const css = read("app.css");
const panel = slice(app, "function renderAiChatPanel", "async function aiChatSendCurrent");
const renderFn = slice(app, "/** S2 常驻工具架", "async function renderAiToolrailUsage");
const usageFn = slice(app, "async function renderAiToolrailUsage", "function bindAiToolrail");
const bindFn = slice(app, "function bindAiToolrail", "/** 三个浮层互斥");

ok("侧栏 DOM：工具架容器 / 妙招容器 / 用量节点齐全", () => {
  for (const id of [
    'id="aiToolRail"',
    'id="aiToolRailToggle"',
    'id="aiToolRailBody"',
    'id="aiToolrailPrompts"',
    'id="aiToolrailUsageTotal"',
    'id="aiToolrailUsageBar"',
    'id="aiToolrailUsageNote"',
  ]) has(panel, id);
});

ok("四个能力入口齐全且不新增 IPC 通道", () => {
  for (const tool of ["skill", "packs", "persona", "assets"]) has(panel, `data-tool="${tool}"`);
  const bridge = renderFn + usageFn + bindFn;
  assert.ok(!bridge.includes("ipcRenderer"), "工具架不得直接碰 ipcRenderer");
  assert.ok(!bridge.includes("fetch("), "工具架不得自行联网");
});

ok("妙招复用现有常量，纯 DOM 文本构建（不拼不可信 HTML）", () => {
  has(renderFn, "AI_PROMPT_PRESETS.slice(0, 4)");
  has(renderFn, "btn.textContent = p.title");
  has(renderFn, "grid.dataset.built = '1'");
});

ok("用量卡复用已有汇总接口，未上报时明确不是 0", () => {
  has(usageFn, "aiChatUsageSummary()");
  has(usageFn, "s.reported");
  has(usageFn, "这不是 0");
  has(usageFn, "占比非额度");
  has(usageFn, "网页演示：无本机用量统计");
});

ok("四个入口分发到既有能力，不自建面板逻辑", () => {
  for (const tool of ["skill", "packs", "persona", "assets"]) has(bindFn, `tool === '${tool}'`);
  has(bindFn, "aiSkillToggle");
  has(bindFn, "cliSkillPackList");
  has(bindFn, "aiPersonaToggle");
  has(bindFn, "openAssetLibrary()");
});

ok("面板重建后自动渲染并绑定，折叠状态本机持久化", () => {
  has(panel, "renderAiToolrail();");
  has(panel, "bindAiToolrail();");
  has(app, "AI_TOOLRAIL_KEY = 'mini-browser.ai-toolrail.v1'");
  has(bindFn, "localStorage.setItem(AI_TOOLRAIL_KEY");
});

ok("样式复用设计 token，工具架段无硬编码颜色", () => {
  const a = css.indexOf("/* 常驻工具架（阶段2）");
  assert.ok(a >= 0, "缺少工具架样式段");
  const seg = css.slice(a);
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(seg), "工具架样式出现硬编码颜色");
  for (const cls of [
    ".ai-toolrail",
    ".ai-toolrail__head",
    ".ai-toolrail__grid",
    ".ai-toolrail__btn",
    ".ai-toolrail__bar",
    ".ai-toolrail__usage-note",
  ]) has(seg, cls);
});

console.log(`工具架自检通过：${passed} 组`);
