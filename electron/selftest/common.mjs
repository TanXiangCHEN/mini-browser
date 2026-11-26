/**
 * 自检 / 端到端验证模块。
 *
 * 为什么从 main.mjs 搬出来：这些代码合计约 2,700 行，占主进程 31%，
 * 却**全部只在「带特定环境变量启动」时才执行**——它们跟着安装包一起发布，
 * 平时一行都不跑，却让每次读 main.mjs 都要先翻过它们。
 *
 * 搬出来还有一个更实际的好处：改业务代码时不再被自检代码夹在中间，
 * diff 更难误伤；自检代码本身也能被单独 review。
 *
 * 设计约束（很重要）：
 *   1. **不做依赖注入容器**。每个 runner 接收一个 deps 对象，只取它真正要用的东西。
 *      这样「谁依赖谁」写在签名里，而不是藏在模块级作用域里。
 *   2. 保持行为完全不变：日志前缀、断言文案、退出码语义都不改，
 *      因为这些是门禁脚本（check-*.mjs）与 CI 直接读的契约。
 *   3. 返回 Promise，由 main.mjs 决定何时调用；模块自身不碰 app.whenReady。
 */

/**
 * 通用断言收集器：把「PASS/FAIL 行 + 失败计数」统一起来。
 *
 * 原本每个自检各写一遍 check()，散落 8 处、措辞略有差异。
 * 这里收成一个，保证输出格式一致——门禁脚本靠 `PASS` / `FAIL` 关键字判定。
 *
 * @param {string} tag 日志前缀，如 'adblock-check'
 * @returns {{check:(name:string, ok:boolean, extra?:string)=>void, log:(m:string)=>void, failed:()=>number}}
 */
export function createChecker(tag) {
  let failed = 0;
  const log = (m) => console.log(`[${tag}] ${m}`);
  const check = (name, ok, extra) => {
    log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? " · " + extra : ""}`);
    if (!ok) failed += 1;
  };
  return { check, log, failed: () => failed };
}

/** 等 UI 首帧就绪：有些自检需要 UI 初始化完成后才能点按钮 */
export function waitUiReady(win, ms = 700) {
  return new Promise((resolve) => {
    const done = () => setTimeout(resolve, ms);
    try {
      if (win?.webContents?.isLoading?.()) {
        win.webContents.once("did-finish-load", done);
        setTimeout(done, 5000); // 兜底：不让自检卡死在加载中
      } else {
        done();
      }
    } catch {
      done();
    }
  });
}
