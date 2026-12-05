package apigw.it;

import static org.assertj.core.api.Assertions.assertThat;

import apigw.config.etcd.EtcdClientConfig;
import apigw.config.etcd.EtcdHttpClient;
import apigw.config.etcd.KeyValue;
import apigw.config.etcd.Password;
import apigw.testsupport.EtcdTestCluster;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.vertx.core.Vertx;
import java.io.InputStream;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.security.cert.CertificateFactory;
import java.time.Duration;
import java.time.Instant;
import java.util.Base64;
import java.util.HashMap;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.TimeUnit;
import javax.crypto.SecretKeyFactory;
import javax.crypto.spec.PBEKeySpec;
import javax.net.ssl.SSLContext;
import javax.net.ssl.TrustManagerFactory;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;

/**
 * Local admin login without an identity provider (ADR 0025) against real processes (JVM or native,
 * same mode as the other suites) and a TLS + auth etcd: sessions are shared by two control-plane
 * replicas, stored only as hashes on an etcd lease, end on logout and when the lease expires, and
 * failed logins are throttled. Passwords and tokens never reach etcd, logs or the audit sink.
 */
class ControlPlaneLocalLoginIT {

    private static final String PREFIX = "/gw/cp-local-it/";
    private static final String PASSWORD = "integration admin password";
    private static final Duration WAIT = Duration.ofSeconds(60);
    private static final ObjectMapper JSON = new ObjectMapper();
    private static final SecureRandom RANDOM = new SecureRandom();

    private static EtcdTestCluster etcd;
    private static GatewayProcess cpA;
    private static GatewayProcess cpB;
    private static String baseA;
    private static String baseB;
    private static HttpClient https;
    private static Path auditFile;
    private static Vertx vertx;
    private static EtcdHttpClient cpClient;
    private static EtcdHttpClient gwClient;

    @BeforeAll
    static void start() throws Exception {
        Path tmp = Files.createTempDirectory("cp-local-it");
        etcd = new EtcdTestCluster(EtcdGatewaySupport.TLS, PREFIX, 1).start();
        Path pw = tmp.resolve("cp-etcd-password");
        Files.writeString(pw, etcd.controlPlanePassword() + "\n");
        Path users = tmp.resolve("admin-users");
        Files.writeString(users, "# local admins\nroot:admin:" + hash(PASSWORD) + "\nreader:viewer:" + hash(PASSWORD)
                + "\n");
        auditFile = tmp.resolve("audit.jsonl");
        https = HttpClient.newBuilder().sslContext(trustTestCa()).connectTimeout(Duration.ofSeconds(3)).build();
        int portA = Ports.free();
        int portB = Ports.free();
        cpA = GatewayProcess.controlPlane(env(portA, pw, users));
        cpB = GatewayProcess.controlPlane(env(portB, pw, users));
        baseA = "https://127.0.0.1:" + portA + "/admin/v1/";
        baseB = "https://127.0.0.1:" + portB + "/admin/v1/";
        for (GatewayProcess p : List.of(cpA, cpB)) {
            p.awaitLine(l -> l.contains("control plane listening") && l.contains("auth=local"), WAIT);
        }
        awaitReady(baseA);
        awaitReady(baseB);
        vertx = Vertx.vertx();
        cpClient = client(EtcdTestCluster.CONTROL_PLANE_USER, etcd.controlPlanePassword());
        gwClient = client(EtcdTestCluster.GATEWAY_USER, etcd.gatewayPassword());
    }

    @AfterAll
    static void stop() throws Exception {
        for (GatewayProcess p : new GatewayProcess[] {cpA, cpB}) {
            if (p != null) {
                p.close();
            }
        }
        if (cpClient != null) {
            cpClient.close();
            gwClient.close();
        }
        if (vertx != null) {
            vertx.close();
        }
        if (etcd != null) {
            etcd.close();
        }
    }

