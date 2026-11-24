package app.minibrowser.stage0;

import android.content.Intent;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Trusted UI bridge. This object is never added to arbitrary web content.
 *
 * 0.1.8 线程修复（真机堆栈证实）：
 * Capacitor 7 的 @PluginMethod 默认在 Bridge 的 "CapacitorPlugins" HandlerThread 上执行。
 * Android WebView 强制要求所有方法在其创建线程（主线程）调用，否则直接抛
 * "A WebView method was called on thread 'CapacitorPlugins'" 并触发全局未捕获异常处理器杀进程。
 * 因此每一个插件方法——包括 call.resolve/reject（内部会 evaluateJavascript）——
 * 都必须整体上主线程执行。唯一的例外是 probeUrl 的纯 HttpURLConnection 网络请求，
 * 它保持在后台线程，只在 resolve 时切回主线程。
 */
@CapacitorPlugin(name = "MiniBrowser")
public final class MiniBrowserPlugin extends Plugin {
    private BrowserController controller;

    @FunctionalInterface
    private interface MainWork { void run(PluginCall call); }

    /** 把插件方法体（含 resolve/reject）整体投递到主线程。 */
    private void onMain(PluginCall call, MainWork work) {
        try {
            getActivity().runOnUiThread(() -> {
                try {
                    work.run(call);
                } catch (Throwable t) {
                    com.getcapacitor.Logger.error("MiniBrowser plugin method failed", t);
                    rejectSafely(call, t.getMessage() == null ? "原生执行失败" : t.getMessage(), "NATIVE_ERROR");
                }
            });
        } catch (Throwable t) {
            rejectSafely(call, "原生调度失败", "NATIVE_ERROR");
        }
    }

    private static void rejectSafely(PluginCall call, String message, String code) {
        try { call.reject(message, code); } catch (Throwable ignored) { }
    }

    @Override
    public void load() {
        // 0.1.6 白屏根因修复：分栏布局必须在 Bridge.loadWebView()（内部 loadUrl 前端）
        // 之前完成。PluginHandle.loadInstance() 的时序是 setBridge → load()，且
        // registerAllPlugins() 在 loadWebView() 之前，所以此刻 getBridge().getWebView()
        // 已可用、WebView 尚未加载任何 URL——这是搬移它的唯一安全时机。
        // load() 本身由 Bridge 在主线程构造期触发，不再需要额外切线程。
        try {
            if (getBridge() != null && getBridge().getWebView() != null && getActivity() instanceof MainActivity) {
                controller = ((MainActivity) getActivity()).installBrowser(
                    getBridge().getWebView(), (name, data) -> notifyListeners(name, data));
            }
        } catch (Throwable t) {
            com.getcapacitor.Logger.error("installBrowser in load failed", t);
        }
    }

    /** 每个插件方法调用前确保 controller 已就绪；只允许从主线程调用。 */
    private boolean ready(PluginCall call) {
        if (controller == null && getBridge() != null && getActivity() instanceof MainActivity) {
            try {
                controller = ((MainActivity) getActivity()).installBrowser(
                    getBridge().getWebView(), (name, data) -> notifyListeners(name, data));
            } catch (Throwable t) {
                com.getcapacitor.Logger.error("installBrowser lazy failed", t);
            }
        }
        if (controller != null) return true;
        call.reject("原生浏览器尚未初始化", "NOT_READY");
        return false;
    }

    @PluginMethod
    public void getTabs(PluginCall call) {
        onMain(call, c -> { if (ready(c)) c.resolve(controller.tabsJson()); });
    }

    private boolean bool(PluginCall call, String name, boolean fallback) {
        Boolean value = call.getBoolean(name);
        return value == null ? fallback : value;
    }

    @PluginMethod
    public void createTab(PluginCall call) {
        onMain(call, c -> {
            if (!ready(c)) return;
            try {
                // 阶段1参数对齐：读取 UI 侧 tabId（app.js 的 tab-N-xxxx），幂等复用，
                // 使后续 activate/close/navState 用同一 id 能命中 Java TabStore。
                controller.createTab(c.getString("url", "about:blank"), bool(c, "activate", true),
                    c.getString("id", ""));
                c.resolve(controller.tabsJson());
            } catch (IllegalArgumentException error) { c.reject(error.getMessage(), "INVALID_URL"); }
        });
    }

    /** 阶段1：对齐 Electron nav:state（app.js:1721 读 canGoBack/canGoForward）。 */
    @PluginMethod
    public void navState(PluginCall call) {
        onMain(call, c -> {
            if (!ready(c)) return;
            c.resolve(controller.navStateJson(c.getString("id", "")));
        });
    }

    @PluginMethod
    public void switchTab(PluginCall call) {
        onMain(call, c -> {
            if (!ready(c)) return;
            try { controller.switchTab(c.getString("id", "")); c.resolve(controller.tabsJson()); }
            catch (IllegalArgumentException error) { c.reject(error.getMessage(), "UNKNOWN_TAB"); }
        });
    }

