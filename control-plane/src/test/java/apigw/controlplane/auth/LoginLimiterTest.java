package apigw.controlplane.auth;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.Test;

class LoginLimiterTest {

    static final class MutableClock extends Clock {
        final AtomicReference<Instant> now = new AtomicReference<>(Instant.parse("2026-12-06T10:00:00Z"));

        void advance(Duration d) {
            now.updateAndGet(i -> i.plus(d));
        }

        @Override
        public Instant instant() {
            return now.get();
        }

        @Override
        public ZoneOffset getZone() {
            return ZoneOffset.UTC;
        }

        @Override
        public Clock withZone(java.time.ZoneId zone) {
            return this;
        }
    }

    @Test
    void locksAfterMaxFailuresAndDoublesUpToTheWindow() {
        MutableClock clock = new MutableClock();
        LoginLimiter l = new LoginLimiter(3, Duration.ofMinutes(15), clock, 100);
        l.failed("alice", "10.0.0.1");
        l.failed("alice", "10.0.0.1");
        assertThat(l.retryAfterSeconds("alice", "10.0.0.1")).isZero();
        l.failed("alice", "10.0.0.1");
        assertThat(l.retryAfterSeconds("alice", "10.0.0.1")).isBetween(30L, 31L);
        assertThat(l.retryAfterSeconds("alice", "10.0.0.2")).as("other IP").isZero();
        assertThat(l.retryAfterSeconds("bob", "10.0.0.1")).as("other user").isZero();
        clock.advance(Duration.ofSeconds(31));
        assertThat(l.retryAfterSeconds("alice", "10.0.0.1")).isZero();
        l.failed("alice", "10.0.0.1");
        assertThat(l.retryAfterSeconds("alice", "10.0.0.1")).isBetween(60L, 61L);
        for (int i = 0; i < 20; i++) {
            l.failed("alice", "10.0.0.1");
        }
        assertThat(l.retryAfterSeconds("alice", "10.0.0.1")).isLessThanOrEqualTo(15 * 60 + 1);
    }

    @Test
    void successResetsTheUserCounterAndCountersExpire() {
        MutableClock clock = new MutableClock();
        LoginLimiter l = new LoginLimiter(2, Duration.ofMinutes(15), clock, 100);
        l.failed("alice", "ip");
        l.succeeded("alice", "ip");
        l.failed("alice", "ip");
        assertThat(l.retryAfterSeconds("alice", "ip")).isZero();
        clock.advance(Duration.ofMinutes(16));
        l.failed("alice", "ip");
        assertThat(l.retryAfterSeconds("alice", "ip")).as("old failure expired").isZero();
    }

    @Test
    void sprayingManyUsernamesFromOneIpIsLimited() {
        LoginLimiter l = new LoginLimiter(2, Duration.ofMinutes(15), new MutableClock(), 1000);
        for (int i = 0; i < 8; i++) {
            l.failed("user" + i, "10.9.9.9");
        }
        assertThat(l.retryAfterSeconds("someone-new", "10.9.9.9")).isPositive();
        assertThat(l.retryAfterSeconds("someone-new", "10.9.9.8")).isZero();
    }

    @Test
    void memoryIsBounded() {
        MutableClock clock = new MutableClock();
        LoginLimiter l = new LoginLimiter(5, Duration.ofMinutes(15), clock, 50);
        for (int i = 0; i < 500; i++) {
            l.failed("u" + i, "10.0." + (i / 250) + "." + (i % 250));
        }
        assertThat(l.size()).isLessThanOrEqualTo(52);
    }
}
