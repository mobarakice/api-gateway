package apigw.proxy;

import apigw.core.auth.ConnectionGrant;
import apigw.core.observe.WebSocketTelemetry;
import apigw.core.observe.WebSocketTelemetry.CloseReason;
import apigw.core.snapshot.CompiledRoute;
import apigw.core.snapshot.Snapshot;
import io.vertx.core.Future;
import io.vertx.core.Vertx;
import io.vertx.core.buffer.Buffer;
import io.vertx.core.net.NetSocket;
import java.time.Duration;
import java.time.Instant;
import java.util.Objects;
import java.util.concurrent.ThreadLocalRandom;

/**
 * One open WebSocket connection: relays bytes between the client and its upstream, unparsed, each side
 * paused while the other cannot keep up. Loop-confined. Holds no exchange and no snapshot, so open
 * connections do not keep old configurations in memory (ADR 0030).
 */
final class WebSocketTunnel {

    /** What the tunnel needs from the handshake that opened it. */
    record Origin(String routeId, String tenantId, long generation, ConnectionGrant grant,
            WebSocketTelemetry telemetry, Runnable onClosed) {
    }

    /** Share of the shutdown grace period over which connections are closed, leaving time to finish. */
    private static final double DRAIN_SHARE = 0.8;

    private final Vertx vertx;
    private final NetSocket client;
    private final NetSocket upstream;
    private final Origin origin;
    private final long openedNanos = System.nanoTime();
    private long checkedGeneration;
    private long lastActivityNanos = openedNanos;
    private long fromClient;
    private long fromUpstream;
    private long drainTimer = -1;
    private Future<Void> lastToClient = Future.succeededFuture();
    private CloseReason reason;
    private boolean closing;
    private boolean ended;

    WebSocketTunnel(Vertx vertx, NetSocket client, NetSocket upstream, Origin origin) {
        this.vertx = vertx;
        this.client = client;
        this.upstream = upstream;
        this.origin = origin;
        this.checkedGeneration = origin.generation();
    }

    /** Starts relaying. {@code upstream} must be paused, so that nothing it already sent is lost. */
    void start() {
        // Close handlers first: a side may already be gone.
        client.exceptionHandler(e -> clientClosed());
        client.closeHandler(v -> clientClosed());
        client.shutdownHandler(this::drain);
        upstream.exceptionHandler(e -> upstreamClosed());
        upstream.endHandler(v -> upstreamClosed());
        upstream.closeHandler(v -> upstreamClosed());
        client.handler(this::toUpstream);
        upstream.handler(this::toClient);
        upstream.resume();
    }

    private void toUpstream(Buffer data) {
        if (reason != null) {
            return;
        }
        lastActivityNanos = System.nanoTime();
        fromClient += data.length();
        upstream.write(data);
        if (upstream.writeQueueFull()) {
            client.pause();
            upstream.drainHandler(v -> client.resume());
        }
    }

    private void toClient(Buffer data) {
        if (reason != null) {
            return;
        }
        lastActivityNanos = System.nanoTime();
        fromUpstream += data.length();
        lastToClient = client.write(data);
        if (client.writeQueueFull()) {
            upstream.pause();
            client.drainHandler(v -> upstream.resume());
        }
    }

    /**
     * Periodic check: closes the connection when it is idle, its token expired, or {@code current} no longer
     * allows it. Reports the bytes relayed since the last check.
     */
    void check(long nowNanos, Instant now, long idleNanos, Snapshot current) {
        report();
        if (nowNanos - lastActivityNanos >= idleNanos) {
            // Also ends a close that waits for a client that stopped reading.
            close(CloseReason.IDLE);
            return;
        }
        if (reason != null) {
            return;
        }
        ConnectionGrant grant = origin.grant();
        if (grant != null && now.toEpochMilli() >= grant.expiresAtMillis()) {
            close(CloseReason.EXPIRED);
        } else if (current != null && current.generation() > checkedGeneration) {
            checkedGeneration = current.generation();
            CompiledRoute route = current.webSocketRoutes().get(origin.routeId());
            if (route == null || !Objects.equals(route.tenantId(), origin.tenantId())) {
                close(CloseReason.ROUTE);
            } else if (grant != null && !grant.holds(current.security(), now)) {
                close(CloseReason.REVOKED);
            }
        }
    }

    /** The server is shutting down: close at a random time, so clients do not all reconnect at once. */
    private void drain(Duration grace) {
        long window = (long) (grace.toMillis() * DRAIN_SHARE);
        if (reason != null || drainTimer >= 0) {
            return;
        }
        if (window < 1) {
            close(CloseReason.SHUTDOWN);
            return;
        }
        drainTimer = vertx.setTimer(1 + ThreadLocalRandom.current().nextLong(window), id -> {
            drainTimer = -1;
            close(CloseReason.SHUTDOWN);
        });
    }

    /** Closes both sides now. Data still queued for a slow reader is dropped. */
    void close(CloseReason why) {
        if (reason == null) {
            reason = why;
        }
        if (closing) {
            return;
        }
        closing = true;
        // A socket with a shutdown handler leaves closing to the handler.
        client.shutdownHandler(null);
        client.close();
        upstream.close();
        end();
    }

    private void clientClosed() {
        close(CloseReason.CLIENT);
    }

    private void upstreamClosed() {
        if (reason != null) {
            return;
        }
        reason = CloseReason.UPSTREAM;
        upstream.close();
        // What the upstream sent last (usually its close frame) reaches the client before the socket closes.
        lastToClient.onComplete(ignored -> close(CloseReason.UPSTREAM));
    }

    private void end() {
        if (ended) {
            return;
        }
        ended = true;
        if (drainTimer >= 0) {
            vertx.cancelTimer(drainTimer);
            drainTimer = -1;
        }
        report();
        origin.telemetry().closed(reason, System.nanoTime() - openedNanos);
        origin.onClosed().run();
    }

    private void report() {
        if (fromClient > 0 || fromUpstream > 0) {
            origin.telemetry().bytes(fromClient, fromUpstream);
            fromClient = 0;
            fromUpstream = 0;
        }
    }
}
