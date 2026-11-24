package app.minibrowser.stage0;

import java.net.URI;
import java.net.URLEncoder;
import java.io.UnsupportedEncodingException;

/** Navigation allow-list. Non-URL input becomes a web search; privileged schemes are rejected. */
public final class UrlPolicy {
    private UrlPolicy() {}

    public static String normalize(String input) {
        String value = input == null ? "" : input.trim();
        if (value.isEmpty() || value.equals("about:blank")) return "about:blank";
        String candidate = value.matches("(?i)^https?://.*") ? value : value;
        if (value.matches("(?i)^[a-z][a-z0-9+.-]*:.*") && !value.matches("(?i)^https?://.*")) {
            throw new IllegalArgumentException("仅允许 HTTP/HTTPS 地址");
        }
        if (!value.matches("(?i)^https?://.*")) {
            if (looksLikeHost(value)) candidate = "https://" + value;
            else {
                try {
                    return "https://www.bing.com/search?q=" + URLEncoder.encode(value, "UTF-8");
                } catch (UnsupportedEncodingException impossible) {
                    throw new IllegalStateException(impossible);
                }
            }
        }
        try {
            URI uri = URI.create(candidate);
            String scheme = uri.getScheme();
            if (scheme == null || !(scheme.equalsIgnoreCase("https") || scheme.equalsIgnoreCase("http"))) {
                throw new IllegalArgumentException("仅允许 HTTP/HTTPS 地址");
            }
            if (uri.getHost() == null || uri.getHost().isEmpty()) throw new IllegalArgumentException("地址缺少有效主机名");
            if (uri.getUserInfo() != null) throw new IllegalArgumentException("地址不允许包含用户凭据");
            return uri.toASCIIString();
        } catch (IllegalArgumentException error) {
            if (error.getMessage() != null && error.getMessage().startsWith("仅允许")) throw error;
            throw new IllegalArgumentException("地址格式无效", error);
        }
    }

    private static boolean looksLikeHost(String value) {
        return value.matches("(?i)^(?:localhost|\\d{1,3}(?:\\.\\d{1,3}){3}|[a-z0-9.-]+\\.[a-z]{2,})(?::\\d{1,5})?(?:[/?#].*)?$");
    }
}
