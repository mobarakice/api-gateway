package apigw.controlplane.auth;

import io.vertx.core.Future;
import java.time.Duration;
import java.time.Instant;
import java.util.Optional;

/**
 * Local-login sessions, shared by every control-plane replica (ADR 0025). Sessions are keyed by the
 * SHA-256 of the bearer token, never by the token itself.
 */
public interface SessionStore {

    /**
     * One session.
     *
     * @param lease the etcd lease the session key is attached to (0 = none, e.g. in tests)
     */
    record Session(String subject, Instant createdAt, Instant expiresAt, String sourceIp, long lease) {
    }

    /** Stores a session that disappears by itself after {@code ttl}. */
    Future<Void> create(String id, Session session, Duration ttl);

    Future<Optional<Session>> find(String id);

    /** Ends a session; succeeds when it does not exist. */
    Future<Void> delete(String id);
}
