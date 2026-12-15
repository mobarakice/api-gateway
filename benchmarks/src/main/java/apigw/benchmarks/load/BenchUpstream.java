package apigw.benchmarks.load;

import io.vertx.core.DeploymentOptions;
import io.vertx.core.Future;
import io.vertx.core.ThreadingModel;
import io.vertx.core.VerticleBase;
import io.vertx.core.Vertx;
import io.vertx.core.VertxOptions;
import io.vertx.core.buffer.Buffer;
import io.vertx.core.http.HttpHeaders;
import io.vertx.core.http.HttpServerOptions;
import io.vertx.core.http.HttpServerRequest;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;

/**
 * Load-test upstream for {@code performance/}: answers from precomputed buffers so it is never the bottleneck.
 * Not a gateway component and never shipped.
 *
 * <ul>
 *   <li>any path: 200 with a 128-byte JSON body (request bodies are drained)</li>
 *   <li>{@code /bytes/0}, {@code /bytes/1024}, {@code /bytes/16384}: body of that size</li>
 *   <li>{@code /cacheable...}: 200 with {@code cache-control: public, max-age=60}</li>
 *   <li>{@code /fail...}: 503; {@code /reset...}: connection closed without a response</li>
 *   <li>{@code ?delay=<ms>} on any of these: answer after that many milliseconds (1–60000)</li>
 * </ul>
 *
 * <p>Env: {@code PORT} (9000), {@code INSTANCES} (CPU count). Plaintext HTTP/1.1 and h2c.
 */
public final class BenchUpstream extends VerticleBase {

    private static final Buffer DEFAULT_BODY = json(128);
    private static final Buffer EMPTY = Buffer.buffer();
    private static final Buffer KIB = json(1024);
    private static final Buffer KIB16 = json(16_384);
    private static final String JSON = "application/json";
    private static final String CACHEABLE = "public, max-age=60";

    private final int port;

    private BenchUpstream(int port) {
        this.port = port;
    }

    /** Entry point; see the class comment for the environment variables. */
    public static void main(String[] args) {
        int port = intEnv("PORT", 9000);
        int instances = intEnv("INSTANCES", Runtime.getRuntime().availableProcessors());
        Vertx vertx = Vertx.vertx(new VertxOptions().setEventLoopPoolSize(instances).setPreferNativeTransport(false));
        vertx.deployVerticle(() -> new BenchUpstream(port),
                        new DeploymentOptions().setInstances(instances).setThreadingModel(ThreadingModel.EVENT_LOOP))
                .onSuccess(id -> System.out.println("bench-upstream listening on " + port + " with " + instances
                        + " event loops"))
                .onFailure(e -> {
                    System.err.println("bench-upstream failed to start: " + e);
                    System.exit(1);
                });
    }

    @Override
    public Future<?> start() {
        return vertx.createHttpServer(new HttpServerOptions()
                        .setPort(port)
                        .setReuseAddress(true)
                        .setReusePort(true)
                        .setTcpNoDelay(true)
                        .setIdleTimeout(120)
                        .setHttp2ClearTextEnabled(true))
                .requestHandler(this::handle)
                .listen();
    }

    private void handle(HttpServerRequest req) {
        String delay = req.getParam("delay");
        if (delay == null) {
            req.end().onComplete(ignored -> respond(req));
            return;
        }
        long ms = parseDelay(delay);
        req.end().onComplete(ignored -> vertx.setTimer(ms, t -> respond(req)));
    }

    private static void respond(HttpServerRequest req) {
        String path = req.path();
        if (path.startsWith("/reset")) {
            req.connection().close();
            return;
        }
        if (path.startsWith("/fail")) {
            req.response().setStatusCode(503).end();
            return;
        }
        var response = req.response().putHeader(HttpHeaders.CONTENT_TYPE, JSON);
        if (path.startsWith("/cacheable")) {
            response.putHeader(HttpHeaders.CACHE_CONTROL, CACHEABLE);
        }
        response.end(body(path));
    }

    private static Buffer body(String path) {
        if (!path.startsWith("/bytes/")) {
            return DEFAULT_BODY;
        }
        return switch (path) {
            case "/bytes/0" -> EMPTY;
            case "/bytes/1024" -> KIB;
            case "/bytes/16384" -> KIB16;
            default -> DEFAULT_BODY;
        };
    }

    private static long parseDelay(String value) {
        try {
            return Math.clamp(Long.parseLong(value), 1L, 60_000L);
        } catch (NumberFormatException e) {
            return 1L;
        }
    }

    /** A JSON object of exactly {@code size} bytes: {@code {"d":"xxx..."}}. */
    private static Buffer json(int size) {
        byte[] b = new byte[size];
        Arrays.fill(b, (byte) 'x');
        byte[] head = "{\"d\":\"".getBytes(StandardCharsets.US_ASCII);
        System.arraycopy(head, 0, b, 0, head.length);
        b[size - 2] = '"';
        b[size - 1] = '}';
        return Buffer.buffer(b);
    }

    private static int intEnv(String name, int fallback) {
        String v = System.getenv(name);
        return v == null || v.isBlank() ? fallback : Integer.parseInt(v.trim());
    }
}
