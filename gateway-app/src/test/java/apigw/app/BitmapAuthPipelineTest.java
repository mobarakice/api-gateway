package apigw.app;

import static apigw.plugins.testing.TestJwt.header;
import static apigw.plugins.testing.TestJwt.sign;
import static org.assertj.core.api.Assertions.assertThat;
import static org.awaitility.Awaitility.await;

import apigw.core.pipeline.Pipeline;
import apigw.core.plugin.PluginServices;
import apigw.core.snapshot.Snapshot;
import apigw.core.snapshot.SnapshotCompiler;
import apigw.core.snapshot.SnapshotHolder;
import apigw.model.ConfigDecoder;
import apigw.plugins.BuiltinPlugins;
import apigw.plugins.bitmapauth.BitmapAuthService;
import apigw.plugins.bitmapauth.BitmapStore;
import apigw.plugins.bitmapauth.PermissionServiceClient;
import apigw.plugins.bitmapauth.ServiceBreaker;
import apigw.plugins.testing.TestJwt;
import apigw.proxy.HttpForwarder;
import io.vertx.core.Future;
import io.vertx.core.Vertx;
import io.vertx.core.VertxOptions;
import io.vertx.core.VerticleBase;
import io.vertx.core.http.HttpServer;
import io.vertx.core.http.HttpServerOptions;
import io.vertx.core.json.JsonObject;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.security.KeyPair;
import java.time.Clock;
import java.time.Duration;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;

/**
 * {@code bitmap-auth} through the real pipeline (ADR 0030): jwt before it, an in-memory bitmap store with the
 * Redis semantics (missing keys read as 0) that can be made to fail, and a real HTTP permission service stub
 * behind the real {@link PermissionServiceClient} and breaker. Redis itself is covered by {@code BitmapAuthIT}.
 * Runs on the JVM and as a native image ({@code nativeTest}).
 */
class BitmapAuthPipelineTest {

    private static final String ISS = "https://login.test";
    private static final KeyPair RSA = TestJwt.rsa();
    private static final FakeStore STORE = new FakeStore();
    private static final AtomicReference<String> SERVICE_ANSWER = new AtomicReference<>("allow");
    private static final AtomicInteger SERVICE_CALLS = new AtomicInteger();
    private static final AtomicReference<JsonObject> SERVICE_LAST = new AtomicReference<>();
    private static final AtomicReference<String> SERVICE_AUTH = new AtomicReference<>();
    private static final SnapshotHolder HOLDER = new SnapshotHolder();
    private static final HttpClient HTTP = HttpClient.newBuilder().version(HttpClient.Version.HTTP_1_1)
            .connectTimeout(Duration.ofSeconds(5)).build();

    private static Vertx vertx;
    private static BitmapAuthService service;
    private static volatile int upstreamPort;
    private static volatile int gatewayPort;

    @BeforeAll
    static void start() throws Exception {
        vertx = Vertx.vertx(new VertxOptions().setEventLoopPoolSize(2));
        HttpServer upstream = get(vertx.createHttpServer(new HttpServerOptions().setHost("127.0.0.1").setPort(0))
                .requestHandler(req -> {
                    JsonObject h = new JsonObject();
                    req.headers().forEach(e -> h.put(e.getKey().toLowerCase(Locale.ROOT), e.getValue()));
                    req.response().putHeader("content-type", "application/json")
                            .end(new JsonObject().put("path", req.path()).put("headers", h).encode());
                }).listen());
        upstreamPort = upstream.actualPort();
        HttpServer permissions = get(vertx.createHttpServer(new HttpServerOptions().setHost("127.0.0.1").setPort(0))
                .requestHandler(req -> req.body().onSuccess(b -> {
                    SERVICE_CALLS.incrementAndGet();
                    SERVICE_AUTH.set(req.getHeader("authorization"));
                    SERVICE_LAST.set(new JsonObject(b));
                    switch (SERVICE_ANSWER.get()) {
                        case "allow" -> req.response().end("{\"allowed\":true}");
                        case "deny" -> req.response().end("{\"allowed\":false}");
                        case "slow" -> vertx.setTimer(1000, t -> req.response().end("{\"allowed\":true}"));
                        case "garbage" -> req.response().end("{\"allowed\":\"yes\"}");
                        default -> req.response().setStatusCode(500).end();
                    }
                })).listen());
        PermissionServiceClient client = new PermissionServiceClient(vertx, new PermissionServiceClient.Settings(
                URI.create("http://127.0.0.1:" + permissions.actualPort() + "/internal/permissions/check"),
                Optional.empty(), "svc-token-123", Duration.ofSeconds(1), 4));
        service = new BitmapAuthService(STORE, client, new BitmapAuthService.FallbackSettings(64,
                new ServiceBreaker.Settings(4, 4, 50, 400, 1)), 1000);
        SnapshotCompiler compiler = new SnapshotCompiler(BuiltinPlugins.registry(),
                new PluginServices(Map.of(BitmapAuthService.class, service)), Clock.systemUTC());
        Snapshot s = compiler.compile(ConfigDecoder.decode(config().getBytes(StandardCharsets.UTF_8)));
        HOLDER.publish(s);
        int[] port = new int[1];
        get(vertx.deployVerticle(new VerticleBase() {
            @Override
            public Future<?> start() {
                return vertx.createHttpServer(new HttpServerOptions().setHost("127.0.0.1").setPort(0))
                        .requestHandler(new Pipeline(HOLDER, new HttpForwarder(vertx))).listen()
                        .onSuccess(srv -> port[0] = srv.actualPort());
            }
        }));
        gatewayPort = port[0];
        // perm:index and bitmaps as the auth service writes them at login (architecture.md layout, chunk 256).
        STORE.index.put("GET:/api/orders/{id}", 16L);
        STORE.index.put("DELETE:/api/orders/{id}", 3L);
        STORE.index.put("GET:/api/reports", 300L); // chunk 1, offset 44
        STORE.index.put("POST:/api/orders/{id}", 5L);
        STORE.index.put("GET:/api/probe", 16L);
        STORE.set("role:2:perm:0", 16);
        STORE.set("role:2:perm:1", 44);
        STORE.set("user:1:allow:0", 5);
        STORE.set("user:9:deny:0", 16);
    }

