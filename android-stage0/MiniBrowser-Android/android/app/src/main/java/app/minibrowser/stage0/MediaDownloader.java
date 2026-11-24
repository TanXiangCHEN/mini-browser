package app.minibrowser.stage0;

import android.content.ContentValues;
import android.content.Context;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.text.TextUtils;
import android.webkit.CookieManager;
import android.webkit.MimeTypeMap;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;

/**
 * 0.1.16：媒体拷贝从系统 DownloadManager 改为自带 HTTP 下载器。
 *
 * 旧实现的两个致命缺陷（真机「空文件 / 假图片」）：
 *  1) DownloadManager 不能设置 Referer / Cookie，防盗链站点返回 200 + HTML 错误页或 0 字节；
 *  2) status == STATUS_SUCCESSFUL 就标记 completed，不校验内容，HTML / 空响应被当成图片落盘。
 *
 * 新实现对齐桌面版 grabber 的稳健性处理：
 *  - HttpURLConnection 带页面 Referer、UA、Cookie，自动跟随重定向；
 *  - 下载到私有临时文件，按文件头魔数分类，empty / html / json / playlist 一律判失败；
 *  - 成功后按尺寸与魔数补正扩展名，写入公共 Download/MiniBrowser（MediaStore / File）；
 *  - 失败原因分类（blocked/expired/limited/server/notmedia/empty/timeout/network/playlist/storage）
 *    回报到 grabberItem 与诊断报告，并自动尝试同页其他候选；
 *  - 全程后台线程执行，事件回调线程安全。
 */
public final class MediaDownloader {
    public interface Events { void emit(String name, JSObject data); }

    private static final String DIR = "MiniBrowser";
    private static final int CONNECT_TIMEOUT = 15000;
    private static final int READ_TIMEOUT = 30000;
    private static final long MAX_BYTES = 512L * 1024 * 1024;
    private static final int MAX_ATTEMPTS = 3;
    private static final int HEAD_LIMIT = 4096;

    private final Context context;
    private final Events events;
    private final ExecutorService pool = Executors.newSingleThreadExecutor();
    private final AtomicLong nextId = new AtomicLong(1);
    private final AtomicInteger okCount = new AtomicInteger();
    private final AtomicInteger failCount = new AtomicInteger();
    private volatile String lastError = "";
    private volatile String lastCode = "";

    public MediaDownloader(Context context, Events events) {
        this.context = context.getApplicationContext();
        this.events = events;
    }

    /** 只接受 http/https，防 file/content/blob/data 等危险或不可直接下载的 scheme。 */
    public static boolean isHttpUrl(String url) {
        if (TextUtils.isEmpty(url)) return false;
        String lower = url.toLowerCase(Locale.ROOT);
        return lower.startsWith("http://") || lower.startsWith("https://");
    }

    /** 诊断用：最近一次失败原因与成功/失败次数。 */
    public String lastError() { return lastError; }
    public String lastCode() { return lastCode; }
    public int okCount() { return okCount.get(); }
    public int failCount() { return failCount.get(); }

    /**
     * 入队一次拷贝。referer 为内容页 URL（防盗链关键），alternates 为同页其他候选，
     * 主候选失败且属于可重试原因时自动尝试，最多 MAX_ATTEMPTS 个。
     */
    public long save(String url, String kind, String nameHint, String referer, List<String> alternates) {
        if (!isHttpUrl(url)) {
            remember("unsupported", "地址不是 http(s)，可能是 blob:/data: 临时地址，请换候选");
            return -1;
        }
        final long id = nextId.getAndIncrement();
        final String name = fixExt(safeName(nameHint, url, kind), kind);
        final String ua = defaultUserAgent();
        final String cookie = safeCookie(url);
        final List<String> urls = new ArrayList<>();
        urls.add(url);
        if (alternates != null) {
            Set<String> seen = new LinkedHashSet<>();
            seen.add(url);
            for (String a : alternates) {
                if (isHttpUrl(a) && seen.add(a) && urls.size() < MAX_ATTEMPTS) urls.add(a);
            }
        }
        JSObject start = new JSObject();
        start.put("id", String.valueOf(id));
        start.put("filename", name);
        start.put("url", url);
        start.put("kind", safeKind(kind));
        start.put("pageUrl", referer == null ? "" : referer);
        start.put("host", hostOf(url));
        start.put("state", "starting");
        start.put("phase", "start");
        start.put("synthetic", true);
        start.put("note", "正在拷贝…");
        events.emit("grabberItem", start);

        pool.execute(() -> run(id, urls, safeKind(kind), name, referer, ua, cookie));
        return id;
    }