    private static Map<String, String> env(int port, Path etcdPassword, Path users) {
        Map<String, String> env = new HashMap<>(Map.of("CP_BIND_HOST", "127.0.0.1", "CP_HTTP_PORT",
                Integer.toString(port), "CP_TLS_CERT", EtcdGatewaySupport.TLS.resolve("server.pem").toString(),
                "CP_TLS_KEY", EtcdGatewaySupport.TLS.resolve("server-key.pem").toString(),
                "CP_ETCD_ENDPOINTS", etcd.endpoints(),
                "CP_ETCD_CA", EtcdGatewaySupport.TLS.resolve("ca.pem").toString(),
                "CP_ETCD_USER", EtcdTestCluster.CONTROL_PLANE_USER, "CP_ETCD_PASSWORD_FILE", etcdPassword.toString(),
                "CP_ETCD_PREFIX", PREFIX));
        env.putAll(Map.of("CP_LOCAL_USERS_FILE", users.toString(), "CP_LOCAL_LOGIN_MAX_FAILURES", "3",
                "CP_AUDIT_FILE", auditFile.toString(), "CP_METRICS_PORT", "0"));
        return env;
    }

    /** The users-file hash, computed here with the JDK so the test does not trust the code under test. */
    private static String hash(String password) throws Exception {
        byte[] salt = new byte[16];
        RANDOM.nextBytes(salt);
        byte[] dk = SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256")
                .generateSecret(new PBEKeySpec(password.toCharArray(), salt, 100_000, 256)).getEncoded();
        Base64.Encoder b64 = Base64.getUrlEncoder().withoutPadding();
        return "pbkdf2-sha256$100000$" + b64.encodeToString(salt) + "$" + b64.encodeToString(dk);
    }

    private static void awaitReady(String base) throws Exception {
        long deadline = System.nanoTime() + WAIT.toNanos();
        while (call(base, "GET", "ready", null, null).status() != 200) {
            assertThat(System.nanoTime()).as("control plane ready").isLessThan(deadline);
            Thread.sleep(100);
        }
    }

