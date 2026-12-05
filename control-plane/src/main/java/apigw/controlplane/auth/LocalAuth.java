package apigw.controlplane.auth;

import apigw.controlplane.api.ApiException;
import apigw.controlplane.audit.AuditLog;
import io.vertx.core.Future;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Base64;
import java.util.HexFormat;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.Callable;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Function;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * Username/password login for deployments without an identity provider (ADR 0025). Users come from
 * {@link UsersFile}; a login creates an opaque bearer token ({@code gws_} + 256 random bits) whose
 * SHA-256 keys a session in {@link SessionStore} with an absolute lifetime. Every request re-reads
 * the user's current role, so removing a user or lowering a role applies at once.
 *
 * <p>Password hashing is slow by design and runs through {@code worker} (a small bounded pool), never
 * on an event loop. Unknown users are checked against a dummy hash so timing does not reveal which
 * usernames exist; every failure gets the same 401.
 */
public final class LocalAuth implements Authenticator {

    public static final String TOKEN_PREFIX = "gws_";
    private static final Logger LOG = LoggerFactory.getLogger(LocalAuth.class);
    private static final int TOKEN_BYTES = 32;
    private static final int TOKEN_LENGTH = TOKEN_PREFIX.length() + 43;
    private static final int MAX_USERNAME_CHARS = 64;
    private static final int MAX_PENDING = 16;
    private static final SecureRandom RANDOM = new SecureRandom();
    private static final Base64.Encoder B64 = Base64.getUrlEncoder().withoutPadding();

    /** A successful login. */
    public record Login(String token, Instant expiresAt, Actor actor) {
    }

    private final UsersFile users;
    private final SessionStore sessions;
    private final LoginLimiter limiter;
    private final Function<Callable<Boolean>, Future<Boolean>> worker;
    private final AuditLog audit;
    private final Clock clock;
    private final Duration sessionTtl;
    private final PasswordHash.Parsed dummy;
    private final AtomicInteger pending = new AtomicInteger();

    /**
     * @param worker runs a blocking password check off the event loop (e.g. a worker executor)
     */
    public LocalAuth(UsersFile users, SessionStore sessions, LoginLimiter limiter,
            Function<Callable<Boolean>, Future<Boolean>> worker, AuditLog audit, Clock clock, Duration sessionTtl) {
        this.users = users;
        this.sessions = sessions;
        this.limiter = limiter;
        this.worker = worker;
        this.audit = audit;
        this.clock = clock;
        this.sessionTtl = sessionTtl;
        char[] random = B64.encodeToString(token()).toCharArray();
        this.dummy = PasswordHash.parse(PasswordHash.create(random, PasswordHash.DEFAULT_ITERATIONS));
    }

    public Duration sessionTtl() {
        return sessionTtl;
    }

    /**
     * Checks a username and password and opens a session. Fails with 400 (malformed input), 401 (any
     * wrong credential), 429 (locked out) or 503 (too many checks in flight).
     */
    public Future<Login> login(String username, String password, String sourceIp, String requestId) {
        if (username == null || password == null || username.isBlank() || password.isEmpty()) {
            return Future.failedFuture(ApiException.badRequest("username and password are required"));
        }
        if (username.length() > MAX_USERNAME_CHARS || password.length() > PasswordHash.MAX_PASSWORD_CHARS) {
            return refuse(null, sourceIp, requestId, "input too long");
        }
        String name = username.strip().toLowerCase(Locale.ROOT);
        long wait = limiter.retryAfterSeconds(name, sourceIp);
        if (wait > 0) {
            String known = users.find(name).isPresent() ? name : "unknown";
            audit.refused(AuditLog.Event.refused("session.login", "throttled", actor(known, null, sourceIp, requestId),
                    "auth", "too many failed logins"));
            return Future.failedFuture(ApiException.tooManyRequests("too many failed sign-ins; try again later", wait));
        }
        if (pending.incrementAndGet() > MAX_PENDING) {
            pending.decrementAndGet();
            return Future.failedFuture(ApiException.unavailable("sign-in is busy; retry", 1));
        }
        Optional<UsersFile.User> user = users.find(name);
        PasswordHash.Parsed hash = user.map(UsersFile.User::hash).orElse(dummy);
        char[] pw = password.toCharArray();
        return worker.apply(() -> PasswordHash.verify(pw, hash))
                .eventually(() -> {
                    PasswordHash.wipe(pw);
                    pending.decrementAndGet();
                    return Future.succeededFuture();
                })
                .compose(ok -> {
                    if (!ok || user.isEmpty()) {
                        limiter.failed(name, sourceIp);
                        return refuse(user.isPresent() ? name : null, sourceIp, requestId, "invalid credentials");
                    }
                    limiter.succeeded(name, sourceIp);
                    return open(user.get(), sourceIp, requestId);
                });
    }

