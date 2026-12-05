package apigw.controlplane.auth;

import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Arrays;
import java.util.Base64;
import javax.crypto.SecretKeyFactory;
import javax.crypto.spec.PBEKeySpec;

/**
 * Admin password storage format {@code pbkdf2-sha256$<iterations>$<salt>$<hash>}: PBKDF2-HMAC-SHA256
 * from the JDK provider, salt 16 random bytes, 32-byte derived key, both base64url without padding
 * (ADR 0025). Unlike API keys ({@code ApiKeyHash}), passwords are chosen by people, so a slow KDF is
 * the right tool; verification costs hundreds of milliseconds and must never run on an event loop.
 */
public final class PasswordHash {

    public static final String SCHEME = "pbkdf2-sha256";
    /** OWASP recommendation for PBKDF2-HMAC-SHA256 (2023). */
    public static final int DEFAULT_ITERATIONS = 600_000;
    public static final int MIN_ITERATIONS = 100_000;
    public static final int MAX_ITERATIONS = 10_000_000;
    /** Longer inputs are refused before hashing so a request cannot buy unbounded CPU. */
    public static final int MAX_PASSWORD_CHARS = 1024;
    private static final int SALT_BYTES = 16;
    private static final int KEY_BYTES = 32;
    private static final String ALGORITHM = "PBKDF2WithHmacSHA256";
    private static final Base64.Encoder B64 = Base64.getUrlEncoder().withoutPadding();
    private static final Base64.Decoder D64 = Base64.getUrlDecoder();
    private static final SecureRandom RANDOM = new SecureRandom();

    private PasswordHash() {
    }

    /** A parsed stored hash. */
    public record Parsed(int iterations, byte[] salt, byte[] hash) {
        public Parsed {
            salt = salt.clone();
            hash = hash.clone();
        }
    }

    /** Parses a stored hash; throws IllegalArgumentException (without echoing the input) when malformed. */
    public static Parsed parse(String stored) {
        String[] parts = stored == null ? new String[0] : stored.split("\\$", -1);
        if (parts.length != 4 || !SCHEME.equals(parts[0])) {
            throw new IllegalArgumentException("must be " + SCHEME + "$<iterations>$<salt>$<hash>");
        }
        int iterations;
        try {
            iterations = Integer.parseInt(parts[1]);
        } catch (NumberFormatException e) {
            throw new IllegalArgumentException("iterations must be an integer", e);
        }
        if (iterations < MIN_ITERATIONS || iterations > MAX_ITERATIONS) {
            throw new IllegalArgumentException("iterations must be in " + MIN_ITERATIONS + ".." + MAX_ITERATIONS);
        }
        byte[] salt;
        byte[] hash;
        try {
            salt = D64.decode(parts[2]);
            hash = D64.decode(parts[3]);
        } catch (IllegalArgumentException e) {
            throw new IllegalArgumentException("salt and hash must be base64url", e);
        }
        if (salt.length < SALT_BYTES || hash.length != KEY_BYTES) {
            throw new IllegalArgumentException("salt must be >= " + SALT_BYTES + " bytes and hash " + KEY_BYTES
                    + " bytes");
        }
        return new Parsed(iterations, salt, hash);
    }

    /** A new stored hash with a random salt and {@link #DEFAULT_ITERATIONS}. */
    public static String create(char[] password) {
        return create(password, DEFAULT_ITERATIONS);
    }

    public static String create(char[] password, int iterations) {
        if (iterations < MIN_ITERATIONS || iterations > MAX_ITERATIONS) {
            throw new IllegalArgumentException("iterations must be in " + MIN_ITERATIONS + ".." + MAX_ITERATIONS);
        }
        requireUsable(password);
        byte[] salt = new byte[SALT_BYTES];
        RANDOM.nextBytes(salt);
        return SCHEME + "$" + iterations + "$" + B64.encodeToString(salt) + "$"
                + B64.encodeToString(derive(password, salt, iterations));
    }

    /** Constant-time check of {@code password} against {@code stored}. Blocking: hundreds of milliseconds. */
    public static boolean verify(char[] password, Parsed stored) {
        if (password.length == 0 || password.length > MAX_PASSWORD_CHARS) {
            return false;
        }
        return MessageDigest.isEqual(derive(password, stored.salt(), stored.iterations()), stored.hash());
    }

    static void requireUsable(char[] password) {
        if (password.length == 0 || password.length > MAX_PASSWORD_CHARS) {
            throw new IllegalArgumentException("a password must be 1.." + MAX_PASSWORD_CHARS + " characters");
        }
    }

    private static byte[] derive(char[] password, byte[] salt, int iterations) {
        PBEKeySpec spec = new PBEKeySpec(password, salt, iterations, KEY_BYTES * 8);
        try {
            return SecretKeyFactory.getInstance(ALGORITHM).generateSecret(spec).getEncoded();
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException(ALGORITHM + " is not available", e);
        } finally {
            spec.clearPassword();
        }
    }

    /** Overwrites a password buffer once it is no longer needed. */
    public static void wipe(char[] password) {
        Arrays.fill(password, '\0');
    }
}
