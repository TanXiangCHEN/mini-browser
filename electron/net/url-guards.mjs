// E-04 第三批：从 main.mjs 外移的 URL 协议判定与 IPC 来源守卫。
// 这是安全边界代码，判定规则逐字保留；可变状态一律经 getter 注入，
// 不解构成启动快照（tabViews 在切换窗口时会整体换成另一张 Map）。

/**
 * 创建一组 URL / 可信 sender 守卫。
 *
 * @param {object} deps 依赖注入面
 * @param {string} deps.appHtml UI 自己的 index.html 绝对路径
 * @param {boolean} deps.allowLocalFile OMNIBOX_ALLOW_FILE 开发开关（放行 file://）
 * @param {() => Map} deps.getWindowContexts webContentsId -> ctx（const Map，仍走 getter 统一）
 * @param {() => Map} deps.getTabViews tabId -> { view, ... }（换窗会整体替换，必须 getter）
 */
export function createUrlGuards({
  appHtml,
  allowLocalFile = false,
  getWindowContexts,
  getTabViews,
}) {
  function isHttpUrl(u) {
    return typeof u === "string" && /^https?:\/\//i.test(u);
  }

  /**
   * 顶层导航单一真相源：UI 与主进程共用同一套协议判定，避免规则漂移。
   *
   * @param {string} u 目标地址
   * @param {{allowFile?: boolean}} opts allowFile=true 仅用于**内容标签页**：
   *        放行本机 file://（用户打开本地 html）。默认 false，UI 主窗口 /
   *        window.open / 外部链接仍一律拒绝 file://——preload.cjs 挂在 UI 窗口上，
   *        一旦它落到 file:// 页面，那个页面就继承全部敏感 IPC（令牌 / 保险库 / 更新源）。
   *        内容视图挂的是受限 content-preload，拿不到那些能力，所以放行是安全的。
   *        即便 allowFile，仍拒绝 UNC 网络共享（file://host/share）与 data:/javascript:。
   */
  function canNavigate(u, { allowFile = false } = {}) {
    if (typeof u !== "string" || !u) return false;
    if (isHttpUrl(u)) return true; // 任意站点（含内网 / 本地 IP）
    if (/^view-source:https?:\/\//i.test(u)) return true; // 右键「查看页面源码」
    if (/^about:blank$/i.test(u)) return true; // OAuth 空白弹窗
    if (/^file:\/\//i.test(u)) {
      // OMNIBOX_ALLOW_FILE=1 是全开关（dev 自检用）；否则仅内容标签页放行
      if (!allowFile && !allowLocalFile) return false;
      try {
        const parsed = new URL(u);
        // host 为空（file:///D:/x.html）或 localhost 才是本机文件；UNC 共享拒绝
        const host = parsed.hostname;
        return host === "" || host.toLowerCase() === "localhost";
      } catch {
        return false;
      }
    }
    return false; // javascript: / data: / 自定义协议一律拒绝
  }

  /** 允许交给系统处理的外部协议白名单；其余静默拒绝（自定义协议有 RCE 风险） */
  function isSafeExternal(u) {
    return typeof u === "string" && /^(mailto:|tel:|https?:\/\/)/i.test(u);
  }

  /**
   * UI 窗口自身的可信地址判定（单一真相源）。
   *
   * 为什么必须有这一层：preload 挂在 BrowserWindow 上，对该 webContents 的**每一次导航**都生效。
   * 若 UI 被导航到任意页面（拖入本地 html、页面里被植入的 location 跳转等），那个页面就会
   * 继承 preload.cjs 暴露的全部 IPC 能力（agent 令牌、更新源、保险库、下载打开……）。
   * 因此 UI 窗口只允许停留在自己的 index.html，其余导航一律拦截并转成新标签。
   */
  function isUiOwnUrl(u) {
    if (typeof u !== "string" || !u) return false;
    try {
      const target = new URL(u);
      if (target.protocol !== "file:") return false;
      // 同一文件（含 hash / query）才算自己；路径比较统一小写以适配 Windows
      const norm = (p) =>
        decodeURIComponent(p || "")
          .replace(/\\/g, "/")
          .toLowerCase();
      return (
        norm(target.pathname) === norm(new URL("file://" + appHtml.replace(/\\/g, "/")).pathname)
      );
    } catch {
      return false;
    }
  }

  /**
   * IPC 调用方来源校验：只接受 UI 自己的 webContents + index.html 帧。
   *
   * 88 个 handler 在改造前全部不校验 event.senderFrame；一旦 UI 被导航到不可信页面，
   * 那些 handler 就成了该页面的「浏览器控制 API」。这里给出统一入口，
   * 供敏感域（agent / update / vault / 下载打开）复用。
   * 返回值：{ ok: true } 或 { ok: false, error }。
   *
   * allowContent=true 时额外允许「本项目自己创建的内容视图」——用在划词翻译这类
   * 必须由网页侧 preload 发起、且只返回公开词典释义的接口上。
   */
  function assertTrustedSender(event, { allowContent = false } = {}) {
    try {
      const frame = event?.senderFrame;
      if (!frame || frame.isDestroyed?.()) return { ok: false, error: "untrusted sender" };
      const senderWcId = event?.sender?.id;
      if (senderWcId === undefined || senderWcId === null)
        return { ok: false, error: "untrusted sender" };

      // 任一已登记窗口的 UI 都是可信来源；后台窗口也要能发起 IPC（多窗口 AI 对话）。
      // 帧 URL 仍必须停在 index.html，防止 UI 被导航走后冒充。
      const uiWcIds = [...getWindowContexts().values()]
        .filter((c) => c.win && !c.win.isDestroyed())
        .map((c) => c.win.webContents.id);
      if (uiWcIds.includes(senderWcId)) {
        if (isUiOwnUrl(frame.url || "")) return { ok: true };
        return { ok: false, error: "untrusted sender" };
      }
      if (allowContent) {
        const isOurs = [...getTabViews().values()].some((e) => {
          try {
            return e.view.webContents.id === senderWcId;
          } catch {
            return false;
          }
        });
        if (isOurs) return { ok: true };
      }
      return { ok: false, error: "untrusted sender" };
    } catch (err) {
      return { ok: false, error: "untrusted sender: " + String(err?.message ?? err) };
    }
  }

  return { isHttpUrl, canNavigate, isSafeExternal, isUiOwnUrl, assertTrustedSender };
}
