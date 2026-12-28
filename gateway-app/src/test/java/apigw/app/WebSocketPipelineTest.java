package apigw.app;

import static apigw.plugins.testing.TestJwt.header;
import static apigw.plugins.testing.TestJwt.sign;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import apigw.app.telemetry.GatewayTelemetry;
import apigw.app.telemetry.TelemetryConfig;
import apigw.core.observe.RouteTelemetryFactory;
import apigw.core.plugin.PluginServices;
import apigw.core.snapshot.Snapshot;
import apigw.core.snapshot.SnapshotCompiler;
import apigw.core.snapshot.SnapshotHolder;
import apigw.model.ApiKeyHash;
import apigw.model.ConfigDecoder;
import apigw.observability.metrics.MetricRegistry;
import apigw.plugins.BuiltinPlugins;
import apigw.plugins.cache.ResponseCache;
import apigw.plugins.testing.TestJwt;
import io.vertx.core.Future;
import io.vertx.core.Vertx;
import io.vertx.core.VertxOptions;
import io.vertx.core.http.HttpServer;
import io.vertx.core.http.HttpServerOptions;
import io.vertx.core.http.UpgradeRejectedException;
import io.vertx.core.http.WebSocket;
import io.vertx.core.http.WebSocketClient;
import io.vertx.core.http.WebSocketClientOptions;
import io.vertx.core.http.WebSocketConnectOptions;
import io.vertx.core.json.JsonObject;
import io.vertx.core.net.PemTrustOptions;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.security.KeyPair;
import java.time.Clock;
import java.time.Duration;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;

/**
 * WebSockets through the real server and the real plugins (ADR 0030): who may connect, what the upstream
 * sees of the credential, and when an open connection loses its permission.
 */
@Timeout(30)
class WebSocketPipelineTest {

    private static final Path TLS = Path.of(System.getProperty("gw.test.tls.dir", "build/test-tls"));
    private static final KeyPair RSA = TestJwt.rsa();
    private static final String SECRET_A = ApiKeyHash.newSecret();
    private static final String SECRET_B = ApiKeyHash.newSecret();
    private static final String HASH_A = ApiKeyHash.hash(SECRET_A);
    private static final String HASH_B = ApiKeyHash.hash(SECRET_B);
    private static final String KEY_A = "keyA_0001." + SECRET_A;
    private static final String KEY_B = "keyB_0001." + SECRET_B;
    private static final String CONSUMER_A = "{\"id\":\"c-a\",\"tenantId\":\"a\",\"username\":\"alice\"}";
    private static final String CREDENTIAL_A = credentialA(HASH_A);

    private final MetricRegistry metrics = new MetricRegistry();
    private final SnapshotHolder snapshots = new SnapshotHolder();
    private Vertx vertx;
    private SnapshotCompiler compiler;
    private GatewayServer server;
    private WebSocketClient client;
    private int upstreamPort;

    /** A connected client: the headers its upstream saw, then echoes. */
    private static final class Session {
        final WebSocket ws;
        final BlockingQueue<String> messages = new LinkedBlockingQueue<>();
        JsonObject seen;

        Session(WebSocket ws) {
            this.ws = ws;
        }

        String echo(String text) throws Exception {
            await(ws.writeTextMessage(text));
            return messages.poll(5, TimeUnit.SECONDS);
        }

        boolean closedWithin(long ms) throws InterruptedException {
            long end = System.currentTimeMillis() + ms;
            while (!ws.isClosed() && System.currentTimeMillis() < end) {
                Thread.sleep(20);
            }
            return ws.isClosed();
        }
    }

