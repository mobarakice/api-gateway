package apigw.plugins.support;

import apigw.core.pipeline.WebSocketHandshake;
import apigw.core.plugin.Exchange;
import io.vertx.core.MultiMap;
import java.util.ArrayList;
import java.util.List;

/**
 * Credentials sent as a WebSocket subprotocol (ADR 0030). Browsers cannot set headers on a handshake, so a
 * page offers {@code apigw.auth} and {@code <prefix><credential>} in {@code Sec-WebSocket-Protocol}. Never in
 * the URL, which ends up in logs and histories.
 */
public final class WebSocketCredentials {

    private WebSocketCredentials() {
    }

    /**
     * Takes the credential entries starting with {@code prefix}, and the {@code apigw.auth} marker, out of the
     * subprotocols sent upstream.
     *
     * @return the credential; null when there is none; "" (never valid) when there are several
     */
    public static String take(Exchange exchange, String prefix) {
        MultiMap headers = exchange.upstreamHeaders();
        String credential = null;
        List<String> rest = new ArrayList<>(4);
        for (String p : WebSocketHandshake.protocols(headers)) {
            if (p.startsWith(prefix)) {
                credential = credential == null ? p.substring(prefix.length()) : "";
            } else if (!p.equals(WebSocketHandshake.AUTH_PROTOCOL)) {
                rest.add(p);
            }
        }
        if (rest.isEmpty()) {
            headers.remove(WebSocketHandshake.PROTOCOL);
        } else {
            headers.set(WebSocketHandshake.PROTOCOL, String.join(", ", rest));
        }
        return credential;
    }
}
