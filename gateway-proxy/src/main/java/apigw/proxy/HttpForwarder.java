package apigw.proxy;

import apigw.core.pipeline.Forwarder;
import apigw.core.pipeline.Problems;
import apigw.core.pipeline.ProxyExchange;
import apigw.core.snapshot.CompiledUpstream;
import apigw.core.snapshot.Snapshot;
import apigw.core.snapshot.SnapshotHolder;
import io.vertx.core.Vertx;
import io.vertx.core.net.NetSocket;
import java.util.HashMap;
import java.util.Iterator;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Consumer;

/**
 * Streams admitted requests to upstream targets. One instance per event loop, used only from that
 * loop: pools and balancer state are loop-local, so the request path takes no locks.
 *
 * <p>Pools are keyed by upstream ID and survive snapshot swaps while the upstream's connection
 * definition is unchanged. When a newer snapshot changes or removes an upstream, its old pool is
 * retired gracefully (in-flight requests complete).
 */
public final class HttpForwarder implements Forwarder {

    private final Vertx vertx;
    private final TargetResolver resolver;
    private final HealthChecker health;
    private final Map<String, RetryBudget> budgets = new HashMap<>();
    /** Concurrent only so metrics can read it from the scrape thread; written by this loop alone. */
    private final Map<String, UpstreamState> states = new ConcurrentHashMap<>();
    private final WebSocketLimits webSocketLimits;
    private final WebSocketTunnels webSockets;
    private long generation;

    public HttpForwarder(Vertx vertx) {
        this(vertx, new TargetResolver(vertx));
    }

    public HttpForwarder(Vertx vertx, TargetResolver resolver) {
        this(vertx, resolver, null);
    }

    /**
     * @param health process-wide active health checker shared by all event loops; null = active checks
     *               are not run (passive ejection and breakers still work)
     */
    public HttpForwarder(Vertx vertx, TargetResolver resolver, HealthChecker health) {
        this(vertx, resolver, health, new SnapshotHolder(), new WebSocketLimits(), client -> { });
    }

    /**
     * @param snapshots        where open WebSocket connections find the current configuration
     * @param webSocketLimits  process-wide connection counts shared by all event loops
     * @param webSocketClosed  told about every client socket that ends as a WebSocket: the HTTP connection it
     *                         started as no longer reports its close
     */
    public HttpForwarder(Vertx vertx, TargetResolver resolver, HealthChecker health, SnapshotHolder snapshots,
            WebSocketLimits webSocketLimits, Consumer<NetSocket> webSocketClosed) {
        this(vertx, resolver, health, webSocketLimits,
                new WebSocketTunnels(vertx, snapshots, webSocketClosed, WebSocketTunnels.IDLE));
    }

    HttpForwarder(Vertx vertx, TargetResolver resolver, HealthChecker health, WebSocketLimits webSocketLimits,
            WebSocketTunnels webSockets) {
        this.webSocketLimits = webSocketLimits;
        this.webSockets = webSockets;
        this.vertx = vertx;
        this.resolver = resolver;
        this.health = health;
    }

    @Override
    public void forward(ProxyExchange exchange) {
        Snapshot snapshot = exchange.snapshot();
        if (snapshot.generation() > generation) {
            reconcile(snapshot);
        }
        WebSocketLimits.Slot slot = null;
        if (exchange.webSocket()) {
            slot = webSocketLimits.acquire(exchange.route());
            if (slot == null) {
                exchange.route().telemetry().webSocketRejected();
                exchange.respond(503, Problems.title(503));
                return;
            }
        }
        CompiledUpstream def = exchange.route().upstream();
        UpstreamState state = states.get(def.id());
        if (state == null || (state.definition != def
                && !state.definition.definitionKey().equals(def.definitionKey())
                && snapshot.generation() == generation)) {
            if (state != null) {
                state.retire();
            }
            state = new UpstreamState(vertx, def, health);
            states.put(def.id(), state);
        }
        RetryBudget budget = exchange.route().retries().attempts() == 0 ? null
                : budgets.computeIfAbsent(exchange.route().id(), k -> new RetryBudget());
        new ProxyCall(vertx, resolver, state, exchange, budget, slot == null ? null : webSockets, slot).start();
    }

    private void reconcile(Snapshot snapshot) {
        generation = snapshot.generation();
        // Budgets are short-lived windows; dropping them on a config change bounds the map to live routes.
        budgets.clear();
        Iterator<Map.Entry<String, UpstreamState>> it = states.entrySet().iterator();
        while (it.hasNext()) {
            Map.Entry<String, UpstreamState> e = it.next();
            CompiledUpstream now = snapshot.upstreams().get(e.getKey());
            if (now == null || !now.definitionKey().equals(e.getValue().definition.definitionKey())) {
                e.getValue().retire();
                it.remove();
            }
        }
    }

    /** Receives one row per live upstream on this event loop (metrics; called from the scrape thread). */
    @FunctionalInterface
    public interface UpstreamSampler {
        void sample(String upstreamId, int inflight, boolean breakerOpen);
    }

    /** Reports in-flight requests and breaker state per upstream. Values may be slightly stale. */
    public void sample(UpstreamSampler sampler) {
        for (UpstreamState s : states.values()) {
            int n = 0;
            for (int v : s.inflight) {
                n += v;
            }
            sampler.sample(s.definition.id(), n, s.breakerOpen.get());
        }
    }

    /** Closes WebSocket connections still open and retires every pool (verticle stop). */
    public void close() {
        webSockets.closeAll();
        states.values().forEach(UpstreamState::retire);
        states.clear();
    }
}