    @AfterAll
    static void stop() throws Exception {
        get(vertx.close());
    }

    @AfterEach
    void healRedis() {
        STORE.failing = false;
        STORE.connected = true;
        SERVICE_ANSWER.set("allow");
        // Let the 1 s degraded window pass, so the next test starts on Redis again (the probe route has no
        // fallback: it answers 200 only when Redis decided).
        await().atMost(5, TimeUnit.SECONDS).until(() -> call("GET", "/api/probe", token("1", "s1", "2"))
                .statusCode() == 200);
    }

    private static String config() {
        String jwks = TestJwt.jwks(TestJwt.jwk(RSA, "k1", "RS256"));
        String jwt = """
                {"name": "jwt", "config": {"issuers": [{"issuer": "%s", "audiences": ["api"],
                  "algorithms": ["RS256"], "jwks": %s}]}}""".replace('\n', ' ').formatted(ISS, jwks);
        return """
                {"schemaVersion": 1,
                 "settings": {"upstreamAllowCidrs": ["127.0.0.0/8"]},
                 "upstreams": [{"id": "u", "targets": [{"host": "127.0.0.1", "port": %1$d}]}],
                 "services": [{"id": "s", "upstreamId": "u", "plugins": [%2$s]}],
                 "routes": [
                   {"id": "orders", "path": "/api/orders/{id}", "match": "template", "serviceId": "s",
                    "plugins": [{"name": "bitmap-auth", "config": {"fallback": {"enabled": true,
                                 "timeoutMs": 300, "decisionCacheSeconds": 0}}}]},
                   {"id": "reports", "path": "/api/reports", "match": "exact", "serviceId": "s",
                    "plugins": [{"name": "bitmap-auth", "config": {"fallback": {"enabled": true,
                                 "timeoutMs": 300, "decisionCacheSeconds": 60}}}]},
                   {"id": "admin", "path": "/api/admin", "match": "exact", "serviceId": "s",
                    "plugins": [{"name": "bitmap-auth"}]},
                   {"id": "probe", "path": "/api/probe", "match": "exact", "serviceId": "s",
                    "plugins": [{"name": "bitmap-auth"}]},
                   {"id": "login", "path": "/api/auth/login", "match": "exact", "serviceId": "s",
                    "plugins": [{"name": "jwt", "enabled": false}]}
                 ]}""".replace('\n', ' ').formatted(upstreamPort, jwt);
    }

    private static String token(String uid, String sid, String roleId) {
        long now = System.currentTimeMillis() / 1000;
        StringBuilder c = new StringBuilder("{\"iss\":\"" + ISS + "\",\"sub\":\"u\",\"aud\":\"api\",\"iat\":"
                + (now - 5) + ",\"exp\":" + (now + 300));
        if (uid != null) {
            c.append(",\"uid\":").append(uid.chars().allMatch(Character::isDigit) ? uid : "\"" + uid + "\"");
        }
        if (sid != null) {
            c.append(",\"sid\":\"").append(sid).append('"');
        }
        if (roleId != null) {
            c.append(",\"roleId\":").append(roleId);
        }
        return "Bearer " + sign(header("RS256", "k1"), c.append('}').toString(), "RS256", RSA.getPrivate());
    }