    @BeforeEach
    void start() throws Exception {
        vertx = Vertx.vertx(new VertxOptions().setEventLoopPoolSize(2));
        HttpServer upstream = await(vertx.createHttpServer(new HttpServerOptions().setHost("127.0.0.1").setPort(0)
                .addWebSocketSubProtocol("chat")).requestHandler(req -> {
                    if (!req.canUpgradeToWebSocket()) {
                        req.response().end("page");
                        return;
                    }
                    JsonObject h = new JsonObject();
                    req.headers().forEach(e -> h.put(e.getKey().toLowerCase(Locale.ROOT), e.getValue()));
                    req.toWebSocket().onSuccess(ws -> {
                        ws.writeTextMessage(h.encode());
                        ws.textMessageHandler(ws::writeTextMessage);
                    });
                }).listen());
        upstreamPort = upstream.actualPort();
        GatewayTelemetry telemetry = new GatewayTelemetry(metrics, TelemetryConfig.AccessLogMode.ALL, null);
        compiler = new SnapshotCompiler(BuiltinPlugins.registry(), new PluginServices(Map.of(
                RouteTelemetryFactory.class, telemetry, ResponseCache.class, new ResponseCache(1 << 20, null))),
                Clock.systemUTC());
        publish(CONSUMER_A, CREDENTIAL_A, "");
        BootstrapConfig config = new BootstrapConfig("127.0.0.1", 0, 0, 0, 2,
                Optional.of(new BootstrapConfig.TlsFiles(TLS.resolve("server.pem"), TLS.resolve("server-key.pem"))),
                Duration.ofSeconds(1));
        server = new GatewayServer(vertx, config, new Readiness(), snapshots, Upstreams.create(vertx),
                new Observability(metrics, telemetry));
        await(server.start());
        client = vertx.createWebSocketClient(new WebSocketClientOptions()
                .setTrustOptions(new PemTrustOptions().addCertPath(TLS.resolve("ca.pem").toString())));
    }

    @AfterEach
    void stop() throws Exception {
        await(server.stop());
        await(vertx.close());
    }

    private static <T> T await(Future<T> f) throws Exception {
        return f.toCompletionStage().toCompletableFuture().get(20, TimeUnit.SECONDS);
    }

    private static String credentialA(String hash) {
        return "{\"id\":\"k-a\",\"consumerId\":\"c-a\",\"tenantId\":\"a\",\"type\":\"api-key\","
                + "\"keyId\":\"keyA_0001\",\"hash\":\"" + hash + "\"}";
    }

    private void publish(String consumers, String credentials, String revoked) throws Exception {
        String issuers = "\"issuers\":[{\"issuer\":\"https://idp.test\",\"audiences\":[\"live\"],"
                + "\"algorithms\":[\"RS256\"],\"consumerClaim\":\"cid\",\"tenantClaim\":\"tid\",\"jwks\":"
                + TestJwt.jwks(TestJwt.jwk(RSA, "k", "RS256")) + "}],\"clockSkewSeconds\":0";
        String jwt = "{\"name\":\"jwt\",\"config\":{" + issuers + ",\"websocketProtocol\":true";
        String key = "{\"name\":\"key-auth\",\"config\":{\"websocketProtocol\":true";
        String json = "{\"schemaVersion\":1,\"settings\":{\"upstreamAllowCidrs\":[\"127.0.0.0/8\"]},"
                + "\"upstreams\":[{\"id\":\"u\",\"targets\":[{\"host\":\"127.0.0.1\",\"port\":" + upstreamPort + "}]}],"
                + "\"services\":[{\"id\":\"s\",\"upstreamId\":\"u\"}],\"routes\":["
                + route("jwt", jwt + "}}", "")
                + "," + route("jwt-hidden", jwt + ",\"forwardToken\":false}}", "")
                + "," + route("header-only", "{\"name\":\"jwt\",\"config\":{" + issuers + "}}", "")
                + "," + route("key", key + "}}", "")
                + "," + route("either", jwt + ",\"optional\":true}}," + key + "}}", "")
                + "," + route("tenant", jwt + ",\"optional\":true}}," + key + "}}", ",\"tenantId\":\"a\"")
                + "," + route("cached", "{\"name\":\"cache\",\"config\":{\"ttlSeconds\":60}}", "")
                + "],\"consumers\":[{\"id\":\"c-b\",\"tenantId\":\"b\",\"username\":\"bob\"}"
                + (consumers.isEmpty() ? "" : "," + consumers) + "],\"credentials\":["
                + "{\"id\":\"k-b\",\"consumerId\":\"c-b\",\"tenantId\":\"b\",\"type\":\"api-key\","
                + "\"keyId\":\"keyB_0001\",\"hash\":\"" + HASH_B + "\"}"
                + (credentials.isEmpty() ? "" : "," + credentials) + "],\"revokedTokens\":[" + revoked + "]}";
        Snapshot s = compiler.compile(ConfigDecoder.decode(json.getBytes(StandardCharsets.UTF_8)));
        snapshots.publish(s);
        compiler.services().published(s.resources());
    }

