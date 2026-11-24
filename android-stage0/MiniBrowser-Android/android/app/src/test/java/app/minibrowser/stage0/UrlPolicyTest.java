package app.minibrowser.stage0;

import static org.junit.Assert.*;
import org.junit.Test;

public class UrlPolicyTest {
    @Test public void acceptsHttpAndHttpsAndHostShorthand() {
        assertEquals("http://example.com/", UrlPolicy.normalize("http://example.com/"));
        assertEquals("https://example.com/path", UrlPolicy.normalize("example.com/path"));
    }
    @Test public void searchInputIsEncoded() {
        assertTrue(UrlPolicy.normalize("迷你 浏览器").startsWith("https://www.bing.com/search?q="));
    }
    @Test public void privilegedSchemesAndCredentialsAreRejected() {
        assertThrows(IllegalArgumentException.class, () -> UrlPolicy.normalize("file:///etc/passwd"));
        assertThrows(IllegalArgumentException.class, () -> UrlPolicy.normalize("javascript:alert(1)"));
        assertThrows(IllegalArgumentException.class, () -> UrlPolicy.normalize("https://user:pass@example.com"));
    }
}
