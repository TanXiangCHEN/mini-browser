/**
 * P1 日常可用项：把三组引擎统一接到 IPC。
 *
 * 只通过参数拿到 Electron 依赖（ipcMain / dialog / win / wc），模块本身可被纯 Node 导入，
 * 便于 scripts/check-p1.mjs 直接复用引擎做自检。
 *
 * 安全约定：填充与打印都以主进程持有的「当前标签页」为准，不信任渲染进程传来的 URL，
 * 避免被伪造的调用方骗出凭据或打印别的页面。
 */
import { join } from "node:path";
import { writeFileSync as fsWriteFile } from "node:fs";
import { createVaultEngine } from "../vault/engine.mjs";
import { renderPdf, pdfFileName } from "../print/engine.mjs";
import { createTranslateEngine } from "../translate/engine.mjs";

export function registerP1({
  ipcMain,
  dialog,
  getWin,
  getActiveWc,
  sendToUI,
  userData,
  getReputation = () => null,
  writeFile = null,
  fetchImpl = globalThis.fetch,
  assertTrustedSender = null,
} = {}) {
  if (!ipcMain || !userData) throw new Error("p1: 缺少 ipcMain / userData");
  // reputation 在 configureSession 里才创建，这里用动态代理，避免注册时拿到 null 快照
  const reputation = {
    check: (url) => {
      try {
        return getReputation()?.check(url);
      } catch {
        return null;
      }
    },
  };
  const vault = createVaultEngine({ dir: join(userData, "vault"), reputation });
  const translate = createTranslateEngine({ dir: join(userData, "translate"), fetchImpl });
  /**
   * 来源校验：只接受 UI 自己的 webContents + index.html 帧。
   * 不带守卫时（纯 Node 自检环境）退化为放行，保持 check-p1.mjs 可直接 import 本模块。
   * allowContent=true 时额外放行本项目的内容视图——仅用于网页侧 preload 必须调的接口。
   */
  const trusted = (event, opts) => {
    if (typeof assertTrustedSender !== "function") return { ok: true };
    return assertTrustedSender(event, opts);
  };
  const wrap =
    (fn, { guard = true, allowContent = false } = {}) =>
    async (event, arg) => {
      if (guard) {
        const t = trusted(event, { allowContent });
        if (!t.ok) return { ok: false, error: t.error };
      }
      try {
        return await fn(arg || {});
      } catch (err) {
        return { ok: false, error: err?.message ?? String(err) };
      }
    };
  const currentUrl = () => {
    try {
      return String(getActiveWc()?.getURL?.() || "");
    } catch {
      return "";
    }
  };
  const currentTitle = () => {
    try {
      return String(getActiveWc()?.getTitle?.() || "");
    } catch {
      return "";
    }
  };

  // --- 密码保险库 -----------------------------------------------------------
  ipcMain.handle(
    "vault:get",
    wrap(() => vault.getState()),
  );
  ipcMain.handle(
    "vault:current",
    wrap(() => ({ url: currentUrl(), site: vault.siteOf(currentUrl()) })),
  );
  ipcMain.handle(
    "vault:setup",
    wrap(({ master }) => vault.setup(master)),
  );
  ipcMain.handle(
    "vault:unlock",
    wrap(({ master }) => vault.unlock(master)),
  );
  ipcMain.handle(
    "vault:lock",
    wrap(() => {
      vault.lock();
      return { ok: true, state: vault.getState() };
    }),
  );
  ipcMain.handle(
    "vault:auto-lock",
    wrap(({ ms }) => vault.setAutoLock(ms)),
  );
  ipcMain.handle(
    "vault:list",
    wrap(() => vault.listForUI() || []),
  );
  ipcMain.handle(
    "vault:matches",
    wrap(() => vault.matches(currentUrl())),
  );
  ipcMain.handle(
    "vault:add",
    wrap((a) => vault.add(a)),
  );
  ipcMain.handle(
    "vault:update",
    wrap(({ id, patch }) => vault.update(id, patch)),
  );
  ipcMain.handle(
    "vault:remove",
    wrap(({ id }) => vault.remove(id)),
  );
  ipcMain.handle(
    "vault:destroy",
    wrap(() => vault.destroy()),
  );
  ipcMain.handle(
    "vault:generate",
    wrap((a) => ({ ok: true, password: vault.generatePassword(a) })),
  );
  ipcMain.handle(
    "vault:fill",
    wrap(async ({ id }) => {
      const wc = getActiveWc();
      if (!wc || typeof wc.executeJavaScript !== "function")
        return { ok: false, error: "当前没有可用标签页" };
      const verdict = vault.fillVerdict(currentUrl(), id);
      if (!verdict.ok) return verdict;
      const r = await wc.executeJavaScript(verdict.script);
      return { ok: !!r?.ok, filled: r?.filled || [], reason: r?.reason || "", site: verdict.site };
    }),
  );

  /** 内容脚本只上报「此页有密码框」，绝不上报用户输入。 */
  ipcMain.on("vault:login-detected", (event, payload) => {
    // 这个通道由网页侧 preload 发起，但只承载一个布尔提示，不含任何凭据，
    // 因此允许内容视图调用；仍拒绝来源不明的 sender。
    if (!trusted(event, { allowContent: true }).ok) return;
    sendToUI?.("omnibox:vault-hint", {
      present: !!payload?.present,
      host: String(payload?.host || ""),
    });
  });

  // --- 打印 / 另存为 PDF ----------------------------------------------------
  ipcMain.handle(
    "print:info",
    wrap(() => ({
      url: currentUrl(),
      title: currentTitle(),
      suggested: pdfFileName(currentUrl(), currentTitle()),
    })),
  );
  ipcMain.handle(
    "print:pdf",
    wrap(async (opts = {}) => {
      const wc = getActiveWc();
      const { buffer, options } = await renderPdf(wc, opts);
      let target = String(opts.savePath || "").trim();
      if (!target) {
        const win = getWin?.();
        if (!dialog || !win) return { ok: false, error: "无法打开保存对话框" };
        const picked = await dialog.showSaveDialog(win, {
          title: "另存为 PDF",
          defaultPath: pdfFileName(currentUrl(), currentTitle()),
          filters: [{ name: "PDF 文档", extensions: ["pdf"] }],
        });
        if (picked.canceled || !picked.filePath) return { ok: false, canceled: true };
        target = picked.filePath;
      }
      (writeFile || fsWriteFile)(target, buffer);
      return { ok: true, path: target, size: buffer.length, options };
    }),
  );
  ipcMain.handle(
    "print:dialog",
    wrap((opts = {}) => {
      const wc = getActiveWc();
      if (!wc || typeof wc.print !== "function") return { ok: false, error: "当前标签页不可打印" };
      wc.print({ silent: false, printBackground: opts.background !== false, deviceName: "" });
      return { ok: true };
    }),
  );

  // --- 页面翻译 -------------------------------------------------------------
  ipcMain.handle(
    "translate:get",
    wrap(() => translate.getConfig()),
  );
  ipcMain.handle(
    "translate:set",
    wrap((patch) => translate.setConfig(patch)),
  );
  ipcMain.handle(
    "translate:lookup",
    wrap(({ text }) => translate.lookupText(text), { allowContent: true }),
  );
  ipcMain.handle(
    "translate:page",
    wrap((opts) => translate.translatePage(getActiveWc(), opts)),
  );
  ipcMain.handle(
    "translate:restore",
    wrap(() => translate.restorePage(getActiveWc())),
  );
  // 连通性测试只发固定短句，绝不读取当前页面内容
  ipcMain.handle(
    "translate:test",
    wrap(() => translate.testEndpoint()),
  );

  return { vault, translate, currentUrl, currentTitle };
}
