package apigw.plugins.bitmapauth;

import apigw.core.auth.Principal;
import apigw.core.plugin.Exchange;
import apigw.core.plugin.Outcome;
import apigw.core.plugin.Phase;
import apigw.core.plugin.Plugin;
import apigw.core.plugin.PluginConfigException;
import apigw.core.plugin.PluginContext;
import apigw.core.plugin.PluginFactory;
import apigw.core.plugin.RequestPlugin;
import apigw.core.snapshot.CompiledRoute;
import apigw.model.ConfigError;
import apigw.plugins.support.Configs;
import com.fasterxml.jackson.databind.JsonNode;
import io.vertx.core.AsyncResult;
import io.vertx.core.Context;
import io.vertx.core.Future;
import io.vertx.core.MultiMap;
import io.vertx.core.Vertx;
import io.vertx.core.http.HttpMethod;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Function;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * {@code bitmap-auth} (ADR 0030): permission check against Redis bitmaps written by the auth service at login,
 * {@code (role OR allow) AND NOT deny}. Runs after an authenticating plugin ({@code jwt}) and reads the
 * {@code uid}, {@code sid} and {@code roleId} claims from the principal. Config:
 * {@code schemas/plugins/bitmap-auth.json}; contract and failure modes: {@code docs/plugins/bitmap-auth.md}.
 *
 * <p>Per request: the permission key {@code METHOD:<route path template>} (cached per route and method), its
 * bit index from {@code perm:index} (cached), then one {@code EVALSHA} over the role, allow and deny chunk
 * keys. When Redis fails, the optional permission service decides, behind a circuit breaker.
 *
 * <p>No principal or a missing or malformed claim: 401. Denied or unregistered permission: 403. Neither Redis
 * nor the service can decide: 503 with {@code Retry-After: 1} (fail closed, never open).
 */
public final class BitmapAuthPluginFactory implements PluginFactory {

    public static final String NAME = "bitmap-auth";

    @Override
    public String name() {
        return NAME;
    }

    @Override
    public String version() {
        return "1.0.0";
    }

    @Override
    public Set<Phase> phases() {
        return Set.of(Phase.ACCESS);
    }

    /** After authentication (jwt 2100, key-auth 2050), before authz (1000) and rate-limit (900). */
    @Override
    public int priority() {
        return 1050;
    }

    @Override
    public String schemaResource() {
        return "schemas/plugins/bitmap-auth.json";
    }

