package apigw.plugins.bitmapauth;

import com.github.benmanes.caffeine.cache.Cache;
import com.github.benmanes.caffeine.cache.Caffeine;
import io.vertx.core.Future;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.atomic.LongAdder;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * Process-wide state of {@code bitmap-auth} (ADR 0030), long-lived across snapshots and wired by
 * {@code gateway-app}:
 * <ul>
 *   <li>the {@link BitmapStore} (Redis), and a 1 s "degraded" window after a Redis failure so a dead Redis
 *       adds no latency;</li>
 *   <li>the cache of permission IDs ({@code perm:index} lookups, positive and negative);</li>
 *   <li>the optional {@link PermissionService} fallback behind a {@link ServiceBreaker}, a cap on calls in
 *       flight, and a short cache of its decisions;</li>
 *   <li>decision counters for metrics.</li>
 * </ul>
 * Caches are Caffeine bounded by size only; entries carry their own expiry, checked on read, so the vendored
 * native metadata (strong keys and values, maximum size) covers them.
 */
public final class BitmapAuthService {

    private static final Logger LOG = LoggerFactory.getLogger(BitmapAuthService.class);
    private static final long LOG_INTERVAL_MS = 10_000;
    static final long DEGRADED_MS = 1000;
    static final long NOT_CACHED = -2;
    /** {@link #cachedDecision} results. */
    static final int NO_DECISION = -1;
    static final int DECIDED_DENY = 0;
    static final int DECIDED_ALLOW = 1;

    public static final int ALLOW = 0;
    public static final int DENY = 1;
    public static final int UNAUTHENTICATED = 2;
    public static final int UNAVAILABLE = 3;
    public static final List<String> RESULTS = List.of("allow", "deny", "unauthenticated", "unavailable");

    public static final int SOURCE_REDIS = 0;
    public static final int SOURCE_SERVICE = 1;
    public static final int SOURCE_CACHE = 2;
    public static final int SOURCE_NONE = 3;
    public static final List<String> SOURCES = List.of("redis", "service", "cache", "none");

    public static final int CALL_OK = 0;
    public static final int CALL_FAILED = 1;
    public static final int CALL_REJECTED = 2;
    public static final int CALL_SATURATED = 3;
    public static final List<String> CALL_RESULTS = List.of("ok", "failed", "rejected", "saturated");

    /** Permission-service fallback limits. */
    public record FallbackSettings(int maxInFlight, ServiceBreaker.Settings breaker) {

        public static final FallbackSettings DEFAULT = new FallbackSettings(256, ServiceBreaker.Settings.DEFAULT);
    }

    private record PermEntry(long id, long expiresAtMs) {
    }

    private record Decision(boolean allowed, long expiresAtMs) {
    }

    private final BitmapStore store;
    private final PermissionService service;
    private final ServiceBreaker breaker;
    private final int maxInFlight;
    private final AtomicInteger inFlight = new AtomicInteger();
    private final Cache<String, PermEntry> permIds;
    private final Cache<String, Decision> decisions;
    private volatile long degradedUntilMs;
    private final AtomicLong lastRedisWarn = new AtomicLong();
    private final AtomicLong lastServiceWarn = new AtomicLong();
    private final LongAdder[] decided = new LongAdder[RESULTS.size() * SOURCES.size()];
    private final LongAdder[] calls = new LongAdder[CALL_RESULTS.size()];

    /**
     * @param store      null when no Redis is configured: every request goes to the fallback (or gets 503)
     * @param service    null when no permission service is configured
     * @param maxEntries bound on each cache (permission IDs, fallback decisions)
     */
    public BitmapAuthService(BitmapStore store, PermissionService service, FallbackSettings fallback,
            long maxEntries) {
        this.store = store;
        this.service = service;
        this.breaker = new ServiceBreaker(fallback.breaker());
        this.maxInFlight = fallback.maxInFlight();
        this.permIds = Caffeine.newBuilder().maximumSize(maxEntries).build();
        this.decisions = Caffeine.newBuilder().maximumSize(maxEntries).build();
        for (int i = 0; i < decided.length; i++) {
            decided[i] = new LongAdder();
        }
        for (int i = 0; i < calls.length; i++) {
            calls[i] = new LongAdder();
        }
    }

    /** For the control plane's dry run: no Redis, no HTTP. */
    public static BitmapAuthService validationOnly() {
        return new BitmapAuthService(null, null, FallbackSettings.DEFAULT, 16);
    }

