#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Task 5 迁移完成后的实测行数；后续只允许下调，不自动上调。 */
export const APP_LINE_BASELINE = 28432;
export const RENDERER_WIRING_BUDGET = 100;
export const APP_LINE_LIMIT = APP_LINE_BASELINE + RENDERER_WIRING_BUDGET;

export function assertAppLineLimit(lines, file = 'app.js') {
  if (!Number.isFinite(lines) || lines >= APP_LINE_LIMIT) {
    throw new Error(`${file} 行数超限：${lines}（上限 ${APP_LINE_LIMIT}）`);
  }
  return lines;
}

function countLines(file) {
  return readFileSync(join(ROOT, file), 'utf8').replace(/\n$/, '').split('\n').length;
}

const invoked = process.argv[1]
  ? resolve(process.argv[1]) === fileURLToPath(import.meta.url)
  : false;
if (invoked) {
  const lines = countLines('app.js');
  assertAppLineLimit(lines);
  console.log(
    `[app-line] PASS ${lines} < ${APP_LINE_LIMIT}（baseline ${APP_LINE_BASELINE} + wiring ${RENDERER_WIRING_BUDGET}）`,
  );
}