    @Override
    public Plugin create(JsonNode config, PluginContext context) throws PluginConfigException {
        List<ConfigError> errors = new ArrayList<>();
        Configs.known(config, "", Set.of("claims", "chunkSize", "permIndexKey", "keys", "permCacheSeconds",
                "negativeCacheSeconds", "redisTimeoutMs", "fallback", "forwardIdentity"), errors);
        JsonNode claims = config.get("claims");
        if (claims != null) {
            Configs.known(claims, "claims", Set.of("uid", "sid", "roleId"), errors);
        }
        String uidClaim = claimName(claims, "uid", errors);
        String sidClaim = claimName(claims, "sid", errors);
        String roleClaim = claimName(claims, "roleId", errors);
        int chunkSize = Configs.integer(config, "", "chunkSize", 256, 8, 4_194_304, errors);
        KeyTemplate index = template(config, "", "permIndexKey", "perm:index", errors);
        if (index != null && index.hasPlaceholders()) {
            errors.add(new ConfigError("permIndexKey", "must not contain {uid}, {roleId} or {chunk}"));
        }
        JsonNode keys = config.get("keys");
        if (keys != null) {
            Configs.known(keys, "keys", Set.of("role", "allow", "deny"), errors);
        }
        KeyTemplate role = template(keys, "keys", "role", "role:{roleId}:perm:{chunk}", errors);
        KeyTemplate allow = template(keys, "keys", "allow", "user:{uid}:allow:{chunk}", errors);
        KeyTemplate deny = template(keys, "keys", "deny", "user:{uid}:deny:{chunk}", errors);
        require(role, "keys.role", KeyTemplate.ROLE_ID, "{roleId}", errors);
        require(role, "keys.role", KeyTemplate.CHUNK, "{chunk}", errors);
        require(allow, "keys.allow", KeyTemplate.UID, "{uid}", errors);
        require(allow, "keys.allow", KeyTemplate.CHUNK, "{chunk}", errors);
        require(deny, "keys.deny", KeyTemplate.UID, "{uid}", errors);
        require(deny, "keys.deny", KeyTemplate.CHUNK, "{chunk}", errors);
        int permCache = Configs.integer(config, "", "permCacheSeconds", 60, 0, 3600, errors);
        int negativeCache = Configs.integer(config, "", "negativeCacheSeconds", 5, 0, 3600, errors);
        int redisTimeout = Configs.integer(config, "", "redisTimeoutMs", 25, 1, 5000, errors);
        JsonNode fb = config.get("fallback");
        if (fb != null) {
            Configs.known(fb, "fallback", Set.of("enabled", "timeoutMs", "decisionCacheSeconds"), errors);
        }
        boolean fallback = Configs.bool(fb, "fallback", "enabled", false, errors);
        int fallbackTimeout = Configs.integer(fb, "fallback", "timeoutMs", 200, 1, 10_000, errors);
        int decisionCache = Configs.integer(fb, "fallback", "decisionCacheSeconds", 5, 0, 300, errors);
        boolean forwardIdentity = Configs.bool(config, "", "forwardIdentity", true, errors);
        if (!errors.isEmpty()) {
            throw new PluginConfigException(errors);
        }
        BitmapAuthService service = context.services().find(BitmapAuthService.class).orElse(null);
        if (service == null) {
            throw new PluginConfigException("", "bitmap-auth service not available in this process");
        }
        return new BitmapAuth(uidClaim, sidClaim, roleClaim, chunkSize, index.toString(), role, allow, deny,
                permCache * 1000L, negativeCache * 1000L, redisTimeout, fallback, fallbackTimeout,
                decisionCache * 1000L, forwardIdentity, service, new ConcurrentHashMap<>());
    }

    private static String claimName(JsonNode claims, String field, List<ConfigError> errors) {
        String v = Configs.string(claims, "claims", field, field, errors);
        if (v.isEmpty() || v.length() > 128) {
            errors.add(new ConfigError("claims." + field, "must be 1 to 128 characters"));
        }
        return v;
    }

    private static KeyTemplate template(JsonNode n, String p, String field, String fallback,
            List<ConfigError> errors) {
        String v = Configs.string(n, p, field, fallback, errors);
        try {
            return KeyTemplate.parse(v);
        } catch (IllegalArgumentException e) {
            errors.add(new ConfigError(p.isEmpty() ? field : p + "." + field, e.getMessage()));
            return null;
        }
    }

    private static void require(KeyTemplate t, String path, int slot, String name, List<ConfigError> errors) {
        if (t != null && !t.uses(slot)) {
            errors.add(new ConfigError(path, "must contain " + name));
        }
    }

    /** {@code METHOD:<route path>} and the permission-ID cache key derived from it, computed once per route. */
    record PermKey(String permKey, String cacheKey) {
    }

    /** Longest accepted claim value; values are also restricted to {@code [A-Za-z0-9_.-]}. */
    static final int MAX_CLAIM_LENGTH = 64;
    /** Bound on cached permission keys per instance (routes x methods of one snapshot). */
    static final int MAX_PERM_KEYS = 50_000;
    private static final Logger LOG = LoggerFactory.getLogger(BitmapAuthPluginFactory.class);
    private static final int RESULT_DENY = 0;
    private static final int RESULT_ALLOW = 1;
    private static final int RESULT_UNKNOWN = 2;
    private static final Integer DENY_BOX = RESULT_DENY;
    private static final Integer ALLOW_BOX = RESULT_ALLOW;
    private static final Integer UNKNOWN_BOX = RESULT_UNKNOWN;
    private static final String WWW_AUTHENTICATE = "Bearer realm=\"gateway\"";

