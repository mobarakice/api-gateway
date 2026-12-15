package apigw.benchmarks.load;

import apigw.model.ApiKeyHash;
import apigw.plugins.testing.TestJwt;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.SerializationFeature;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.KeyPair;
import java.security.SecureRandom;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;

/**
 * Generates the load-test fixtures for {@code performance/}: one gateway config file per scenario, JWT signing
 * keys with pools of signed tokens, and API keys with their consumers. Everything is written below the output
 * directory (git-ignored {@code performance/.local/fixtures}); keys and tokens are throwaway and never committed.
 *
 * <p>Usage: {@code BenchFixtures <outDir> [allowCidr]}. The gateway sees the HMAC secret at
 * {@code /bench/keys/hs256.secret} (the fixtures directory is mounted at {@code /bench}).
 */
public final class BenchFixtures {

    static final String UPSTREAM_HOST = "upstream";
    static final int UPSTREAM_PORT = 9000;
    static final String ISSUER = "https://idp.bench";
    static final String AUDIENCE = "api";
    static final int TOKENS = 1000;
    static final int API_KEYS = 1000;
    static final int ROUTES_10K = 10_000;
    static final String CORS_ORIGIN = "https://app.bench.example";

    private static final ObjectMapper JSON = new ObjectMapper().enable(SerializationFeature.INDENT_OUTPUT);

    private final Path out;
    private final String allowCidr;

    private BenchFixtures(Path out, String allowCidr) {
        this.out = out;
        this.allowCidr = allowCidr;
    }

    /** Entry point; see the class comment. */
    public static void main(String[] args) throws IOException {
        if (args.length < 1) {
            System.err.println("usage: BenchFixtures <outDir> [allowCidr]");
            System.exit(2);
        }
        new BenchFixtures(Path.of(args[0]), args.length > 1 ? args[1] : "10.89.0.0/16").write();
    }

    private void write() throws IOException {
        Files.createDirectories(out.resolve("configs"));
        Files.createDirectories(out.resolve("keys"));
        Files.createDirectories(out.resolve("tokens"));

        byte[] hsKey = randomAscii(48);
        Files.write(out.resolve("keys/hs256.secret"), hsKey);
        KeyPair rsa = TestJwt.rsa();
        KeyPair ec = TestJwt.ec256();
        KeyPair ed = TestJwt.ed25519();
        JsonNode jwks = JSON.readTree(TestJwt.jwks(TestJwt.jwk(rsa, "r", "RS256"), TestJwt.jwk(ec, "e", "ES256"),
                TestJwt.jwk(ed, "d", "EdDSA")));
        tokens("hs256", "HS256", null, hsKey);
        tokens("rs256", "RS256", "r", rsa.getPrivate());
        tokens("es256", "ES256", "e", ec.getPrivate());
        tokens("eddsa", "EdDSA", "d", ed.getPrivate());

        config("plain", base(plainRoute()));
        config("routes10k", routes10k());
        config("jwt-hs256", base(route("all", "/", List.of(jwtHmac()))));
        config("jwt-rs256", base(route("all", "/", List.of(jwt(jwks, "RS256")))));
        config("jwt-es256", base(route("all", "/", List.of(jwt(jwks, "ES256")))));
        config("jwt-eddsa", base(route("all", "/", List.of(jwt(jwks, "EdDSA")))));
        ObjectNode authz = base(route("all", "/", List.of(jwt(jwks, "RS256"), plugin("authz",
                obj().set("policies", arr("readers"))))));
        authz.set("authzPolicies", JSON.createArrayNode().add(readersPolicy()));
        config("jwt-authz", authz);
        config("apikey", apiKeys());
        config("ratelimit-local", base(route("all", "/", List.of(rateLimit("local")))));
        config("ratelimit-global", base(route("all", "/", List.of(rateLimit("global")))));
        config("cache-hit", base(route("all", "/", List.of(cache(false)))));
        config("cache-miss", base(route("all", "/", List.of(cache(false)))));
        config("cache-l2", base(route("all", "/", List.of(cache(true)))));
        config("breaker-open", breaker());
        config("upstream-failure", upstreamFailure());
        ObjectNode full = base(route("all", "/api", List.of(jwt(jwks, "RS256"),
                plugin("authz", obj().set("policies", arr("readers"))), rateLimit("local"), headers(),
                cors(), plugin("request-transform", obj().set("path",
                        obj().put("stripPrefix", "/api").put("addPrefix", "/v1"))))));
        full.set("authzPolicies", JSON.createArrayNode().add(readersPolicy()));
        config("full", full);
        System.out.println("fixtures written to " + out.toAbsolutePath());
    }

