package app.minibrowser.stage0;

import java.util.UUID;

/** Immutable-by-copy tab model. No Android Bundle/WebView saveState is used. */
public final class TabState {
    public final String id;
    public String url;
    public String title;
    public String favicon;
    public int scrollY;
    public String formSnapshot; // Reserved; capture is deliberately disabled in stage 0.

    public TabState(String id, String url) {
        this.id = id;
        this.url = url;
        this.title = "新标签";
    }

    public static TabState create(String url) {
        return new TabState(UUID.randomUUID().toString(), url);
    }

    /** 阶段1参数对齐：接受 UI 侧传入的 tabId（如 tab-1-a3f2），保持 id 值域一致。 */
    public static TabState create(String url, String externalId) {
        if (externalId == null || externalId.trim().isEmpty()) return create(url);
        return new TabState(externalId, url);
    }

    public TabState copy() {
        TabState copy = new TabState(id, url);
        copy.title = title;
        copy.favicon = favicon;
        copy.scrollY = scrollY;
        copy.formSnapshot = formSnapshot;
        return copy;
    }
}
