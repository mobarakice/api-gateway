package apigw.it;

import static apigw.plugins.testing.TestJwt.header;
import static apigw.plugins.testing.TestJwt.sign;
import static org.assertj.core.api.Assertions.assertThat;
import static org.awaitility.Awaitility.await;

import apigw.model.ApiKeyHash;
import apigw.testsupport.RedisTestNode;
import io.vertx.core.Future;
import io.vertx.core.Vertx;
import io.vertx.core.http.HttpServer;
import io.vertx.core.http.HttpServerOptions;
import io.vertx.core.json.JsonObject;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * {@code bitmap-auth} (ADR 0030) through a real gateway process (JVM or native binary): HS256 tokens from a
 * secret file as the auth service issues them, a real Redis (ACL user, bitmaps seeded by a separate user the
 * way the auth service writes them at login), and a permission-service stub for the fallback. Covers the
 * permission truth table, chunking, unregistered keys, claim checks, identity headers, Redis paused (fallback
 * allows and denies, breaker opens, 503 without calling the service) and recovery.
 */
class BitmapAuthIT {

    private static final byte[] SECRET = ApiKeyHash.newSecret().getBytes(StandardCharsets.US_ASCII);
    private static final HttpClient HTTP = HttpClient.newBuilder().version(HttpClient.Version.HTTP_1_1)
            .connectTimeout(Duration.ofSeconds(5)).build();
    private static final AtomicReference<String> ANSWER = new AtomicReference<>("allow");
    private static final AtomicInteger SERVICE_CALLS = new AtomicInteger();
    private static final AtomicReference<String> SERVICE_AUTH = new AtomicReference<>();
    private static Vertx vertx;
    private static RedisTestNode redis;
    private static GatewayProcess gw;
    private static volatile int port;

    @TempDir
    static Path dir;

    @BeforeAll
    static void start() throws Exception {
        vertx = Vertx.vertx();
        HttpServer echo = join(vertx.createHttpServer(new HttpServerOptions().setHost("127.0.0.1").setPort(0))
                .requestHandler(req -> {
                    JsonObject h = new JsonObject();
                    req.headers().forEach(e -> h.put(e.getKey().toLowerCase(Locale.ROOT), e.getValue()));
                    req.response().putHeader("content-type", "application/json")
                            .end(new JsonObject().put("headers", h).encode());
                }).listen());
        HttpServer permissions = join(vertx.createHttpServer(new HttpServerOptions().setHost("127.0.0.1")
                .setPort(0)).requestHandler(req -> req.body().onSuccess(b -> {
                    SERVICE_CALLS.incrementAndGet();
                    SERVICE_AUTH.set(req.getHeader("authorization"));
                    switch (ANSWER.get()) {
                        case "allow" -> req.response().end("{\"allowed\":true}");
                        case "deny" -> req.response().end("{\"allowed\":false}");
                        default -> req.response().setStatusCode(503).end();
                    }
                })).listen());
        redis = new RedisTestNode().start();
        // As the auth service writes them (architecture.md): perm:index, role bitmap, allow/deny overrides.
        redis.command("HSET", "perm:index", "GET:/api/orders/{id}", "16", "POST:/api/orders/{id}", "5",
                "DELETE:/api/orders/{id}", "3", "GET:/api/reports", "300");
        redis.command("SETBIT", "role:2:perm:0", "16", "1");
        redis.command("SETBIT", "role:2:perm:1", "44", "1");
        redis.command("SETBIT", "user:1:allow:0", "5", "1");
        redis.command("SETBIT", "user:9:deny:0", "16", "1");
        Path secret = Files.write(dir.resolve("hmac.key"), SECRET);
        Path config = dir.resolve("gateway.json");
        Files.writeString(config, config(echo.actualPort(), secret));
        Path pw = Files.writeString(dir.resolve("redis-password"), redis.password());
        Path token = Files.writeString(dir.resolve("svc-token"), "svc-it-token\n");
        port = Ports.free();
        Map<String, String> env = new HashMap<>(Map.of("GW_BIND_HOST", "127.0.0.1",
                "GW_HTTP_PORT", Integer.toString(port), "GW_HTTPS_PORT", Integer.toString(Ports.free()),
                "GW_STATUS_PORT", Integer.toString(Ports.free()), "GW_EVENT_LOOPS", "2",
                "GW_SHUTDOWN_GRACE_SECONDS", "2", "GW_CONFIG_FILE", config.toString()));
        env.put("GW_REDIS_URL", redis.url());
        env.put("GW_REDIS_USER", RedisTestNode.USER);
        env.put("GW_REDIS_PASSWORD_FILE", pw.toString());
        env.put("GW_BITMAP_AUTH_SERVICE_URL", "http://127.0.0.1:" + permissions.actualPort() + "/check");
        env.put("GW_BITMAP_AUTH_SERVICE_ALLOW_HTTP", "true");
        env.put("GW_BITMAP_AUTH_SERVICE_TOKEN_FILE", token.toString());
        env.put("GW_BITMAP_AUTH_BREAKER_WINDOW", "4");
        env.put("GW_BITMAP_AUTH_BREAKER_MIN_CALLS", "4");
        env.put("GW_BITMAP_AUTH_BREAKER_OPEN_MS", "1000");
        env.put("GW_BITMAP_AUTH_BREAKER_HALF_OPEN_CALLS", "1");
        gw = GatewayProcess.start(List.of(), env);
        gw.awaitLine(l -> l.contains("\"msg\":\"ready revision="), Duration.ofSeconds(60));
        gw.awaitLine(l -> l.contains("redis connected"), Duration.ofSeconds(30));
    }

