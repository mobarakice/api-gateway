package apigw.controlplane.api;

import static org.assertj.core.api.Assertions.assertThat;

import apigw.controlplane.Json;
import apigw.controlplane.audit.AuditLog;
import apigw.controlplane.auth.LocalAuth;
import apigw.controlplane.auth.LoginLimiter;
import apigw.controlplane.auth.MemorySessionStore;
import apigw.controlplane.auth.PasswordHash;
import apigw.controlplane.auth.UsersFile;
import apigw.controlplane.changes.ChangeSets;
import apigw.controlplane.changes.DryRun;
import apigw.controlplane.changes.Limits;
import apigw.controlplane.changes.Publisher;
import apigw.controlplane.store.MemoryKvStore;
import apigw.plugins.BuiltinPlugins;
import com.fasterxml.jackson.databind.JsonNode;
import io.vertx.core.Future;
import io.vertx.core.Vertx;
import io.vertx.core.WorkerExecutor;
import io.vertx.core.http.HttpServer;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;

/** Local username/password sign-in over real HTTP (ADR 0025); etcd is the in-memory stand-in. */
class AdminApiLocalLoginTest {

    private static final String PREFIX = "/gw/local/";
    private static final String PASSWORD = "local admin password";
    private static final HttpClient HTTP = HttpClient.newHttpClient();
    private static Vertx vertx;
    private static HttpServer server;

    @BeforeAll
    static void start() throws Exception {
        vertx = Vertx.vertx();
        MemoryKvStore kv = new MemoryKvStore();
        kv.put(PREFIX + "meta/schema-version", "1");
        Clock clock = Clock.systemUTC();
        AuditLog audit = new AuditLog(PREFIX, kv, clock, Optional.empty(), 1000);
        ChangeSets cs = new ChangeSets(PREFIX, kv, audit, clock, Limits.DEFAULTS);
        Publisher pub = new Publisher(PREFIX, kv, cs, audit, new DryRun(vertx, clock), clock, Limits.DEFAULTS);
        Path users = Files.createTempFile("admin-users", "");
        String hash = PasswordHash.create(PASSWORD.toCharArray(), PasswordHash.MIN_ITERATIONS);
        Files.writeString(users, "root:admin:" + hash + "\nreader:viewer:" + hash + "\n");
        WorkerExecutor hashing = vertx.createSharedWorkerExecutor("test-password", 2);
        LocalAuth auth = new LocalAuth(new UsersFile(users), new MemorySessionStore(),
                new LoginLimiter(3, Duration.ofMinutes(15), clock, 100), c -> hashing.executeBlocking(c, false),
                audit, clock, Duration.ofMinutes(60));
        AdminApi api = new AdminApi(PREFIX, kv, auth, cs, pub, audit, BuiltinPlugins.registry(), clock, List.of(),
                () -> Future.succeededFuture(true));
        server = vertx.createHttpServer().requestHandler(api).listen(0, "127.0.0.1").toCompletionStage()
                .toCompletableFuture().get(10, TimeUnit.SECONDS);
    }

    @AfterAll
    static void stop() {
        vertx.close();
    }

    record R(int status, JsonNode body, HttpResponse<String> raw) {
    }

