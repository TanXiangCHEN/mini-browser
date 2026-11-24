package app.minibrowser.stage0;

import android.annotation.SuppressLint;
import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.net.ConnectivityManager;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.os.Build;
import android.os.SystemClock;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.WebMessageCompat;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import com.getcapacitor.JSObject;
import org.json.JSONObject;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Collections;
import java.util.Date;
import java.util.Locale;
import java.util.Set;

/** One content WebView, reused for every tab. UI runs separately in Capacitor's trusted WebView. */
public final class BrowserController {
    public interface EventListener { void onEvent(String name, JSObject data); }
    /** 0.1.11：内容显示态变化回调（起始页 false / 网页 true），驱动原生两态布局。 */
    public interface ContentModeListener { void onMode(boolean webVisible); }
    private ContentModeListener contentModeListener;
    public void setContentModeListener(ContentModeListener l) { this.contentModeListener = l; }

    // 媒体拷贝需要对所有网页嗅探图片/视频，故注入来源放宽到全部站点。
    private static final Set<String> PROBE_ORIGINS = Collections.singleton("*");
    private static final int MAX_MEDIA = 200;
    private final Context context;
    private final FrameLayout container;
    private final EventListener events;
    private final SharedPreferences preferences;
    private final TabStore tabs = new TabStore();
    private final java.util.List<JSONObject> mediaCandidates = new java.util.ArrayList<>();
    private final java.util.Set<String> mediaSeen = new java.util.HashSet<>();
    private WebView webView;
    private String probeScript;
    private int restoreY;
    private String injectionMode = "not-initialized";
    // 0.1.13 拷贝栏自检：由 content_probe.js 的 media 消息回报。
    private volatile int copyBarVersion = 0;
    private volatile boolean copyBarMounted = false;
    private MediaDownloader downloader;
    // app.js 的 Electron 路径一次导航会连续调用 ensure→activate→navigate。
    // 旧实现 ensure(createTab.loadActive) 与 navigate 各 loadUrl 一次 → 同一网页下载两遍。
    private String lastRequestedUrl = "";
    private long lastRequestAt = 0;
    private static final long NAV_DEDUP_MS = 1500;
    // 真实加载状态：门面看门狗超时后查询 navState.loading 判断是否误报。
    // 之前恒返回 false，会让看门狗失去依据。onPageStarted/Failed 置 true，Finished 置 false。
    private volatile boolean pageLoading = false;
    // 诊断版：内容 WebView 的真实事件环形缓冲。真机用户无法抓 logcat，
    // 这里把 loadUrl/pageStarted/pageFinished/ERROR/SSL_ERROR 留在应用内，供诊断面板读取。
    private static final int MAX_DIAG_EVENTS = 60;
    private final java.util.List<JSONObject> diagEvents = Collections.synchronizedList(new java.util.ArrayList<JSONObject>());

    private void diag(String phase, String url, Integer code, String desc) {
        try {
            JSONObject e = new JSONObject();
            e.put("t", new SimpleDateFormat("HH:mm:ss.SSS", Locale.US).format(new Date()));
            e.put("phase", phase);
            e.put("url", url == null ? "" : url);
            if (code != null) e.put("code", code);
            if (desc != null) e.put("desc", desc);
            synchronized (diagEvents) {
                diagEvents.add(e);
                while (diagEvents.size() > MAX_DIAG_EVENTS) diagEvents.remove(0);
            }
        } catch (Exception ignored) { /* 诊断失败绝不影响浏览器 */ }
    }

    public BrowserController(Context context, FrameLayout container, EventListener events) {
        this.context = context;
        this.container = container;
        this.events = events;
        this.preferences = context.getSharedPreferences("stage0", Context.MODE_PRIVATE);
    }