    private static HttpResponse<String> call(String method, String path, String auth, String... headers)
            throws Exception {
        HttpRequest.Builder b = HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + gatewayPort + path))
                .timeout(Duration.ofSeconds(10)).method(method, HttpRequest.BodyPublishers.noBody());
        if (auth != null) {
            b.header("authorization", auth);
        }
        for (int i = 0; i < headers.length; i += 2) {
            b.header(headers[i], headers[i + 1]);
        }
        return HTTP.send(b.build(), HttpResponse.BodyHandlers.ofString());
    }

    @Test
    void roleAllowAndDenyBitmapsDecide() throws Exception {
        // Role 2 grants bit 16 (GET /api/orders/{id}): allowed, identity forwarded, client copies replaced.
        HttpResponse<String> ok = call("GET", "/api/orders/123", token("1", "s1", "2"),
                "x-user-id", "999", "x-role-id", "1");
        assertThat(ok.statusCode()).isEqualTo(200);
        JsonObject h = new JsonObject(ok.body()).getJsonObject("headers");
        assertThat(h.getString("x-user-id")).isEqualTo("1");
        assertThat(h.getString("x-session-id")).isEqualTo("s1");
        assertThat(h.getString("x-role-id")).isEqualTo("2");
        // Bit 5 is not in the role, but user 1 has an allow override; user 3 does not.
        assertThat(call("POST", "/api/orders/7", token("1", "s1", "2")).statusCode()).isEqualTo(200);
        assertThat(call("POST", "/api/orders/7", token("3", "s3", "2")).statusCode()).isEqualTo(403);
        // Deny wins over the role: user 9 is denied bit 16.
        assertThat(call("GET", "/api/orders/7", token("9", "s9", "2")).statusCode()).isEqualTo(403);
        // Bit 3 (DELETE) is in nobody's bitmap.
        assertThat(call("DELETE", "/api/orders/7", token("1", "s1", "2")).statusCode()).isEqualTo(403);
        // Bit 300 lives in chunk 1 at offset 44.
        assertThat(call("GET", "/api/reports", token("4", "s4", "2")).statusCode()).isEqualTo(200);
        assertThat(call("GET", "/api/reports", token("4", "s4", "5")).statusCode()).isEqualTo(403);
        assertThat(service.decisions(BitmapAuthService.DENY, BitmapAuthService.SOURCE_REDIS)).isPositive();
    }

    @Test
    void unregisteredPermissionsAreForbiddenAndCachedAsUnknown() throws Exception {
        int before = STORE.indexReads.get();
        for (int i = 0; i < 5; i++) {
            HttpResponse<String> r = call("GET", "/api/admin", token("1", "s1", "2"));
            assertThat(r.statusCode()).isEqualTo(403);
            assertThat(r.body()).contains("requestId").doesNotContain("GET:/api/admin", "perm:index");
        }
        assertThat(STORE.indexReads.get() - before).isEqualTo(1); // negative cache
    }

    @Test
    void missingOrUnsafeClaimsAre401() throws Exception {
        assertThat(call("GET", "/api/orders/1", null).statusCode()).isEqualTo(401); // jwt: no token
        assertThat(call("GET", "/api/orders/1", token(null, "s1", "2")).statusCode()).isEqualTo(401);
        assertThat(call("GET", "/api/orders/1", token("1", null, "2")).statusCode()).isEqualTo(401);
        assertThat(call("GET", "/api/orders/1", token("1", "s1", null)).statusCode()).isEqualTo(401);
        HttpResponse<String> inj = call("GET", "/api/orders/1", token("1}:x", "s1", "2"));
        assertThat(inj.statusCode()).isEqualTo(401);
        assertThat(inj.headers().firstValue("www-authenticate")).hasValue("Bearer realm=\"gateway\"");
        assertThat(STORE.keysRead).noneMatch(k -> k.contains("}:x"));
        // A route without the plugin does not check permissions.
        assertThat(call("GET", "/api/auth/login", null).statusCode()).isEqualTo(200);
    }

    @Test
    void redisFailureFallsBackToTheService() throws Exception {
        STORE.failing = true;
        int calls = SERVICE_CALLS.get();
        HttpResponse<String> allowed = call("GET", "/api/orders/42", token("1", "s1", "2"));
        assertThat(allowed.statusCode()).isEqualTo(200);
        assertThat(new JsonObject(allowed.body()).getJsonObject("headers").getString("x-user-id")).isEqualTo("1");
        assertThat(SERVICE_LAST.get().encode()).isEqualTo(new JsonObject().put("uid", "1").put("sid", "s1")
                .put("roleId", "2").put("method", "GET").put("permKey", "GET:/api/orders/{id}").encode());
        assertThat(SERVICE_AUTH.get()).isEqualTo("Bearer svc-token-123");
        SERVICE_ANSWER.set("deny");
        assertThat(call("GET", "/api/orders/42", token("1", "s1", "2")).statusCode()).isEqualTo(403);
        // Within the degraded window Redis is skipped even if it is back.
        STORE.failing = false;
        assertThat(call("GET", "/api/orders/42", token("1", "s1", "2")).statusCode()).isEqualTo(403);
        assertThat(SERVICE_CALLS.get() - calls).isEqualTo(3);
        STORE.connected = false; // disconnected: no Redis command is even tried
        int reads = STORE.checks.get();
        SERVICE_ANSWER.set("allow");
        assertThat(call("GET", "/api/orders/42", token("1", "s1", "2")).statusCode()).isEqualTo(200);
        assertThat(STORE.checks.get()).isEqualTo(reads);
    }

    @Test
    void serviceDecisionsAreCachedPerSession() throws Exception {
        STORE.connected = false;
        int calls = SERVICE_CALLS.get();
        for (int i = 0; i < 3; i++) {
            assertThat(call("GET", "/api/reports", token("4", "s4", "2")).statusCode()).isEqualTo(200);
        }
        assertThat(SERVICE_CALLS.get() - calls).isEqualTo(1);
        // Another session of the same user is asked again (a revoked session must not ride on a cached answer).
        assertThat(call("GET", "/api/reports", token("4", "s5", "2")).statusCode()).isEqualTo(200);
        assertThat(SERVICE_CALLS.get() - calls).isEqualTo(2);
        assertThat(service.decisions(BitmapAuthService.ALLOW, BitmapAuthService.SOURCE_CACHE)).isPositive();
    }

    @Test
    void failingServiceOpensTheBreakerAndGives503() throws Exception {
        STORE.connected = false;
        assertThat(call("GET", "/api/admin", token("1", "s1", "2")).statusCode()).isEqualTo(503); // no fallback
        for (String failure : new String[] {"error", "garbage", "slow", "error"}) {
            SERVICE_ANSWER.set(failure);
            HttpResponse<String> r = call("GET", "/api/orders/1", token("1", "s1", "2"));
            assertThat(r.statusCode()).as(failure).isEqualTo(503);
            assertThat(r.headers().firstValue("retry-after")).hasValue("1");
            assertThat(r.body()).doesNotContain("127.0.0.1", "svc-token");
        }
        assertThat(service.breakerOpen()).isTrue();
        int calls = SERVICE_CALLS.get();
        SERVICE_ANSWER.set("allow");
        long started = System.nanoTime();
        assertThat(call("GET", "/api/orders/1", token("1", "s1", "2")).statusCode()).isEqualTo(503);
        assertThat(SERVICE_CALLS.get()).isEqualTo(calls); // open: not called
        assertThat(TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - started)).isLessThan(250);
        // After openMs one trial goes through and closes the breaker.
        await().atMost(5, TimeUnit.SECONDS).until(() -> call("GET", "/api/orders/1", token("1", "s1", "2"))
                .statusCode() == 200);
        assertThat(service.breakerOpen()).isFalse();
        assertThat(service.serviceCalls(BitmapAuthService.CALL_REJECTED)).isPositive();
    }

    static <T> T get(Future<T> f) throws Exception {
        return f.toCompletionStage().toCompletableFuture().get(20, TimeUnit.SECONDS);
    }

    /** Redis bitmap semantics in memory: absent keys and bits read as 0. */
    static final class FakeStore implements BitmapStore {
        final Map<String, Long> index = new ConcurrentHashMap<>();
        final Map<String, Set<Long>> bits = new ConcurrentHashMap<>();
        final Set<String> keysRead = ConcurrentHashMap.newKeySet();
        final AtomicInteger indexReads = new AtomicInteger();
        final AtomicInteger checks = new AtomicInteger();
        volatile boolean failing;
        volatile boolean connected = true;

        void set(String key, long offset) {
            bits.computeIfAbsent(key, k -> ConcurrentHashMap.newKeySet()).add(offset);
        }

        private boolean bit(String key, long offset) {
            keysRead.add(key);
            return bits.getOrDefault(key, Set.of()).contains(offset);
        }

        @Override
        public boolean ready() {
            return connected;
        }

        @Override
        public Future<Long> permissionId(String indexKey, String permKey, long timeoutMs) {
            indexReads.incrementAndGet();
            if (failing) {
                return Future.failedFuture("redis command timed out");
            }
            return Future.succeededFuture("perm:index".equals(indexKey) ? index.getOrDefault(permKey, UNKNOWN)
                    : UNKNOWN);
        }

        @Override
        public Future<Boolean> check(String roleKey, String allowKey, String denyKey, long offset, long timeoutMs) {
            checks.incrementAndGet();
            if (failing) {
                return Future.failedFuture("redis command timed out");
            }
            if (bit(denyKey, offset)) {
                return Future.succeededFuture(false);
            }
            return Future.succeededFuture(bit(roleKey, offset) || bit(allowKey, offset));
        }
    }
}