    private static String route(String id, String plugins, String extra) {
        return "{\"id\":\"" + id + "\",\"path\":\"/" + id + "\",\"serviceId\":\"s\",\"websocket\":{},\"plugins\":["
                + plugins + "]" + extra + "}";
    }

    private static String token(long secondsLeft, String extra) {
        long now = System.currentTimeMillis() / 1000;
        return sign(header("RS256", "k"), "{\"iss\":\"https://idp.test\",\"sub\":\"user-1\",\"aud\":\"live\",\"iat\":"
                + (now - 100) + ",\"exp\":" + (now + secondsLeft) + extra + "}", "RS256", RSA.getPrivate());
    }

    private static WebSocketConnectOptions to(String path) {
        return new WebSocketConnectOptions().setHost("localhost").setURI(path);
    }

    private Session connect(WebSocketConnectOptions o) throws Exception {
        if (!Boolean.TRUE.equals(o.isSsl())) {
            o.setPort(server.httpPort());
        }
        BlockingQueue<Session> ready = new LinkedBlockingQueue<>();
        await(client.connect(o).onSuccess(ws -> {
            Session s = new Session(ws);
            ws.textMessageHandler(s.messages::add);
            ready.add(s);
        }));
        Session s = ready.poll(5, TimeUnit.SECONDS);
        s.seen = new JsonObject(s.messages.poll(5, TimeUnit.SECONDS));
        return s;
    }

    private Session connect(String path, String... protocols) throws Exception {
        return connect(to(path).setSubProtocols(List.of(protocols)));
    }

    private void refused(int status, WebSocketConnectOptions o) {
        assertThatThrownBy(() -> connect(o)).isInstanceOf(ExecutionException.class)
                .cause().isInstanceOfSatisfying(UpgradeRejectedException.class,
                        e -> assertThat(e.getStatus()).isEqualTo(status));
    }

    private void refused(int status, String path, String... protocols) {
        refused(status, to(path).setSubProtocols(List.of(protocols)));
    }

    // ---- who may connect ------------------------------------------------------------------------

    @Test
    void acceptsATokenInTheHeaderAndAsASubprotocol() throws Exception {
        String token = token(60, "");
        Session header = connect(to("/jwt").addHeader("authorization", "Bearer " + token));
        assertThat(header.seen.getString("x-authenticated-user")).isEqualTo("user-1");
        assertThat(header.echo("hi")).isEqualTo("hi");

        Session browser = connect("/jwt", "apigw.auth", "bearer." + token);
        assertThat(browser.ws.subProtocol()).isEqualTo("apigw.auth");
        assertThat(browser.seen.getString("x-authenticated-user")).isEqualTo("user-1");
        assertThat(browser.seen.containsKey("sec-websocket-protocol")).isFalse();
        // forwardToken (default on) means the same to the upstream however the token arrived.
        assertThat(browser.seen.getString("authorization")).isEqualTo("Bearer " + token);

        Session chat = connect("/jwt-hidden", "chat", "apigw.auth", "bearer." + token);
        assertThat(chat.ws.subProtocol()).isEqualTo("chat");
        assertThat(chat.seen.getString("sec-websocket-protocol")).isEqualTo("chat");
        assertThat(chat.seen.encode()).doesNotContain(token);
    }

    @Test
    void acceptsAnApiKeyInTheHeaderAndAsASubprotocol() throws Exception {
        assertThat(connect(to("/key").addHeader("x-api-key", KEY_A)).seen.getString("x-consumer-id")).isEqualTo("c-a");
        Session browser = connect("/key", "apigw.auth", "apikey." + KEY_A);
        assertThat(browser.ws.subProtocol()).isEqualTo("apigw.auth");
        assertThat(browser.seen.getString("x-consumer-id")).isEqualTo("c-a");
        assertThat(browser.seen.encode()).doesNotContain(SECRET_A);
    }