    // --- tokens and keys -------------------------------------------------------------------------------------

    private void tokens(String file, String alg, String kid, Object key) throws IOException {
        long now = Instant.now().getEpochSecond();
        List<String> lines = new ArrayList<>(TOKENS);
        for (int i = 0; i < TOKENS; i++) {
            String claims = "{\"iss\":\"" + ISSUER + "\",\"sub\":\"user-" + i + "\",\"aud\":\"" + AUDIENCE
                    + "\",\"iat\":" + (now - 5) + ",\"exp\":" + (now + 30L * 86_400) + ",\"jti\":\"" + file + "-" + i
                    + "\",\"roles\":[\"reader\"]}";
            lines.add(TestJwt.sign(TestJwt.header(alg, kid), claims, alg, key));
        }
        Files.write(out.resolve("tokens/" + file + ".txt"), lines, StandardCharsets.US_ASCII);
    }

    private ObjectNode apiKeys() throws IOException {
        ObjectNode root = base(route("all", "/", List.of(plugin("key-auth", obj().put("header", "x-api-key")))));
        ArrayNode consumers = JSON.createArrayNode();
        ArrayNode credentials = JSON.createArrayNode();
        List<String> keys = new ArrayList<>(API_KEYS);
        for (int i = 0; i < API_KEYS; i++) {
            String consumer = "c" + i;
            String keyId = "bench-key-" + i;
            String secret = ApiKeyHash.newSecret();
            consumers.add(obj().put("id", consumer));
            credentials.add(obj().put("id", "k" + i).put("consumerId", consumer).put("type", "api-key")
                    .put("keyId", keyId).put("hash", ApiKeyHash.hash(secret)));
            keys.add(keyId + "." + secret);
        }
        root.set("consumers", consumers);
        root.set("credentials", credentials);
        Files.write(out.resolve("tokens/apikeys.txt"), keys, StandardCharsets.US_ASCII);
        return root;
    }

    private static byte[] randomAscii(int n) {
        String alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
        SecureRandom rnd = new SecureRandom();
        byte[] b = new byte[n];
        for (int i = 0; i < n; i++) {
            b[i] = (byte) alphabet.charAt(rnd.nextInt(alphabet.length()));
        }
        return b;
    }

    // --- configs ---------------------------------------------------------------------------------------------

    private ObjectNode base(ObjectNode... routes) {
        ObjectNode root = obj().put("schemaVersion", 1);
        root.set("settings", obj().set("upstreamAllowCidrs", arr(allowCidr)));
        root.set("upstreams", JSON.createArrayNode().add(upstream("u")));
        root.set("services", JSON.createArrayNode().add(obj().put("id", "s").put("upstreamId", "u")));
        ArrayNode r = JSON.createArrayNode();
        for (ObjectNode route : routes) {
            r.add(route);
        }
        root.set("routes", r);
        return root;
    }

    private static ObjectNode upstream(String id) {
        ObjectNode u = obj().put("id", id);
        u.set("targets", JSON.createArrayNode().add(obj().put("host", UPSTREAM_HOST).put("port", UPSTREAM_PORT)));
        // Enough pooled connections per event loop that the pool never queues at the tested rates.
        u.set("pool", obj().put("maxConnections", 512).put("maxPending", 10_000));
        return u;
    }

    private static ObjectNode plainRoute() {
        return route("all", "/", List.of());
    }

    private static ObjectNode route(String id, String path, List<ObjectNode> plugins) {
        ObjectNode r = obj().put("id", id).put("path", path).put("serviceId", "s");
        if (!plugins.isEmpty()) {
            ArrayNode p = JSON.createArrayNode();
            plugins.forEach(p::add);
            r.set("plugins", p);
        }
        return r;
    }

