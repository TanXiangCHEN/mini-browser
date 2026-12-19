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
    exclude: [
      ...configDefaults.exclude,
      '**/android-bridge/**',
      '**/android-stage0/**',
      '**/test/fixtures/**',
    ],
    /**
     * pool 从 vmForks 改为 threads（2026-11-25）。
     *
     * 为什么改：`vmForks` 在本机**间歇性**抛
     *   `[vitest-pool]: Worker forks emitted error`
     *   `Worker exited unexpectedly with exit code 3221225477`（0xC0000005 访问违规）
     * 此时**所有用例都是通过的**，但 vitest 仍以退出码 1 结束，于是
     * `verify:all:fast` 会无故变红——这正是本项目反复强调要避免的
     * 「门禁不可信 → 人开始忽略门禁」。
     *
     * 实测对照（同一台机器，改动前后各多轮）：
     *   --pool=vmForks  4 轮：2 成功 / 2 失败（每轮用例均全过）
     *   --pool=forks    2 轮：0 成功 / 2 失败
     *   --pool=threads  5 轮：5 成功 / 0 失败（37 files / 479 tests 全过）
     *
     * 这不是本轮新引入的问题：D08、G01、R03 三份历史报告都记过
     * `vitest --pool=vmForks` 的间歇失败。本项目一直没有稳定的 runner，
     * 导致每次都要人工判断「这次红是真 bug 还是抖动」。
     *
     * 风险与边界：threads 共享进程内存，理论上隔离性弱于 fork。
     * 现有测试里没有依赖「进程级隔离」的用例（recallWorker 用的是自建子进程，
     * 不依赖 pool 类型）；若将来引入，应改回 forks 并单独为那个文件指定 pool。
     */
    pool: 'threads',
  },
});