    private static SSLContext trustTestCa() throws Exception {
        KeyStore ks = KeyStore.getInstance(KeyStore.getDefaultType());
        ks.load(null, null);
        try (InputStream in = Files.newInputStream(EtcdGatewaySupport.TLS.resolve("ca.pem"))) {
            ks.setCertificateEntry("ca", CertificateFactory.getInstance("X.509").generateCertificate(in));
        }
        TrustManagerFactory tmf = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm());
        tmf.init(ks);
        SSLContext ctx = SSLContext.getInstance("TLS");
        ctx.init(null, tmf.getTrustManagers(), null);
        return ctx;
    }

    private static EtcdHttpClient client(String user, String password) {
        return EtcdHttpClient.create(vertx, new EtcdClientConfig(List.of(URI.create(etcd.endpoints().split(",")[0])),
                Optional.of(EtcdGatewaySupport.TLS.resolve("ca.pem")), Optional.empty(), Optional.empty(),
                Optional.of(user), Optional.of(Password.of(password)), Duration.ofSeconds(5)));
    }

    record R(int status, JsonNode body, String raw, Optional<String> retryAfter) {
    }

    static R call(String base, String method, String path, String token, String body) throws Exception {
        HttpRequest.Builder b = HttpRequest.newBuilder(URI.create(base + path)).timeout(Duration.ofSeconds(10))
                .method(method, body == null ? HttpRequest.BodyPublishers.noBody()
                        : HttpRequest.BodyPublishers.ofString(body));
        if (token != null) {
            b.header("authorization", "Bearer " + token);
        }
        try {
            HttpResponse<String> r = https.send(b.build(), HttpResponse.BodyHandlers.ofString());
            JsonNode n = r.body().isEmpty() ? null : JSON.readTree(r.body());
            return new R(r.statusCode(), n, r.body(), r.headers().firstValue("retry-after"));
        } catch (java.io.IOException e) {
            return new R(-1, null, e.toString(), Optional.empty());
        }
    }

    static R login(String base, String user, String password) throws Exception {
        return call(base, "POST", "auth/login", null, "{\"username\":\"" + user + "\",\"password\":\"" + password
                + "\"}");
    }

    private static <T> T get(io.vertx.core.Future<T> f) throws Exception {
        return f.toCompletionStage().toCompletableFuture().get(10, TimeUnit.SECONDS);
    }

    private static String sessionKey(String token) throws Exception {
        return PREFIX + "sessions/" + HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256")
                .digest(token.getBytes(StandardCharsets.US_ASCII)));
    }

    @Test
    void aSessionWorksOnEveryReplicaIsStoredHashedOnALeaseAndEndsAtLogout() throws Exception {
        R l = login(baseA, "root", PASSWORD);
        assertThat(l.status()).as(l.raw()).isEqualTo(200);
        String token = l.body().path("token").asText();
        assertThat(l.body().path("expiresIn").asLong()).isBetween(3590L, 3600L);

        assertThat(call(baseA, "GET", "me", token, null).body().path("role").asText()).isEqualTo("admin");
        assertThat(call(baseB, "GET", "me", token, null).status()).as("other replica").isEqualTo(200);

        List<KeyValue> kvs = get(cpClient.get(sessionKey(token), 0)).kvs();
        assertThat(kvs).hasSize(1);
        assertThat(kvs.getFirst().lease()).isNotZero();
        assertThat(kvs.getFirst().valueUtf8()).contains("\"subject\":\"root\"").doesNotContain(token)
                .doesNotContain(PASSWORD);
        List<KeyValue> all = get(cpClient.rangePrefix(PREFIX, PREFIX, 0, 0)).kvs();
        assertThat(all).allSatisfy(kv -> assertThat(kv.valueUtf8()).doesNotContain(token).doesNotContain(PASSWORD));

        assertThat(call(baseB, "POST", "auth/logout", token, null).status()).isEqualTo(204);
        assertThat(get(cpClient.get(sessionKey(token), 0)).kvs()).isEmpty();
        assertThat(call(baseA, "GET", "me", token, null).status()).isEqualTo(401);
    }

    @Test
    void aSessionEndsWhenItsLeaseExpires() throws Exception {
        // A session written the way the control plane writes it, on a 3 s lease.
        String token = "gws_" + Base64.getUrlEncoder().withoutPadding().encodeToString(new byte[32]);
        long lease = get(cpClient.leaseGrant(3)).id();
        Instant now = Instant.now();
        String value = "{\"subject\":\"reader\",\"createdAt\":\"" + now + "\",\"expiresAt\":\"" + now.plusSeconds(3600)
                + "\",\"sourceIp\":\"127.0.0.1\"}";
        get(cpClient.put(sessionKey(token), value.getBytes(StandardCharsets.UTF_8), lease));
        assertThat(call(baseA, "GET", "me", token, null).status()).isEqualTo(200);
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(20);
        while (call(baseA, "GET", "me", token, null).status() == 200) {
            assertThat(System.nanoTime()).as("session gone after lease expiry").isLessThan(deadline);
            Thread.sleep(250);
        }
        assertThat(call(baseB, "GET", "me", token, null).status()).isEqualTo(401);
    }

    @Test
    void gatewaysCannotWriteSessionsAndTheControlPlaneCan() throws Exception {
        assertThat(get(cpClient.canWrite(PREFIX + "sessions/x"))).isTrue();
        assertThat(get(gwClient.canWrite(PREFIX + "sessions/x"))).isFalse();
    }

    @Test
    void failedLoginsAreThrottledAndNothingSecretIsLoggedOrAudited() throws Exception {
        for (int i = 0; i < 3; i++) {
            assertThat(login(baseA, "reader", "wrong-" + i).status()).isEqualTo(401);
        }
        R locked = login(baseA, "reader", PASSWORD);
        assertThat(locked.status()).isEqualTo(429);
        assertThat(locked.retryAfter()).isPresent();
        assertThat(login(baseA, "ghost", PASSWORD).status()).isEqualTo(401);

        R ok = login(baseB, "reader", PASSWORD);
        assertThat(ok.status()).as("limiter is per replica").isEqualTo(200);
        String token = ok.body().path("token").asText();
        Thread.sleep(500);
        List<String> logs = new java.util.ArrayList<>(cpA.output());
        logs.addAll(cpB.output());
        logs.addAll(Files.readAllLines(auditFile));
        assertThat(logs).isNotEmpty().noneMatch(line -> line.contains(PASSWORD) || line.contains(token)
                || line.contains("wrong-") || line.contains("ghost"));
        assertThat(Files.readAllLines(auditFile)).anyMatch(line -> line.contains("\"session.login\"")
                && line.contains("\"success\"")).anyMatch(line -> line.contains("\"throttled\""));
    }
}
