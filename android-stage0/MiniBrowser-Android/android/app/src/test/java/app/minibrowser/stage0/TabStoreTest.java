package app.minibrowser.stage0;

import static org.junit.Assert.*;
import org.junit.Test;

public class TabStoreTest {
    @Test public void createSwitchAndRestoreScroll() {
        TabStore store = new TabStore();
        TabState first = store.createTab("https://example.com", true);
        TabState second = store.createTab("https://example.org", false);
        store.updateActive(null, "Example", 480);
        assertEquals(first.id, store.active().id);
        assertEquals(second.id, store.switchTab(second.id).id);
        assertEquals(first.id, store.switchTab(first.id).id);
        assertEquals(480, store.active().scrollY);
        assertEquals("Example", store.active().title);
    }
    @Test public void closeActiveChoosesNeighborAndNeverLeavesZeroTabs() {
        TabStore store = new TabStore();
        TabState first = store.createTab("https://example.com", true);
        TabState second = store.createTab("https://example.org", true);
        assertEquals(first.id, store.closeTab(second.id).id);
        store.closeTab(first.id);
        assertEquals(1, store.size());
        assertEquals("about:blank", store.active().url);
    }
    @Test public void snapshotsAreDefensiveCopies() {
        TabStore store = new TabStore();
        store.createTab("https://example.com", true);
        TabState changed = store.active(); changed.url = "https://attacker.invalid";
        assertEquals("https://example.com", store.active().url);
    }
}
