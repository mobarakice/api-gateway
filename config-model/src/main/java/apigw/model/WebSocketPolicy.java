package apigw.model;

/**
 * Lets WebSocket handshakes through on a route; its presence turns the feature on (ADR 0030).
 *
 * @param maxConnections open connections of the route on one gateway; more handshakes get 503
 */
public record WebSocketPolicy(int maxConnections) {

    public static final WebSocketPolicy DEFAULTS = new WebSocketPolicy(1_000);

    /** Upper bound of {@code maxConnections}. */
    public static final int MAX_CONNECTIONS = 100_000;
}
