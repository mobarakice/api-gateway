package apigw.plugins.bitmapauth;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import apigw.core.auth.Attributes;
import apigw.core.auth.Principal;
import apigw.core.plugin.PluginConfigException;
import apigw.core.plugin.PluginContext;
import apigw.core.plugin.PluginServices;
import apigw.model.ConfigError;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.vertx.core.Future;
import io.vertx.core.Promise;
import io.vertx.core.buffer.Buffer;
import java.time.Clock;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;

/** Config validation, key templates, claim checks, the breaker and the fallback guards of {@code bitmap-auth}. */
class BitmapAuthUnitTest {

    private static final ObjectMapper JSON = new ObjectMapper();
    private static final PluginContext CTX = new PluginContext(Map.of(), new PluginServices(Map.of(
            BitmapAuthService.class, BitmapAuthService.validationOnly())), Clock.systemUTC());

    private static List<String> errors(String config, PluginContext ctx) {
        try {
            new BitmapAuthPluginFactory().create(JSON.readTree(config), ctx);
            return List.of();
        } catch (PluginConfigException e) {
            return e.errors().stream().map(ConfigError::toString).toList();
        } catch (java.io.IOException e) {
            throw new IllegalStateException(e);
        }
    }

    @Test
    void defaultsAreValidAndFollowTheArchitectureKeyLayout() throws Exception {
        assertThat(errors("{}", CTX)).isEmpty();
        var p = (BitmapAuthPluginFactory.BitmapAuth) new BitmapAuthPluginFactory().create(JSON.readTree("{}"), CTX);
        assertThat(p.chunkSize()).isEqualTo(256);
        assertThat(p.indexKey()).isEqualTo("perm:index");
        assertThat(p.role().render("1", "2", 0)).isEqualTo("role:2:perm:0");
        assertThat(p.allow().render("1", "2", 3)).isEqualTo("user:1:allow:3");
        assertThat(p.deny().render("1", "2", 3)).isEqualTo("user:1:deny:3");
        assertThat(p.fallback()).isFalse();
        assertThat(p.forwardIdentity()).isTrue();
    }

    @Test
    void refusesBadConfigs() {
        assertThat(errors("{\"x\":1,\"chunkSize\":4,\"redisTimeoutMs\":0}", CTX)).contains("x: unknown field",
                "chunkSize: must be an integer between 8 and 4194304",
                "redisTimeoutMs: must be an integer between 1 and 5000");
        assertThat(errors("{\"keys\":{\"role\":\"role:{chunk}\",\"allow\":\"user:{roleId}:allow:{chunk}\","
                + "\"deny\":\"user deny\"}}", CTX)).contains("keys.role: must contain {roleId}",
                        "keys.allow: must contain {uid}",
                        "keys.deny: may only contain letters, digits and :{}_.|/-");
        assertThat(errors("{\"permIndexKey\":\"perm:{uid}\"}", CTX))
                .containsExactly("permIndexKey: must not contain {uid}, {roleId} or {chunk}");
        assertThat(errors("{\"claims\":{\"uid\":\"\",\"other\":\"x\"}}", CTX))
                .contains("claims.uid: must be 1 to 128 characters", "claims.other: unknown field");
        assertThat(errors("{\"fallback\":{\"enabled\":\"yes\",\"timeoutMs\":0,\"decisionCacheSeconds\":301}}",
                CTX)).hasSize(3);
        assertThat(errors("{}", PluginContext.empty()))
                .containsExactly(": bitmap-auth service not available in this process");
    }

