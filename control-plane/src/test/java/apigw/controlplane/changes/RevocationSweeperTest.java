package apigw.controlplane.changes;

import static apigw.controlplane.changes.Fixture.PREFIX;
import static apigw.controlplane.changes.Fixture.await;
import static org.assertj.core.api.Assertions.assertThat;

import apigw.controlplane.Json;
import apigw.controlplane.store.Kind;
import apigw.observability.metrics.MetricRegistry;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import io.vertx.core.Future;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;

class RevocationSweeperTest {

    /** 9 txn ops = 4 staged ops per change set: small enough to exercise the batch cap. */
    private static final Limits LIMITS = new Limits(9, 1_000_000, 256 * 1024, 100);

    private final Fixture f = new Fixture(LIMITS);
    private final MetricRegistry metrics = new MetricRegistry();
    private final RevocationSweeper sweeper = new RevocationSweeper(PREFIX, f.kv, f.publisher, f.clock, LIMITS,
            metrics);

    @AfterEach
    void close() {
        f.close();
    }

    /** Writes a revoked token directly (as a published one would be stored). */
    private void revoked(String id, Instant expiresAt) {
        ObjectNode body = Json.MAPPER.createObjectNode();
        body.putObject("spec").put("jti", "jti-" + id).put("expiresAt", expiresAt.toString());
        ObjectNode env = Envelopes.build(Kind.REVOKED_TOKENS, id, body, "alice", f.clock.instant());
        f.kv.put(PREFIX + Kind.REVOKED_TOKENS.key(id), new String(Json.bytes(env), StandardCharsets.UTF_8));
    }

    private boolean present(String id) {
        return f.kv.value(PREFIX + Kind.REVOKED_TOKENS.key(id)).isPresent();
    }

    private String metric(String name) {
        return metrics.scrape().lines().filter(l -> l.startsWith(name + " ")).findFirst().orElse("");
    }

    @Test
    void removesOnlyEntriesPastExpiryPlusGraceAsOneSystemPublish() throws Exception {
        f.seed();
        Instant now = f.clock.instant();
        revoked("old", now.minusSeconds(3600));
        revoked("edge", now.minus(RevocationSweeper.GRACE).minusSeconds(1));
        revoked("in-grace", now.minus(RevocationSweeper.GRACE).plusSeconds(1));
        revoked("live", now.plusSeconds(3600));

        assertThat(await(sweeper.sweep())).isEqualTo(2);

        assertThat(present("old")).isFalse();
        assertThat(present("edge")).isFalse();
        assertThat(present("in-grace")).isTrue();
        assertThat(present("live")).isTrue();
        JsonNode entry = Json.parse(f.kv.value(PREFIX + "history/entries/000000000002").orElseThrow()
                .getBytes(StandardCharsets.UTF_8));
        assertThat(entry.path("title").asText()).isEqualTo("Expire 2 revoked tokens");
        assertThat(entry.path("publishedBy").asText()).isEqualTo("system:revocation-sweeper");
        assertThat(entry.path("ops")).hasSize(2);
        assertThat(f.kv.keys(PREFIX + "audit/")).anySatisfy(k -> assertThat(f.kv.value(k).orElseThrow())
                .contains("\"action\":\"publish\"").contains("\"subject\":\"system:revocation-sweeper\""));
        assertThat(f.kv.keys(PREFIX + "changesets/")).isEmpty();
        assertThat(metric("cp_revocations_expired_total")).endsWith(" 2");
    }

    @Test
    void nothingDueMeansNoWrite() throws Exception {
        f.seed();
        revoked("live", f.clock.instant().plusSeconds(60));
        int txns = f.kv.txnCount();
        assertThat(await(sweeper.sweep())).isZero();
        assertThat(f.kv.txnCount()).isEqualTo(txns);
    }

    @Test
    void removesAtMostOneTransactionsWorthPerRun() throws Exception {
        f.seed();
        for (int i = 0; i < 6; i++) {
            revoked("t" + i, f.clock.instant().minusSeconds(86_400));
        }
        assertThat(await(sweeper.sweep())).isEqualTo(LIMITS.maxOps());
        assertThat(await(sweeper.sweep())).isEqualTo(6 - LIMITS.maxOps());
        assertThat(f.kv.keys(PREFIX + "policies/revoked-tokens/")).isEmpty();
    }

    @Test
    void aConcurrentChangeToAnEntryFailsTheSweepWithoutPartialDeletes() throws Exception {
        f.seed();
        revoked("a", f.clock.instant().minusSeconds(86_400));
        revoked("b", f.clock.instant().minusSeconds(86_400));
        // Another writer (e.g. a second control plane) rewrites b between the read and the commit.
        f.kv.beforeNextTxn(() -> {
            revoked("b", f.clock.instant().plusSeconds(86_400));
            return Future.succeededFuture();
        });
        assertThat(await(sweeper.sweep())).isZero();
        assertThat(present("a")).isTrue();
        assertThat(present("b")).isTrue();
        assertThat(metric("cp_revocation_sweep_failures_total")).endsWith(" 1");
        // The next run picks up what is still due.
        assertThat(await(sweeper.sweep())).isEqualTo(1);
        assertThat(present("a")).isFalse();
        assertThat(present("b")).isTrue();
    }
}