    @Test
    void eitherCredentialWorksAndNeitherReachesTheUpstream() throws Exception {
        String token = token(60, "");
        assertThat(connect("/either", "apigw.auth", "bearer." + token).seen.getString("x-authenticated-user"))
                .isEqualTo("user-1");
        assertThat(connect("/either", "apigw.auth", "apikey." + KEY_A).seen.getString("x-consumer-id"))
                .isEqualTo("c-a");
        Session both = connect("/either", "apigw.auth", "bearer." + token, "apikey." + KEY_A);
        assertThat(both.seen.getString("x-authenticated-user")).isEqualTo("user-1");
        assertThat(both.seen.encode()).doesNotContain(SECRET_A);
        refused(401, "/either");
    }

    @Test
    void refusesMissingAndBadCredentials() throws Exception {
        String good = token(60, "");
        refused(401, "/jwt");
        refused(401, "/jwt", "apigw.auth");
        refused(401, "/jwt", "apigw.auth", "bearer." + token(-5, ""));
        refused(401, "/jwt", "apigw.auth", "bearer." + good.substring(0, good.length() - 6) + "AAAAAA");
        refused(401, "/jwt", "apigw.auth", "bearer.");
        // Two tokens: never guess which one counts.
        refused(401, "/jwt", "bearer." + good, "bearer." + token(60, ",\"n\":1"));
        refused(401, "/key", "apigw.auth", "apikey.keyA_0001." + SECRET_B);
        refused(401, "/key", "apigw.auth", "apikey.nope");
        // The subprotocol form is opt-in, and only for handshakes.
        refused(401, "/header-only", "apigw.auth", "bearer." + good);
        HttpResponse<String> plain = get("/jwt", "Sec-WebSocket-Protocol", "bearer." + good);
        assertThat(plain.statusCode()).isEqualTo(401);
        // A credential in the URL is not a credential.
        refused(401, "/jwt?access_token=" + good);
    }

    @Test
    void enforcesTenants() throws Exception {
        assertThat(connect("/tenant", "apigw.auth", "apikey." + KEY_A).seen.getString("x-tenant-id")).isEqualTo("a");
        assertThat(connect("/tenant", "apigw.auth", "bearer." + token(60, ",\"tid\":\"a\"")).seen
                .getString("x-tenant-id")).isEqualTo("a");
        refused(403, "/tenant", "apigw.auth", "apikey." + KEY_B);
        refused(403, "/tenant", "apigw.auth", "bearer." + token(60, ",\"tid\":\"b\""));
        refused(403, "/tenant", "apigw.auth", "bearer." + token(60, ""));
    }

    @Test
    void worksOverTls() throws Exception {
        Session s = connect(to("/jwt").setSsl(true).setPort(server.httpsPort())
                .addHeader("authorization", "Bearer " + token(60, "")));
        assertThat(s.seen.getString("x-forwarded-proto")).isEqualTo("https");
        assertThat(s.echo("secret")).isEqualTo("secret");
        assertThat(series("gw_connections_active{listener=\"https\"}")).isEqualTo(1);
        await(s.ws.close());
        eventually(() -> assertThat(series("gw_connections_active{listener=\"https\"}")).isZero());
    }

    @Test
    void aCachedPageDoesNotAnswerAHandshake() throws Exception {
        assertThat(get("/cached").body()).isEqualTo("page");
        assertThat(get("/cached").headers().firstValue("x-cache")).contains("HIT");
        assertThat(connect("/cached").echo("hi")).isEqualTo("hi");
        assertThat(get("/cached").body()).isEqualTo("page");
    }

    // ---- losing permission while open -----------------------------------------------------------

    @Test
    void closesWhenTheTokenExpires() throws Exception {
        Session brief = connect("/jwt", "apigw.auth", "bearer." + token(2, ""));
        Session lasting = connect("/jwt", "apigw.auth", "bearer." + token(60, ""));
        assertThat(brief.echo("hi")).isEqualTo("hi");
        assertThat(brief.closedWithin(6_000)).isTrue();
        assertThat(lasting.echo("still here")).isEqualTo("still here");
        eventually(() -> assertThat(series("gw_websocket_closed_total{route=\"jwt\",reason=\"expired\"}"))
                .isEqualTo(1));
    }