    /** 兼容旧调用点（IPC / 无 Referer 场景）。 */
    public long save(String url, String kind, String nameHint) {
        return save(url, kind, nameHint, null, null);
    }

    private void run(long id, List<String> urls, String kind, String name,
                     String referer, String ua, String cookie) {
        Result last = null;
        for (int i = 0; i < urls.size(); i++) {
            last = attempt(urls.get(i), kind, name, referer, ua, cookie);
            if (last.ok) {
                okCount.incrementAndGet();
                lastError = "";
                lastCode = "";
                emitDone(id, urls.get(i), kind, name, last);
                return;
            }
            remember(last.code, last.note);
            if (i < urls.size() - 1) emitRetry(id, i + 1, last.note);
        }
        failCount.incrementAndGet();
        emitFail(id, urls.get(0), kind, name, last == null ? new Result() : last);
    }

    private Result attempt(String url, String kind, String name, String referer, String ua, String cookie) {
        HttpURLConnection conn = null;
        File tmp = new File(context.getCacheDir(), "mbgrab-" + Thread.currentThread().getId() + ".tmp");
        try {
            conn = (HttpURLConnection) new URL(url).openConnection();
            conn.setInstanceFollowRedirects(true);
            conn.setConnectTimeout(CONNECT_TIMEOUT);
            conn.setReadTimeout(READ_TIMEOUT);
            conn.setRequestMethod("GET");
            conn.setRequestProperty("User-Agent", ua);
            conn.setRequestProperty("Accept", "image/avif,image/webp,image/apng,image/*,video/*,*/*;q=0.8");
            if (!TextUtils.isEmpty(referer)) conn.setRequestProperty("Referer", referer);
            if (!TextUtils.isEmpty(cookie)) conn.setRequestProperty("Cookie", cookie);

            int code = conn.getResponseCode();
            if (code < 200 || code >= 300) return fail(classifyHttp(code), httpNote(code, conn.getResponseMessage()));

            String ctype = conn.getContentType();
            long total = 0;
            try (InputStream in = conn.getInputStream(); FileOutputStream out = new FileOutputStream(tmp)) {
                byte[] buf = new byte[8192];
                int n;
                while ((n = in.read(buf)) != -1) {
                    total += n;
                    if (total > MAX_BYTES) return fail("toolarge", "文件超过 512MB，请用外部工具下载");
                    out.write(buf, 0, n);
                }
                out.flush();
            }
            if (total <= 0) return fail("empty", "服务器返回空内容（0 字节）");

            byte[] head = readHead(tmp);
            String magic = classify(head);
            if ("empty".equals(magic)) return fail("empty", "下载到的文件为空");
            if ("html".equals(magic) || "json".equals(magic))
                return fail("notmedia", "返回的是网页/JSON，不是媒体（可能需登录或防盗链拦截）");
            if ("playlist".equals(magic))
                return fail("playlist", "分片流媒体（m3u8/MPD），暂不支持整片合并，请换直链候选");
            if ("image".equals(magic) && "video".equals(kind))
                return fail("notmedia", "返回的是图片，不是视频，请换候选");
            if ("video".equals(magic) && "image".equals(kind)) {
                // 站点把视频当封面返回时仍保存，避免误杀；只是标注类型。
            }
            if ("unknown".equals(magic)) {
                String ct = ctype == null ? "" : ctype.toLowerCase(Locale.ROOT);
                boolean plausible = ct.startsWith("image/") || ct.startsWith("video/")
                        || ct.startsWith("application/octet-stream") || ct.startsWith("binary/");
                if (!plausible) return fail("notmedia", "无法识别的媒体格式（Content-Type: " + (ctype == null ? "未知" : ctype) + "）");
                if (total < 1024) return fail("empty", "文件内容过小且格式未知");
            }

            String actualName = nameForMagic(name, magic, ctype);
            String mime = mimeForMagic(magic, ctype, kind);
            String path = publish(tmp, actualName, mime);
            if (TextUtils.isEmpty(path)) return fail("storage", "无法写入 Download/MiniBrowser，请检查存储权限或空间");
            Result r = new Result();
            r.ok = true;
            r.path = path;
            r.size = total;
            r.magic = magic;
            r.mime = mime;
            r.code = "ok";
            r.note = "已保存 · " + humanSize(total) + " · " + magic;
            return r;
        } catch (SocketTimeoutException e) {
            return fail("timeout", "连接超时，网络较慢或站点限制");
        } catch (UnknownHostException e) {
            return fail("network", "无法解析域名，请检查网络");
        } catch (IOException e) {
            String m = e.getMessage() == null ? "" : e.getMessage().toLowerCase(Locale.ROOT);
            if (m.contains("redirect")) return fail("network", "重定向次数过多或跳转失败");
            return fail("network", "网络错误：" + (e.getMessage() == null ? "未知" : e.getMessage()));
        } catch (Throwable t) {
            return fail("unknown", "未知错误：" + (t.getMessage() == null ? t.getClass().getSimpleName() : t.getMessage()));
        } finally {
            if (conn != null) conn.disconnect();
            try { if (tmp.exists() && !tmp.delete()) tmp.deleteOnExit(); } catch (Throwable ignored) {}
        }
    }

