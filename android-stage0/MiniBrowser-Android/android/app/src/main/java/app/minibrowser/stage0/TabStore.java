package app.minibrowser.stage0;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/** Pure Java single-WebView tab state machine; safe to test without Android. */
public final class TabStore {
    private final List<TabState> tabs = new ArrayList<>();
    private String activeId;

    public synchronized TabState createTab(String url, boolean activate) {
        return createTab(url, activate, null);
    }

    /**
     * 阶段1参数对齐：externalId 非空时沿用 UI 侧 tabId（对齐 Electron ensureView 幂等语义）。
     * 同 id 再次 ensure 不重复建标签，只更新 URL 并按需激活。
     */
    public synchronized TabState createTab(String url, boolean activate, String externalId) {
        if (externalId != null && !externalId.trim().isEmpty()) {
            for (TabState existing : tabs) {
                if (existing.id.equals(externalId)) {
                    existing.url = url;
                    if (activate) activeId = externalId;
                    return existing.copy();
                }
            }
        }
        TabState tab = TabState.create(url, externalId);
        tabs.add(tab);
        if (activate || activeId == null) activeId = tab.id;
        return tab.copy();
    }

    public synchronized TabState switchTab(String id) {
        TabState tab = require(id);
        activeId = id;
        return tab.copy();
    }

    /** Closes a tab and returns the new active tab, creating a blank tab if needed. */
    public synchronized TabState closeTab(String id) {
        TabState removed = require(id);
        int index = tabs.indexOf(removed);
        boolean wasActive = id.equals(activeId);
        tabs.remove(index);
        if (tabs.isEmpty()) return createTab("about:blank", true);
        if (wasActive) {
            int next = Math.min(index, tabs.size() - 1);
            activeId = tabs.get(next).id;
        }
        return active();
    }

    public synchronized TabState active() {
        if (activeId == null) throw new IllegalStateException("No active tab");
        return require(activeId).copy();
    }

    public synchronized TabState require(String id) {
        for (TabState tab : tabs) if (tab.id.equals(id)) return tab;
        throw new IllegalArgumentException("Unknown tab id");
    }

    public synchronized void updateActive(String url, String title, Integer scrollY) {
        TabState tab = require(activeId);
        if (url != null) tab.url = url;
        if (title != null && !title.trim().isEmpty()) tab.title = title;
        if (scrollY != null) tab.scrollY = Math.max(0, scrollY);
    }

    public synchronized List<TabState> snapshot() {
        List<TabState> copy = new ArrayList<>();
        for (TabState tab : tabs) copy.add(tab.copy());
        return Collections.unmodifiableList(copy);
    }

    public synchronized int size() { return tabs.size(); }
}
