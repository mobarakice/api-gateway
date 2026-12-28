package apigw.core.observe;

/** Meters and the closing log line of one WebSocket connection. Used only from its event loop. */
public interface WebSocketTelemetry {

    /** Why a WebSocket connection ended. */
    enum CloseReason {
        /** The client closed or lost its connection. */
        CLIENT("client"),
        /** The upstream closed or lost its connection. */
        UPSTREAM("upstream"),
        /** Nothing was sent either way for the idle limit. */
        IDLE("idle"),
        /** The token it was opened with expired. */
        EXPIRED("expired"),
        /** Its credential was revoked or removed, or its consumer is gone. */
        REVOKED("revoked"),
        /** The route was removed, unpublished, moved to another tenant or no longer allows WebSockets. */
        ROUTE("route"),
        /** The gateway is shutting down. */
        SHUTDOWN("shutdown");

        private final String label;

        CloseReason(String label) {
            this.label = label;
        }

        /** Lower-case name used as a metric label and in the access log. */
        public String label() {
            return label;
        }
    }

    /** Records nothing. */
    WebSocketTelemetry NONE = new WebSocketTelemetry() {
        @Override
        public void bytes(long fromClient, long fromUpstream) {
            // Intentionally empty.
        }

        @Override
        public void closed(CloseReason reason, long durationNanos) {
            // Intentionally empty.
        }
    };

    /** Bytes relayed since the last call (WebSocket framing included). */
    void bytes(long fromClient, long fromUpstream);

    /** The connection ended (once). */
    void closed(CloseReason reason, long durationNanos);
}