    private static Result fail(String code, String note) {
        Result r = new Result();
        r.ok = false;
        r.code = code;
        r.note = note;
        return r;
    }

    private void remember(String code, String note) {
        lastCode = code == null ? "" : code;
        lastError = (code == null ? "" : "[" + code + "] ") + (note == null ? "" : note);
    }

    private static String classifyHttp(int code) {
        if (code == 401 || code == 403) return "blocked";
        if (code == 404 || code == 410) return "expired";
        if (code == 429) return "limited";
        if (code >= 500) return "server";
        if (code >= 400) return "blocked";
        return "http";
    }

    private static String httpNote(int code, String msg) {
        String tail = TextUtils.isEmpty(msg) ? "" : " " + msg;
        if (code == 401 || code == 403) return "站点拒绝访问（HTTP " + code + "，可能需要登录或防盗链）" + tail;
        if (code == 404 || code == 410) return "资源已失效（HTTP " + code + "）" + tail;
        if (code == 429) return "请求过于频繁（HTTP 429），请稍后重试" + tail;
        if (code >= 500) return "服务器错误（HTTP " + code + "）" + tail;
        return "HTTP " + code + tail;
    }

    /** 按文件头识别真实类型；逻辑对齐桌面端 stream.mjs 的 classifyMediaBuffer。 */
    static String classify(byte[] h) {
        if (h == null || h.length == 0) return "empty";
        if (h.length >= 3 && (h[0] & 0xff) == 0xff && (h[1] & 0xff) == 0xd8 && (h[2] & 0xff) == 0xff) return "image";
        if (h.length >= 8 && (h[0] & 0xff) == 0x89 && h[1] == 'P' && h[2] == 'N' && h[3] == 'G') return "image";
        if (h.length >= 4 && h[0] == 'G' && h[1] == 'I' && h[2] == 'F' && h[3] == '8') return "image";
        if (h.length >= 12 && h[0] == 'R' && h[1] == 'I' && h[2] == 'F' && h[3] == 'F'
                && h[8] == 'W' && h[9] == 'E' && h[10] == 'B' && h[11] == 'P') return "image";
        if (h.length >= 2 && h[0] == 'B' && h[1] == 'M') return "image";
        if (h.length >= 189 && (h[0] & 0xff) == 0x47 && (h[188] & 0xff) == 0x47) return "video";
        if (h.length >= 12 && h[4] == 'f' && h[5] == 't' && h[6] == 'y' && h[7] == 'p') return "video";
        if (h.length >= 4 && (h[0] & 0xff) == 0x1a && (h[1] & 0xff) == 0x45
                && (h[2] & 0xff) == 0xdf && (h[3] & 0xff) == 0xa3) return "video";
        String s = new String(h, 0, Math.min(128, h.length), StandardCharsets.ISO_8859_1)
                .replace("\uFEFF", "").trim().toLowerCase(Locale.ROOT);
        if (s.startsWith("#extm3u") || s.startsWith("<?xml") || s.startsWith("<mpd")) return "playlist";
        if (s.startsWith("<!doctype") || s.startsWith("<html") || s.startsWith("<body") || s.contains("<html")) return "html";
        if (s.startsWith("{") || s.startsWith("[")) return "json";
        return "unknown";
    }