    BitmapStore store() {
        return store;
    }

    public boolean hasStore() {
        return store != null;
    }

    public boolean hasPermissionService() {
        return service != null;
    }

    /** Redis is configured, connected and not inside a degraded window. */
    boolean redisUsable(long nowMs) {
        return store != null && nowMs >= degradedUntilMs && store.ready();
    }

    /** Skips Redis for {@link #DEGRADED_MS}; logs at most every 10 s. */
    void redisFailed(long nowMs, Throwable cause) {
        degradedUntilMs = nowMs + DEGRADED_MS;
        if (warnDue(lastRedisWarn, nowMs)) {
            LOG.warn("bitmap-auth redis unavailable; using fallback for {} ms cause={}", DEGRADED_MS,
                    cause.getMessage());
        }
    }

    /** The cached bit index, {@link BitmapStore#UNKNOWN}, or {@link #NOT_CACHED}. */
    long cachedPermId(String cacheKey, long nowMs) {
        PermEntry e = permIds.getIfPresent(cacheKey);
        if (e == null) {
            return NOT_CACHED;
        }
        if (nowMs >= e.expiresAtMs()) {
            permIds.invalidate(cacheKey);
            return NOT_CACHED;
        }
        return e.id();
    }

    void cachePermId(String cacheKey, long id, long ttlMs, long nowMs) {
        if (ttlMs > 0) {
            permIds.put(cacheKey, new PermEntry(id, nowMs + ttlMs));
        }
    }

    /** A fallback decision still fresh: {@link #DECIDED_ALLOW}, {@link #DECIDED_DENY} or {@link #NO_DECISION}. */
    int cachedDecision(String key, long nowMs) {
        Decision d = decisions.getIfPresent(key);
        if (d == null) {
            return NO_DECISION;
        }
        if (nowMs >= d.expiresAtMs()) {
            decisions.invalidate(key);
            return NO_DECISION;
        }
        return d.allowed() ? DECIDED_ALLOW : DECIDED_DENY;
    }

    void cacheDecision(String key, boolean allowed, long ttlMs, long nowMs) {
        if (ttlMs > 0) {
            decisions.put(key, new Decision(allowed, nowMs + ttlMs));
        }
    }

    /**
     * Asks the permission service, unless the breaker is open or {@code maxInFlight} calls are already out; then
     * the returned future has already failed, so the caller can answer without going async.
     */
    Future<Boolean> askService(PermissionService.Query query, long timeoutMs, long nowMs) {
        if (service == null) {
            return Future.failedFuture(new IllegalStateException("no permission service configured"));
        }
        if (inFlight.incrementAndGet() > maxInFlight) {
            inFlight.decrementAndGet();
            calls[CALL_SATURATED].increment();
            return Future.failedFuture(new IllegalStateException("permission service calls saturated"));
        }
        int permit = breaker.tryAcquire(nowMs);
        if (permit == ServiceBreaker.REJECTED) {
            inFlight.decrementAndGet();
            calls[CALL_REJECTED].increment();
            return Future.failedFuture(new IllegalStateException("permission service breaker open"));
        }
        return service.check(query, timeoutMs).andThen(ar -> {
            inFlight.decrementAndGet();
            breaker.onResult(permit, ar.failed(), System.currentTimeMillis());
            calls[ar.succeeded() ? CALL_OK : CALL_FAILED].increment();
            if (ar.failed() && warnDue(lastServiceWarn, System.currentTimeMillis())) {
                LOG.warn("bitmap-auth permission service call failed cause={}", ar.cause().getMessage());
            }
        });
    }

    void count(int result, int source) {
        decided[result * SOURCES.size() + source].increment();
    }

    /** Decisions by result and source since start (metrics). */
    public long decisions(int result, int source) {
        return decided[result * SOURCES.size() + source].sum();
    }

    /** Permission-service calls by {@link #CALL_RESULTS} index (metrics). */
    public long serviceCalls(int result) {
        return calls[result].sum();
    }

    /** True while the permission-service breaker is open or half-open (metrics). */
    public boolean breakerOpen() {
        return breaker.isOpen();
    }

    public int serviceInFlight() {
        return inFlight.get();
    }

    private static boolean warnDue(AtomicLong last, long nowMs) {
        long l = last.get();
        return nowMs - l >= LOG_INTERVAL_MS && last.compareAndSet(l, nowMs);
    }
}
