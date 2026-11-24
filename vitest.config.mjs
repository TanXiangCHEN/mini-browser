import { configDefaults, defineConfig } from 'vitest/config';

/**
 * vitest 只负责 test/** 下的 TypeScript 单元测试。
 *
 * android-bridge/*.test.mjs 与 android-stage0/**\/*.test.mjs 使用 node:test
 * 编写，vitest 扫到会报 "No test suite found in file"（不是产品缺陷）。
 * 这些文件由 npm test 的第二阶段 `node --test` 真实执行，守护不降级。
 */
export default defineConfig({
  test: {
    exclude: [...configDefaults.exclude, '**/android-bridge/**', '**/android-stage0/**'],
  },
});
