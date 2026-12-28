package apigw.core.auth;

import java.time.Instant;

/**
 * What keeps a long-lived connection (a WebSocket, ADR 0030) allowed after its handshake: the credential
 * it authenticated with. Set by the authentication plugin, checked while the connection is open.
 * Implementations are immutable, hold no snapshot (an open connection must not keep old
 * configurations in memory) and never contain a secret.
 */
public interface ConnectionGrant {

    /** When the credential stops being accepted (epoch milliseconds); {@link Long#MAX_VALUE} = never. */
    long expiresAtMillis();

    /** False when {@code current} no longer accepts the credential: revoked, removed, or its consumer is gone. */
    boolean holds(SecurityIndex current, Instant now);
}
