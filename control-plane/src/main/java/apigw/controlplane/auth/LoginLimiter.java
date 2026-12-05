package apigw.controlplane.auth;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Failed-login throttling, in memory per control-plane replica (ADR 0025). Two counters per attempt:
 * username + source IP (locks out after {@code maxFailures}) and source IP alone (after
 * {@code 4 × maxFailures}, against password spraying). A lockout starts at 30 s and doubles with each
 * further failure, capped at the window. Counters expire one window after their last failure.
 */
public final class LoginLimiter {

    private static final Duration FIRST_LOCKOUT = Duration.ofSeconds(30);
    private static final int IP_FACTOR = 4;

    private record Entry(int failures, Instant lastFailure, Instant lockedUntil) {
    }

    private final int maxFailures;
    private final Duration window;
    private final Clock clock;
    private final int maxEntries;
    private final Map<String, Entry> entries = new ConcurrentHashMap<>();

    public LoginLimiter(int maxFailures, Duration window, Clock clock, int maxEntries) {
        if (maxFailures < 1) {
            throw new IllegalArgumentException("maxFailures must be >= 1");
        }
        this.maxFailures = maxFailures;
        this.window = window;
        this.clock = clock;
        this.maxEntries = maxEntries;
    }

    /** Seconds until a new attempt is allowed; 0 = allowed now. */
    public long retryAfterSeconds(String username, String ip) {
        Instant now = clock.instant();
        long a = remaining(entries.get(userKey(username, ip)), now);
        long b = remaining(entries.get(ipKey(ip)), now);
        return Math.max(a, b);
    }

    public void failed(String username, String ip) {
        Instant now = clock.instant();
        if (entries.size() >= maxEntries) {
            prune(now);
        }
        entries.compute(userKey(username, ip), (k, e) -> next(e, now, maxFailures));
        entries.compute(ipKey(ip), (k, e) -> next(e, now, maxFailures * IP_FACTOR));
    }

    public void succeeded(String username, String ip) {
        entries.remove(userKey(username, ip));
    }

    int size() {
        return entries.size();
    }

    private Entry next(Entry e, Instant now, int max) {
        int failures = e == null || now.isAfter(e.lastFailure().plus(window)) ? 1 : e.failures() + 1;
        Instant locked = Instant.EPOCH;
        if (failures >= max) {
            int doublings = Math.min(20, failures - max);
            Duration d = FIRST_LOCKOUT.multipliedBy(1L << doublings);
            locked = now.plus(d.compareTo(window) > 0 ? window : d);
        }
        return new Entry(failures, now, locked);
    }

    private static long remaining(Entry e, Instant now) {
        if (e == null || !e.lockedUntil().isAfter(now)) {
            return 0;
        }
        return Math.max(1, Duration.between(now, e.lockedUntil()).toSeconds() + 1);
    }

    /** Drops expired counters; if still full, drops unlocked ones so locked-out callers stay locked. */
    private void prune(Instant now) {
        entries.entrySet().removeIf(en -> now.isAfter(en.getValue().lastFailure().plus(window))
                && !en.getValue().lockedUntil().isAfter(now));
        if (entries.size() >= maxEntries) {
            entries.entrySet().removeIf(en -> !en.getValue().lockedUntil().isAfter(now));
        }
    }

    private static String userKey(String username, String ip) {
        return "u\u0000" + username + "\u0000" + ip;
    }

    private static String ipKey(String ip) {
        return "i\u0000" + ip;
    }
}
