package apigw.app;

import apigw.proxy.HealthChecker;
import apigw.proxy.HttpForwarder;
import apigw.proxy.TargetResolver;
import apigw.proxy.WebSocketLimits;
import io.vertx.core.Vertx;
import java.util.Set;
import java.util.concurrent.CopyOnWriteArraySet;

/**
 * Upstream services shared by every event loop: the SSRF-checked resolver, the active health checker,
 * the live per-loop forwarders (for upstream gauges), and the WebSocket connection counts.
 */
record Upstreams(TargetResolver resolver, HealthChecker health, Set<HttpForwarder> forwarders,
        WebSocketLimits webSockets) {

    static Upstreams create(Vertx vertx) {
        TargetResolver resolver = new TargetResolver(vertx);
        return new Upstreams(resolver, new HealthChecker(vertx, resolver), new CopyOnWriteArraySet<>(),
                new WebSocketLimits());
    }
}