    @AfterAll
    static void stop() throws Exception {
        for (AutoCloseable c : new AutoCloseable[] {gw, redis}) {
            if (c != null) {
                c.close();
            }
        }
        if (vertx != null) {
            join(vertx.close());
        }
    }

    private static <T> T join(Future<T> f) throws Exception {
        return f.toCompletionStage().toCompletableFuture().get(30, TimeUnit.SECONDS);
    }

    private static String config(int upstream, Path secret) {
        String jwt = "{\"name\":\"jwt\",\"config\":{\"issuers\":[{\"issuer\":\"auth-service\",\"audiences\":[\"api\"],"
                + "\"algorithms\":[\"HS256\"],\"secretFile\":\"" + secret + "\"}],\"forwardToken\":false}}";
        String withFallback = "{\"name\":\"bitmap-auth\",\"config\":{\"fallback\":{\"enabled\":true,"
                + "\"timeoutMs\":500,\"decisionCacheSeconds\":0}}}";
        return "{\"schemaVersion\":1,\"revision\":1,\"settings\":{\"upstreamAllowCidrs\":[\"127.0.0.0/8\"]},"
                + "\"upstreams\":[{\"id\":\"u\",\"targets\":[{\"host\":\"127.0.0.1\",\"port\":" + upstream + "}]}],"
                + "\"services\":[{\"id\":\"s\",\"upstreamId\":\"u\",\"plugins\":[" + jwt + "]}],\"routes\":["
                + "{\"id\":\"orders\",\"path\":\"/api/orders/{id}\",\"match\":\"template\",\"serviceId\":\"s\","
                + "\"plugins\":[" + withFallback + "]},"
                + "{\"id\":\"reports\",\"path\":\"/api/reports\",\"match\":\"exact\",\"serviceId\":\"s\","
                + "\"plugins\":[{\"name\":\"bitmap-auth\"}]},"
                + "{\"id\":\"admin\",\"path\":\"/api/admin\",\"match\":\"exact\",\"serviceId\":\"s\","
                + "\"plugins\":[{\"name\":\"bitmap-auth\"}]}]}";
    }

    private static String token(String uid, String sid, String roleId) {
        long now = System.currentTimeMillis() / 1000;
        String claims = "{\"iss\":\"auth-service\",\"aud\":\"api\",\"iat\":" + (now - 5) + ",\"exp\":" + (now + 300)
                + (uid == null ? "" : ",\"uid\":\"" + uid + "\"") + (sid == null ? "" : ",\"sid\":\"" + sid + "\"")
                + (roleId == null ? "" : ",\"roleId\":" + roleId) + "}";
        return "Bearer " + sign(header("HS256", null), claims, "HS256", SECRET);
    }

