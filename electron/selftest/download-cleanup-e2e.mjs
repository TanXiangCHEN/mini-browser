/**
 * 下载清理端到端自检（npm run download:cleanup:e2e）。
 *
 * 验证三件事：
 *   1. 下载目录内的「未完成」残留可以被 IPC 真正删除（磁盘 + 内存记录）；
 *   2. **目录护栏**：下载目录之外的文件绝不删除（宁可不删，也不能删到别处）；
 *   3. completed 文件受保护：只清内存记录，不动磁盘。
 *
 * 原在 main.mjs 内，2026-11-25 迁出。行为与文案保持不变——
 * `scripts/check-download-cleanup.mjs` 的 e2e 分支直接读 PASS/FAIL 关键字。
 */
export async function downloadCleanupE2E({ app, win, downloads, join, nodeFs, waitUiReady }) {
  const tag = "download-cleanup-e2e";
  const log = (m) => console.log(`[${tag}] ${m}`);
  let failed = 0;
  const check = (name, ok, extra = "") => {
    log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? " · " + extra : ""}`);
    if (!ok) failed += 1;
  };
  try {
    await waitUiReady(win);
    const ui = win.webContents;
    const dlDir = app.getPath("downloads");
    const tmpDir = app.getPath("temp");
    const pid = process.pid;

    // 1) 下载目录内的未完成残留：通过真实 IPC 删除磁盘文件 + 内存记录
    const A = join(dlDir, `dlclr-test-${pid}.part`);
    nodeFs.writeFileSync(A, Buffer.alloc(1024 * 100));
    downloads.set(991001, { id: 991001, item: null, path: A, state: "cancelled" });
    await ui.executeJavaScript(`window.omnibox.downloadControl('remove', 991001, {})`);
    await new Promise((r) => setTimeout(r, 200));
    check(
      "下载目录内未完成残留被删除（IPC + 文件 + 记录）",
      !nodeFs.existsSync(A) && !downloads.has(991001),
      A,
    );

    // 2) 目录护栏：系统临时目录的文件不在下载目录之下，绝不删除
    const B = join(tmpDir, `dlclr-outside-${pid}.part`);
    nodeFs.writeFileSync(B, Buffer.alloc(1024));
    downloads.set(991002, { id: 991002, item: null, path: B, state: "cancelled" });
    await ui.executeJavaScript(`window.omnibox.downloadControl('remove', 991002, {})`);
    await new Promise((r) => setTimeout(r, 200));
    check("目录护栏：下载目录之外的文件不被删", nodeFs.existsSync(B) && !downloads.has(991002), B);
    try {
      nodeFs.unlinkSync(B);
    } catch {
      /* ignore */
    }

    // 3) completed 文件受保护：只清内存记录，不删磁盘文件
    const C = join(dlDir, `dlclr-done-${pid}.mp4`);
    nodeFs.writeFileSync(C, Buffer.alloc(1024));
    downloads.set(991003, { id: 991003, item: null, path: C, state: "completed" });
    await ui.executeJavaScript(`window.omnibox.downloadControl('remove', 991003, {})`);
    await new Promise((r) => setTimeout(r, 200));
    check(
      "completed 文件受保护（只清记录、不删磁盘）",
      nodeFs.existsSync(C) && !downloads.has(991003),
      C,
    );
    try {
      nodeFs.unlinkSync(C);
    } catch {
      /* ignore */
    }

    log(`结论：${failed === 0 ? "PASS" : "FAIL"}（${failed} 项未通过）`);
    app.exit(failed ? 1 : 0);
  } catch (err) {
    log("结论：FAIL（" + (err?.message || err) + "）");
    app.exit(1);
  }
}
