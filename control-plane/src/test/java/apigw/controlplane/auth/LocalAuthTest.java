package apigw.controlplane.auth;

import static org.assertj.core.api.Assertions.assertThat;

import apigw.controlplane.api.ApiException;
import apigw.controlplane.audit.AuditLog;
import apigw.controlplane.store.MemoryKvStore;
import io.vertx.core.Future;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.List;
import java.util.Optional;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class LocalAuthTest {

    static final String PASSWORD = "a long password";
    static final String HASH = UsersFileTest.HASH;

    @TempDir
    Path dir;
    Path file;
    UsersFile users;
    MemorySessionStore sessions;
    LoginLimiterTest.MutableClock clock;
    List<String> auditLines;
    LocalAuth auth;

    @BeforeEach
    void setUp() throws Exception {
        file = dir.resolve("users");
        Files.writeString(file, "alice:publisher:" + HASH + "\nbob:viewer:" + HASH + "\n");
        users = new UsersFile(file);
        sessions = new MemorySessionStore();
        clock = new LoginLimiterTest.MutableClock();
        auditLines = new CopyOnWriteArrayList<>();
        AuditLog audit = new AuditLog("/gw/t/", new MemoryKvStore(), clock, Optional.of(auditLines::add), 100);
        auth = new LocalAuth(users, sessions, new LoginLimiter(3, Duration.ofMinutes(15), clock, 100), c -> {
            try {
                return Future.succeededFuture(c.call());
            } catch (Exception e) {
                return Future.failedFuture(e);
            }
        }, audit, clock, Duration.ofMinutes(60));
    }

    static <T> T await(Future<T> f) throws Exception {
        return f.toCompletionStage().toCompletableFuture().get(10, TimeUnit.SECONDS);
    }

    static int status(Future<?> f) {
        try {
            f.toCompletionStage().toCompletableFuture().get(10, TimeUnit.SECONDS);
            return 200;
        } catch (Exception e) {
            return e.getCause() instanceof ApiException a ? a.status() : 500;
        }
    }

    @Test
    void loginOpensASessionThatAuthenticatesUntilItsAbsoluteExpiry() throws Exception {
        LocalAuth.Login l = await(auth.login("Alice", PASSWORD, "10.0.0.1", "r1"));
        assertThat(l.token()).startsWith("gws_").hasSize(47);
        assertThat(l.expiresAt()).isEqualTo(clock.instant().plus(Duration.ofMinutes(60)));
        assertThat(l.actor().subject()).isEqualTo("alice");
        assertThat(l.actor().role()).isEqualTo(Role.PUBLISHER);
        assertThat(sessions.sessions).hasSize(1).doesNotContainKey(l.token());
        assertThat(sessions.sessions.keySet().iterator().next()).hasSize(64);

        Actor a = await(auth.authenticate("Bearer " + l.token(), "10.0.0.2", "r2"));
        assertThat(a.subject()).isEqualTo("alice");
        assertThat(a.sourceIp()).isEqualTo("10.0.0.2");

        clock.advance(Duration.ofMinutes(59));
        assertThat(status(auth.authenticate("Bearer " + l.token(), "ip", "r"))).as("activity does not extend")
                .isEqualTo(200);
        clock.advance(Duration.ofMinutes(1));
        assertThat(status(auth.authenticate("Bearer " + l.token(), "ip", "r"))).isEqualTo(401);
    }

    @Test
    void everyWrongCredentialGetsTheSame401AndNothingSecretIsAudited() {
        assertThat(status(auth.login("alice", "wrong password", "ip", "r"))).isEqualTo(401);
        assertThat(status(auth.login("nobody", PASSWORD, "ip2", "r"))).isEqualTo(401);
        assertThat(status(auth.login(PASSWORD, PASSWORD, "ip3", "r"))).as("password typed as username")
                .isEqualTo(401);
        assertThat(status(auth.login("alice", "", "ip", "r"))).isEqualTo(400);
        assertThat(status(auth.login("alice", "x".repeat(2000), "ip", "r"))).isEqualTo(401);
        assertThat(auditLines).hasSize(4).allSatisfy(line -> assertThat(line).contains("\"session.login\"")
                .contains("\"denied\"").doesNotContain(PASSWORD).doesNotContain("wrong password"));
        assertThat(auditLines.get(0)).contains("\"alice\"");
        assertThat(auditLines.get(1)).contains("\"unknown\"").doesNotContain("nobody");
    }

    @Test
    void repeatedFailuresAreThrottledEvenWithTheRightPassword() {
        for (int i = 0; i < 3; i++) {
            assertThat(status(auth.login("alice", "wrong", "ip", "r"))).isEqualTo(401);
        }
        assertThat(status(auth.login("alice", PASSWORD, "ip", "r"))).isEqualTo(429);
        assertThat(status(auth.login("alice", PASSWORD, "other-ip", "r"))).isEqualTo(200);
        clock.advance(Duration.ofSeconds(31));
        assertThat(status(auth.login("alice", PASSWORD, "ip", "r"))).isEqualTo(200);
    }

    @Test
    void removedUsersAndChangedRolesApplyToLiveSessions() throws Exception {
        String alice = await(auth.login("alice", PASSWORD, "ip", "r")).token();
        String bob = await(auth.login("bob", PASSWORD, "ip", "r")).token();
        Files.writeString(file, "alice:viewer:" + HASH + "\n");
        assertThat(users.reload()).isTrue();
        assertThat(await(auth.authenticate("Bearer " + alice, "ip", "r")).role()).isEqualTo(Role.VIEWER);
        assertThat(status(auth.authenticate("Bearer " + bob, "ip", "r"))).isEqualTo(401);
    }

    @Test
    void logoutEndsTheSession() throws Exception {
        String t = await(auth.login("alice", PASSWORD, "ip", "r")).token();
        Actor a = await(auth.authenticate("Bearer " + t, "ip", "r"));
        await(auth.logout("Bearer " + t, a));
        assertThat(sessions.sessions).isEmpty();
        assertThat(status(auth.authenticate("Bearer " + t, "ip", "r"))).isEqualTo(401);
        assertThat(auditLines).anySatisfy(l -> assertThat(l).contains("session.logout").doesNotContain(t));
    }

    @Test
    void foreignOrMalformedTokensAreRejectedWithoutAStoreLookup() {
        for (String h : new String[] {null, "", "Basic abc", "Bearer ", "Bearer eyJhbGciOiJSUzI1NiJ9.e30.sig",
                "Bearer gws_short", "Bearer gws_" + "A".repeat(43)}) {
            assertThat(status(auth.authenticate(h, "ip", "r"))).as(String.valueOf(h)).isEqualTo(401);
        }
    }
}
