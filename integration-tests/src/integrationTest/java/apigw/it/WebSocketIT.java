package apigw.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import apigw.model.ApiKeyHash;
import apigw.plugins.testing.TestJwt;
import io.vertx.core.Future;
import io.vertx.core.Vertx;
import io.vertx.core.buffer.Buffer;
import io.vertx.core.http.HttpServer;
import io.vertx.core.http.HttpServerOptions;
import io.vertx.core.http.UpgradeRejectedException;
import io.vertx.core.http.WebSocket;
import io.vertx.core.http.WebSocketClient;
import io.vertx.core.http.WebSocketClientOptions;
import io.vertx.core.http.WebSocketConnectOptions;
import java.net.URI;
import java.net.http.HttpClient;
import java.nio.ByteBuffer;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.security.KeyPair;
import java.time.Duration;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionStage;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import org.awaitility.Awaitility;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;
import org.junit.jupiter.api.io.TempDir;

/**
 * WebSockets through the real gateway process (JVM or native binary), with a JWT and an API key, a live
 * config change and SIGTERM (ADR 0030).
 */
class WebSocketIT {

    private static final java.util.Random RANDOM = new java.util.Random(7);
    private static final KeyPair RSA = TestJwt.rsa();
    private static final String SECRET = ApiKeyHash.newSecret();
    private static final String KEY = "keyA_0001." + SECRET;
    private static final int MESSAGE_BYTES = 4 * 1024 * 1024;
    private static Vertx vertx;
    private static HttpServer upstream;
    private static WebSocketClient client;

    @BeforeAll
    static void start() throws Exception {
        vertx = Vertx.vertx();
        upstream = await(vertx.createHttpServer(new HttpServerOptions().setHost("127.0.0.1").setPort(0)
                .setMaxWebSocketMessageSize(2 * MESSAGE_BYTES).setMaxWebSocketFrameSize(2 * MESSAGE_BYTES))
                .webSocketHandler(ws -> {
                    ws.textMessageHandler(ws::writeTextMessage);
                    ws.binaryMessageHandler(ws::writeBinaryMessage);
                }).listen());
        client = vertx.createWebSocketClient(new WebSocketClientOptions().setMaxMessageSize(2 * MESSAGE_BYTES)
                .setMaxFrameSize(2 * MESSAGE_BYTES));
    }

    @AfterAll
    static void stop() throws Exception {
        await(vertx.close());
    }

    private static <T> T await(Future<T> f) throws Exception {
        return f.toCompletionStage().toCompletableFuture().get(20, TimeUnit.SECONDS);
    }

    private static String config(int revision, boolean withKey) {
        String jwks = TestJwt.jwks(TestJwt.jwk(RSA, "k", "RS256"));
        String credential = "{\"id\":\"k-a\",\"consumerId\":\"c-a\",\"type\":\"api-key\",\"keyId\":\"keyA_0001\","
                + "\"hash\":\"" + ApiKeyHash.hash(SECRET) + "\"}";
        return """
                {"schemaVersion": 1, "revision": REVISION, "settings": {"upstreamAllowCidrs": ["127.0.0.0/8"]},
                 "upstreams": [{"id": "u", "targets": [{"host": "127.0.0.1", "port": PORT}]}],
                 "services": [{"id": "s", "upstreamId": "u"}],
                 "routes": [
                   {"id": "jwt", "path": "/jwt", "serviceId": "s", "websocket": {}, "plugins": [{"name": "jwt",
                     "config": {"websocketProtocol": true, "clockSkewSeconds": 0, "issuers": [{"issuer": "https://idp.test",
                       "audiences": ["live"], "algorithms": ["RS256"], "jwks": JWKS}]}}]},
                   {"id": "key", "path": "/key", "serviceId": "s", "websocket": {"maxConnections": 2},
                     "plugins": [{"name": "key-auth", "config": {"websocketProtocol": true}}]}],
                 "consumers": [{"id": "c-a", "username": "alice"}],
                 "credentials": [CREDENTIALS]}
                """.replace("REVISION", Integer.toString(revision))
                .replace("PORT", Integer.toString(upstream.actualPort())).replace("JWKS", jwks)
                .replace("CREDENTIALS", withKey ? credential : "");
    }

