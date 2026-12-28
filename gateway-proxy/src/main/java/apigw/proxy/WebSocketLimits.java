package apigw.proxy;

import apigw.core.snapshot.CompiledRoute;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ConcurrentMap;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Open WebSocket connections per route, counted over all event loops of this gateway (ADR 0030).
 * Thread-safe; touched once when a handshake starts and once when its connection ends.
 */
public final class WebSocketLimits {

    /** Receives one row per route with open connections. */
    @FunctionalInterface
    public interface Sampler {
        void sample(String routeId, int open);
    }

    private final ConcurrentMap<String, Integer> open = new ConcurrentHashMap<>();

    /** One counted connection (or handshake in progress). Release is idempotent; used from one event loop. */
    final class Slot {
        private final String routeId;
        private boolean released;

        private Slot(String routeId) {
            this.routeId = routeId;
        }

        void release() {
            if (!released) {
                released = true;
                // Removes the entry at zero, so routes that are gone leave nothing behind.
                open.computeIfPresent(routeId, (k, n) -> n == 1 ? null : n - 1);
            }
        }
    }

    /** Counts a connection of {@code route}, or returns null when the route is at its limit. */
    Slot acquire(CompiledRoute route) {
        int max = route.maxWebSockets();
        AtomicInteger before = new AtomicInteger();
        open.compute(route.id(), (k, n) -> {
            int now = n == null ? 0 : n;
            before.set(now);
            // Above the limit happens when a config change lowers it: existing connections stay.
            return now >= max ? n : Integer.valueOf(now + 1);
        });
        return before.get() >= max ? null : new Slot(route.id());
    }

    /** Reports open connections per route (metrics; any thread). */
    public void sample(Sampler sampler) {
        open.forEach(sampler::sample);
    }
}