    @Test
    void closesWhenTheCredentialIsRevoked() throws Exception {
        String until = "\"expiresAt\":\"2099-01-01T00:00:00Z\"}";
        Session stolen = connect("/jwt", "bearer." + token(60, ",\"jti\":\"t-1\""), "apigw.auth");
        Session other = connect("/jwt", "bearer." + token(60, ",\"jti\":\"t-2\""), "apigw.auth");
        Session mapped = connect("/jwt", "bearer." + token(60, ",\"cid\":\"c-a\""), "apigw.auth");
        Session key = connect("/key", "apikey." + KEY_A, "apigw.auth");
        Session otherKey = connect("/key", "apikey." + KEY_B, "apigw.auth");

        publish(CONSUMER_A, CREDENTIAL_A, "{\"id\":\"r1\",\"jti\":\"t-1\"," + until);
        assertThat(stolen.closedWithin(4_000)).isTrue();
        assertThat(key.echo("a")).isEqualTo("a");

        // A new secret under the same key ID is a different key.
        publish(CONSUMER_A, credentialA(ApiKeyHash.hash(ApiKeyHash.newSecret())), "");
        assertThat(key.closedWithin(4_000)).isTrue();
        assertThat(mapped.echo("b")).isEqualTo("b");

        publish("", "", "");
        assertThat(mapped.closedWithin(4_000)).isTrue();
        assertThat(other.echo("c")).isEqualTo("c");
        assertThat(otherKey.echo("d")).isEqualTo("d");
        eventually(() -> {
            // Counters of a route restart when a publish drops and recreates them; both reasons are visible.
            assertThat(series("gw_websocket_closed_total{route=\"jwt\",reason=\"revoked\"}")).isPositive();
            assertThat(series("gw_websocket_closed_total{route=\"key\",reason=\"revoked\"}")).isPositive();
        });
    }

    // ---- telemetry ------------------------------------------------------------------------------

    @Test
    void countsConnectionsBytesAndCloses() throws Exception {
        Session s = connect("/key", "apigw.auth", "apikey." + KEY_A);
        s.echo("x".repeat(1000));
        assertThat(series("gw_websocket_connections{route=\"key\"}")).isEqualTo(1);
        assertThat(series("gw_requests_total{route=\"key\",code=\"1xx\"}")).isEqualTo(1);
        // Reported while the connection is open, not only at the end.
        eventually(() -> assertThat(series("gw_websocket_bytes_total{route=\"key\",from=\"client\"}"))
                .isGreaterThanOrEqualTo(1000));
        assertThat(s.ws.isClosed()).isFalse();
        await(s.ws.close());
        eventually(() -> {
            String text = metrics.scrape();
            assertThat(text).doesNotContain("gw_websocket_connections{route=\"key\"}");
            assertThat(series("gw_websocket_closed_total{route=\"key\",reason=\"client\"}")
                    + series("gw_websocket_closed_total{route=\"key\",reason=\"upstream\"}")).isEqualTo(1);
            assertThat(series("gw_connections_active{listener=\"http\"}")).isZero();
            assertThat(series("gw_upstream_inflight{upstream=\"u\"}")).isZero();
            assertThat(text).doesNotContain(SECRET_A);
        });
    }

    private HttpResponse<String> get(String path, String... headers) throws Exception {
        HttpRequest.Builder b = HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + server.httpPort() + path))
                .timeout(Duration.ofSeconds(5));
        if (headers.length > 0) {
            b.headers(headers);
        }
        try (HttpClient http = HttpClient.newBuilder().version(HttpClient.Version.HTTP_1_1).build()) {
            return http.send(b.build(), HttpResponse.BodyHandlers.ofString());
        }
    }

    private double series(String name) {
        for (String line : metrics.scrape().split("\n")) {
            if (line.startsWith(name + " ")) {
                return Double.parseDouble(line.substring(name.length() + 1));
            }
        }
        return 0;
    }

    private static void eventually(Runnable check) throws InterruptedException {
        long end = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
        while (true) {
            try {
                check.run();
                return;
            } catch (AssertionError e) {
                if (System.nanoTime() > end) {
                    throw e;
                }
                Thread.sleep(50);
            }
        }
    }
}
