package apigw.controlplane.auth;

import io.vertx.core.Future;
import java.time.Duration;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.ConcurrentHashMap;

/** In-memory {@link SessionStore} for unit tests; expiry is left to the {@code expiresAt} check. */
public final class MemorySessionStore implements SessionStore {

    public final Map<String, Session> sessions = new ConcurrentHashMap<>();

    @Override
    public Future<Void> create(String id, Session session, Duration ttl) {
        sessions.put(id, session);
        return Future.succeededFuture();
    }

    @Override
    public Future<Optional<Session>> find(String id) {
        return Future.succeededFuture(Optional.ofNullable(sessions.get(id)));
    }

    @Override
    public Future<Void> delete(String id) {
        sessions.remove(id);
        return Future.succeededFuture();
    }
}
