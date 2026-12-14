package apigw.app;

import apigw.plugins.bitmapauth.BitmapAuthService;
import apigw.plugins.bitmapauth.PermissionServiceClient;
import apigw.plugins.bitmapauth.ServiceBreaker;
import java.io.IOException;
import java.net.URI;
import java.net.URISyntaxException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.Map;
import java.util.Optional;

/**
 * {@code bitmap-auth} settings from the environment (ADR 0030). The permission service is optional: without
 * {@code GW_BITMAP_AUTH_SERVICE_URL} a Redis failure gives 503. Its URL lives here and not in etcd, so a
 * config change cannot redirect the gateway (or its token). The token is only read from a file.
 */
final class BitmapAuthEnv {

    static final String URL = "GW_BITMAP_AUTH_SERVICE_URL";

    private BitmapAuthEnv() {
    }

    static Optional<PermissionServiceClient.Settings> service(Map<String, String> env) {
        String url = value(env, URL);
        if (url == null) {
            return Optional.empty();
        }
        URI u;
        try {
            u = new URI(url);
        } catch (URISyntaxException e) {
            throw new IllegalArgumentException(URL + " is not a URI");
        }
        boolean https = "https".equals(u.getScheme());
        boolean http = "http".equals(u.getScheme());
        if (!https && !http || u.getHost() == null) {
            throw new IllegalArgumentException(URL + " must be https://host[:port]/path");
        }
        if (http && !"true".equals(value(env, "GW_BITMAP_AUTH_SERVICE_ALLOW_HTTP"))) {
            throw new IllegalArgumentException(URL + " must use https (set GW_BITMAP_AUTH_SERVICE_ALLOW_HTTP=true "
                    + "for a local plain-HTTP service)");
        }
        if (u.getUserInfo() != null || u.getFragment() != null) {
            throw new IllegalArgumentException(URL + " must not contain credentials or a fragment; use "
                    + "GW_BITMAP_AUTH_SERVICE_TOKEN_FILE");
        }
        String tokenFile = value(env, "GW_BITMAP_AUTH_SERVICE_TOKEN_FILE");
        String token = null;
        if (tokenFile != null) {
            try {
                token = Files.readString(Path.of(tokenFile), StandardCharsets.UTF_8).strip();
            } catch (IOException e) {
                throw new IllegalArgumentException("GW_BITMAP_AUTH_SERVICE_TOKEN_FILE is not readable");
            }
            if (token.isEmpty() || token.chars().anyMatch(c -> c <= 0x20 || c >= 0x7f)) {
                throw new IllegalArgumentException("GW_BITMAP_AUTH_SERVICE_TOKEN_FILE must hold one printable "
                        + "token");
            }
        }
        long connect = RedisEnv.number(env, "GW_BITMAP_AUTH_SERVICE_CONNECT_TIMEOUT_MS", 1000);
        int connections = (int) bounded(env, "GW_BITMAP_AUTH_SERVICE_MAX_CONNECTIONS", 32, 1024);
        return Optional.of(new PermissionServiceClient.Settings(u,
                Optional.ofNullable(value(env, "GW_BITMAP_AUTH_SERVICE_CA")).map(Path::of), token,
                Duration.ofMillis(connect), connections));
    }

    static BitmapAuthService.FallbackSettings fallback(Map<String, String> env) {
        int window = (int) bounded(env, "GW_BITMAP_AUTH_BREAKER_WINDOW", 50, 10_000);
        int minCalls = (int) bounded(env, "GW_BITMAP_AUTH_BREAKER_MIN_CALLS", 10, 10_000);
        int rate = (int) bounded(env, "GW_BITMAP_AUTH_BREAKER_FAILURE_RATE", 50, 100);
        long openMs = bounded(env, "GW_BITMAP_AUTH_BREAKER_OPEN_MS", 10_000, 3_600_000);
        int halfOpen = (int) bounded(env, "GW_BITMAP_AUTH_BREAKER_HALF_OPEN_CALLS", 3, 1000);
        if (minCalls > window) {
            throw new IllegalArgumentException("GW_BITMAP_AUTH_BREAKER_MIN_CALLS must not exceed "
                    + "GW_BITMAP_AUTH_BREAKER_WINDOW");
        }
        int inFlight = (int) bounded(env, "GW_BITMAP_AUTH_SERVICE_MAX_INFLIGHT", 256, 100_000);
        return new BitmapAuthService.FallbackSettings(inFlight,
                new ServiceBreaker.Settings(window, minCalls, rate, openMs, halfOpen));
    }

    static long maxEntries(Map<String, String> env) {
        return bounded(env, "GW_BITMAP_AUTH_MAX_KEYS", 100_000, 10_000_000);
    }

    private static long bounded(Map<String, String> env, String var, long fallback, long max) {
        long v = RedisEnv.number(env, var, fallback);
        if (v > max) {
            throw new IllegalArgumentException(var + " must be at most " + max);
        }
        return v;
    }

    private static String value(Map<String, String> env, String var) {
        String v = env.get(var);
        return v == null || v.isBlank() ? null : v.trim();
    }
}
