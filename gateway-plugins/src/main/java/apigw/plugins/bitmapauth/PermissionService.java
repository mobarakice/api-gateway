package apigw.plugins.bitmapauth;

import io.vertx.core.Future;

/** The permission service asked when Redis is unavailable (ADR 0030). */
public interface PermissionService {

    /** What is being decided. Every value was validated by the plugin; none is a secret. */
    record Query(String uid, String sid, String roleId, String method, String permKey) {
    }

    /**
     * {@code true} = allowed, {@code false} = denied. A failed future means the service could not decide (timeout,
     * connection error, non-200, malformed body); it never means "denied". May complete on any context.
     */
    Future<Boolean> check(Query query, long timeoutMs);
}