    @PluginMethod
    public void closeTab(PluginCall call) {
        onMain(call, c -> {
            if (!ready(c)) return;
            try { controller.closeTab(c.getString("id", "")); c.resolve(controller.tabsJson()); }
            catch (IllegalArgumentException error) { c.reject(error.getMessage(), "UNKNOWN_TAB"); }
        });
    }

    @PluginMethod
    public void navigate(PluginCall call) {
        onMain(call, c -> {
            if (!ready(c)) return;
            try { controller.navigate(c.getString("url", "")); c.resolve(controller.tabsJson()); }
            catch (IllegalArgumentException error) { c.reject(error.getMessage(), "INVALID_URL"); }
        });
    }

    /**
     * 在系统浏览器中打开网址（ACTION_VIEW）。
     * 失败卡片「在新窗口打开」在桌面版走 window.open，Android WebView 关了多窗口支持，
     * 必须交给系统浏览器；否则这个按钮在手机上完全无效。
     */
    @PluginMethod
    public void openExternal(PluginCall call) {
        onMain(call, c -> {
            String url = c.getString("url", "");
            if (url == null || !url.toLowerCase().startsWith("http")) {
                c.reject("仅支持 http/https 网址", "INVALID_URL");
                return;
            }
            try {
                Intent intent = new Intent(Intent.ACTION_VIEW, android.net.Uri.parse(url));
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getActivity().startActivity(intent);
                JSObject result = new JSObject();
                result.put("ok", true);
                c.resolve(result);
            } catch (Exception error) {
                c.reject("没有可用的浏览器：" + error.getMessage(), "NO_BROWSER");
            }
        });
    }

    @PluginMethod
    public void goBack(PluginCall call) {
        onMain(call, c -> {
            if (!ready(c)) return;
            boolean changed = controller.goBack();
            JSObject result = new JSObject(); result.put("changed", changed); c.resolve(result);
        });
    }

    @PluginMethod
    public void goForward(PluginCall call) {
        onMain(call, c -> {
            if (!ready(c)) return;
            boolean changed = controller.goForward();
            JSObject result = new JSObject(); result.put("changed", changed); c.resolve(result);
        });
    }

    @PluginMethod
    public void reload(PluginCall call) {
        onMain(call, c -> { if (ready(c)) { controller.reload(); c.resolve(); } });
    }

    // ---- 诊断版：真机取证接口 ----

    /** 应用版本、Android System WebView 版本、网络状态、内容 WebView 事件环形缓冲。 */
    @PluginMethod
    public void getDiagnostics(PluginCall call) {
        // 0.1.8：diagnosticsJson() 内部调用 webView.getSettings()/getUrl()/getTitle()，
        // 必须在主线程，否则启动即被全局异常处理器杀进程（真机堆栈已证实）。
        onMain(call, c -> {
            JSObject out = controller == null ? new JSObject() : controller.diagnosticsJson();
            out.put("ok", controller != null);
            if (controller == null) out.put("error", "NOT_READY");
            String lastCrash = CrashGuard.lastCrash(getContext());
            out.put("lastCrash", lastCrash == null ? "" : lastCrash);
            c.resolve(out);
        });
    }

    /** 原生网络栈探测。纯 HTTP 保持在后台线程，只在 resolve 时切回主线程。 */
    @PluginMethod
    public void probeUrl(PluginCall call) {
        String url = call.getString("url", "");
        if (url == null || (!url.startsWith("http://") && !url.startsWith("https://"))) {
            call.reject("仅支持 http/https", "INVALID_URL");
            return;
        }
        final String target = url;
        new Thread(() -> {
            JSObject out = controller == null ? new JSObject() : controller.probeUrl(target);
            if (controller == null) { out.put("ok", false); out.put("error", "NOT_READY"); }
            getActivity().runOnUiThread(() -> call.resolve(out));
        }, "mb-diag-probe").start();
    }

    @PluginMethod
    public void getSettings(PluginCall call) {
        onMain(call, c -> { if (ready(c)) c.resolve(controller.settingsJson()); });
    }

    @PluginMethod
    public void setSettings(PluginCall call) {
        onMain(call, c -> {
            if (!ready(c)) return;
            if (bool(c, "captureForms", false)) {
                c.reject("阶段0尚未启用表单值捕获", "UNIMPLEMENTED"); return;
            }
            controller.setRestoreScroll(bool(c, "restoreScroll", true));
            c.resolve(controller.settingsJson());
        });
    }

    @PluginMethod
    public void getMediaCapabilities(PluginCall call) {
        onMain(call, c -> {
            JSObject result = new JSObject();
            result.put("ffmpegKitPresent", FfmpegKitReflectiveExecutor.isAvailable());
            result.put("platformRemux", true);
            result.put("singleWorker", true);
            result.put("state", MediaTaskService.lastState);
            result.put("message", MediaTaskService.lastMessage);
            result.put("note", "平台重封装仅兼容双轨；转码需可验证的x264 FFmpeg构建");
            c.resolve(result);
        });
    }

