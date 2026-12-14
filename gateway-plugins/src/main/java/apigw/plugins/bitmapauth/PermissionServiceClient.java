package apigw.plugins.bitmapauth;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import io.vertx.core.Future;
import io.vertx.core.Promise;
import io.vertx.core.Vertx;
import io.vertx.core.buffer.Buffer;
import io.vertx.core.http.HttpClient;
import io.vertx.core.http.HttpClientOptions;
import io.vertx.core.http.HttpClientRequest;
import io.vertx.core.http.HttpMethod;
import io.vertx.core.http.HttpVersion;
import io.vertx.core.http.PoolOptions;
import io.vertx.core.http.RequestOptions;
import io.vertx.core.net.PemTrustOptions;
import java.io.IOException;
import java.net.URI;
import java.nio.file.Path;
import java.time.Duration;
import java.util.Optional;

/**
 * HTTP client for the permission service contract (ADR 0030, {@code docs/plugins/bitmap-auth.md}):
 * <pre>POST {url}   Authorization: Bearer {token}   Content-Type: application/json
 * {"uid": "...", "sid": "...", "roleId": "...", "method": "GET", "permKey": "GET:/api/orders/{id}"}
 * -> 200 {"allowed": true | false}</pre>
 * Anything else (another status, a body over 4 KiB, no boolean {@code allowed}, a redirect) is a failure.
 * Every call has a hard deadline: the request is reset when it passes. Pooled keep-alive connections, so a
 * fallback burst does not pay a TLS handshake per request.
 *
 * <p>The URL comes from the gateway's environment, never from etcd, so a config change cannot point the
 * gateway (and its token) somewhere else. The token is never logged.
 */
public final class PermissionServiceClient implements PermissionService, AutoCloseable {

    static final int MAX_BODY_BYTES = 4096;
    private static final ObjectMapper JSON = new ObjectMapper();

    /**
     * @param token  bearer token for the service, or null; never printed
     * @param caFile PEM trust anchors for {@code https}; empty = the platform trust store
     */
    public record Settings(URI url, Optional<Path> caFile, String token, Duration connectTimeout, int maxConnections) {

        @Override
        public String toString() {
            return "PermissionService[" + url.getScheme() + "://" + url.getHost() + ":" + port(url) + url.getRawPath()
                    + "]";
        }
    }

    private final Vertx vertx;
    private final Settings settings;
    private final HttpClient http;
    private final String path;
    private final String authorization;

    public PermissionServiceClient(Vertx vertx, Settings settings) {
        this.vertx = vertx;
        this.settings = settings;
        boolean tls = "https".equals(settings.url().getScheme());
        HttpClientOptions o = new HttpClientOptions().setSsl(tls).setVerifyHost(tls)
                .setProtocolVersion(HttpVersion.HTTP_1_1)
                .setConnectTimeout((int) settings.connectTimeout().toMillis())
                .setKeepAlive(true).setKeepAliveTimeout(30);
        if (tls) {
            settings.caFile().ifPresent(ca -> o.setTrustOptions(new PemTrustOptions().addCertPath(ca.toString())));
        }
        this.http = vertx.createHttpClient(o, new PoolOptions().setHttp1MaxSize(settings.maxConnections()));
        String p = settings.url().getRawPath() == null || settings.url().getRawPath().isEmpty() ? "/"
                : settings.url().getRawPath();
        this.path = settings.url().getRawQuery() == null ? p : p + "?" + settings.url().getRawQuery();
        this.authorization = settings.token() == null ? null : "Bearer " + settings.token();
    }

    public Settings settings() {
        return settings;
    }

    @Override
    public Future<Boolean> check(Query q, long timeoutMs) {
        Promise<Boolean> result = Promise.promise();
        Buffer body = body(q);
        HttpClientRequest[] sent = new HttpClientRequest[1];
        long timer = vertx.setTimer(Math.max(1, timeoutMs), id -> {
            if (result.tryFail(new IllegalStateException("permission service timed out")) && sent[0] != null) {
                sent[0].reset();
            }
        });
        RequestOptions ro = new RequestOptions().setMethod(HttpMethod.POST).setHost(settings.url().getHost())
                .setPort(port(settings.url())).setURI(path).setFollowRedirects(false)
                .putHeader("content-type", "application/json").putHeader("accept", "application/json");
        if (authorization != null) {
            ro.putHeader("authorization", authorization);
        }
        http.request(ro).compose(req -> {
            sent[0] = req;
            if (result.future().isComplete()) {
                req.reset();
                return Future.failedFuture(new IllegalStateException("permission service timed out"));
            }
            return req.send(body);
        }).compose(resp -> {
            if (resp.statusCode() != 200) {
                resp.end();
                return Future.failedFuture(new IllegalStateException("permission service answered HTTP "
                        + resp.statusCode()));
            }
            String len = resp.getHeader("content-length");
            if (len != null && !lengthOk(len)) {
                sent[0].reset();
                return Future.failedFuture(new IllegalStateException("permission service body too large"));
            }
            Promise<Buffer> all = Promise.promise();
            Buffer acc = Buffer.buffer(256);
            resp.handler(chunk -> {
                if (acc.length() + chunk.length() > MAX_BODY_BYTES) {
                    if (all.tryFail(new IllegalStateException("permission service body too large"))) {
                        sent[0].reset();
                    }
                } else {
                    acc.appendBuffer(chunk);
                }
            });
            resp.exceptionHandler(all::tryFail);
            resp.endHandler(v -> all.tryComplete(acc));
            return all.future();
        }).map(PermissionServiceClient::parse).onComplete(ar -> {
            vertx.cancelTimer(timer);
            if (ar.succeeded()) {
                result.tryComplete(ar.result());
            } else {
                result.tryFail(ar.cause());
            }
        });
        return result.future();
    }

    static Buffer body(Query q) {
        ObjectNode n = JSON.createObjectNode().put("uid", q.uid()).put("sid", q.sid()).put("roleId", q.roleId())
                .put("method", q.method()).put("permKey", q.permKey());
        try {
            return Buffer.buffer(JSON.writeValueAsBytes(n));
        } catch (IOException e) {
            throw new IllegalStateException(e);
        }
    }

    /** {@code {"allowed": bool}}; anything else throws. */
    static boolean parse(Buffer b) {
        JsonNode n;
        try {
            n = JSON.readTree(b.getBytes());
        } catch (IOException e) {
            throw new IllegalStateException("permission service body is not JSON");
        }
        JsonNode allowed = n == null ? null : n.get("allowed");
        if (allowed == null || !allowed.isBoolean()) {
            throw new IllegalStateException("permission service body has no boolean 'allowed'");
        }
        return allowed.booleanValue();
    }

    private static boolean lengthOk(String len) {
        try {
            return Long.parseLong(len.trim()) <= MAX_BODY_BYTES;
        } catch (NumberFormatException e) {
            return false;
        }
    }

    private static int port(URI u) {
        return u.getPort() > 0 ? u.getPort() : "https".equals(u.getScheme()) ? 443 : 80;
    }

    @Override
    public void close() {
        http.close();
    }
}
