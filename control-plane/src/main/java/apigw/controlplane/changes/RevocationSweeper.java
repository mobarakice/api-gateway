package apigw.controlplane.changes;

import apigw.config.etcd.KeyValue;
import apigw.controlplane.Json;
import apigw.core.auth.SecurityIndex;
import apigw.controlplane.auth.Actor;
import apigw.controlplane.store.Kind;
import apigw.controlplane.store.KvStore;
import apigw.observability.metrics.Counter;
import apigw.observability.metrics.MetricRegistry;
import com.fasterxml.jackson.databind.JsonNode;
import io.vertx.core.Future;
import java.security.SecureRandom;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * Deletes revoked-token entries whose token can no longer be accepted anyway: {@code expiresAt} plus
 * {@link #GRACE} (the JWT plugin's maximum clock skew) is in the past. The deletes go through the normal
 * publish path, as {@code system:revocation-sweeper}: one transaction with {@code mod_revision} compares,
 * a history entry and an audit event (ADR 0026). Several control-plane replicas may sweep at once; the
 * compares let one win and the others fail harmlessly until their next run.
 */
public final class RevocationSweeper {

    /** The gateway keeps a revocation in force for this long past {@code expiresAt}. */
    public static final Duration GRACE = SecurityIndex.REVOCATION_GRACE;

    private static final Logger LOG = LoggerFactory.getLogger(RevocationSweeper.class);
    private static final SecureRandom RANDOM = new SecureRandom();
    private static final Actor ACTOR = Actor.system("revocation-sweeper");

    private final String prefix;
    private final KvStore kv;
    private final Publisher publisher;
    private final Clock clock;
    private final int maxPerSweep;
    private final Counter expired;
    private final Counter failures;
    private final AtomicBoolean running = new AtomicBoolean();

    public RevocationSweeper(String prefix, KvStore kv, Publisher publisher, Clock clock, Limits limits,
            MetricRegistry metrics) {
        this.prefix = prefix;
        this.kv = kv;
        this.publisher = publisher;
        this.clock = clock;
        this.maxPerSweep = limits.maxOps();
        this.expired = metrics.counter("cp_revocations_expired_total",
                "Revoked-token entries removed by the control plane after the token expired.");
        this.failures = metrics.counter("cp_revocation_sweep_failures_total",
                "Revocation sweeps that failed to publish; retried on the next run.");
    }

    /**
     * One sweep: removes up to {@link Limits#maxOps()} expired entries (the rest wait for the next run).
     * Completes with the number removed; never fails. Overlapping calls return 0 immediately.
     */
    public Future<Integer> sweep() {
        if (!running.compareAndSet(false, true)) {
            return Future.succeededFuture(0);
        }
        String collection = prefix + Kind.REVOKED_TOKENS.keyPrefix();
        return kv.all(collection).compose(all -> {
            Instant cutoff = clock.instant().minus(GRACE);
            List<KeyValue> due = new ArrayList<>();
            for (KeyValue k : all.kvs().values()) {
                Instant exp = expiresAt(k);
                if (exp != null && exp.isBefore(cutoff)) {
                    due.add(k);
                }
            }
            if (due.isEmpty()) {
                return Future.succeededFuture(0);
            }
            due.sort((a, b) -> a.key().compareTo(b.key()));
            List<KeyValue> batch = due.subList(0, Math.min(due.size(), maxPerSweep));
            List<ChangeSet.Op> ops = new ArrayList<>(batch.size());
            for (KeyValue k : batch) {
                ops.add(ChangeSets.delete(k.key().substring(prefix.length()), k.modRevision(), ACTOR));
            }
            byte[] rnd = new byte[4];
            RANDOM.nextBytes(rnd);
            Instant now = clock.instant();
            ChangeSet cs = new ChangeSet("sweep-" + HexFormat.of().formatHex(rnd),
                    "Expire " + ops.size() + " revoked token" + (ops.size() == 1 ? "" : "s"),
                    ACTOR.subject(), now, now, ops);
            return publisher.publishInternal(cs, ACTOR).map(p -> {
                expired.add(ops.size());
                LOG.info("revocation sweep removed={} remaining={} seq={}", ops.size(), due.size() - ops.size(),
                        p.seq());
                return ops.size();
            });
        }).recover(e -> {
            failures.inc();
            LOG.warn("revocation sweep failed; retrying on the next run: {}", e.getMessage());
            return Future.succeededFuture(0);
        }).andThen(r -> running.set(false));
    }

    /** The entry's {@code spec.expiresAt}, or null if it is missing or unreadable (left for an admin). */
    private static Instant expiresAt(KeyValue k) {
        try {
            JsonNode exp = Json.parse(k.value()).path("spec").path("expiresAt");
            return exp.isTextual() ? Instant.parse(exp.textValue()) : null;
        } catch (IllegalArgumentException | DateTimeParseException e) {
            return null;
        }
    }
}