    /** Compiled instance. Immutable apart from the per-route permission-key memo. */
    record BitmapAuth(String uidClaim, String sidClaim, String roleClaim, int chunkSize, String indexKey,
            KeyTemplate role, KeyTemplate allow, KeyTemplate deny, long permCacheMs, long negativeCacheMs,
            int redisTimeoutMs, boolean fallback, int fallbackTimeoutMs, long decisionCacheMs,
            boolean forwardIdentity, BitmapAuthService service,
            ConcurrentHashMap<CompiledRoute, ConcurrentHashMap<HttpMethod, PermKey>> permKeys)
            implements RequestPlugin {

        @Override
        public Outcome onRequest(Exchange ex) {
            Principal p = ex.principal();
            String uid = p == null ? null : claim(p, uidClaim);
            String sid = p == null ? null : claim(p, sidClaim);
            String roleId = p == null ? null : claim(p, roleClaim);
            if (uid == null || sid == null || roleId == null) {
                service.count(BitmapAuthService.UNAUTHENTICATED, BitmapAuthService.SOURCE_NONE);
                LOG.debug("bitmap-auth unauthenticated route={} requestId={}", ex.route().id(), ex.requestId());
                return ex.respond(401, "Unauthorized", "WWW-Authenticate", WWW_AUTHENTICATE);
            }
            Identity id = new Identity(uid, sid, roleId, permKey(ex));
            long now = System.currentTimeMillis();
            if (!service.redisUsable(now)) {
                return fallback(ex, id, now);
            }
            long cached = service.cachedPermId(id.key().cacheKey(), now);
            if (cached == BitmapStore.UNKNOWN) {
                return unregistered(ex, BitmapAuthService.SOURCE_CACHE);
            }
            BitmapStore store = service.store();
            Future<Long> permId = cached >= 0 ? Future.succeededFuture(cached)
                    : store.permissionId(indexKey, id.key().permKey(), redisTimeoutMs).andThen(ar -> {
                        if (ar.succeeded()) {
                            long v = ar.result();
                            service.cachePermId(id.key().cacheKey(), v, v < 0 ? negativeCacheMs : permCacheMs,
                                    System.currentTimeMillis());
                        }
                    });
            Future<Integer> decided = permId.compose(bit -> {
                if (bit < 0) {
                    return Future.succeededFuture(UNKNOWN_BOX);
                }
                long chunk = bit / chunkSize;
                long offset = bit % chunkSize;
                return store.check(role.render(uid, roleId, chunk), allow.render(uid, roleId, chunk),
                        deny.render(uid, roleId, chunk), offset, redisTimeoutMs)
                        .map(ok -> ok ? ALLOW_BOX : DENY_BOX);
            });
            onLoop(ex, decided, ar -> afterRedis(ex, id, ar));
            return Outcome.PENDING;
        }

        private Outcome afterRedis(Exchange ex, Identity id, AsyncResult<Integer> ar) {
            if (ar.failed()) {
                service.redisFailed(System.currentTimeMillis(), ar.cause());
                return fallback(ex, id, System.currentTimeMillis());
            }
            return switch (ar.result()) {
                case RESULT_ALLOW -> allow(ex, id, BitmapAuthService.SOURCE_REDIS);
                case RESULT_DENY -> forbidden(ex, BitmapAuthService.SOURCE_REDIS);
                default -> unregistered(ex, BitmapAuthService.SOURCE_REDIS);
            };
        }

        /** Redis cannot decide: the permission service does, or 503. */
        private Outcome fallback(Exchange ex, Identity id, long now) {
            if (!fallback || !service.hasPermissionService()) {
                return unavailable(ex, BitmapAuthService.SOURCE_NONE);
            }
            String decisionKey = decisionCacheMs > 0
                    ? id.uid() + '|' + id.sid() + '|' + id.roleId() + '|' + id.key().permKey() : null;
            if (decisionKey != null) {
                int cached = service.cachedDecision(decisionKey, now);
                if (cached != BitmapAuthService.NO_DECISION) {
                    return cached == BitmapAuthService.DECIDED_ALLOW ? allow(ex, id, BitmapAuthService.SOURCE_CACHE)
                            : forbidden(ex, BitmapAuthService.SOURCE_CACHE);
                }
            }
            PermissionService.Query q = new PermissionService.Query(id.uid(), id.sid(), id.roleId(),
                    ex.request().method().name(), id.key().permKey());
            Future<Boolean> answer = service.askService(q, fallbackTimeoutMs, now);
            if (answer.isComplete() && answer.failed()) {
                // Breaker open or too many calls in flight: answer at once, without going async.
                return unavailable(ex, BitmapAuthService.SOURCE_SERVICE);
            }
            onLoop(ex, answer, ar -> {
                if (ar.failed()) {
                    return unavailable(ex, BitmapAuthService.SOURCE_SERVICE);
                }
                if (decisionKey != null) {
                    service.cacheDecision(decisionKey, ar.result(), decisionCacheMs, System.currentTimeMillis());
                }
                return ar.result() ? allow(ex, id, BitmapAuthService.SOURCE_SERVICE)
                        : forbidden(ex, BitmapAuthService.SOURCE_SERVICE);
            });
            return Outcome.PENDING;
        }

        private Outcome allow(Exchange ex, Identity id, int source) {
            service.count(BitmapAuthService.ALLOW, source);
            if (forwardIdentity) {
                ex.upstreamHeaders().set("x-user-id", id.uid());
                ex.upstreamHeaders().set("x-session-id", id.sid());
                ex.upstreamHeaders().set("x-role-id", id.roleId());
            }
            return Outcome.CONTINUE;
        }

        private Outcome forbidden(Exchange ex, int source) {
            service.count(BitmapAuthService.DENY, source);
            LOG.debug("bitmap-auth denied route={} requestId={} source={}", ex.route().id(), ex.requestId(),
                    BitmapAuthService.SOURCES.get(source));
            return ex.respond(403, "Forbidden");
        }

        private Outcome unregistered(Exchange ex, int source) {
            service.count(BitmapAuthService.DENY, source);
            // The permission key is the route template, never the raw path: safe to log, bounded in number.
            LOG.debug("bitmap-auth permission not registered route={} method={} requestId={}", ex.route().id(),
                    ex.request().method().name(), ex.requestId());
            return ex.respond(403, "Forbidden");
        }

        private Outcome unavailable(Exchange ex, int source) {
            service.count(BitmapAuthService.UNAVAILABLE, source);
            return ex.respond(503, "Service Unavailable", MultiMap.caseInsensitiveMultiMap().add("retry-after", "1"));
        }

        PermKey permKey(Exchange ex) {
            CompiledRoute route = ex.route();
            HttpMethod method = ex.request().method();
            ConcurrentHashMap<HttpMethod, PermKey> byMethod = permKeys.get(route);
            PermKey k = byMethod == null ? null : byMethod.get(method);
            if (k != null) {
                return k;
            }
            String pk = method.name() + ":" + route.path();
            k = new PermKey(pk, indexKey + '\n' + pk);
            if (permKeys.size() < MAX_PERM_KEYS) {
                if (byMethod == null) {
                    byMethod = permKeys.computeIfAbsent(route, r -> new ConcurrentHashMap<>());
                }
                byMethod.putIfAbsent(method, k);
            }
            return k;
        }

        /** The single value of claim {@code name}, if it is 1..64 characters of {@code [A-Za-z0-9_.-]}. */
        static String claim(Principal p, String name) {
            List<String> v = p.attributes().get(name);
            if (v.size() != 1) {
                return null;
            }
            String s = v.get(0);
            if (s == null || s.isEmpty() || s.length() > MAX_CLAIM_LENGTH) {
                return null;
            }
            for (int i = 0; i < s.length(); i++) {
                char c = s.charAt(i);
                boolean ok = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9')
                        || c == '_' || c == '.' || c == '-';
                if (!ok) {
                    return null;
                }
            }
            return s;
        }

        /**
         * Runs {@code then} on the exchange's event loop once {@code f} completes (store and client futures
         * complete on their own contexts) and resumes the chain when it returns CONTINUE.
         */
        private static <T> void onLoop(Exchange ex, Future<T> f, Function<AsyncResult<T>, Outcome> then) {
            Context ctx = Vertx.currentContext();
            f.onComplete(ar -> {
                if (ctx == null) {
                    resumeIf(ex, then.apply(ar));
                } else {
                    ctx.runOnContext(v -> resumeIf(ex, then.apply(ar)));
                }
            });
        }

        private static void resumeIf(Exchange ex, Outcome o) {
            if (o == Outcome.CONTINUE) {
                ex.resume();
            }
        }
    }

    /** Validated identity of one request and its permission key. */
    record Identity(String uid, String sid, String roleId, PermKey key) {
    }
}
