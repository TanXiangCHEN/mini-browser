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
import { writeFileSync as fsWriteFile, unlinkSync as fsUnlinkSync } from "node:fs";
import { createVaultEngine } from "../vault/engine.mjs";
import { createVaultAutofill } from "../vault/autofill.mjs";
import { createPrivateBookmarks } from "../vault/private-bookmarks.mjs";
import { renderPdf, pdfFileName } from "../print/engine.mjs";
import { createTranslateEngine } from "../translate/engine.mjs";
import { registerSuggest } from "../suggest/provider.mjs";
import { readPageContext } from "../agent/context.mjs";

export function registerP1({
  ipcMain,
  dialog,
  getWin,
  getActiveWc,
  sendToUI,
  userData,
  getReputation = () => null,
  openPdfPreview = null,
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
  // 私密收藏：独立密码、独立密文文件，与 vault 物理隔离（互不解锁对方）
  const privateBm = createPrivateBookmarks({ dir: join(userData, "private-bookmarks") });
  const autofill = createVaultAutofill({
    vault,
    reputation,
    sendToUI,
    execute: async (wc, script) => {
      try {
        return await wc.executeJavaScript(script);
      } catch {
        return { ok: false, reason: "页面脚本执行失败" };
      }
    },
  });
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
  /** 自动保存 / 自动填充开关；不传 patch 时只读。 */
  ipcMain.handle(
    "vault:settings",
    wrap((patch) =>
      patch && typeof patch === "object" ? vault.setSettings(patch) : { ok: true, settings: vault.getState().settings },
    ),
  );
  /** 直接查看：只返回明文给可信 UI，UI 侧限时隐藏，不落盘。 */
  ipcMain.handle(
    "vault:reveal",
    wrap(({ id }) => vault.reveal(id)),
  );
  /** 对保存询问条作出决定：token 对应主进程内存里的候选，密码绝不经过渲染层。 */
  ipcMain.handle(
    "vault:save-confirm",
    wrap(({ token, accept }) => autofill.confirm(token, !!accept)),
  );
  /** 手动触发一次自动填充（设置页「立即填充」与自检共用）。 */
  ipcMain.handle(
    "vault:autofill",
    wrap(() => autofill.autoFill({ wc: getActiveWc(), url: currentUrl() })),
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
  /**
   * Alt+V 一键填充：站点由主进程的当前标签决定，不信任渲染层传来的 URL。
   * 只在「当前站点恰好一条凭据」时自动填；多条时要求用户显式选择，绝不猜。
   * 明文密码只存在于注入脚本里，返回值仍不含任何凭据。
   */
  ipcMain.handle(
    "vault:quick-fill",
    wrap(async () => {
      if (vault.getState().locked) return { ok: false, error: "保险库已锁定，请先解锁" };
      const url = currentUrl();
      const candidates = vault.matches(url);
      if (!candidates.length)
        return { ok: false, error: "当前站点没有已保存的凭据", site: vault.siteOf(url) };
      if (candidates.length > 1)
        return {
          ok: false,
          error: "当前站点有多条凭据，请点钥匙图标选择",
          count: candidates.length,
        };
      const wc = getActiveWc();
      if (!wc || typeof wc.executeJavaScript !== "function")
        return { ok: false, error: "当前没有可用标签页" };
      const verdict = vault.fillVerdict(url, candidates[0].id);
      if (!verdict.ok) return verdict;
      const r = await wc.executeJavaScript(verdict.script);
      return { ok: !!r?.ok, filled: r?.filled || [], reason: r?.reason || "", site: verdict.site };
    }),
  );

  /**
   * 内容脚本在登录表单 submit 时上报候选。URL 一律以 sender 的真实地址为准，
   * 不信任页面传来的 host；返回值不回传渲染层，密码只留在主进程内存等确认。
   */
  ipcMain.on("vault:capture", (event, payload) => {
    if (!trusted(event, { allowContent: true }).ok) return;
    try {
      void autofill.capture({ wc: event.sender, payload });
    } catch {
      /* 捕获失败不影响页面提交 */
    }
  });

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

  // --- 私密收藏（独立密码 + AES-256-GCM，密文落盘）---------------------------
  // 与保险库同构的守卫：只有可信 UI 能建立 / 解锁 / 读取；锁定态 list 返回 null。
  ipcMain.handle(
    "private-bm:state",
    wrap(() => privateBm.getState()),
  );
  ipcMain.handle(
    "private-bm:setup",
    wrap(({ password }) => privateBm.setup(password)),
  );
  ipcMain.handle(
    "private-bm:unlock",
    wrap(({ password }) => privateBm.unlock(password)),
  );
  ipcMain.handle(
    "private-bm:lock",
    wrap(() => {
      privateBm.lock();
      return { ok: true, state: privateBm.getState() };
    }),
  );
  ipcMain.handle(
    "private-bm:auto-lock",
    wrap(({ ms }) => privateBm.setAutoLock(ms)),
  );
  ipcMain.handle(
    "private-bm:list",
    wrap(() => ({ ok: true, items: privateBm.list() })),
  );
  ipcMain.handle(
    "private-bm:add",
    // URL 以主进程当前标签为准，绝不信任渲染层传来的地址（避免收藏伪造 URL）
    wrap(({ title } = {}) => {
      const url = currentUrl();
      if (!url || /^(about:|chrome:|file:)/i.test(url))
        return { ok: false, error: "当前页面无法私密收藏" };
      return privateBm.add({ url, title: title || currentTitle() });
    }),
  );
  ipcMain.handle(
    "private-bm:has",
    wrap(() => ({ ok: true, has: privateBm.has(currentUrl()) })),
  );
  ipcMain.handle(
    "private-bm:remove",
    wrap(({ id }) => privateBm.remove(id)),
  );
  ipcMain.handle(
    "private-bm:clear",
    wrap(() => privateBm.clear()),
  );
  ipcMain.handle(
    "private-bm:destroy",
    wrap(() => privateBm.destroy()),
  );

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
  /**
   * 打印预览：先把当前页渲染成 PDF 临时文件，再交给主进程用 Chromium 内置
   * PDF 查看器打开。走独立窗口而不是 UI iframe —— UI 的 CSP 明确禁止 frame-src，
   * 不能为了预览放宽它；也不会把 PDF 字节交给渲染进程。
   */
  ipcMain.handle(
    "print:preview",
    wrap(async (opts = {}) => {
      const wc = getActiveWc();
      const { buffer, options } = await renderPdf(wc, opts);
      const file = join(userData, `print-preview-${process.pid}-${Date.now()}.pdf`);
      (writeFile || fsWriteFile)(file, buffer);
      const opened =
        typeof openPdfPreview === "function" ? await openPdfPreview(file) : { ok: true };
      if (!opened?.ok) {
        try {
          fsUnlinkSync(file);
        } catch {
          /* 清理失败留待启动时的过期文件清理 */
        }
      }
      return {
        ok: !!opened?.ok,
        error: opened?.error,
        path: file,
        size: buffer.length,
        options,
      };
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

  // --- 地址栏联网建议：默认离线零请求；仅在显式配置 endpoint 后走主进程受控代理 ---
  // provider 只返回建议文本，外跳 URL 由渲染层用它自己的搜索引擎生成（主进程不猜引擎）。
  const suggest = registerSuggest({ ipcMain, userData, assertTrustedSender });

  // AI 侧栏的当前页上下文：只读活动标签的 title / url / 正文摘要，走可信 UI 守卫。
  // 不读输入值 / cookie / 令牌，摘要有长度上限，渲染层只拿到纯数据用于展示。
  ipcMain.handle(
    "agent:context",
    wrap(() => readPageContext(getActiveWc())),
  );

  return { vault, privateBm, autofill, translate, suggest, currentUrl, currentTitle };
}
