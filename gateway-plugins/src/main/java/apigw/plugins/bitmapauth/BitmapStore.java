package apigw.plugins.bitmapauth;

import io.vertx.core.Future;

/**
 * Where permission bitmaps live (Redis in production). Futures may complete on any context; callers hop back
 * to their own event loop. A failed future means the store is unavailable, never "denied".
 */
public interface BitmapStore {

    /** Result of {@link #permissionId} when the permission key is not registered. */
    long UNKNOWN = -1;

    /** True when a command has a chance to succeed now (a cheap hint; commands may still fail). */
    boolean ready();

    /** The bit index registered for {@code permKey} in the hash {@code indexKey}, or {@link #UNKNOWN}. */
    Future<Long> permissionId(String indexKey, String permKey, long timeoutMs);

    /** {@code (role OR allow) AND NOT deny} for the bit at {@code offset} of the three chunk keys. */
    Future<Boolean> check(String roleKey, String allowKey, String denyKey, long offset, long timeoutMs);
}