    @Test
    void hashTaggedTemplatesKeepLiteralBraces() {
        KeyTemplate t = KeyTemplate.parse("{user:{uid}}:role:{roleId}:perm:{chunk}");
        assertThat(t.render("42", "7", 1)).isEqualTo("{user:42}:role:7:perm:1");
        assertThat(t.uses(KeyTemplate.UID)).isTrue();
        assertThat(KeyTemplate.parse("perm:index").hasPlaceholders()).isFalse();
        assertThat(KeyTemplate.parse("perm:index").render("1", "2", 3)).isEqualTo("perm:index");
        assertThatThrownBy(() -> KeyTemplate.parse("a\r\nDEL x")).isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> KeyTemplate.parse("")).isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> KeyTemplate.parse("x".repeat(201))).isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void chunkAndOffsetFollowTheBitIndex() throws Exception {
        var p = (BitmapAuthPluginFactory.BitmapAuth) new BitmapAuthPluginFactory().create(JSON.readTree("{}"), CTX);
        // 255 is the last bit of chunk 0; 256 the first of chunk 1 (architecture.md, chunk sizing).
        assertThat(255 / p.chunkSize()).isZero();
        assertThat(255 % p.chunkSize()).isEqualTo(255);
        assertThat(256 / p.chunkSize()).isEqualTo(1);
        assertThat(256 % p.chunkSize()).isZero();
        assertThat(257 % p.chunkSize()).isEqualTo(1);
    }

    @Test
    void claimsMustBeOneSafeValue() {
        Principal p = principal(Map.of("uid", List.of("42"), "sid", List.of("s-1.a_b"), "roleId", List.of("7"),
                "inj", List.of("1}:x"), "sp", List.of("1 2"), "two", List.of("1", "2"),
                "long", List.of("a".repeat(65))));
        assertThat(BitmapAuthPluginFactory.BitmapAuth.claim(p, "uid")).isEqualTo("42");
        assertThat(BitmapAuthPluginFactory.BitmapAuth.claim(p, "sid")).isEqualTo("s-1.a_b");
        assertThat(BitmapAuthPluginFactory.BitmapAuth.claim(p, "inj")).isNull();
        assertThat(BitmapAuthPluginFactory.BitmapAuth.claim(p, "sp")).isNull();
        assertThat(BitmapAuthPluginFactory.BitmapAuth.claim(p, "two")).isNull();
        assertThat(BitmapAuthPluginFactory.BitmapAuth.claim(p, "long")).isNull();
        assertThat(BitmapAuthPluginFactory.BitmapAuth.claim(p, "missing")).isNull();
    }

    @Test
    void permissionIndexValuesMustBeSmallNonNegativeIntegers() {
        assertThat(RedisBitmapStore.parseId("16")).isEqualTo(16);
        assertThat(RedisBitmapStore.parseId("0")).isZero();
        assertThat(RedisBitmapStore.parseId("-1")).isNegative();
        assertThat(RedisBitmapStore.parseId("1e3")).isNegative();
        assertThat(RedisBitmapStore.parseId("")).isNegative();
        assertThat(RedisBitmapStore.parseId("1234567890123")).isNegative();
    }

    @Test
    void breakerOpensOnFailureRateThenTrialsCloseIt() {
        ServiceBreaker b = new ServiceBreaker(new ServiceBreaker.Settings(10, 4, 50, 1000, 2));
        long t = 0;
        for (int i = 0; i < 3; i++) {
            b.onResult(b.tryAcquire(t), true, t);
        }
        assertThat(b.state()).isEqualTo(ServiceBreaker.State.CLOSED); // below minCalls
        b.onResult(b.tryAcquire(t), false, t);
        assertThat(b.state()).isEqualTo(ServiceBreaker.State.OPEN); // 3 of 4 failed
        assertThat(b.tryAcquire(999)).isEqualTo(ServiceBreaker.REJECTED);
        int t1 = b.tryAcquire(1000);
        int t2 = b.tryAcquire(1000);
        assertThat(t1).isEqualTo(ServiceBreaker.TRIAL_PERMIT);
        assertThat(t2).isEqualTo(ServiceBreaker.TRIAL_PERMIT);
        assertThat(b.tryAcquire(1000)).isEqualTo(ServiceBreaker.REJECTED); // only halfOpenCalls trials
        b.onResult(t1, false, 1001);
        assertThat(b.state()).isEqualTo(ServiceBreaker.State.HALF_OPEN);
        b.onResult(t2, false, 1002);
        assertThat(b.state()).isEqualTo(ServiceBreaker.State.CLOSED);
        assertThat(b.timesOpened()).isEqualTo(1);
    }

    @Test
    void breakerReopensOnAFailedTrialAndIgnoresLateClosedResults() {
        ServiceBreaker b = new ServiceBreaker(new ServiceBreaker.Settings(4, 2, 100, 500, 1));
        int late = b.tryAcquire(0);
        b.onResult(b.tryAcquire(0), true, 0);
        b.onResult(b.tryAcquire(0), true, 0);
        assertThat(b.isOpen()).isTrue();
        b.onResult(late, false, 1); // admitted while closed: must not count as a trial
        assertThat(b.state()).isEqualTo(ServiceBreaker.State.OPEN);
        int trial = b.tryAcquire(500);
        b.onResult(trial, true, 501);
        assertThat(b.state()).isEqualTo(ServiceBreaker.State.OPEN);
        assertThat(b.tryAcquire(600)).isEqualTo(ServiceBreaker.REJECTED);
    }

    @Test
    void breakerWindowSlides() {
        ServiceBreaker b = new ServiceBreaker(new ServiceBreaker.Settings(4, 4, 75, 1000, 1));
        // f f s s -> 50 %, then s s push both failures out -> 0 %; never 75 %.
        for (boolean f : new boolean[] {true, true, false, false, false, false, true, true}) {
            b.onResult(b.tryAcquire(0), f, 0);
        }
        assertThat(b.isOpen()).isFalse();
        b.onResult(b.tryAcquire(0), true, 0); // s s f f + f -> s f f f = 75 %
        assertThat(b.isOpen()).isTrue();
    }

    @Test
    void fallbackIsRefusedAtOnceWhenSaturatedOrOpen() {
        AtomicInteger calls = new AtomicInteger();
        Promise<Boolean> hanging = Promise.promise();
        PermissionService slow = (q, t) -> {
            calls.incrementAndGet();
            return hanging.future();
        };
        BitmapAuthService s = new BitmapAuthService(null, slow, new BitmapAuthService.FallbackSettings(1,
                new ServiceBreaker.Settings(2, 2, 100, 60_000, 1)), 100);
        PermissionService.Query q = new PermissionService.Query("1", "s", "2", "GET", "GET:/a");
        Future<Boolean> first = s.askService(q, 100, 0);
        assertThat(first.isComplete()).isFalse();
        Future<Boolean> second = s.askService(q, 100, 0);
        assertThat(second.failed()).isTrue();
        assertThat(s.serviceCalls(BitmapAuthService.CALL_SATURATED)).isEqualTo(1);
        hanging.fail("down");
        assertThat(s.serviceInFlight()).isZero();
        assertThat(s.breakerOpen()).isFalse(); // one failure is below minCalls

        PermissionService failing = (x, t) -> {
            calls.incrementAndGet();
            return Future.failedFuture("down");
        };
        BitmapAuthService open = new BitmapAuthService(null, failing, new BitmapAuthService.FallbackSettings(10,
                new ServiceBreaker.Settings(2, 2, 100, 60_000, 1)), 100);
        open.askService(q, 100, 0);
        open.askService(q, 100, 0);
        assertThat(open.breakerOpen()).isTrue();
        int before = calls.get();
        assertThat(open.askService(q, 100, 1).failed()).isTrue();
        assertThat(calls.get()).isEqualTo(before); // the service is not called while open
        assertThat(open.serviceCalls(BitmapAuthService.CALL_REJECTED)).isEqualTo(1);
        assertThat(open.serviceCalls(BitmapAuthService.CALL_FAILED)).isEqualTo(2);
    }

    @Test
    void cachesExpireOnRead() {
        BitmapAuthService s = BitmapAuthService.validationOnly();
        s.cachePermId("k", 16, 1000, 0);
        assertThat(s.cachedPermId("k", 999)).isEqualTo(16);
        assertThat(s.cachedPermId("k", 1000)).isEqualTo(BitmapAuthService.NOT_CACHED);
        s.cachePermId("u", BitmapStore.UNKNOWN, 0, 0);
        assertThat(s.cachedPermId("u", 0)).isEqualTo(BitmapAuthService.NOT_CACHED); // ttl 0 = not cached
        s.cacheDecision("d", false, 10, 0);
        assertThat(s.cachedDecision("d", 9)).isEqualTo(BitmapAuthService.DECIDED_DENY);
        assertThat(s.cachedDecision("d", 10)).isEqualTo(BitmapAuthService.NO_DECISION);
        assertThat(s.redisUsable(0)).isFalse(); // no store
    }

    @Test
    void serviceContractRoundTrips() throws Exception {
        Buffer body = PermissionServiceClient.body(new PermissionService.Query("42", "s1", "7", "GET",
                "GET:/api/orders/{id}"));
        assertThat(JSON.readTree(body.getBytes()).properties()).hasSize(5);
        assertThat(JSON.readTree(body.getBytes()).get("permKey").textValue()).isEqualTo("GET:/api/orders/{id}");
        assertThat(PermissionServiceClient.parse(Buffer.buffer("{\"allowed\":true}"))).isTrue();
        assertThat(PermissionServiceClient.parse(Buffer.buffer("{\"allowed\":false,\"x\":1}"))).isFalse();
        for (String bad : new String[] {"{\"allowed\":\"true\"}", "{}", "[]", "nope", "null"}) {
            assertThatThrownBy(() -> PermissionServiceClient.parse(Buffer.buffer(bad))).as(bad)
                    .isInstanceOf(IllegalStateException.class);
        }
    }

    private static Principal principal(Map<String, List<String>> claims) {
        Attributes a = name -> claims.getOrDefault(name, List.of());
        return new Principal("u", null, null, Set.of(), a, "jwt", "iss");
    }
}