    @SuppressLint("SetJavaScriptEnabled")
    public void attach() {
        webView = new WebView(context);
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setAllowFileAccessFromFileURLs(false);
        settings.setAllowUniversalAccessFromFileURLs(false);
        // 安卓生态适配：大量中文站点仍是 HTTPS 页面混 HTTP 图片/脚本。
        // NEVER_ALLOW 会让主文档加载后子资源全被拦，表现为「一直转圈/页面残缺」；
        // COMPATIBILITY_MODE 让 WebView 自动把 HTTP 子资源升级为 HTTPS，失败才放行原文。
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(true);
        settings.setSupportZoom(true);
        settings.setBuiltInZoomControls(true);
        settings.setDisplayZoomControls(false);
        settings.setLoadsImagesAutomatically(true);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);
        settings.setSupportMultipleWindows(false);
        settings.setMediaPlaybackRequiresUserGesture(true);
        // 去掉 WebView 标记的 wv / Version/4.0，伪装成普通 Chrome Mobile。
        // 大量站点（尤其国内门户/银行/视频）对 ; wv 的 UA 返回降级页或强制跳转，
        // 表现为「一直加载不进正文」。这是安卓 WebView 生态最常见的兼容坑。
        String ua = settings.getUserAgentString();
        if (ua != null) settings.setUserAgentString(ua.replace("; wv", "").replace("Version/4.0 ", ""));
        // 进度兜底：部分站点 onPageFinished 因长连接/流资源迟迟不触发，
        // 进度到 100 时补发一次 loading:false，避免 UI 永久转圈。
        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onProgressChanged(WebView view, int newProgress) {
                if (newProgress >= 100 && pageLoading) {
                    pageLoading = false;
                    diag("progress100", view.getUrl(), null, null);
                    emitLoading(false, view.getUrl());
                }
            }
        });
        webView.setWebViewClient(new ContentClient());
        downloader = new MediaDownloader(context, this::emit);
        container.addView(webView, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        try {
            probeScript = readAsset("public/native/content_probe.js");
            installProbe();
        } catch (IOException error) {
            injectionMode = "asset-error";
            emit("injectionStatus", status(injectionMode, error.getMessage()));
        }
        // 冷启动不再主动请求外部站点：手机流量/弱网下这一发会拖慢首屏，
        // 起始页由 app.js 本地渲染，内容层留空即可。
        if (tabs.size() == 0) tabs.createTab("about:blank", true);
        loadActive(false);
    }

    private void installProbe() {
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            WebViewCompat.addDocumentStartJavaScript(webView, probeScript, PROBE_ORIGINS);
            injectionMode = "document-start";
        } else {
            injectionMode = "page-started-fallback";
        }
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.addWebMessageListener(webView, "miniBrowserContent", PROBE_ORIGINS,
                (WebView view, WebMessageCompat message, Uri origin, boolean mainFrame, JavaScriptReplyProxy reply) -> {
                    String data = message.getData();
                    if (data == null || data.length() > 16384) return;
                    try {
                        JSONObject msg = new JSONObject(data);
                        String type = msg.optString("type", "");
                        if ("media".equals(type)) {
                            cacheMediaBatch(msg, origin);
                            return;
                        }
                        if ("save".equals(type)) {
                            // 0.1.16 拷贝栏：点保存 / 拖放投放 → 带 Referer 的自建下载器。
                            // 这里不碰 WebView，只入队后台下载；Toast 用 webView.post 回主线程。
                            String url = msg.optString("url", "");
                            String name = msg.optString("name", "");
                            String kind = msg.optString("kind", "image");
                            if (!MediaDownloader.isHttpUrl(url)) {
                                final String bad = "该地址是临时地址（blob/data），无法直接保存，请点列表里的其他候选";
                                webView.post(() -> {
                                    try { android.widget.Toast.makeText(context, bad, android.widget.Toast.LENGTH_LONG).show(); } catch (Throwable ignored) {}
                                });
                                return;
                            }
                            // Referer 用探针上报的当前内容页地址（防盗链关键），并带上同页其他候选供失败重试。
                            String referer = msg.optString("page", "");
                            if (!MediaDownloader.isHttpUrl(referer)) referer = lastRequestedUrl;
                            java.util.List<String> alternates = new java.util.ArrayList<>();
                            synchronized (mediaCandidates) {
                                for (JSONObject item : mediaCandidates) {
                                    String alt = item.optString("url", "");
                                    if (MediaDownloader.isHttpUrl(alt) && !alt.equals(url)) alternates.add(alt);
                                }
                            }
                            final long id = saveMedia(url, kind, name, referer, alternates);
                            final String label = id >= 0 ? ("开始拷贝：" + (name.isEmpty() ? url : name)) : "拷贝失败，请重试";
                            webView.post(() -> {
                                try {
                                    android.widget.Toast.makeText(context, label, android.widget.Toast.LENGTH_SHORT).show();
                                } catch (Throwable ignored) {}
                            });
                            return;
                        }
                    } catch (Exception ignored) {}
                    // Other probe messages remain telemetry only; no native capability exposed.
                    JSObject payload = new JSObject();
                    payload.put("origin", origin == null ? "" : origin.toString());
                    payload.put("mainFrame", mainFrame);
                    payload.put("message", data);
                    emit("contentProbe", payload);
                });
        } else {
          injectionMode += ";message-listener-unavailable";
        }
        emit("injectionStatus", status(injectionMode, "全站图片/视频候选嗅探；真机行为待验证"));
    }

    private JSObject status(String mode, String message) {
        JSObject value = new JSObject();
        value.put("mode", mode);
        value.put("message", message);
        return value;
    }

    /**
     * 批量缓存页面嗅探到的候选。新的 content_probe.js 每页只发一条 items 消息，
     * 避免旧版逐条 postMessage 造成的上百次桥调用与 UI 重渲染。
     * 同时兼容旧版单条 {url,kind} 消息。
     */
    private void cacheMediaBatch(JSONObject msg, Uri origin) {
        // 0.1.13 自检：页面探针把拷贝栏版本 / 是否挂载随 media 消息回报，
        // 原生记录后写进诊断，真机一眼能看出拷贝栏到底注没注入成功。
        copyBarVersion = msg.optInt("bar", 0);
        copyBarMounted = msg.optBoolean("barMounted", false);
        org.json.JSONArray items = msg.optJSONArray("items");
        if (items == null) {
            JSONObject one = new JSONObject();
            try {
                one.put("url", msg.optString("url", ""));
                one.put("kind", msg.optString("kind", "image"));
            } catch (Exception ignored) { return; }
            items = new org.json.JSONArray();
            items.put(one);
        }
        String pageUrl = msg.optString("page", origin == null ? "" : origin.toString());
        for (int i = 0; i < items.length(); i++) {
            JSONObject entry = items.optJSONObject(i);
            if (entry == null) continue;
            String url = entry.optString("url", "");
            if (!MediaDownloader.isHttpUrl(url) || mediaSeen.contains(url) || mediaCandidates.size() >= MAX_MEDIA) continue;
            mediaSeen.add(url);
            String kind = "video".equals(entry.optString("kind", "")) ? "video" : "image";
            String filename = safeFilename(url);
            JSONObject item = new JSONObject();
            try {
                item.put("url", url);
                item.put("kind", kind);
                item.put("pageUrl", pageUrl);
                item.put("filename", filename);
            } catch (Exception ignored) { continue; }
            mediaCandidates.add(item);
            JSObject event = new JSObject();
            event.put("id", "cand-" + mediaCandidates.size());
            event.put("url", url);
            event.put("kind", kind);
            event.put("filename", filename);
            event.put("pageUrl", pageUrl);
            event.put("host", hostOf(url));
            event.put("state", "candidate");
            event.put("phase", "candidate");
            event.put("synthetic", true);
            event.put("note", "页面候选（点保存即拷贝）");
            emit("grabberItem", event);
        }
    }

    private static String safeFilename(String url) {
        String seg = Uri.parse(url).getLastPathSegment();
        if (seg == null || seg.isEmpty()) return "media";
        int q = seg.indexOf('?');
        if (q > 0) seg = seg.substring(0, q);
        return seg.length() > 100 ? seg.substring(0, 100) : seg;
    }

    private static String hostOf(String url) {
        try { return Uri.parse(url).getHost(); } catch (Exception e) { return ""; }
    }

    public void clearMediaCandidates() { mediaCandidates.clear(); mediaSeen.clear(); }

    /** 供插件：当前页候选列表（JSArray of {url,kind,pageUrl,filename}）。 */
    public com.getcapacitor.JSArray mediaCandidatesJson() {
        com.getcapacitor.JSArray array = new com.getcapacitor.JSArray();
        for (JSONObject item : mediaCandidates) array.put(item);
        return array;
    }

    /** 供插件：把一个候选 URL 交给系统下载器保存。 */
    public long saveMedia(String url, String kind, String name) {
        return saveMedia(url, kind, name, "", null);
    }

    public long saveMedia(String url, String kind, String name, String referer, java.util.List<String> alternates) {
        if (downloader == null) return -1;
        return downloader.save(url, kind, name, referer, alternates);
    }

    /** 供插件：已保存文件列表 / 保存目录。 */
    public com.getcapacitor.JSArray savedMediaJson() { return downloader == null ? new com.getcapacitor.JSArray() : downloader.listSaved(); }
    public String downloadDir() { return downloader == null ? "" : downloader.publicDirPath(); }

    public TabState createTab(String input, boolean activate) {
        return createTab(input, activate, null);
    }

    /** 阶段1参数对齐：externalId 沿用 UI 侧 tabId，幂等复用。 */
    public TabState createTab(String input, boolean activate, String externalId) {
        String url = UrlPolicy.normalize(input);
        saveCurrentViewState();
        TabState created = tabs.createTab(url, activate, externalId);
        if (activate) {
            loadActive(false);
            // ensure 已经加载过该 URL，标记它，让紧随其后的 navigate 命中去重
            lastRequestedUrl = url;
            lastRequestAt = SystemClock.elapsedRealtime();
        }
        emitTabs("已新建标签");
        return created;
    }

    public TabState switchTab(String id) {
        // 阶段1参数对齐：空 id = 回起始页（app.js:1643 activate(null, bounds)），
        // 隐藏内容 WebView，不查 TabStore（否则 UNKNOWN_TAB）。
        if (id == null || id.isEmpty()) {
            saveCurrentViewState();
            showContentViews(false);
            return tabs.active();
        }
        if (id.equals(tabs.active().id)) return tabs.active();
        saveCurrentViewState();
        TabState selected = tabs.switchTab(id);
        loadActive(true);
        showContentViews(true);
        emitTabs("已切换标签，页面按方案重新加载");
        return selected;
    }

    /** 起始页时隐藏内容 WebView，页面标签时显示；0.1.11 同步通知原生切换两态布局。 */
    private void showContentViews(boolean visible) {
        if (webView == null) return;
        webView.setVisibility(visible ? android.view.View.VISIBLE : android.view.View.GONE);
        if (contentModeListener != null) {
            try { contentModeListener.onMode(visible); }
            catch (Throwable ignored) { /* 布局回调失败不应影响内容加载 */ }
        }
    }

    public TabState closeTab(String id) {
        boolean closingActive = id.equals(tabs.active().id);
        saveCurrentViewState();
        TabState active = tabs.closeTab(id);
        if (closingActive) loadActive(true);
        emitTabs("已关闭标签");
        return active;
    }

    /** 导航去重：ensure 刚 loadUrl 过的地址，紧随其后的 navigate 不再重复下载整页。 */
    private void loadUrlOnce(String url) {
        long now = SystemClock.elapsedRealtime();
        if (url.equals(lastRequestedUrl) && now - lastRequestAt < NAV_DEDUP_MS) {
            diag("loadUrl-dedup", url, null, null);
            return;
        }
        lastRequestedUrl = url;
        lastRequestAt = now;
        pageLoading = true;
        diag("loadUrl", url, null, null);
        webView.loadUrl(url);
    }

    public void navigate(String input) {
        String url = UrlPolicy.normalize(input);
        tabs.updateActive(url, null, 0);
        showContentViews(true);
        loadUrlOnce(url);
        emitTabs("正在打开 " + url);
    }

    public boolean goBack() {
        saveCurrentViewState();
        if (!webView.canGoBack()) return false;
        webView.goBack();
        return true;
    }

    public boolean goForward() {
        saveCurrentViewState();
        if (!webView.canGoForward()) return false;
        webView.goForward();
        return true;
    }

    public void reload() { saveCurrentViewState(); webView.reload(); }

    public JSObject tabsJson() {
        JSObject result = new JSObject();
        com.getcapacitor.JSArray array = new com.getcapacitor.JSArray();
        for (TabState tab : tabs.snapshot()) {
            JSObject item = new JSObject();
            item.put("id", tab.id);
            item.put("url", tab.url);
            item.put("title", tab.title);
            item.put("scrollY", tab.scrollY);
            array.put(item);
        }
        result.put("tabs", array);
        result.put("activeId", tabs.active().id);
        return result;
    }

    /**
     * 阶段1：对齐 Electron nav:state 返回 {canGoBack,canGoForward,loading,url}。
     * app.js:1721 依赖 canGoBack/canGoForward 决定导航按钮可用状态。
     */
    public JSObject navStateJson(String tabId) {
        JSObject result = new JSObject();
        if (tabId == null || tabId.isEmpty() || !tabId.equals(tabs.active().id)) {
            result.put("canGoBack", false);
            result.put("canGoForward", false);
            result.put("loading", false);
            result.put("url", "");
            return result;
        }
        result.put("canGoBack", webView != null && webView.canGoBack());
        result.put("canGoForward", webView != null && webView.canGoForward());
        result.put("loading", pageLoading);
        result.put("url", webView == null ? "" : String.valueOf(webView.getUrl()));
        return result;
    }

    /**
     * 诊断版：一次性导出真机环境 + 内容 WebView 事件缓冲。
     * 只读取状态，不改变任何导航行为。
     */
    public JSObject diagnosticsJson() {
        JSObject out = new JSObject();
        try {
            PackageManager pm = context.getPackageManager();
            PackageInfo pi = pm.getPackageInfo(context.getPackageName(), 0);
            out.put("appVersion", pi.versionName);
            out.put("appVersionCode", Build.VERSION.SDK_INT >= Build.VERSION_CODES.P ? pi.getLongVersionCode() : pi.versionCode);
        } catch (Exception e) {
            out.put("appVersion", "unknown");
            out.put("appVersionCode", -1);
        }
        out.put("androidSdk", Build.VERSION.SDK_INT);
        out.put("androidRelease", Build.VERSION.RELEASE);
        out.put("device", Build.MANUFACTURER + " " + Build.MODEL);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            PackageInfo wp = WebView.getCurrentWebViewPackage();
            if (wp != null) {
                out.put("webviewPackage", wp.packageName);
                out.put("webviewVersion", wp.versionName);
                out.put("webviewVersionCode", wp.versionCode);
            } else {
                out.put("webviewPackage", "NONE");
            }
        } else {
            out.put("webviewPackage", "PRE_API26");
        }

        String network = "UNKNOWN";
        boolean online = false;
        try {
            ConnectivityManager cm = (ConnectivityManager) context.getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm != null) {
                android.net.Network active = cm.getActiveNetwork();
                NetworkCapabilities caps = active == null ? null : cm.getNetworkCapabilities(active);
                if (caps == null) {
                    network = "NONE";
                } else {
                    online = caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                        && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED);
                    if (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) network = "WIFI";
                    else if (caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)) network = "CELLULAR";
                    else if (caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)) network = "ETHERNET";
                    else network = "OTHER";
                }
            }
        } catch (Exception ignored) { network = "ERROR"; }
        out.put("network", network);
        out.put("online", online);

        if (webView != null) {
            WebSettings s = webView.getSettings();
            out.put("ua", s.getUserAgentString());
            out.put("mixedContentMode", s.getMixedContentMode());
            out.put("cacheMode", s.getCacheMode());
            out.put("activeUrl", String.valueOf(webView.getUrl()));
            out.put("title", String.valueOf(webView.getTitle()));
        } else {
            out.put("ua", "");
            out.put("activeUrl", "");
        }
        out.put("injectionMode", injectionMode);
        out.put("pageLoading", pageLoading);
        // 0.1.13 拷贝栏自检：0 表示页面探针还没回报（可能不是本版探针 / 页面未加载完）。
        out.put("copyBarVersion", copyBarVersion);
        out.put("copyBarMounted", copyBarMounted);
        out.put("mediaCandidates", mediaCandidates.size());
        // 0.1.16 拷贝失败诊断：保存计数 + 最近一次失败原因（空文件/HTML 错误页会在这里现形）。
        if (downloader != null) {
            out.put("saveOk", downloader.okCount());
            out.put("saveFail", downloader.failCount());
            out.put("saveLastCode", downloader.lastCode());
            out.put("saveLastError", downloader.lastError().isEmpty() ? "(无)" : downloader.lastError());
        } else {
            out.put("saveOk", 0);
            out.put("saveFail", 0);
            out.put("saveLastCode", "");
            out.put("saveLastError", "(下载器未初始化)");
        }

        com.getcapacitor.JSArray events = new com.getcapacitor.JSArray();
        synchronized (diagEvents) { for (JSONObject e : diagEvents) events.put(e); }
        out.put("events", events);
        return out;
    }

    /**
     * 诊断版：从原生网络栈探测站点可达性（不走 WebView 内核）。
     * 用于区分「手机没网 / DNS 失败」与「仅 WebView 渲染层失败」。
     */
    public JSObject probeUrl(String url) {
        JSObject out = new JSObject();
        long started = SystemClock.elapsedRealtime();
        HttpURLConnection conn = null;
        try {
            URL target = new URL(url);
            conn = (HttpURLConnection) target.openConnection();
            conn.setConnectTimeout(7000);
            conn.setReadTimeout(7000);
            conn.setRequestMethod("GET");
            conn.setInstanceFollowRedirects(true);
            conn.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36");
            int status = conn.getResponseCode();
            out.put("ok", true);
            out.put("status", status);
            diag("probeUrl", url, status, "HTTP");
        } catch (Exception e) {
            out.put("ok", false);
            out.put("status", -1);
            out.put("error", String.valueOf(e.getMessage()));
            diag("probeUrl-FAIL", url, -1, String.valueOf(e.getMessage()));
        } finally {
            if (conn != null) conn.disconnect();
            out.put("ms", SystemClock.elapsedRealtime() - started);
        }
        return out;
    }

    public JSObject settingsJson() {
        JSObject result = new JSObject();
        result.put("restoreScroll", preferences.getBoolean("restoreScroll", true));
        result.put("captureForms", false);
        result.put("singleContentWebView", true);
        result.put("injectionMode", injectionMode);
        result.put("note", "阶段1：121 通道门面已接入；表单捕获与原抓取器尚未实现");
        return result;
    }

    public void setRestoreScroll(boolean enabled) { preferences.edit().putBoolean("restoreScroll", enabled).apply(); }

    private void loadActive(boolean restore) {
        TabState active = tabs.active();
        restoreY = restore && preferences.getBoolean("restoreScroll", true) ? active.scrollY : 0;
        showContentViews(true); // 从起始页恢复标签时确保内容可见
        lastRequestedUrl = ""; // 标签切换必须真加载，不能被导航去重吞掉
        webView.loadUrl(active.url);
    }

    private void saveCurrentViewState() {
        if (webView == null || tabs.size() == 0) return;
        tabs.updateActive(webView.getUrl(), webView.getTitle(), webView.getScrollY());
    }

    private void emitTabs(String message) {
        JSObject event = tabsJson();
        TabState active = tabs.active();
        event.put("url", active.url);
        event.put("message", message);
        emitTab("tabChanged", event);
    }

    /** app.js 的原生事件都带 tabId；缺了它 UI 会忽略事件，看起来像页面没打开。 */
    private void emitTab(String name, JSObject data) {
        JSObject payload = data == null ? new JSObject() : data;
        TabState active = tabs.active();
        if (active != null) payload.put("tabId", active.id);
        emit(name, payload);
    }

    private void emitLoading(boolean loading, String url) {
        JSObject event = new JSObject();
        event.put("loading", loading);
        event.put("url", url == null ? "" : url);
        emitTab("loading", event);
    }

    private void emitTitle(String title) {
        JSObject event = new JSObject();
        event.put("title", title == null ? "" : title);
        emitTab("title", event);
    }

    private void emitUrlChanged(String url) {
        JSObject event = new JSObject();
        event.put("url", url == null ? "" : url);
        emitTab("urlChanged", event);
    }

    private void emitFail(WebResourceError error, String url) {
        emitFail(error.getErrorCode(), String.valueOf(error.getDescription()), url);
    }

    /** 统一失败出口：explain 必须是 {title,detail} 对象，app.js 的 showFallback 读 explain.detail。 */
    private void emitFail(int code, String desc, String url) {
        pageLoading = false;
        JSObject event = new JSObject();
        event.put("code", code);
        event.put("desc", desc == null ? "" : desc);
        event.put("url", url == null ? "" : url);
        JSObject explain = new JSObject();
        explain.put("title", "页面加载失败");
        explain.put("detail", "Android WebView 主文档加载失败：" + (desc == null ? "未知原因" : desc));
        event.put("explain", explain);
        emitTab("fail", event);
    }

    private void emit(String name, JSObject data) { events.onEvent(name, data); }

    private String readAsset(String path) throws IOException {
        try (InputStream input = context.getAssets().open(path); ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[8192];
            int count;
            while ((count = input.read(buffer)) >= 0) output.write(buffer, 0, count);
            return new String(output.toByteArray(), StandardCharsets.UTF_8);
        }
    }

    public void destroy() {
        if (downloader != null) { downloader.shutdown(); downloader = null; }
        clearMediaCandidates();
        if (webView == null) return;
        saveCurrentViewState();
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.removeWebMessageListener(webView, "miniBrowserContent");
        }
        container.removeView(webView);
        webView.destroy();
        webView = null;
    }

    private final class ContentClient extends WebViewClient {
        /**
         * 0.1.9：拦截非 http(s) 协议。百度等站点会用 baiduboxapp://、intent:// 等
         * 私有 scheme 尝试唤起原生 App；WebView 无法加载它们，会抛
         * net::ERR_UNKNOWN_URL_SCHEME（-10）并显示失败卡片，误导成「网页打不开」。
         * 这里一律吞掉（不加载也不报错），http(s) 照常交给 WebView。
         */
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            android.net.Uri uri = request == null ? null : request.getUrl();
            if (uri == null || uri.getScheme() == null) return true;
            String scheme = uri.getScheme().toLowerCase(java.util.Locale.US);
            if ("http".equals(scheme) || "https".equals(scheme)) return false;
            return true;
        }

        // API 23 兼容重载（API 24+ 系统走上面的 WebResourceRequest 版本）。
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, String url) {
            if (url == null) return true;
            String lower = url.toLowerCase(java.util.Locale.US);
            return !(lower.startsWith("http://") || lower.startsWith("https://"));
        }

        @Override
        public void onPageStarted(WebView view, String url, Bitmap favicon) {
            pageLoading = true;
            diag("pageStarted", url, null, null);
            emitLoading(true, url);
            if ("page-started-fallback".equals(injectionMode) && url != null && url.startsWith("https://")) {
                view.evaluateJavascript(probeScript, null);
            }
        }

        @Override
        public void doUpdateVisitedHistory(WebView view, String url, boolean isReload) {
            tabs.updateActive(url, null, null);
            emitUrlChanged(url);
            emitTabs("地址已更新");
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            pageLoading = false;
            diag("pageFinished", url, null, view.getTitle());
            tabs.updateActive(url, view.getTitle(), view.getScrollY());
            emitTitle(view.getTitle());
            emitUrlChanged(url);
            if (restoreY > 0) {
                final int y = restoreY;
                view.postDelayed(() -> {
                    view.setScrollY(y);
                    view.evaluateJavascript("window.scrollTo(0," + y + ")", null);
                }, 120);
                restoreY = 0;
            }
            emitLoading(false, url);
            emitTabs("页面加载完成");
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (request.isForMainFrame()) {
                String url = request.getUrl() == null ? "" : request.getUrl().toString();
                pageLoading = false;
                diag("ERROR", url, error.getErrorCode(), String.valueOf(error.getDescription()));
                emitLoading(false, url);
                emitFail(error, url);
                emitTabs("页面加载失败：" + error.getDescription());
            }
        }

        /** 证书错误在 Android 上很常见（系统时间不对、公共 WiFi 劫持、旧站点链），
         *  不处理时 WebView 直接白屏且无 onReceivedError，用户只看到转圈。这里明确报错。 */
        @Override
        public void onReceivedSslError(WebView view, android.webkit.SslErrorHandler handler, android.net.http.SslError error) {
            handler.cancel();
            pageLoading = false;
            String url = error.getUrl() == null ? "" : error.getUrl();
            diag("SSL_ERROR", url, -11, "primaryError=" + error.getPrimaryError());
            emitLoading(false, url);
            emitFail(-11, "HTTPS 证书校验失败（" + error.getPrimaryError() + "）", url);
            emitTabs("证书校验失败");
        }
    }
}