    @PluginMethod
    public void mergeMedia(PluginCall call) {
        onMain(call, c -> {
            try {
                Intent intent = MediaTaskService.mergeIntent(getContext(), c.getString("video", ""),
                    c.getString("audio", ""), c.getString("videoCodec", ""), c.getString("audioCodec", ""),
                    bool(c, "allowTranscode", false));
                ContextCompat.startForegroundService(getContext(), intent);
                JSObject result = new JSObject();
                result.put("jobId", intent.getStringExtra(MediaTaskService.EXTRA_JOB_ID));
                result.put("message", "媒体任务已提交"); c.resolve(result);
            } catch (IllegalArgumentException error) { c.reject(error.getMessage(), "INVALID_MEDIA"); }
        });
    }

    @PluginMethod
    public void cancelMedia(PluginCall call) {
        onMain(call, c -> {
            Intent intent = new Intent(getContext(), MediaTaskService.class);
            intent.setAction(MediaTaskService.ACTION_CANCEL);
            intent.putExtra(MediaTaskService.EXTRA_JOB_ID, c.getString("jobId", ""));
            getContext().startService(intent);
            c.resolve();
        });
    }

    // ---- 网页媒体拷贝（图片 / 视频保存到公共下载目录）----

    /** 当前页嗅探到的媒体候选。 */
    @PluginMethod
    public void getMediaCandidates(PluginCall call) {
        onMain(call, c -> {
            if (!ready(c)) return;
            JSObject result = new JSObject();
            result.put("candidates", controller.mediaCandidatesJson());
            c.resolve(result);
        });
    }

    /** 把一个候选 URL 交给系统下载器保存。对齐 app.js grabber 的保存动作。 */
    @PluginMethod
    public void saveMedia(PluginCall call) {
        onMain(call, c -> {
            if (!ready(c)) return;
            String url = c.getString("url", "");
            if (!MediaDownloader.isHttpUrl(url)) { c.reject("无效的下载地址", "INVALID_URL"); return; }
            String kind = c.getString("kind", "image");
            String name = c.getString("filename", "");
            long id = controller.saveMedia(url, kind, name);
            JSObject result = new JSObject();
            result.put("ok", id >= 0);
            result.put("downloadId", String.valueOf(id));
            c.resolve(result);
        });
    }

    /** 已保存文件列表。 */
    @PluginMethod
    public void listSavedMedia(PluginCall call) {
        onMain(call, c -> {
            if (!ready(c)) return;
            JSObject result = new JSObject();
            result.put("items", controller.savedMediaJson());
            result.put("dir", controller.downloadDir());
            c.resolve(result);
        });
    }

    @PluginMethod
    public void grabberGetConfig(PluginCall call) {
        onMain(call, c -> {
            JSObject result = new JSObject();
            boolean enabled = getContext().getSharedPreferences("stage0", android.content.Context.MODE_PRIVATE)
                .getBoolean("grabberEnabled", true);
            result.put("enabled", enabled);
            result.put("picker", true);
            result.put("dir", controller == null ? "" : controller.downloadDir());
            c.resolve(result);
        });
    }

    @PluginMethod
    public void grabberSetEnabled(PluginCall call) {
        onMain(call, c -> {
            boolean enabled = bool(c, "enabled", true);
            getContext().getSharedPreferences("stage0", android.content.Context.MODE_PRIVATE)
                .edit().putBoolean("grabberEnabled", enabled).apply();
            JSObject result = new JSObject();
            result.put("enabled", enabled);
            c.resolve(result);
        });
    }

    @PluginMethod
    public void grabberSetPicker(PluginCall call) {
        onMain(call, c -> {
            JSObject result = new JSObject();
            result.put("enabled", bool(c, "enabled", true));
            c.resolve(result);
        });
    }

    @PluginMethod
    public void grabberChooseDir(PluginCall call) {
        onMain(call, c -> {
            // 手机端固定用公共 Download/MiniBrowser，不提供目录选择器。
            JSObject result = new JSObject();
            result.put("ok", true);
            result.put("dir", controller == null ? "" : controller.downloadDir());
            c.resolve(result);
        });
    }

    @PluginMethod
    public void grabberResetDir(PluginCall call) {
        // grabberChooseDir 已做主线程调度，这里不再嵌套一层。
        grabberChooseDir(call);
    }

    @PluginMethod
    public void grabberOpenDir(PluginCall call) {
        onMain(call, c -> {
            JSObject result = new JSObject();
            result.put("ok", true);
            result.put("dir", controller == null ? "" : controller.downloadDir());
            c.resolve(result);
        });
    }

    /** 下载项操作：open/reveal/remove。手机端 open 用系统查看器。 */
    @PluginMethod
    public void downloadControl(PluginCall call) {
        onMain(call, c -> {
            String act = c.getString("act", "");
            String path = c.getString("path", "");
            JSObject result = new JSObject();
            result.put("ok", true);
            if ("remove".equals(act) && !path.isEmpty()) {
                try { java.io.File f = new java.io.File(path); if (f.exists()) f.delete(); } catch (Exception ignored) {}
            }
            c.resolve(result);
        });
    }
}
