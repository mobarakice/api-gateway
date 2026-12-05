package apigw.controlplane.auth;

import apigw.config.etcd.EtcdHttpClient;
import apigw.config.etcd.KeyValue;
import apigw.controlplane.Json;
import com.fasterxml.jackson.databind.JsonNode;
import io.vertx.core.Future;
import java.time.Duration;
import java.time.Instant;
import java.time.format.DateTimeParseException;
import java.util.Optional;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * Sessions as {@code {prefix}sessions/{sha256(token)}} keys, each attached to its own etcd lease with
 * the session lifetime as TTL: etcd deletes expired sessions, and logout revokes the lease. Values
 * carry {@code expiresAt} as well, because a lease can outlive its TTL across an etcd leader change.
 */
public final class EtcdSessionStore implements SessionStore {

    private static final Logger LOG = LoggerFactory.getLogger(EtcdSessionStore.class);

    private final EtcdHttpClient etcd;
    private final String keyPrefix;

    public EtcdSessionStore(EtcdHttpClient etcd, String prefix) {
        this.etcd = etcd;
        this.keyPrefix = prefix + "sessions/";
    }

    @Override
    public Future<Void> create(String id, Session s, Duration ttl) {
        return etcd.leaseGrant(Math.max(1, ttl.toSeconds())).compose(lease -> {
            byte[] value = Json.bytes(Json.MAPPER.createObjectNode().put("subject", s.subject())
                    .put("createdAt", s.createdAt().toString()).put("expiresAt", s.expiresAt().toString())
                    .put("sourceIp", s.sourceIp()));
            return etcd.put(keyPrefix + id, value, lease.id()).<Void>mapEmpty().recover(e -> {
                etcd.leaseRevoke(lease.id()).onFailure(r -> LOG.warn("orphan session lease not revoked: {}",
                        r.getMessage()));
                return Future.failedFuture(e);
            });
        });
    }

    @Override
    public Future<Optional<Session>> find(String id) {
        return etcd.get(keyPrefix + id, 0).map(r -> r.kvs().isEmpty() ? Optional.empty() : decode(r.kvs().getFirst()));
    }

    @Override
    public Future<Void> delete(String id) {
        return etcd.get(keyPrefix + id, 0).compose(r -> {
            if (r.kvs().isEmpty()) {
                return Future.succeededFuture();
            }
            KeyValue kv = r.kvs().getFirst();
            return kv.lease() != 0 ? etcd.leaseRevoke(kv.lease())
                    : Future.failedFuture(new IllegalStateException("session key without a lease"));
        });
    }

    private static Optional<Session> decode(KeyValue kv) {
        try {
            JsonNode n = Json.parse(kv.value());
            return Optional.of(new Session(n.path("subject").asText(""), Instant.parse(n.path("createdAt").asText()),
                    Instant.parse(n.path("expiresAt").asText()), n.path("sourceIp").asText(""), kv.lease()));
        } catch (IllegalArgumentException | DateTimeParseException e) {
            LOG.warn("unreadable session value, treating it as absent");
            return Optional.empty();
        }
    }
}