    private static byte[] readHead(File f) throws IOException {
        try (InputStream in = new FileInputStream(f)) {
            byte[] b = new byte[HEAD_LIMIT];
            int n = in.read(b);
            if (n <= 0) return new byte[0];
            byte[] out = new byte[n];
            System.arraycopy(b, 0, out, 0, n);
            return out;
        }
    }

    /** 写公共 Download/MiniBrowser：API29+ 用 MediaStore，低版本用 File。 */
    private String publish(File tmp, String name, String mime) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ContentValues v = new ContentValues();
            v.put(MediaStore.Downloads.DISPLAY_NAME, name);
            v.put(MediaStore.Downloads.MIME_TYPE, mime);
            v.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/" + DIR);
            v.put(MediaStore.Downloads.IS_PENDING, 1);
            Uri uri;
            try {
                uri = context.getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
            } catch (Throwable t) { return null; }
            if (uri == null) return null;
            try (InputStream in = new FileInputStream(tmp); OutputStream out = context.getContentResolver().openOutputStream(uri)) {
                if (out == null) throw new IOException("openOutputStream null");
                copy(in, out);
            } catch (Throwable t) {
                try { context.getContentResolver().delete(uri, null, null); } catch (Throwable ignored) {}
                return null;
            }
            try {
                ContentValues done = new ContentValues();
                done.put(MediaStore.Downloads.IS_PENDING, 0);
                done.put(MediaStore.Downloads.SIZE, tmp.length());
                context.getContentResolver().update(uri, done, null, null);
            } catch (Throwable ignored) {}
            return uri.toString();
        }
        File dir = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), DIR);
        if (!dir.exists() && !dir.mkdirs()) return null;
        File dest = uniqueFile(new File(dir, name));
        try (InputStream in = new FileInputStream(tmp); OutputStream out = new FileOutputStream(dest)) {
            copy(in, out);
            return dest.getAbsolutePath();
        } catch (Throwable t) {
            try { if (dest.exists()) dest.delete(); } catch (Throwable ignored) {}
            return null;
        }
    }

    private static void copy(InputStream in, OutputStream out) throws IOException {
        byte[] buf = new byte[16384];
        int n;
        while ((n = in.read(buf)) != -1) out.write(buf, 0, n);
        out.flush();
    }

    private static File uniqueFile(File f) {
        if (!f.exists()) return f;
        String base = f.getName();
        int dot = base.lastIndexOf('.');
        String stem = dot > 0 ? base.substring(0, dot) : base;
        String ext = dot > 0 ? base.substring(dot) : "";
        for (int i = 2; i < 100; i++) {
            File candidate = new File(f.getParentFile(), stem + " (" + i + ")" + ext);
            if (!candidate.exists()) return candidate;
        }
        return new File(f.getParentFile(), stem + System.currentTimeMillis() + ext);
    }

    private void emitDone(long id, String url, String kind, String name, Result r) {
        JSObject d = new JSObject();
        d.put("id", String.valueOf(id));
        d.put("state", "completed");
        d.put("phase", "finish");
        d.put("url", url);
        d.put("filename", name);
        d.put("kind", kind);
        d.put("path", r.path);
        d.put("size", r.size);
        d.put("percent", 100);
        d.put("synthetic", true);
        d.put("note", r.note);
        events.emit("grabberItem", d);
    }

    private void emitFail(long id, String url, String kind, String name, Result r) {
        JSObject d = new JSObject();
        d.put("id", String.valueOf(id));
        d.put("state", "failed");
        d.put("phase", "finish");
        d.put("url", url);
        d.put("filename", name);
        d.put("kind", kind);
        d.put("status", r.code);
        d.put("synthetic", false);
        d.put("note", r.note);
        events.emit("grabberItem", d);
    }

    private void emitRetry(long id, int index, String note) {
        JSObject d = new JSObject();
        d.put("id", String.valueOf(id));
        d.put("state", "retrying");
        d.put("phase", "retry");
        d.put("note", "候选 " + index + " 失败：" + note);
        d.put("synthetic", true);
        events.emit("grabberItem", d);
    }

    /** 列出 Download/MiniBrowser 里已保存的文件。 */
    public JSArray listSaved() {
        JSArray array = new JSArray();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            try {
                String[] proj = { MediaStore.Downloads._ID, MediaStore.Downloads.DISPLAY_NAME,
                        MediaStore.Downloads.SIZE, MediaStore.Downloads.MIME_TYPE };
                String sel = MediaStore.Downloads.RELATIVE_PATH + " LIKE ?";
                String[] args = { "%" + DIR + "%" };
                try (android.database.Cursor c = context.getContentResolver().query(
                        MediaStore.Downloads.EXTERNAL_CONTENT_URI, proj, sel, args, null)) {
                    if (c != null) while (c.moveToNext()) {
                        JSObject item = new JSObject();
                        String name = c.getString(c.getColumnIndexOrThrow(MediaStore.Downloads.DISPLAY_NAME));
                        item.put("filename", name == null ? "" : name);
                        item.put("path", MediaStore.Downloads.EXTERNAL_CONTENT_URI + "/" + c.getLong(0));
                        item.put("size", c.getLong(c.getColumnIndexOrThrow(MediaStore.Downloads.SIZE)));
                        item.put("kind", guessKind(name == null ? "" : name));
                        array.put(item);
                    }
                }
            } catch (Throwable ignored) {}
            return array;
        }
        File dir = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), DIR);
        File[] files = dir.listFiles();
        if (files == null) return array;
        for (File f : files) {
            if (!f.isFile()) continue;
            JSObject item = new JSObject();
            item.put("filename", f.getName());
            item.put("path", f.getAbsolutePath());
            item.put("size", f.length());
            item.put("kind", guessKind(f.getName()));
            array.put(item);
        }
        return array;
    }

    public String publicDirPath() {
        return new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), DIR).getAbsolutePath();
    }

    public void shutdown() { try { pool.shutdownNow(); } catch (Throwable ignored) {} }

    private String defaultUserAgent() {
        try { return android.webkit.WebSettings.getDefaultUserAgent(context); }
        catch (Throwable t) { return "Mozilla/5.0 (Linux; Android) AppleWebKit/537.36 Chrome/138 Mobile Safari/537.36"; }
    }

    private String safeCookie(String url) {
        try { return CookieManager.getInstance().getCookie(url); }
        catch (Throwable t) { return ""; }
    }

    private static String hostOf(String url) {
        try { return new URL(url).getHost(); } catch (Throwable t) { return ""; }
    }

    private static String humanSize(long n) {
        if (n < 1024) return n + " B";
        if (n < 1024 * 1024) return String.format(Locale.ROOT, "%.1f KB", n / 1024.0);
        return String.format(Locale.ROOT, "%.1f MB", n / (1024.0 * 1024.0));
    }

    private static String safeKind(String kind) { return "video".equalsIgnoreCase(kind) ? "video" : "image"; }

    private static String guessKind(String name) {
        String n = name.toLowerCase(Locale.ROOT);
        if (n.matches(".*\\.(mp4|webm|mkv|mov|m4v|3gp|avi|ts|m4s)$")) return "video";
        return "image";
    }

    private static String guessMime(String url, String kind) {
        String ext = MimeTypeMap.getFileExtensionFromUrl(url);
        String mime = ext == null ? null : MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext.toLowerCase(Locale.ROOT));
        if (mime != null) return mime;
        return "video".equalsIgnoreCase(kind) ? "video/mp4" : "image/jpeg";
    }

    private static String mimeForMagic(String magic, String ctype, String kind) {
        if ("image".equals(magic)) {
            if (ctype != null && ctype.toLowerCase(Locale.ROOT).startsWith("image/")) return ctype;
            return "image/jpeg";
        }
        if ("video".equals(magic)) {
            if (ctype != null && ctype.toLowerCase(Locale.ROOT).startsWith("video/")) return ctype;
            return "video/mp4";
        }
        if (ctype != null && (ctype.startsWith("image/") || ctype.startsWith("video/"))) return ctype;
        return "video".equals(kind) ? "video/mp4" : "image/jpeg";
    }

    /** 按魔数修正扩展名，避免 mp4 实为 webm、jpg 实为 png 造成打不开。 */
    static String nameForMagic(String name, String magic, String ctype) {
        String lower = name.toLowerCase(Locale.ROOT);
        String ext = "jpg";
        if ("video".equals(magic)) ext = "mp4";
        else if ("image".equals(magic)) {
            if (lower.endsWith(".png")) ext = "png";
            else if (lower.endsWith(".gif")) ext = "gif";
            else if (lower.endsWith(".webp")) ext = "webp";
            else if (lower.endsWith(".bmp")) ext = "bmp";
            else if (ctype != null && ctype.toLowerCase(Locale.ROOT).contains("png")) ext = "png";
            else if (ctype != null && ctype.toLowerCase(Locale.ROOT).contains("webp")) ext = "webp";
        }
        if (lower.matches(".*\\.(jpe?g|png|gif|webp|bmp|mp4|webm|mkv|mov|m4v|3gp|avi|ts)$")) {
            return name.substring(0, name.lastIndexOf('.')) + "." + ext;
        }
        return name + "." + ext;
    }

    private static String fixExt(String name, String kind) {
        String lower = name.toLowerCase(Locale.ROOT);
        if (lower.matches(".*\\.[a-z0-9]{2,5}$")) return name;
        return name + ("video".equalsIgnoreCase(kind) ? ".mp4" : ".jpg");
    }

    private static String safeName(String hint, String url, String kind) {
        String base = hint;
        if (TextUtils.isEmpty(base)) {
            String path;
            try { path = new URL(url).getPath(); } catch (Throwable t) { path = ""; }
            String seg = path == null ? "" : path.substring(path.lastIndexOf('/') + 1);
            base = TextUtils.isEmpty(seg) ? "media" : seg;
        }
        int q = base.indexOf('?');
        if (q > 0) base = base.substring(0, q);
        base = base.replace('\\', '_').replace('/', '_').replace("..", "_");
        if (base.length() > 120) base = base.substring(0, 120);
        if (base.isEmpty() || ".".equals(base)) base = "media";
        return fixExt(base, kind);
    }

    private static final class Result {
        boolean ok;
        String code = "unknown";
        String note = "未知错误";
        String path = "";
        String magic = "unknown";
        String mime = "";
        long size = 0;
    }
}