    /** Same shapes as {@code RouterBenchmark}: exact, template and prefix routes behind two hosts or none. */
    private ObjectNode routes10k() {
        List<ObjectNode> routes = new ArrayList<>(ROUTES_10K);
        for (int i = 0; routes.size() < ROUTES_10K; i++) {
            ArrayNode hosts = i % 3 == 0 ? null : arr(i % 3 == 1 ? "api.example.com" : "*.tenant.example");
            ObjectNode exact = obj().put("id", "e" + i).put("serviceId", "s").put("match", "exact")
                    .put("path", "/svc" + i + "/health");
            ObjectNode template = obj().put("id", "t" + i).put("serviceId", "s").put("match", "template")
                    .put("path", "/svc" + i + "/v1/items/{id}");
            template.set("methods", arr("GET", "PUT"));
            ObjectNode prefix = obj().put("id", "p" + i).put("serviceId", "s").put("path", "/svc" + i + "/files");
            for (ObjectNode r : List.of(exact, template, prefix)) {
                if (hosts != null) {
                    r.set("hosts", hosts.deepCopy());
                }
                if (routes.size() < ROUTES_10K) {
                    routes.add(r);
                }
            }
        }
        return base(routes.toArray(ObjectNode[]::new));
    }

    private static ObjectNode jwt(JsonNode jwks, String alg) {
        ObjectNode issuer = obj().put("issuer", ISSUER).put("rolesClaim", "roles");
        issuer.set("audiences", arr(AUDIENCE));
        issuer.set("algorithms", arr(alg));
        issuer.set("jwks", jwks);
        return plugin("jwt", obj().set("issuers", JSON.createArrayNode().add(issuer)));
    }

    private static ObjectNode jwtHmac() {
        ObjectNode issuer = obj().put("issuer", ISSUER).put("rolesClaim", "roles")
                .put("secretFile", "/bench/keys/hs256.secret");
        issuer.set("audiences", arr(AUDIENCE));
        issuer.set("algorithms", arr("HS256"));
        return plugin("jwt", obj().set("issuers", JSON.createArrayNode().add(issuer)));
    }

    private static ObjectNode readersPolicy() {
        ObjectNode p = obj().put("id", "readers").put("effect", "allow");
        p.set("subjects", obj().set("roles", arr("reader")));
        return p;
    }

    /** High limit keyed on a client header: measures the limiter's cost on admitted requests. */
    private static ObjectNode rateLimit(String mode) {
        ObjectNode c = obj().put("limit", 1_000_000).put("windowSeconds", 1).put("mode", mode);
        c.set("key", arr("header:x-client"));
        if ("global".equals(mode)) {
            c.set("global", obj().put("failMode", "open").put("timeoutMs", 25).put("prefetch", 100));
        }
        return plugin("rate-limit", c);
    }

    private static ObjectNode cache(boolean l2) {
        return plugin("cache", obj().put("ttlSeconds", 60).put("l2", l2));
    }

    private static ObjectNode headers() {
        ObjectNode c = obj();
        c.set("request", obj().set("set", obj().put("x-env", "bench")));
        c.set("response", obj().set("remove", arr("server")));
        return plugin("headers", c);
    }

    private static ObjectNode cors() {
        ObjectNode c = obj();
        c.set("allowOrigins", arr(CORS_ORIGIN));
        c.set("allowHeaders", arr("authorization", "content-type"));
        return plugin("cors", c);
    }

    /** Every request goes to {@code /fail}; after {@code minCalls} failures the breaker stays open. */
    private ObjectNode breaker() {
        ObjectNode root = base(plainRoute());
        ObjectNode u = (ObjectNode) root.get("upstreams").get(0);
        u.set("circuitBreaker", obj().put("windowSeconds", 10).put("minCalls", 20).put("failureRatePercent", 50)
                .put("openMs", 3_600_000).put("halfOpenCalls", 1));
        return root;
    }

    /** Retries with budget; the load script sends a share of requests to {@code /fail} and {@code /reset}. */
    private ObjectNode upstreamFailure() {
        ObjectNode root = base(plainRoute());
        ObjectNode svc = (ObjectNode) root.get("services").get(0);
        svc.set("retries", obj().put("attempts", 1).put("backoffMs", 0).put("maxBackoffMs", 0)
                .put("budgetPercent", 20).put("minRetriesPerSecond", 3));
        return root;
    }

    private static ObjectNode plugin(String name, ObjectNode config) {
        ObjectNode p = obj().put("name", name);
        p.set("config", config);
        return p;
    }

    private void config(String name, ObjectNode root) throws IOException {
        JSON.writeValue(out.resolve("configs/" + name + ".json").toFile(), root);
    }

    private static ObjectNode obj() {
        return JSON.createObjectNode();
    }

    private static ArrayNode arr(String... values) {
        ArrayNode a = JSON.createArrayNode();
        for (String v : values) {
            a.add(v);
        }
        return a;
    }
}
