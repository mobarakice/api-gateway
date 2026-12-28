package apigw.proxy;

import apigw.core.observe.WebSocketTelemetry.CloseReason;
import apigw.core.pipeline.ProxyExchange;
import apigw.core.snapshot.SnapshotHolder;
import io.vertx.core.Vertx;
import io.vertx.core.net.NetSocket;
import java.time.Duration;
import java.time.Instant;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.function.Consumer;

/**
 * The open WebSocket connections of one event loop. A timer that runs only while there are any checks
 * them against the clock and the current snapshot, so an expired token, a revoked credential or an
 * unpublished route ends its connections within {@link #CHECK_MS}. Loop-confined.
 */
final class WebSocketTunnels {

    static final long CHECK_MS = 1_000;
    /**
     * Just under the listener's 60 s idle timeout, which also covers upgraded connections: closing first
     * means the reason is known.
     */
    static final Duration IDLE = Duration.ofSeconds(58);

    private final Vertx vertx;
    private final SnapshotHolder snapshots;
    private final Consumer<NetSocket> onClientClosed;
    private final long idleNanos;
    private final Set<WebSocketTunnel> open = new HashSet<>();
    private long timer = -1;

    WebSocketTunnels(Vertx vertx, SnapshotHolder snapshots, Consumer<NetSocket> onClientClosed, Duration idle) {
        this.vertx = vertx;
        this.snapshots = snapshots;
        this.onClientClosed = onClientClosed;
        this.idleNanos = idle.toNanos();
    }

    /** Relays between the two sockets until either closes; then runs {@code released} once. */
    void open(ProxyExchange exchange, NetSocket client, NetSocket upstream, Runnable released) {
        WebSocketTunnel[] self = new WebSocketTunnel[1];
        WebSocketTunnel.Origin origin = new WebSocketTunnel.Origin(exchange.route().id(), exchange.route().tenantId(),
                exchange.snapshot().generation(), exchange.connectionGrant(), exchange.upgraded(), () -> {
                    open.remove(self[0]);
                    released.run();
                    onClientClosed.accept(client);
                });
        WebSocketTunnel tunnel = new WebSocketTunnel(vertx, client, upstream, origin);
        self[0] = tunnel;
        open.add(tunnel);
        if (timer < 0) {
            timer = vertx.setPeriodic(CHECK_MS, id -> check());
        }
        tunnel.start();
    }

    private void check() {
        if (open.isEmpty()) {
            vertx.cancelTimer(timer);
            timer = -1;
            return;
        }
        long nowNanos = System.nanoTime();
        Instant now = Instant.now();
        var current = snapshots.current();
        // A copy: closing a tunnel removes it from the set.
        for (WebSocketTunnel t : List.copyOf(open)) {
            t.check(nowNanos, now, idleNanos, current);
        }
    }

    void closeAll() {
        List.copyOf(open).forEach(t -> t.close(CloseReason.SHUTDOWN));
        if (timer >= 0) {
            vertx.cancelTimer(timer);
            timer = -1;
        }
    }
}