    /** Replaces the config atomically (write temp + rename), as an operator or a sidecar would. */
    private static void writeConfig(Path file, String json) throws Exception {
        Path tmp = file.resolveSibling(file.getFileName() + ".tmp");
        Files.writeString(tmp, json);
        Files.move(tmp, file, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
    }

    private static String token(long secondsLeft) {
        long now = System.currentTimeMillis() / 1000;
        return TestJwt.sign(TestJwt.header("RS256", "k"), "{\"iss\":\"https://idp.test\",\"sub\":\"user-1\","
                + "\"aud\":\"live\",\"iat\":" + (now - 100) + ",\"exp\":" + (now + secondsLeft) + "}", "RS256",
                RSA.getPrivate());
    }

    private static WebSocket connect(int port, String path, String... protocols) throws Exception {
        return await(client.connect(new WebSocketConnectOptions().setHost("127.0.0.1").setPort(port).setURI(path)
                .setSubProtocols(List.of(protocols))));
    }

    private static void refused(int status, int port, String path, String... protocols) {
        assertThatThrownBy(() -> connect(port, path, protocols)).isInstanceOf(ExecutionException.class)
                .cause().isInstanceOfSatisfying(UpgradeRejectedException.class,
                        e -> assertThat(e.getStatus()).isEqualTo(status));
    }

    private static void closes(WebSocket ws, Duration within) {
        Awaitility.await().atMost(within).pollInterval(Duration.ofMillis(20)).until(ws::isClosed);
    }

    private static Buffer echo(WebSocket ws, Buffer message) throws Exception {
        CompletableFuture<Buffer> reply = new CompletableFuture<>();
        ws.binaryMessageHandler(reply::complete);
        await(ws.writeBinaryMessage(message));
        return reply.get(20, TimeUnit.SECONDS);
    }

    @Test
    @Timeout(90)
    void relaysAuthenticatesAndCloses(@TempDir Path dir) throws Exception {
        Path file = dir.resolve("gateway.json");
        writeConfig(file, config(1, true));
        int http = Ports.free();
        Map<String, String> env = new HashMap<>(Map.of("GW_BIND_HOST", "127.0.0.1",
                "GW_HTTP_PORT", Integer.toString(http), "GW_HTTPS_PORT", Integer.toString(Ports.free()),
                "GW_STATUS_PORT", Integer.toString(Ports.free()), "GW_EVENT_LOOPS", "2", "GW_ACCESS_LOG", "all",
                "GW_SHUTDOWN_GRACE_SECONDS", "4", "GW_CONFIG_FILE", file.toString(), "GW_CONFIG_POLL_MS", "100"));
        String token = token(120);
        try (GatewayProcess gw = GatewayProcess.start(List.of(), env)) {
            gw.awaitLine(l -> l.contains("\"msg\":\"ready revision=1"), Duration.ofSeconds(30));

            WebSocket jwt = connect(http, "/jwt", "apigw.auth", "bearer." + token);
            assertThat(jwt.subProtocol()).isEqualTo("apigw.auth");
            byte[] big = new byte[MESSAGE_BYTES];
            RANDOM.nextBytes(big);
            assertThat(echo(jwt, Buffer.buffer(big)).getBytes()).isEqualTo(big);

            // A second client implementation: the JDK's, with the key in the header.
            jdkClient(http);

            WebSocket key = connect(http, "/key", "apigw.auth", "apikey." + KEY);
            assertThat(echo(key, Buffer.buffer("hi")).toString()).isEqualTo("hi");
            refused(401, http, "/key");
            refused(401, http, "/jwt", "apigw.auth", "bearer." + token(-5));
            refused(401, http, "/jwt", "apigw.auth", "apikey." + KEY);

            // maxConnections = 2, over all event loops.
            WebSocket second = connect(http, "/key", "apigw.auth", "apikey." + KEY);
            refused(503, http, "/key", "apigw.auth", "apikey." + KEY);
            await(second.close());

            WebSocket brief = connect(http, "/jwt", "apigw.auth", "bearer." + token(2));
            closes(brief, Duration.ofSeconds(8));

            // The key is deleted while its connection is open.
            writeConfig(file, config(2, false));
            closes(key, Duration.ofSeconds(8));
            refused(401, http, "/key", "apigw.auth", "apikey." + KEY);
            assertThat(echo(jwt, Buffer.buffer("still here")).toString()).isEqualTo("still here");

            assertThat(gw.terminate(Duration.ofSeconds(15))).isEqualTo(143);
            closes(jwt, Duration.ofSeconds(2));
            String log = String.join("\n", gw.output());
            assertThat(log).contains("websocket closed").contains("expired").contains("revoked").contains("shutdown")
                    .doesNotContain(SECRET).doesNotContain(token);
        }
    }

    private static void jdkClient(int port) throws Exception {
        CompletableFuture<String> reply = new CompletableFuture<>();
        HttpClient jdk = HttpClient.newHttpClient();
        try {
            java.net.http.WebSocket ws = jdk.newWebSocketBuilder().header("x-api-key", KEY)
                    .buildAsync(URI.create("ws://127.0.0.1:" + port + "/key"), new java.net.http.WebSocket.Listener() {
                        @Override
                        public CompletionStage<?> onText(java.net.http.WebSocket w, CharSequence data, boolean last) {
                            reply.complete(data.toString());
                            w.request(1);
                            return null;
                        }
                    }).get(10, TimeUnit.SECONDS);
            ws.sendPing(ByteBuffer.allocate(0)).get(5, TimeUnit.SECONDS);
            ws.sendText("from the jdk", true).get(5, TimeUnit.SECONDS);
            assertThat(reply.get(10, TimeUnit.SECONDS)).isEqualTo("from the jdk");
            ws.sendClose(java.net.http.WebSocket.NORMAL_CLOSURE, "").get(5, TimeUnit.SECONDS);
            Awaitility.await().atMost(Duration.ofSeconds(5)).until(ws::isInputClosed);
        } finally {
            // Not close(): it waits without limit for connections that are still open.
            jdk.shutdownNow();
        }
    }
}