    private Future<Login> open(UsersFile.User user, String sourceIp, String requestId) {
        String token = TOKEN_PREFIX + B64.encodeToString(token());
        Instant now = clock.instant();
        Instant expires = now.plus(sessionTtl);
        SessionStore.Session s = new SessionStore.Session(user.name(), now, expires, sourceIp, 0);
        return sessions.create(id(token), s, sessionTtl).map(v -> {
            Actor a = actor(user.name(), user.role(), sourceIp, requestId);
            audit.emit(audit.prepare(AuditLog.Event.success("session.login", a, "auth", null, null, List.of())));
            return new Login(token, expires, a);
        });
    }

    @Override
    public Future<Actor> authenticate(String authorization, String sourceIp, String requestId) {
        String token = Authenticator.bearer(authorization);
        if (token == null || token.length() != TOKEN_LENGTH || !token.startsWith(TOKEN_PREFIX)) {
            return Future.failedFuture(unauthorized());
        }
        return sessions.find(id(token)).compose(found -> {
            if (found.isEmpty()) {
                LOG.info("admin session rejected reason=UNKNOWN_OR_EXPIRED requestId={}", requestId);
                return Future.failedFuture(unauthorized());
            }
            SessionStore.Session s = found.get();
            if (!clock.instant().isBefore(s.expiresAt())) {
                LOG.info("admin session rejected reason=EXPIRED requestId={}", requestId);
                return Future.failedFuture(unauthorized());
            }
            Optional<UsersFile.User> user = users.find(s.subject());
            if (user.isEmpty()) {
                LOG.info("admin session rejected reason=USER_REMOVED requestId={}", requestId);
                return Future.failedFuture(unauthorized());
            }
            return Future.succeededFuture(actor(user.get().name(), user.get().role(), sourceIp, requestId));
        });
    }

    /** Ends the session of an already authenticated caller. */
    public Future<Void> logout(String authorization, Actor actor) {
        String token = Authenticator.bearer(authorization);
        if (token == null) {
            return Future.failedFuture(unauthorized());
        }
        return sessions.delete(id(token)).onSuccess(v -> audit.emit(audit.prepare(
                AuditLog.Event.success("session.logout", actor, "auth", null, null, List.of()))));
    }

    private <T> Future<T> refuse(String knownUser, String sourceIp, String requestId, String detail) {
        // Only a name that exists is recorded: a mistyped field could hold a password.
        audit.refused(AuditLog.Event.refused("session.login", "denied", actor(knownUser == null ? "unknown"
                : knownUser, null, sourceIp, requestId), "auth", detail));
        return Future.failedFuture(unauthorized());
    }

    private static Actor actor(String subject, Role role, String sourceIp, String requestId) {
        return new Actor(subject, role, role == null ? Set.of() : Set.of(role), sourceIp, requestId);
    }

    private static byte[] token() {
        byte[] b = new byte[TOKEN_BYTES];
        RANDOM.nextBytes(b);
        return b;
    }

    /** The session ID: hex SHA-256 of the token, so etcd never holds a usable credential. */
    static String id(String token) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256")
                    .digest(token.getBytes(StandardCharsets.US_ASCII)));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-256 is not available", e);
        }
    }

    private static ApiException unauthorized() {
        return new ApiException(401, "Unauthorized", "invalid username, password or session");
    }
}
