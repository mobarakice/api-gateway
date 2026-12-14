package apigw.plugins.bitmapauth;

import apigw.plugins.redis.RedisClient;
import apigw.plugins.redis.RedisScript;
import apigw.plugins.redis.Reply;
import io.vertx.core.Future;
import java.nio.charset.StandardCharsets;

/**
 * {@link BitmapStore} on the gateway's Redis connection (ADR 0018, 0030): {@code HGET} for the permission
 * index and one {@code EVALSHA} for the three bit checks. An error reply (wrong type, ACL denial) or an
 * unexpected reply type fails the future, so the plugin treats it like an outage, never as a decision.
 */
public final class RedisBitmapStore implements BitmapStore {

    /**
     * KEYS: role, allow, deny chunk keys; ARGV[1]: bit offset. Deny is read first and always wins. Missing
     * keys read as 0 (Redis GETBIT semantics), so users without overrides need no allow/deny keys.
     */
    static final RedisScript CHECK = RedisScript.of("""
            local offset = tonumber(ARGV[1])
            if redis.call('GETBIT', KEYS[3], offset) == 1 then return 0 end
            if redis.call('GETBIT', KEYS[1], offset) == 1 then return 1 end
            if redis.call('GETBIT', KEYS[2], offset) == 1 then return 1 end
            return 0
            """);

    private final RedisClient redis;

    public RedisBitmapStore(RedisClient redis) {
        this.redis = redis;
    }

    @Override
    public boolean ready() {
        return redis.ready();
    }

    @Override
    public Future<Long> permissionId(String indexKey, String permKey, long timeoutMs) {
        return redis.sendTimed(timeoutMs, "HGET", indexKey, permKey).compose(r -> {
            if (r instanceof Reply.Bulk b) {
                if (b.value() == null) {
                    return Future.succeededFuture(UNKNOWN);
                }
                long id = parseId(b.value().toString(StandardCharsets.US_ASCII));
                return id < 0 ? Future.failedFuture(new RedisClient.Unavailable("permission index value is not a "
                        + "non-negative integer")) : Future.succeededFuture(id);
            }
            return Future.failedFuture(unexpected(r));
        });
    }

    @Override
    public Future<Boolean> check(String roleKey, String allowKey, String denyKey, long offset, long timeoutMs) {
        return CHECK.eval(redis, timeoutMs, new Object[] {roleKey, allowKey, denyKey}, Long.toString(offset))
                .compose(r -> r instanceof Reply.Int i && (i.value() == 0 || i.value() == 1)
                        ? Future.succeededFuture(i.value() == 1)
                        : Future.failedFuture(unexpected(r)));
    }

    /** A decimal index of at most 12 digits, else -1. */
    static long parseId(String s) {
        if (s.isEmpty() || s.length() > 12) {
            return -1;
        }
        long v = 0;
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c < '0' || c > '9') {
                return -1;
            }
            v = v * 10 + (c - '0');
        }
        return v;
    }

    private static RedisClient.Unavailable unexpected(Reply r) {
        // Never include an error message: it can echo key names, which contain user IDs.
        return new RedisClient.Unavailable(r instanceof Reply.Error ? "redis error reply" : "unexpected redis reply");
    }
}
