package apigw.core.pipeline;

import io.vertx.core.MultiMap;
import io.vertx.core.http.HttpMethod;
import io.vertx.core.http.HttpServerRequest;
import io.vertx.core.http.HttpVersion;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;

/**
 * Opening-handshake rules of RFC 6455 §4, both sides (ADR 0030). After a 101 the gateway relays bytes it
 * no longer parses, so it switches only when both ends clearly agreed to: a proxy that relays on a
 * half-valid handshake lets a client smuggle requests past the plugins.
 */
public final class WebSocketHandshake {

    /** Subprotocol a client offers next to a credential entry, so that the gateway has one to answer with. */
    public static final String AUTH_PROTOCOL = "apigw.auth";
    public static final String PROTOCOL = "sec-websocket-protocol";
    static final String VERSION = "sec-websocket-version";
    private static final String KEY = "sec-websocket-key";
    private static final String ACCEPT = "sec-websocket-accept";
    private static final String WEBSOCKET = "websocket";
    /** Fixed by RFC 6455 §1.3; the handshake hash is a protocol echo, not a security control. */
    private static final String GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

    private WebSocketHandshake() {
    }

    /** True if the client asks to switch to WebSocket. HTTP/2 has no Upgrade; such requests stay plain HTTP. */
    static boolean requested(HttpServerRequest req) {
        if (req.version() != HttpVersion.HTTP_1_1) {
            return false;
        }
        MultiMap h = req.headers();
        return h.contains("upgrade") && has(h, "upgrade", WEBSOCKET) && has(h, "connection", "upgrade");
    }

    /**
     * Checks a requested handshake.
     *
     * @return 0 when valid, else 400, or 426 for an unsupported version
     */
    static int check(HttpServerRequest req) {
        MultiMap h = req.headers();
        if (req.method() != HttpMethod.GET || h.contains("transfer-encoding") || hasBody(h)
                || !WEBSOCKET.equalsIgnoreCase(single(h, "upgrade"))) {
            return 400;
        }
        String version = single(h, VERSION);
        if (version == null) {
            return 400;
        }
        if (!"13".equals(version)) {
            return 426;
        }
        return validKey(single(h, KEY)) ? 0 : 400;
    }

    /**
     * True if {@code response} (status 101) completes the handshake of {@code req}.
     *
     * @param sent the headers the upstream received; it may only pick a subprotocol it was offered
     */
    public static boolean accepted(HttpServerRequest req, MultiMap sent, MultiMap response) {
        String protocol = single(response, PROTOCOL);
        boolean protocolOk = response.contains(PROTOCOL) ? protocol != null && protocols(sent).contains(protocol)
                : true;
        return protocolOk && WEBSOCKET.equalsIgnoreCase(single(response, "upgrade"))
                && has(response, "connection", "upgrade")
                && acceptFor(req.getHeader(KEY)).equals(single(response, ACCEPT));
    }

    /**
     * Completes the headers of the 101 sent to the client: the switch itself, and the subprotocol. When the
     * upstream picked none and the client offered {@link #AUTH_PROTOCOL}, that is the answer: browsers fail a
     * connection whose offered subprotocols all go unanswered.
     */
    public static void complete(HttpServerRequest req, MultiMap sent, MultiMap response) {
        response.remove("content-length");
        response.set("connection", "Upgrade").set("upgrade", WEBSOCKET).set(ACCEPT, acceptFor(req.getHeader(KEY)));
        if (!response.contains(PROTOCOL) && protocols(req.headers()).contains(AUTH_PROTOCOL)
                && !protocols(sent).contains(AUTH_PROTOCOL)) {
            response.set(PROTOCOL, AUTH_PROTOCOL);
        }
    }

    /** The subprotocols offered in {@code h}, in order. */
    public static List<String> protocols(MultiMap h) {
        List<String> out = new ArrayList<>(4);
        for (String value : h.getAll(PROTOCOL)) {
            for (String p : value.split(",")) {
                String t = p.trim();
                if (!t.isEmpty()) {
                    out.add(t);
                }
            }
        }
        return out;
    }

    static String acceptFor(String key) {
        try {
            byte[] digest = MessageDigest.getInstance("SHA-1").digest((key + GUID).getBytes(StandardCharsets.US_ASCII));
            return Base64.getEncoder().encodeToString(digest);
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-1 is mandatory in every JDK", e);
        }
    }

    /** 16 bytes in base64: 24 characters. */
    private static boolean validKey(String key) {
        if (key == null || key.length() != 24) {
            return false;
        }
        try {
            return Base64.getDecoder().decode(key).length == 16;
        } catch (IllegalArgumentException e) {
            return false;
        }
    }

    private static boolean hasBody(MultiMap h) {
        String length = h.get("content-length");
        return length != null && !"0".equals(length);
    }

    /** The trimmed value of a header sent exactly once, else null. */
    private static String single(MultiMap h, String name) {
        List<String> all = h.getAll(name);
        return all.size() == 1 ? all.getFirst().trim() : null;
    }

    private static boolean has(MultiMap h, String name, String token) {
        for (String value : h.getAll(name)) {
            for (String t : value.split(",")) {
                if (t.trim().equalsIgnoreCase(token)) {
                    return true;
                }
            }
        }
        return false;
    }
}
