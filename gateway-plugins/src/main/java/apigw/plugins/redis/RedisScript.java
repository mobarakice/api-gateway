package apigw.plugins.redis;

import io.vertx.core.Future;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;

/**
 * A Lua script run with {@code EVALSHA}, falling back to {@code EVAL} once when the server answers
 * {@code NOSCRIPT} (after a restart or {@code SCRIPT FLUSH}). The digest is computed once.
 */
public record RedisScript(String source, String sha) {

    public static RedisScript of(String source) {
        return new RedisScript(source, sha1(source));
    }

    /**
     * Runs the script. Arguments are {@code keys} then {@code argv}, as strings or buffers. The reply may be an
     * {@link Reply.Error} other than {@code NOSCRIPT}: callers decide what an error means.
     */
    public Future<Reply> eval(RedisClient redis, long timeoutMs, Object[] keys, Object... argv) {
        return redis.sendTimed(timeoutMs, args("EVALSHA", sha, keys, argv)).compose(r -> {
            if (r instanceof Reply.Error e && e.message().startsWith("NOSCRIPT")) {
                return redis.sendTimed(timeoutMs, args("EVAL", source, keys, argv));
            }
            return Future.succeededFuture(r);
        });
    }

    private static Object[] args(String command, String script, Object[] keys, Object[] argv) {
        Object[] a = new Object[3 + keys.length + argv.length];
        a[0] = command;
        a[1] = script;
        a[2] = Integer.toString(keys.length);
        System.arraycopy(keys, 0, a, 3, keys.length);
        System.arraycopy(argv, 0, a, 3 + keys.length, argv.length);
        return a;
    }

    /** Hex SHA-1 of the script, as Redis computes it for {@code EVALSHA}. */
    public static String sha1(String script) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-1")
                    .digest(script.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-1 unavailable", e);
        }
    }
}
