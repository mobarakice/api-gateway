package apigw.core.pipeline;

import static org.assertj.core.api.Assertions.assertThat;

import io.vertx.core.MultiMap;
import io.vertx.core.http.HttpMethod;
import io.vertx.core.http.HttpServerRequest;
import io.vertx.core.http.HttpVersion;
import java.lang.reflect.Proxy;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.DisabledInNativeImage;

/** Handshake rules of RFC 6455 as the gateway enforces them (ADR 0030). */
@DisabledInNativeImage // The request stub is a dynamic proxy; WebSocketTest covers the rules in the native image.
class WebSocketHandshakeTest {

    /** Key and accept value of the example in RFC 6455 §1.3. */
    private static final String KEY = "dGhlIHNhbXBsZSBub25jZQ==";
    private static final String ACCEPT = "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=";

    private static HttpServerRequest request(HttpMethod method, HttpVersion version, MultiMap headers) {
        return (HttpServerRequest) Proxy.newProxyInstance(WebSocketHandshakeTest.class.getClassLoader(),
                new Class<?>[] {HttpServerRequest.class}, (p, m, args) -> switch (m.getName()) {
                    case "method" -> method;
                    case "version" -> version;
                    case "headers" -> headers;
                    case "getHeader" -> headers.get(args[0].toString());
                    default -> throw new UnsupportedOperationException(m.getName());
                });
    }

    private static MultiMap valid() {
        return MultiMap.caseInsensitiveMultiMap().add("connection", "keep-alive, Upgrade").add("upgrade", "WebSocket")
                .add("sec-websocket-version", "13").add("sec-websocket-key", KEY);
    }

    private static int check(MultiMap headers) {
        return WebSocketHandshake.check(request(HttpMethod.GET, HttpVersion.HTTP_1_1, headers));
    }

    private static MultiMap answer() {
        return MultiMap.caseInsensitiveMultiMap().add("connection", "upgrade").add("upgrade", "websocket")
                .add("sec-websocket-accept", ACCEPT);
    }

    private static boolean accepted(MultiMap sent, MultiMap response) {
        return WebSocketHandshake.accepted(request(HttpMethod.GET, HttpVersion.HTTP_1_1, valid()), sent, response);
    }

    @Test
    void computesTheAcceptValueOfTheRfc() {
        assertThat(WebSocketHandshake.acceptFor(KEY)).isEqualTo(ACCEPT);
    }

    @Test
    void recognisesOnlyWebSocketUpgradesOnHttp11() {
        assertThat(WebSocketHandshake.requested(request(HttpMethod.GET, HttpVersion.HTTP_1_1, valid()))).isTrue();
        assertThat(WebSocketHandshake.requested(request(HttpMethod.GET, HttpVersion.HTTP_2, valid()))).isFalse();
        assertThat(WebSocketHandshake.requested(request(HttpMethod.GET, HttpVersion.HTTP_1_0, valid()))).isFalse();
        assertThat(WebSocketHandshake.requested(request(HttpMethod.GET, HttpVersion.HTTP_1_1,
                valid().set("upgrade", "h2c")))).isFalse();
        assertThat(WebSocketHandshake.requested(request(HttpMethod.GET, HttpVersion.HTTP_1_1,
                valid().set("connection", "keep-alive")))).isFalse();
    }

    @Test
    void refusesMalformedHandshakes() {
        assertThat(check(valid())).isZero();
        assertThat(WebSocketHandshake.check(request(HttpMethod.POST, HttpVersion.HTTP_1_1, valid()))).isEqualTo(400);
        assertThat(check(valid().add("transfer-encoding", "chunked"))).isEqualTo(400);
        assertThat(check(valid().add("content-length", "5"))).isEqualTo(400);
        assertThat(check(valid().add("content-length", "0"))).isZero();
        assertThat(check(valid().set("upgrade", "websocket, h2c"))).isEqualTo(400);
        assertThat(check(valid().add("upgrade", "h2c"))).isEqualTo(400);
        assertThat(check(valid().remove("sec-websocket-version"))).isEqualTo(400);
        assertThat(check(valid().set("sec-websocket-version", "8"))).isEqualTo(426);
        assertThat(check(valid().remove("sec-websocket-key"))).isEqualTo(400);
        assertThat(check(valid().add("sec-websocket-key", KEY))).isEqualTo(400);
        assertThat(check(valid().set("sec-websocket-key", "short"))).isEqualTo(400);
        assertThat(check(valid().set("sec-websocket-key", "!".repeat(24)))).isEqualTo(400);
    }

    @Test
    void acceptsOnlyAnAnswerToThisHandshake() {
        MultiMap sent = valid().add("sec-websocket-protocol", "chat, v2");
        assertThat(accepted(sent, answer())).isTrue();
        assertThat(accepted(sent, answer().add("sec-websocket-protocol", "v2"))).isTrue();
        assertThat(accepted(sent, answer().add("sec-websocket-protocol", "other"))).isFalse();
        assertThat(accepted(sent, answer().add("sec-websocket-protocol", "chat").add("sec-websocket-protocol", "v2")))
                .isFalse();
        assertThat(accepted(sent, answer().set("sec-websocket-accept", "x" + ACCEPT))).isFalse();
        assertThat(accepted(sent, answer().remove("sec-websocket-accept"))).isFalse();
        assertThat(accepted(sent, answer().set("upgrade", "h2c"))).isFalse();
        assertThat(accepted(sent, answer().remove("connection"))).isFalse();
    }

    @Test
    void answersTheAuthSubprotocolOnlyWhenTheUpstreamPickedNone() {
        HttpServerRequest browser = request(HttpMethod.GET, HttpVersion.HTTP_1_1,
                valid().add("sec-websocket-protocol", "chat, apigw.auth, bearer.x"));
        MultiMap sent = valid().add("sec-websocket-protocol", "chat");
        MultiMap none = answer().add("content-length", "0");
        WebSocketHandshake.complete(browser, sent, none);
        assertThat(none.get("sec-websocket-protocol")).isEqualTo("apigw.auth");
        assertThat(none.contains("content-length")).isFalse();
        MultiMap chat = answer().add("sec-websocket-protocol", "chat");
        WebSocketHandshake.complete(browser, sent, chat);
        assertThat(chat.getAll("sec-websocket-protocol")).containsExactly("chat");
        // The client did not offer it: nothing to answer.
        MultiMap plain = answer();
        WebSocketHandshake.complete(request(HttpMethod.GET, HttpVersion.HTTP_1_1, valid()), valid(), plain);
        assertThat(plain.contains("sec-websocket-protocol")).isFalse();
    }
}