    private static HttpResponse<String> call(String method, String path, String auth, String... headers)
            throws Exception {
        HttpRequest.Builder b = HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + path))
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
    void bitmapsDecideAgainstRealRedis() throws Exception {
        HttpResponse<String> ok = call("GET", "/api/orders/123", token("1", "s1", "2"), "x-user-id", "999");
        assertThat(ok.statusCode()).as(ok.body()).isEqualTo(200);
        JsonObject h = new JsonObject(ok.body()).getJsonObject("headers");
        assertThat(h.getString("x-user-id")).isEqualTo("1");
        assertThat(h.getString("x-session-id")).isEqualTo("s1");
        assertThat(h.getString("x-role-id")).isEqualTo("2");
        assertThat(h.getString("authorization")).isNull(); // forwardToken false
        // (role OR allow) AND NOT deny.
        assertThat(call("POST", "/api/orders/1", token("1", "s1", "2")).statusCode()).isEqualTo(200); // allow
        assertThat(call("POST", "/api/orders/1", token("3", "s3", "2")).statusCode()).isEqualTo(403); // neither
        assertThat(call("GET", "/api/orders/1", token("9", "s9", "2")).statusCode()).isEqualTo(403); // deny wins
        assertThat(call("DELETE", "/api/orders/1", token("1", "s1", "2")).statusCode()).isEqualTo(403);
        assertThat(call("GET", "/api/reports", token("4", "s4", "2")).statusCode()).isEqualTo(200); // chunk 1
        assertThat(call("GET", "/api/reports", token("4", "s4", "3")).statusCode()).isEqualTo(403);
        HttpResponse<String> unknown = call("GET", "/api/admin", token("1", "s1", "2"));
        assertThat(unknown.statusCode()).isEqualTo(403);
        assertThat(unknown.body()).contains("requestId").doesNotContain("perm:index", "/api/admin");
        // A grant written while the gateway runs is seen on the next request (bitmaps are not cached).
        redis.command("SETBIT", "user:3:allow:0", "5", "1");
        assertThat(call("POST", "/api/orders/1", token("3", "s3", "2")).statusCode()).isEqualTo(200);
        redis.command("SETBIT", "user:3:deny:0", "5", "1");
        assertThat(call("POST", "/api/orders/1", token("3", "s3", "2")).statusCode()).isEqualTo(403);
    }

    @Test
    void missingOrUnsafeClaimsAre401() throws Exception {
        assertThat(call("GET", "/api/orders/1", null).statusCode()).isEqualTo(401);
        assertThat(call("GET", "/api/orders/1", token(null, "s1", "2")).statusCode()).isEqualTo(401);
        assertThat(call("GET", "/api/orders/1", token("1", "s1", null)).statusCode()).isEqualTo(401);
        assertThat(call("GET", "/api/orders/1", token("1}:x", "s1", "2")).statusCode()).isEqualTo(401);
        assertThat(call("GET", "/api/orders/1", token("1 *", "s1", "2")).statusCode()).isEqualTo(401);
    }

    @Test
    void redisDownUsesTheServiceThenTheBreaker() throws Exception {
        redis.pause();
        try {
            ANSWER.set("allow");
            int before = SERVICE_CALLS.get();
            long start = System.nanoTime();
            HttpResponse<String> r = call("GET", "/api/orders/5", token("3", "s3", "2"));
            assertThat(r.statusCode()).isEqualTo(200);
            assertThat(TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - start)).isLessThan(3000);
            assertThat(SERVICE_CALLS.get()).isGreaterThan(before);
            assertThat(SERVICE_AUTH.get()).isEqualTo("Bearer svc-it-token");
            ANSWER.set("deny");
            assertThat(call("GET", "/api/orders/5", token("1", "s1", "2")).statusCode()).isEqualTo(403);
            // Without a fallback the plugin fails closed.
            HttpResponse<String> closed = call("GET", "/api/reports", token("4", "s4", "2"));
            assertThat(closed.statusCode()).isEqualTo(503);
            assertThat(closed.headers().firstValue("retry-after")).hasValue("1");
            assertThat(closed.body()).doesNotContainIgnoringCase("redis");
            // A failing service opens the breaker: then 503 at once, the service is not called.
            ANSWER.set("down");
            for (int i = 0; i < 4; i++) {
                assertThat(call("GET", "/api/orders/5", token("1", "s1", "2")).statusCode()).isEqualTo(503);
            }
            int calls = SERVICE_CALLS.get();
            ANSWER.set("allow");
            assertThat(call("GET", "/api/orders/5", token("1", "s1", "2")).statusCode()).isEqualTo(503);
            assertThat(SERVICE_CALLS.get()).isEqualTo(calls);
            // After the open period a trial call closes it again.
            await().atMost(10, TimeUnit.SECONDS).until(() -> call("GET", "/api/orders/5", token("1", "s1", "2"))
                    .statusCode() == 200);
        } finally {
            redis.resume();
        }
        // Redis back: decisions come from the bitmaps again (user 9 is denied there, the service would allow).
        await().atMost(15, TimeUnit.SECONDS).until(() -> call("GET", "/api/orders/5", token("9", "s9", "2"))
                .statusCode() == 403);
        assertThat(call("GET", "/api/orders/5", token("1", "s1", "2")).statusCode()).isEqualTo(200);
        assertThat(String.join("\n", gw.output())).doesNotContain("svc-it-token");
    }
}