    static R call(String method, String path, String token, String body) throws Exception {
        HttpRequest.Builder b = HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + server.actualPort() + path))
                .method(method, body == null ? HttpRequest.BodyPublishers.noBody()
                        : HttpRequest.BodyPublishers.ofString(body));
        if (token != null) {
            b.header("authorization", "Bearer " + token);
        }
        HttpResponse<String> r = HTTP.send(b.build(), HttpResponse.BodyHandlers.ofString());
        JsonNode n = r.body().isEmpty() ? null : Json.parse(r.body().getBytes(StandardCharsets.UTF_8));
        return new R(r.statusCode(), n, r);
    }

    static String login(String user, String password) throws Exception {
        R r = call("POST", "/admin/v1/auth/login", null,
                "{\"username\":\"" + user + "\",\"password\":\"" + password + "\"}");
        assertThat(r.status()).as(String.valueOf(r.body())).isEqualTo(200);
        return r.body().path("token").asText();
    }

    @Test
    void loginReturnsABearerTokenForTheApi() throws Exception {
        R r = call("POST", "/admin/v1/auth/login", null, "{\"username\":\"root\",\"password\":\"" + PASSWORD + "\"}");
        assertThat(r.status()).isEqualTo(200);
        assertThat(r.raw().headers().firstValue("cache-control")).hasValue("no-store");
        assertThat(r.body().path("tokenType").asText()).isEqualTo("Bearer");
        assertThat(r.body().path("subject").asText()).isEqualTo("root");
        assertThat(r.body().path("role").asText()).isEqualTo("admin");
        assertThat(r.body().path("expiresIn").asLong()).isBetween(3590L, 3600L);
        Instant exp = Instant.parse(r.body().path("expiresAt").asText());
        assertThat(exp).isBetween(Instant.now().plusSeconds(3590), Instant.now().plusSeconds(3601));

        R me = call("GET", "/admin/v1/me", r.body().path("token").asText(), null);
        assertThat(me.status()).isEqualTo(200);
        assertThat(me.body().path("subject").asText()).isEqualTo("root");
        assertThat(me.body().path("role").asText()).isEqualTo("admin");
    }

    @Test
    void rolesFromTheUsersFileAreEnforced() throws Exception {
        String reader = login("reader", PASSWORD);
        assertThat(call("GET", "/admin/v1/routes", reader, null).status()).isEqualTo(200);
        assertThat(call("POST", "/admin/v1/changesets", reader, "{\"title\":\"x\"}").status()).isEqualTo(403);
        assertThat(call("GET", "/admin/v1/audit", reader, null).status()).isEqualTo(403);
    }

    @Test
    void badLoginsAreGenericAndMalformedOnesAre400() throws Exception {
        R wrong = call("POST", "/admin/v1/auth/login", null, "{\"username\":\"reader\",\"password\":\"nope\"}");
        R unknown = call("POST", "/admin/v1/auth/login", null, "{\"username\":\"ghost\",\"password\":\"nope\"}");
        assertThat(wrong.status()).isEqualTo(401);
        assertThat(unknown.status()).isEqualTo(401);
        assertThat(wrong.body().path("detail")).isEqualTo(unknown.body().path("detail"));
        assertThat(call("POST", "/admin/v1/auth/login", null, "{\"username\":\"reader\"}").status()).isEqualTo(400);
        assertThat(call("POST", "/admin/v1/auth/login", null, "not json").status()).isEqualTo(400);
        assertThat(call("POST", "/admin/v1/auth/login", null, "{\"username\":\"" + "a".repeat(5000) + "\"}")
                .status()).isEqualTo(413);
        assertThat(call("GET", "/admin/v1/auth/login", null, null).status()).isEqualTo(405);
    }

    @Test
    void lockoutReturns429WithRetryAfter() throws Exception {
        String body = "{\"username\":\"locked\",\"password\":\"nope\"}";
        for (int i = 0; i < 3; i++) {
            assertThat(call("POST", "/admin/v1/auth/login", null, body).status()).isEqualTo(401);
        }
        R r = call("POST", "/admin/v1/auth/login", null, body);
        assertThat(r.status()).isEqualTo(429);
        assertThat(r.raw().headers().firstValue("retry-after")).isPresent();
    }

    @Test
    void logoutRevokesTheToken() throws Exception {
        String t = login("root", PASSWORD);
        assertThat(call("POST", "/admin/v1/auth/logout", null, null).status()).isEqualTo(401);
        assertThat(call("POST", "/admin/v1/auth/logout", t, null).status()).isEqualTo(204);
        assertThat(call("GET", "/admin/v1/me", t, null).status()).isEqualTo(401);
        assertThat(call("POST", "/admin/v1/auth/logout", t, null).status()).isEqualTo(401);
    }
}
