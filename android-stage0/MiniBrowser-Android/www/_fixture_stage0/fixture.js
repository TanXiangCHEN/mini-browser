"use strict";

// Stage-0 UI fixture only. The original Electron app.js is intentionally absent.
const bridge = window.Capacitor?.Plugins?.MiniBrowser;
const $ = (id) => document.getElementById(id);
const setMessage = (text) => { $("message").textContent = text; };

async function call(method, args = {}) {
  if (!bridge) throw new Error("原生桥不可用：请在 Android 应用中运行此夹具");
  return bridge[method](args);
}
async function refreshTabs() {
  if (!bridge) return;
  try {
    const { tabs = [], activeId = "" } = await call("getTabs");
    $("tab-count").textContent = String(tabs.length);
    const root = $("tabs");
    root.replaceChildren();
    for (const tab of tabs) {
      const row = document.createElement("div");
      row.className = "tab";
      const open = document.createElement("button");
      open.textContent = `${tab.title || "新标签"} · ${tab.url || "about:blank"}`;
      open.classList.toggle("active", tab.id === activeId);
      open.addEventListener("click", async () => {
        await call("switchTab", { id: tab.id });
        setMessage(`已请求切换到 ${tab.url}`);
        await refreshTabs();
      });
      const close = document.createElement("button");
      close.className = "close";
      close.textContent = "关闭";
      close.setAttribute("aria-label", `关闭 ${tab.title || tab.url}`);
      close.addEventListener("click", async () => {
        await call("closeTab", { id: tab.id });
        await refreshTabs();
      });
      row.append(open, close);
      root.append(row);
    }
  } catch (error) { setMessage(error.message); }
}
async function bind(id, method, args = () => ({})) {
  $(id).addEventListener("click", async () => {
    try { const result = await call(method, args()); setMessage(result.message || `已调用 ${method}`); await refreshTabs(); }
    catch (error) { setMessage(error.message); }
  });
}
bind("go", "navigate", () => ({ url: $("url").value }));
bind("back", "goBack");
bind("forward", "goForward");
bind("reload", "reload");
bind("new-tab", "createTab", () => ({ url: "https://example.com", activate: true }));

$("url").addEventListener("keydown", (event) => { if (event.key === "Enter") $("go").click(); });
if (bridge) {
  $("native-status").textContent = "原生桥已连接";
  $("native-status").classList.add("native");
  bridge.addListener("tabChanged", (event) => {
    if (event.url) $("url").value = event.url;
    setMessage(event.message || "标签状态已更新");
    refreshTabs();
  });
  refreshTabs();
} else {
  $("native-status").textContent = "浏览器预览";
  setMessage("这是工程夹具预览。导航、标签与媒体功能需在 Android 真机或模拟器验证。");
}
